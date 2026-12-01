# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
"""Export only the public source and the six images qualified by this CI job."""
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import sys

work = Path(os.environ["RUNNER_TEMP"]) / "qa-public-bundle"
work.mkdir()
destination = Path(sys.argv[1])
destination.mkdir()
evidence = Path(sys.argv[2])
helper = Path(sys.argv[3])
revision = os.environ["CANDIDATE_SHA"]
arch = os.environ.get("QA_ARMY_ARCH", "amd64")
assert arch in ("amd64", "arm64")
manifest = json.loads((evidence / "offline-image-manifest.json").read_bytes())
assert manifest["source_revision"] == revision and len(manifest["images"]) == 6
tags = []
for image_id, image in manifest["images"].items():
    assert image["architecture"] == arch and image["os"] == "linux"
    tag = "qa-qualification/image:" + image_id.split(":")[1]
    subprocess.run(["docker", "tag", image_id, tag], check=True)
    image["transport_tag"] = tag
    tags.append(tag)
(work / "runtime-manifest.json").write_text(json.dumps(manifest,indent=2)+"\n")
override = {name:{"image":manifest["images"][ident]["transport_tag"],"pull_policy":"never"} for name,ident in manifest["services"].items()}
(work / "compose.offline.json").write_text(json.dumps({"services":override},indent=2)+"\n")
subprocess.run(["docker","save","--output",str(work/"images.tar"),*tags],check=True)
subprocess.run(["git","archive","--format=tar.gz","--prefix=candidate/","-o",str(work/"source.tar.gz"),revision],check=True)
for name in ("load-offline.py","verify-offline.sh","browser.mjs"):
    shutil.copyfile(helper/name,work/name)
def digest(p):
    with p.open("rb") as f: return hashlib.file_digest(f,"sha256").hexdigest()
contents={p.name:digest(p) for p in sorted(work.iterdir())}
(work/"SHA256SUMS").write_text("".join(f"{checksum}  {name}\n" for name,checksum in contents.items()))
bundle=destination/f"qa-army-compose-linux-{arch}.tar.zst"
subprocess.run(["tar","--use-compress-program=zstd -T2 -3","-cf",str(bundle),"-C",str(work),"."],check=True)
checksum=digest(bundle)
(destination/"SHA256SUMS").write_text(f"{checksum}  {bundle.name}\n")
(destination/"runtime-manifest.json").write_bytes((work/"runtime-manifest.json").read_bytes())
with open(os.environ["GITHUB_OUTPUT"],"a") as out: out.write(f"bundle_sha256={checksum}\n")
print(json.dumps({"revision":revision,"archive_sha256":checksum,"archive_bytes":bundle.stat().st_size,"manifest_sha256":contents["runtime-manifest.json"]}))
