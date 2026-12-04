# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
"""Read only the three public transport entries from the verified GitHub archive."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
from zipfile import ZipFile

archive, revision, destination = sys.argv[1:]
bundle = "qa-army-compose-linux-arm64.tar.zst"
out = Path(destination)
out.mkdir()
with ZipFile(archive) as transport:
    if sorted(transport.namelist()) != sorted(["runtime-manifest.json", "SHA256SUMS", bundle]):
        sys.exit("Unexpected contents in the qualification artifact")
    if transport.getinfo("runtime-manifest.json").file_size > 1024 * 1024 or transport.getinfo("SHA256SUMS").file_size > 1024:
        sys.exit("Unexpected qualification metadata size")
    if json.loads(transport.read("runtime-manifest.json")).get("source_revision") != revision:
        sys.exit("Qualification manifest revision mismatch")
    if transport.getinfo(bundle).file_size > shutil.disk_usage(out).free:
        sys.exit("Insufficient space for the qualification bundle")
    digest = hashlib.sha256()
    with transport.open(bundle) as source, (out / bundle).open("xb") as target:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
            target.write(chunk)
    if transport.read("SHA256SUMS").decode().strip() != f"{digest.hexdigest()}  {bundle}":
        sys.exit("Qualification bundle digest mismatch")
    print(digest.hexdigest())
