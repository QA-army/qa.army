# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
"""Capture the exact image content the isolated runtime needs after preloading."""
import json
from pathlib import Path
import subprocess
import sys
from datetime import datetime, timezone

proof=Path(sys.argv[1])
spec=json.loads(subprocess.check_output(["docker","compose","config","--format","json"]))
services={}
images={}
for name, config in spec["services"].items():
    ref=config["image"]
    image=json.loads(subprocess.check_output(["docker","image","inspect",ref]))[0]
    identity=image["Id"]
    services[name]=identity
    images[identity]={"source":ref,"architecture":image["Architecture"],"os":image["Os"],
                      "size_bytes":image["Size"],"repository_digests":image.get("RepoDigests",[]),
                      "repository_tags":image.get("RepoTags",[])}
resources=subprocess.check_output(["docker","system","df","--format","json"],text=True)
(proof/"docker-disk-usage.jsonl").write_text(resources)
out={"source_revision":sys.argv[2],"captured_at":datetime.now(timezone.utc).isoformat(),"services":services,"images":images,
     "sum_image_sizes_including_shared_layers_bytes":sum(i["size_bytes"] for i in images.values())}
(proof/"offline-image-manifest.json").write_text(json.dumps(out,indent=2)+"\n")
