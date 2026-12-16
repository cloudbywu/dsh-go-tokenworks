"""Build a fresh ARM64 TokenWorks runtime from the pinned DSH Go 2.0 APK."""
from pathlib import Path, PurePosixPath
import argparse
import hashlib
import io
import json
import lzma
import re
import shutil
import tarfile
import tempfile
import zipfile


APK_SHA256 = "38833f7310f538d1f66153f068a3588721a00c4072f8b698a1729b462913ca2a"
PLUGIN = "dsh-go-tokenworks"
PREFIX = f"opt/dsh/node_modules/{PLUGIN}"
CLI = "opt/dsh/node_modules/@deepseek-ai/dsh/package.json"
INFO = "etc/dsh-app/runtime.json"
BOOT = "opt/dsh-go/local-web.mjs"


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def encode(doc):
    return (json.dumps(doc, ensure_ascii=False, indent=2) + "\n").encode()


def plugin_entries(tgz):
    files = {}
    with tarfile.open(tgz, "r:gz") as src:
        for item in src:
            name = PurePosixPath(item.name)
            if not item.isfile() or not name.is_relative_to("package") or ".." in name.parts or "\\" in item.name:
                raise ValueError(f"Unexpected npm entry {item.name}")
            key = f"{PREFIX}/{name.relative_to('package')}"
            if key in files:
                raise ValueError("Duplicate npm entry")
            files[key] = src.extractfile(item).read()
    repo = Path(__file__).resolve().parents[1]
    package = json.loads(files[f"{PREFIX}/package.json"])
    if package["name"] != PLUGIN or package["license"] != "AGPL-3.0-only":
        raise ValueError("Wrong plugin package")
    for file in [repo / "LICENSE", repo / "package.json", *repo.glob("lib/*.js"), *repo.glob("vendor/*/LICENSE")]:
        key = PREFIX + "/" + file.relative_to(repo).as_posix()
        if files[key].replace(b"\r\n", b"\n") != file.read_bytes().replace(b"\r\n", b"\n"):
            raise ValueError(f"Stale package file: {file.name}")
    return files, package["version"]


def build_tar(base, output, root, tgz, meta, suffix):
    updates, version = plugin_entries(tgz)
    local = root / "runtime"
    updates[BOOT] = (local / "boot/local-web.mjs").read_bytes()
    if b"dsh-go-tokenworks" not in updates[BOOT]:
        raise ValueError("Apply the TokenWorks runtime patch before building")
    for name in ("core.js", "routes.js"):
        path = "dsh-go-bridge/lib/native/" + name
        content = (local / "bridge" / path).read_bytes()
        if b"sessionSource" not in content:
            raise ValueError(f"Unpatched bridge: {path}")
        updates["opt/dsh-go/" + path] = content
    counts = {"dir": 0, "file": 0, "symlink": 0}
    size = 0
    with tarfile.open(base, "r:") as src:
        entries = {m.name: m for m in src.getmembers()}
        if PREFIX in entries or len(entries) != sum(meta["entries"].values()):
            raise ValueError("Expected a clean runtime with unique entries")
        info = json.load(src.extractfile(INFO))
        cli = json.load(src.extractfile(CLI))
        if info["runtimeVersion"] != meta["runtimeVersion"] or cli["version"] != meta["dshVersion"]:
            raise ValueError("Mismatched runtime metadata")
        cli["dependencies"][PLUGIN] = version
        info["runtimeVersion"] = meta["runtimeVersion"] = meta["runtimeVersion"] + "-" + suffix
        updates[INFO], updates[CLI] = encode(info), encode(cli)
        for key in updates:
            if not key.startswith(PREFIX + "/"):
                if not entries[key].isfile():
                    raise ValueError(f"Missing runtime file {key}")
                continue
            path = PurePosixPath(key)
            for parent in (path, *path.parents):
                if str(parent) == "opt/dsh/node_modules":
                    break
                name = str(parent)
                if name in entries:
                    if not entries[name].isdir() or parent == path:
                        raise ValueError(f"Overlapping npm entry {name}")
                    continue
                m = tarfile.TarInfo(name)
                m.mtime = entries[INFO].mtime
                m.uname = m.gname = "root"
                if parent != path:
                    m.type, m.mode = tarfile.DIRTYPE, 0o755
                entries[name] = m
        with tarfile.open(output, "w", format=tarfile.GNU_FORMAT) as dst:
            for name in sorted(entries, key=lambda s: s.split("/")):
                entry = entries[name]
                stream = None
                if entry.isfile():
                    if name in updates:
                        stream = io.BytesIO(updates[name])
                        entry.size = len(updates[name])
                    else:
                        stream = src.extractfile(entry)
                    size += entry.size
                    counts["file"] += 1
                elif entry.isdir():
                    counts["dir"] += 1
                elif entry.issym():
                    counts["symlink"] += 1
                else:
                    raise ValueError(f"Unexpected runtime entry {name}")
                dst.addfile(entry, stream)
    meta.update(entries=counts, uncompressedBytes=size, tarBytes=output.stat().st_size, tarSha256=digest(output))


