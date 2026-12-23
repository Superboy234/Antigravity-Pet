import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from zipfile import ZipFile

SETUP = Path(__file__).resolve().parents[1]
NAME = "sample-1.0-py3-none-any.whl"
URL = "https://files.pythonhosted.org/packages/sample/" + NAME


def load_runtime():
    # python-runtime.py only defines install_dependencies() when it is imported.
    spec = importlib.util.spec_from_file_location("windows_setup_python_runtime", SETUP / "python-runtime.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def wheel_bytes():
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as archive:
        archive.writestr("sample/__init__.py", "VALUE = 1\n")
    return buffer.getvalue()


class Download(io.BytesIO):
    """What urlopen() returns for the wheel; no request is made."""

    def geturl(self):
        return URL


class InstallDependenciesTest(unittest.TestCase):
    def setUp(self):
        self.runtime = load_runtime()
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.cache = root / "cache"
        self.cache.mkdir()
        self.target = root / "site-packages"
        self.wheel = wheel_bytes()
        self.manifest = root / "dependencies.json"
        self.manifest.write_text(json.dumps([
            {"file": NAME, "sha256": hashlib.sha256(self.wheel).hexdigest(), "url": URL},
        ]), encoding="utf-8")
        self.downloads = []

    def offline(self, url, timeout):
        raise AssertionError("unexpected download in a test: " + url)

    def serve(self, url, timeout):
        self.downloads.append(url)
        return Download(self.wheel)

    def install(self, urlopen):
        # The module's urlopen is its only way to the network; every call here replaces it.
        with mock.patch.object(self.runtime, "urlopen", urlopen):
            self.runtime.install_dependencies(self.manifest, self.target, self.cache)

    def test_cached_wheel_with_a_wrong_checksum_is_removed(self):
        (self.cache / NAME).write_bytes(self.wheel[:20])
        with self.assertRaisesRegex(ValueError, "^Runtime checksum mismatch: " + NAME + "$"):
            self.install(self.offline)
        self.assertFalse((self.cache / NAME).exists())
        self.assertFalse((self.target / "sample").exists())

    def test_retry_after_a_wrong_checksum_downloads_the_wheel_again(self):
        (self.cache / NAME).write_bytes(self.wheel[:20])
        with self.assertRaises(ValueError):
            self.install(self.offline)
        self.install(self.serve)
        self.assertEqual(self.downloads, [URL])
        self.assertEqual((self.target / "sample" / "__init__.py").read_text(encoding="utf-8"), "VALUE = 1\n")

    def test_cached_wheel_with_the_right_checksum_is_used_without_a_download(self):
        (self.cache / NAME).write_bytes(self.wheel)
        self.install(self.offline)
        self.assertTrue((self.cache / NAME).exists())
        self.assertEqual((self.target / "sample" / "__init__.py").read_text(encoding="utf-8"), "VALUE = 1\n")


if __name__ == "__main__":
    unittest.main()
