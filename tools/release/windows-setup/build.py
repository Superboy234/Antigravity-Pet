import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil
import subprocess
from zipfile import ZipFile, ZIP_DEFLATED


ROOT = Path(__file__).resolve().parents[3]
SOURCE = Path(__file__).resolve().parent
TOOLS = ROOT / "work/release-v3"
PYTHON_SHA256 = "df901e84a896ff1ee720ad03377e0c8d8c2244fda79808aeeaff6316df1cb75c"


def read(file):
    return json.loads(file.read_text(encoding="utf-8-sig"))


def sha256(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write(file, data):
    file.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def copy_plugin(bundle, root, name):
    prefix = name + "/"
    character_assets = None
    if name == "gemini-desktop-pet":
        character = json.loads(bundle.read(prefix + "assets/character.json"))
        character_assets = {"assets/character.json", "assets/preview.png", character["image"],
                            # The pet also loads its own avatar and icon from assets at run time.
                            "assets/app-avatar.png", "assets/app-avatar-64.png", "assets/app-icon.ico"}
        character_assets.update(atlas["image"] for atlas in character.get("atlases", []))
    for member in bundle.infolist():
        if member.is_dir() or not member.filename.startswith(prefix):
            continue
        relative = PurePosixPath(member.filename.removeprefix(prefix))
        if relative.is_absolute() or ".." in relative.parts or any(":" in p or "\\" in p for p in relative.parts):
            raise ValueError("Invalid plugin archive member")
        first = relative.parts[0]
        if first not in {"dist", "platform", "rules", "skills", "sidecars", "assets", "ui", "pet", "link",
                         "package.json", "plugin.json", "mcp_config.json", "hooks.json", "README.md"}:
            continue
        if first == "dist" and (len(relative.parts) < 2 or relative.parts[1] == "tests" or relative.suffix == ".ts"):
            continue
        if first == "assets" and character_assets is not None and relative.as_posix() not in character_assets:
            continue
        target = root.joinpath(*relative.parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        with bundle.open(member) as source, target.open("xb") as output:
            shutil.copyfileobj(source, output)
    for spec_file in (root / "sidecars").glob("*/sidecar.json"):
        spec = read(spec_file)
        spec["command"] = "python" if name == "local-conversation-links" else "node"
        spec["args"] = []
        spec.pop("env", None)
        write(spec_file, spec)
    if name == "antigravity-bridge":
        hooks = read(root / "hooks.json")
        for event, entries in hooks[name].items():
            if not isinstance(entries, list):
                continue
            for spec in entries:
                for hook in spec.get("hooks", [spec]):
                    hook["command"] = "node dist/hook.js " + event
        write(root / "hooks.json", hooks)
    if name == "gemini-desktop-pet":
        write(root / "mcp_config.json", {"mcpServers": {"pet-actions": {
            "command": "node", "args": ["${PLUGIN_ROOT}/dist/mcp.js"]
        }}})


def build(release_file, embed, destination):
    release = read(release_file)
    if release["version"] != "0.3.35" or not release["installed"]:
        raise ValueError("Expected verified 0.3.35 release")
    stage = ROOT / release["source"]["plan"]["path"]
    serve = read(stage)
    if sha256(stage) != release["source"]["plan"]["sha256"] or serve["packageHash"] != release["packageHash"]:
        raise ValueError("Release plan mismatch")
    if sha256(embed) != PYTHON_SHA256:
        raise ValueError("Embedded Python archive mismatch")
    destination.mkdir()
    setup = destination / "setup"
    setup.mkdir()
    for name in ("Install.cmd", "README.txt"):
        shutil.copyfile(SOURCE / name, destination / name)
    for name in ("install.cjs", "python-runtime.py", "python-dependencies.json"):
        shutil.copyfile(SOURCE / name, setup / name)
    helpers = setup / "release"
    helpers.mkdir()
    for name in ("coordinator.cjs", "native-host.cjs", "stage-location.cjs", "desktop231-recovery-proof.cjs",
                 "desktop2312-compat-proof.cjs", "lock.cjs", "lock.py", "processes.ps1", "registry.py"):
        shutil.copyfile(TOOLS / name, helpers / name)
    runtime = destination / "runtime"
    runtime.mkdir()
    node = Path(serve["installedRuntimes"]["node"])
    electron = Path(serve["installedRuntimes"]["electron"]).parent
    if sha256(node) != serve["runtimeFiles"]["node"]:
        raise ValueError("Node runtime mismatch")
    shutil.copyfile(node, runtime / "node.exe")
    shutil.copyfile(node.with_name("NODE-LICENSE"), runtime / "NODE-LICENSE.txt")
    for row in serve["runtimeFiles"]["electron"]:
        sample = electron / row["path"]
        if sha256(sample) != row["sha256"]:
            raise ValueError("Electron runtime mismatch: " + row["path"])
        target = runtime / "electron" / row["path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(sample, target)
    with ZipFile(embed) as archived:
        for member in archived.namelist():
            if not member.endswith("._pth"):
                archived.extract(member, runtime / "python")
    for name, record in release["packages"].items():
        file = release_file.parent / record["path"]
        if sha256(file) != record["sha256"]:
            raise ValueError("Plugin archive mismatch: " + name)
        with ZipFile(file) as bundle:
            copy_plugin(bundle, destination / "plugins" / name, name)
    proof = subprocess.check_output([node, "-e", """
const path=require('node:path');
const {Coordinator,defaultLayout}=require('./work/release-v3/coordinator.cjs');
const c=new Coordinator(defaultLayout(),{});
const [plan,acceptance]=process.argv.slice(1);
const pkg=require(path.resolve(plan));
process.stdout.write(JSON.stringify(c.gates(pkg,acceptance)));
""", stage, ROOT / release["acceptance"]["path"]], cwd=ROOT)
    capabilities = json.loads(proof)
    write(setup / "capabilities.json", capabilities)
    files = [{"path": file.relative_to(destination).as_posix(), "bytes": file.stat().st_size, "sha256": sha256(file)}
             for file in sorted(destination.rglob("*")) if file.is_file()]
    write(destination / "manifest.json", {
        "version": release["version"],
        "plugins": {name: record["version"] for name, record in release["packages"].items()},
        "files": files,
    })


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--release", type=Path, required=True)
    parser.add_argument("--python-embed", type=Path, required=True)
    parser.add_argument("--staging", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    build(args.release.resolve(), args.python_embed.resolve(), args.staging.resolve())
    with ZipFile(args.output, "x", ZIP_DEFLATED, compresslevel=6) as bundle:
        for file in sorted(args.staging.rglob("*")):
            if file.is_file():
                bundle.write(file, file.relative_to(args.staging).as_posix())