def prepare(root, apk, tgz, suffix):
    if not re.fullmatch(r"tw[0-9]+", suffix) or digest(apk) != APK_SHA256:
        raise ValueError("Expected tw<number> and the official DSH Go 2.0.0 ARM64 APK")
    target = root / "runtime/out/arm64-v8a"
    if target.exists():
        raise FileExistsError(f"Refusing to overwrite existing runtime: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        work = Path(temp)
        stage = work / "arm64-v8a"
        assets = stage / "assets/runtime"
        libs = stage / "jniLibs/arm64-v8a"
        (assets / "licenses").mkdir(parents=True)
        libs.mkdir(parents=True)
        with zipfile.ZipFile(apk) as src:
            meta = json.loads(src.read("assets/runtime/manifest.json"))
            if meta["schema"] != 1 or meta["abi"] != "arm64-v8a" or meta["dshVersion"] != "0.3.0-rc.2":
                raise ValueError("Incompatible Android runtime")
            for name in src.namelist():
                if name.startswith("assets/runtime/licenses/") and not name.endswith("/"):
                    (assets / "licenses" / PurePosixPath(name).name).write_bytes(src.read(name))
            for name in [*meta["jniLibs"], "libtawcroot.so"]:
                dest = libs / name
                dest.write_bytes(src.read("lib/arm64-v8a/" + name))
                if name in meta["jniLibs"] and digest(dest) != meta["jniLibs"][name]["sha256"]:
                    raise ValueError(f"Invalid native library {name}")
            base = work / "base.tar"
            with src.open("assets/runtime/" + meta["rootfs"]) as packed, lzma.open(packed) as data, base.open("wb") as out:
                shutil.copyfileobj(data, out, 1024 * 1024)
            if digest(base) != meta["tarSha256"]:
                raise ValueError("Invalid base filesystem")
        updated = work / "bundle.tar"
        build_tar(base, updated, root, tgz, meta, suffix)
        archive = assets / meta["rootfs"]
        print("Compressing", meta["runtimeVersion"], meta["entries"], flush=True)
        with updated.open("rb") as data, lzma.open(archive, "wb", preset=3) as out:
            shutil.copyfileobj(data, out, 1024 * 1024)
        meta.update(rootfsBytes=archive.stat().st_size, rootfsSha256=digest(archive))
        (assets / "manifest.json").write_bytes(encode(meta))
        stage.rename(target)
        print(meta["runtimeVersion"], meta["rootfsSha256"])


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("root", type=Path, help="patched DSH Go 2.0.0 source root")
    args.add_argument("apk", type=Path)
    args.add_argument("tgz", type=Path)
    args.add_argument("suffix", help="unique runtime suffix, e.g. tw13")
    prepare(**vars(args.parse_args()))
