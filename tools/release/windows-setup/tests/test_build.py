import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from zipfile import ZipFile

SETUP = Path(__file__).resolve().parents[1]
PET = "gemini-desktop-pet"


def load_build():
    # build.py only defines functions when it is imported; build() itself is never called here.
    spec = importlib.util.spec_from_file_location("windows_setup_build", SETUP / "build.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def pet_archive():
    character = {"image": "assets/pack/idle.png",
                 "atlases": [{"image": "assets/pack/idle.png"}, {"image": "assets/pack/wave.png"}]}
    files = {
        "plugin.json": json.dumps({"name": PET}),
        "assets/character.json": json.dumps(character),
        "assets/preview.png": "preview",
        "assets/pack/idle.png": "idle",
        "assets/pack/wave.png": "wave",
        "assets/app-avatar.png": "avatar",
        "assets/app-avatar-64.png": "small avatar",
        "assets/app-icon.ico": "icon",
        "assets/character-v1.json": "{}",
        "assets/atlas.png": "legacy atlas",
        "assets/pack/source/draft.png": "draft",
        "dist/main.js": "main",
        "dist/tests/main.test.js": "test",
        "src/main.ts": "source",
        "sidecars/companion/sidecar.json": json.dumps({"command": "node.exe", "args": ["host.js"], "env": {"A": "b"}}),
    }
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as archive:
        for name, text in files.items():
            archive.writestr(PET + "/" + name, text)
    buffer.seek(0)
    return ZipFile(buffer)


class CopyPluginTest(unittest.TestCase):
    def setUp(self):
        # Nothing in these tests may start a process.
        patcher = mock.patch("subprocess.Popen", side_effect=AssertionError("unexpected child process in a test"))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.build = load_build()

    def packaged(self):
        with tempfile.TemporaryDirectory() as temporary, pet_archive() as bundle:
            root = Path(temporary) / PET
            self.build.copy_plugin(bundle, root, PET)
            return {file.relative_to(root).as_posix() for file in root.rglob("*") if file.is_file()}

    def test_pet_package_keeps_the_application_images_the_pet_loads(self):
        files = self.packaged()
        for name in ("assets/app-avatar.png", "assets/app-avatar-64.png", "assets/app-icon.ico"):
            self.assertIn(name, files)

    def test_pet_package_keeps_the_character_and_leaves_out_unreferenced_files(self):
        files = self.packaged()
        for name in ("assets/character.json", "assets/preview.png", "assets/pack/idle.png", "assets/pack/wave.png",
                     "dist/main.js", "plugin.json", "sidecars/companion/sidecar.json", "mcp_config.json"):
            self.assertIn(name, files)
        for name in ("assets/character-v1.json", "assets/atlas.png", "assets/pack/source/draft.png",
                     "dist/tests/main.test.js", "src/main.ts"):
            self.assertNotIn(name, files)


if __name__ == "__main__":
    unittest.main()
