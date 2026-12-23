import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil
from urllib.parse import urlparse
from urllib.request import urlopen
from zipfile import ZipFile


def install_dependencies(manifest, target, cache):
    target.mkdir(parents=True, exist_ok=True)
    for dependency in json.loads(manifest.read_text(encoding="utf-8")):
        name = dependency["file"]
        url = urlparse(dependency["url"])
        if Path(name).name != name or url.scheme != "https" or url.netloc != "files.pythonhosted.org":
            raise ValueError("Invalid runtime dependency")
        wheel = cache / name
        if not wheel.exists():
            print(f"Downloading {name}", flush=True)
            with urlopen(url.geturl(), timeout=45) as response, wheel.open("xb") as output:
                if urlparse(response.geturl()).netloc != "files.pythonhosted.org":
                    raise ValueError("Unexpected download host")
                shutil.copyfileobj(response, output)
        with wheel.open("rb") as stream:
            verified = hashlib.file_digest(stream, "sha256").hexdigest() == dependency["sha256"]
        if not verified:
            # A wheel that stays in the cache is never downloaded again, so a bad one must not stay.
            try:
                wheel.unlink()
            except OSError:
                pass
            raise ValueError(f"Runtime checksum mismatch: {name}")
        with ZipFile(wheel) as bundle:
            for member in bundle.infolist():
                path = PurePosixPath(member.filename)
                if path.is_absolute() or ".." in path.parts or any(":" in p or "\\" in p for p in path.parts):
                    raise ValueError(f"Unsafe wheel member: {name}")
                if not member.is_dir():
                    bundle.extract(member, target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("cache", type=Path)
    args = parser.parse_args()
    install_dependencies(args.manifest, args.target, args.cache)
