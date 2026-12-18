"""Assemble the desktop plugin without shipping the build tree or a second Tabby."""
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
manifest = json.loads((root / "package.json").read_text(encoding="utf-8"))
name = manifest["name"]
version = manifest["version"]
output = root / "release"
output.mkdir(exist_ok=True)
bundle = output / f"{name}-{version}-offline.zip"
runtime = {key: manifest[key] for key in (
    "name", "version", "description", "homepage", "repository", "keywords", "main", "author", "license", "private"
)}
assets = {
    f"{name}/package.json": (json.dumps(runtime, indent=2, ensure_ascii=False) + "\n").encode(),
    f"{name}/licenses/Apache-2.0.txt": (root / "node_modules/dompurify/LICENSE").read_bytes(),
    f"{name}/licenses/filesize.txt": (root / "node_modules/filesize/LICENSE").read_bytes(),
    f"{name}/licenses/fuzzy-search.txt": (root / "node_modules/fuzzy-search/LICENSE.md").read_bytes(),
}
for file in ("LICENSE", "THIRD-PARTY-NOTICES.md", "dist/index.js", "dist/index.js.LICENSE.txt",
             "dist/dashboard-icons.js", "dist/icon-sets.js"):
    assets[f"{name}/{file}"] = (root / file).read_bytes()
for file in ("INSTALL.zh-CN.md", "shell-integration/weave.sh", "shell-integration/weave.fish"):
    assets[file] = (root / file).read_bytes().replace(b"\r\n", b"\n")

if b"//# sourceMappingURL=index.js.map" in assets[f"{name}/dist/index.js"]:
    raise SystemExit("A development bundle was found. Build in production mode first.")
with ZipFile(bundle, "w") as archive:
    for file, contents in sorted(assets.items()):
        info = ZipInfo(file)
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        archive.writestr(info, contents, compress_type=ZIP_DEFLATED, compresslevel=9)
with ZipFile(bundle) as archive:
    if archive.testzip() is not None or set(archive.namelist()) != set(assets):
        raise SystemExit("ZIP failed verification")
digest = hashlib.sha256(bundle.read_bytes()).hexdigest()
bundle.with_suffix(".zip.sha256").write_bytes(f"{digest}  {bundle.name}\n".encode())
print(bundle, digest)
