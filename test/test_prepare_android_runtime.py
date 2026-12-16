"""Exercise the 2.0 bootstrap path without downloading or running an Android APK."""
from pathlib import Path
import io
import json
import runpy
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
MODULE = runpy.run_path(str(ROOT / "scripts/prepare-android-runtime.py"))


def archive(filename, files):
    with tarfile.open(filename, "w:gz" if filename.suffix == ".tgz" else "w") as out:
        for name, data in files.items():
            item = tarfile.TarInfo(name)
            item.size = len(data)
            out.addfile(item, io.BytesIO(data))


class FreshRuntime(unittest.TestCase):
    def test_build_from_stock_preserves_upgrade_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            native = root / "runtime/bridge/dsh-go-bridge/lib/native"
            native.mkdir(parents=True)
            boot = root / "runtime/boot/local-web.mjs"
            boot.parent.mkdir()
            boot.write_bytes(b"// dsh-go-tokenworks")
            stock = {
                MODULE["BOOT"]: b"old profile",
                MODULE["CLI"]: b'{"version":"0.3.0-rc.2","dependencies":{"other":"1"}}',
                MODULE["INFO"]: b'{"runtimeVersion":"r17","upgrade":{"baseId":"same"}}',
                "opt/other": b"preserve",
            }
            for name in ("core.js", "routes.js"):
                (native / name).write_bytes(b"// sessionSource")
                stock["opt/dsh-go/dsh-go-bridge/lib/native/" + name] = b"old bridge"
            archive(root / "base.tar", stock)
            files = [ROOT / "LICENSE", ROOT / "package.json", *ROOT.glob("lib/*.js"), *ROOT.glob("vendor/*/LICENSE")]
            archive(root / "plugin.tgz", {"package/" + f.relative_to(ROOT).as_posix(): f.read_bytes() for f in files})
            meta = {"entries": {"file": len(stock)}, "runtimeVersion": "r17", "dshVersion": "0.3.0-rc.2"}
            MODULE["build_tar"](root / "base.tar", root / "new.tar", root, root / "plugin.tgz", meta, "tw13")
            with tarfile.open(root / "new.tar") as bundle:
                names = bundle.getnames()
                self.assertEqual(names, sorted(set(names), key=lambda name: name.split("/")))
                self.assertEqual(sum(meta["entries"].values()), len(names))
                self.assertEqual(meta["uncompressedBytes"], sum(e.size for e in bundle if e.isfile()))
                self.assertEqual(bundle.extractfile("opt/other").read(), b"preserve")
                self.assertEqual(bundle.extractfile(MODULE["BOOT"]).read(), boot.read_bytes())
                info = json.load(bundle.extractfile(MODULE["INFO"]))
                self.assertEqual(info["upgrade"], {"baseId": "same"})
                self.assertEqual(info["runtimeVersion"], "r17-tw13")
                self.assertEqual(meta["runtimeVersion"], info["runtimeVersion"])
                cli = json.load(bundle.extractfile(MODULE["CLI"]))
                self.assertEqual(cli["dependencies"]["other"], "1")
                self.assertEqual(cli["dependencies"]["dsh-go-tokenworks"], json.loads((ROOT / "package.json").read_bytes())["version"])
                for f in files:
                    self.assertEqual(bundle.extractfile(MODULE["PREFIX"] + "/" + f.relative_to(ROOT).as_posix()).read(),
                                     f.read_bytes())

    def test_wrong_base_rejected_before_install(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bad = root / "wrong.apk"
            bad.write_bytes(b"fixture")
            with self.assertRaisesRegex(ValueError, "official"):
                MODULE["prepare"](root, bad, root / "unused.tgz", "tw13")
            self.assertFalse((root / "runtime").exists())
