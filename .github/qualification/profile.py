# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
"""Sample this Compose project's cgroup v2 usage on an isolated Linux CI runner."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

proof = Path(sys.argv[1])
project = os.environ["QA_ARMY_PROJECT"]
phase_file = proof / ".phase"
source = Path("/sys/fs/cgroup")
samples = []
previous = {}
starting_free = shutil.disk_usage("/").free
start = time.monotonic()
while not (proof / ".profile-done").exists():
    before = time.monotonic()
    rows = subprocess.run(
        ["docker", "ps", "--no-trunc", "--format", "{{.ID}} {{.Label \"com.docker.compose.service\"}}",
         "--filter", f"label=com.docker.compose.project={project}"],
        capture_output=True, text=True, check=True,
    ).stdout.splitlines()
    table = []
    for row in rows:
        identity, name = row.split(" ", 1)
        for group in (source / "system.slice" / f"docker-{identity}.scope", source / "docker" / identity):
            try:
                memory = int((group / "memory.current").read_text())
                cpu = int(dict(line.split() for line in (group / "cpu.stat").read_text().splitlines())["usage_usec"])
                break
            except OSError:  # The container can disappear between listing and reading (ENOENT, ENODEV).
                continue
        else:
            continue
        last = previous.get(identity)
        cores = (cpu-last[1]) / ((before-last[0])*1_000_000) if last and cpu >= last[1] else 0
        previous[identity] = (before, cpu)
        table.append({"service": name, "memory_bytes": memory, "cpu_cores": round(cores, 3)})
    samples.append({"elapsed_s": round(before-start, 3), "phase": phase_file.read_text().strip() if phase_file.exists() else "start",
                    "disk_delta_bytes": starting_free-shutil.disk_usage("/").free, "services": table})
    time.sleep(0.35)
(proof / "resource-samples.json").write_text(json.dumps(samples, separators=(",", ":")))
def summary(rows):
    return {"observations": len(rows), "peak_aggregate_cgroup_memory_bytes": max(sum(s["memory_bytes"] for s in r["services"]) for r in rows),
            "peak_aggregate_cpu_cores": round(max(sum(s["cpu_cores"] for s in r["services"]) for r in rows), 3),
            "peak_host_disk_growth_bytes": max(max(0,r["disk_delta_bytes"]) for r in rows)}
covered = [r for r in samples if r["services"]]
if not covered:
    raise SystemExit("No compose cgroup samples were found")
report = {"cpu_count": os.cpu_count(), "ram_total_bytes": os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE"),
          "root_disk_free_before_bytes": starting_free, "all": summary(samples),
          "phases": {phase:summary([r for r in samples if r["phase"]==phase]) for phase in sorted({r["phase"] for r in samples})},
          "services_seen": sorted({s["service"] for row in covered for s in row["services"]}),
          "method": "Sampled Linux cgroup v2 memory.current (includes cache) and cpu.stat change at ~0.35s plus docker ps. Peak concurrent application sum excludes buildkit and short-lived CLI/browser verification containers. Disk delta covers the entire dedicated CI runner including builds and pulls."}
(proof / "resource-profile.json").write_text(json.dumps(report,indent=2)+"\n")
print(json.dumps(report))
