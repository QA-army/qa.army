# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
"""Run in the verified extracted bundle with local Docker Engine and Compose."""
import json
from pathlib import Path
import os
import subprocess

subprocess.run(["sha256sum","--check","SHA256SUMS"],check=True)
m=json.loads(Path("runtime-manifest.json").read_text())
assert len(m["images"])==6 and len(m["services"])==8
subprocess.run(["tar","-xzf","source.tar.gz"],check=True)
subprocess.run(["docker","load","--input","images.tar"],check=True)
for expected,img in m["images"].items():
    current=json.loads(subprocess.check_output(["docker","image","inspect",img["transport_tag"]]))[0]
    assert current["Id"] == expected and (current["Os"],current["Architecture"]) == ("linux",os.environ.get("QA_ARMY_ARCH","amd64"))
    if img["source"].startswith(("qa-army-runtime:","qa-army-ui:")):
        assert current["Config"]["Labels"]["org.opencontainers.image.revision"] == m["source_revision"]
print(f"Verified all six local images for {m['source_revision']}")
