"""Refresh an existing TokenWorks arm64 runtime before building the APK."""
import argparse
import hashlib
import io
import json
import lzma
from pathlib import Path
import re
import shutil
import tarfile
import tempfile


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def recover(archive, manifest):
    # The manifest is the commit point. The old archive remains available
    # until both replacements succeed, including across process termination.
    backup = archive.parents[2] / (archive.name + ".previous")
    if backup.exists():
        expected = json.loads(manifest.read_bytes())["rootfsSha256"]
        if archive.exists() and sha256(archive) == expected:
            backup.unlink()
        elif sha256(backup) == expected:
            backup.replace(archive)
        else:
            raise ValueError("Neither archive matches the installed manifest")
    return backup


def update(root, suffix):
    assets = root / "runtime/out/arm64-v8a/assets/runtime"
    manifest = assets / "manifest.json"
    meta = json.loads(manifest.read_text(encoding="utf-8"))
    archive = assets / meta["rootfs"]
    backup = recover(archive, manifest)
    old = meta["runtimeVersion"]
    version = re.sub(r"-tw\d+$", "-" + suffix, old)
    if version == old or not re.fullmatch(r"tw\d+", suffix):
        raise ValueError("Expected an existing TokenWorks bundle and a new tw<number> suffix")
    if sha256(archive) != meta["rootfsSha256"]:
        raise ValueError("Runtime archive does not match manifest")

    # Both webServer and the native bridge can serve /session-sources/list.
    plugin = Path(__file__).resolve().parents[1]
    prefix = "opt/dsh/node_modules/dsh-go-tokenworks/"
    native = root / "runtime/bridge/dsh-go-bridge/lib/native"
    # An old base image may still carry a different license and package metadata.
    entries = [*plugin.glob("lib/*.js"), *(plugin / name for name in (
        "LICENSE", "package.json", "README.md", "README.en.md", "docs/THIRD-PARTY.md",
    ))]
    files = {prefix + f.relative_to(plugin).as_posix(): f.read_bytes() for f in entries}
    for name in ("core.js", "routes.js"):
        files["opt/dsh-go/dsh-go-bridge/lib/native/" + name] = (native / name).read_bytes()
    info = "etc/dsh-app/runtime.json"
    pending = set(files) | {info}
    with tempfile.TemporaryDirectory(dir=assets.parent) as tmp:
        work = Path(tmp)
        tar = work / "rootfs.tar"
        packed = work / archive.name
        size = 0
        with tarfile.open(archive, "r|xz") as src, tarfile.open(tar, "w", format=tarfile.GNU_FORMAT) as dst:
            for entry in src:
                data = src.extractfile(entry) if entry.isfile() else None
                if entry.isfile() and entry.name.startswith(prefix + "lib/") and entry.name.endswith(".js") and entry.name not in pending:
                    raise ValueError(f"Untracked or duplicate plugin module: {entry.name}")
                if entry.name in pending:
                    if entry.name == info:
                        doc = json.load(data)
                        if doc["runtimeVersion"] != old:
                            raise ValueError("Mismatched rootfs runtimeVersion")
                        doc["runtimeVersion"] = version
                        files[info] = (json.dumps(doc, ensure_ascii=False, indent=2) + "\n").encode()
                    content = files[entry.name]
                    data = io.BytesIO(content)
                    entry.size = len(content)
                    pending.remove(entry.name)
                dst.addfile(entry, data)
                if entry.isfile():
                    size += entry.size
        if pending:
            raise ValueError(f"Missing from bundled runtime: {sorted(pending)}")
        print(f"Compressing {version} ({len(files)} files refreshed)", flush=True)
        with tar.open("rb") as src, lzma.open(packed, "wb", preset=3) as dst:
            shutil.copyfileobj(src, dst, 1024 * 1024)
        meta.update(runtimeVersion=version, rootfsSha256=sha256(packed),
                    rootfsBytes=packed.stat().st_size, tarSha256=sha256(tar),
                    tarBytes=tar.stat().st_size, uncompressedBytes=size)
        new_manifest = work / "manifest.json"
        new_manifest.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        old_copy = work / "previous"
        try:
            old_copy.hardlink_to(archive)
        except OSError:
            shutil.copyfile(archive, old_copy)
        old_copy.replace(backup)
        try:
            packed.replace(archive)
            new_manifest.replace(manifest)
        except BaseException:
            recover(archive, manifest)
            raise
        backup.unlink()
        print(version, meta["rootfsSha256"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dsh_go", type=Path)
    parser.add_argument("suffix", help="new runtime suffix, e.g. tw6")
    args = parser.parse_args()
    update(args.dsh_go, args.suffix)
