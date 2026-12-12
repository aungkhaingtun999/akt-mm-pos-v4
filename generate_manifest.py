import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
EXCLUDED_DIRS = {
    ".git", ".data", "node_modules", "dist",
    "build", "coverage", "__pycache__"
}
MANIFEST_NAME = "MANIFEST_SHA256.json"

files = {}

for path in sorted(ROOT.rglob("*")):
    if not path.is_file():
        continue

    rel = path.relative_to(ROOT)
    parts = set(rel.parts)

    if parts & EXCLUDED_DIRS:
        continue
    if path.name == MANIFEST_NAME:
        continue
    if path.name.startswith(".env") and path.name != ".env.example":
        continue

    files[rel.as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()

manifest = {
    "algorithm": "SHA256",
    "files": files
}

target = ROOT / MANIFEST_NAME
target.write_text(
    json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
    encoding="utf-8"
)

print(f"MANIFEST CREATED: {len(files)} files")
print(f"OUTPUT: {target}")
