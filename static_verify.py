#!/usr/bin/env python3
"""Verify source files against MANIFEST_SHA256.json (stdlib only)."""
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT / 'MANIFEST_SHA256.json'
try:
    data = json.loads(MANIFEST.read_text(encoding='utf-8'))
    failures = []
    for rel, expected in data['files'].items():
        path = ROOT / rel
        if not path.is_file():
            failures.append(f'MISSING: {rel}')
            continue
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        if actual != expected:
            failures.append(f'HASH MISMATCH: {rel}')
    if failures:
        print('\n'.join(failures))
        print(f'VERIFICATION FAILED ({len(failures)} issue(s))')
        sys.exit(1)
    print(f"MANIFEST VERIFIED: {len(data['files'])} files")
    print('STATIC VERIFY: PASS')
except Exception as exc:
    print(f'STATIC VERIFY: ERROR: {exc}')
    sys.exit(2)
