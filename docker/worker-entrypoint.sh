#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
#
# Worker container entrypoint: start the loopback forwarder, wait for the Temporal
# frontend (docker compose restart does not honour depends_on conditions), then
# run the worker.
set -eu

node docker/loopback-forward.mjs &

address=${TEMPORAL_ADDRESS:-temporal:7233}
i=0
until node -e 'require("node:net").connect(Number(process.argv[2]), process.argv[1]).on("connect", () => process.exit(0)).on("error", () => process.exit(1))' "${address%:*}" "${address##*:}"; do
  i=$((i + 1))
  if [ "$i" -ge 120 ]; then echo "Temporal at $address is unreachable" >&2; exit 1; fi
  sleep 1
done

exec npm start --workspace @qa-army/worker
