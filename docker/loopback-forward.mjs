#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
//
// Loopback forwarder for the worker container.
//
// The e2e Web adapter accepts plain HTTP only on loopback hosts, and Midscene expects its
// local model on an HTTP loopback address. Inside Compose, the sample app, a developer's
// own dev server and a local model live elsewhere. This forwarder listens on 127.0.0.1
// inside the worker container and relays TCP to the operator-configured targets.
//
//   QA_ARMY_LOOPBACK_FORWARDS="8081=sample-app:8081,3000=host.docker.internal:3000"
//
// Each entry is LOCAL_PORT=HOST:PORT. Listeners bind 127.0.0.1 only.

import { createServer, connect } from "node:net";

const spec = (process.env.QA_ARMY_LOOPBACK_FORWARDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const forwards = spec.map((entry) => {
  const match = /^(\d{1,5})=([A-Za-z0-9.-]+):(\d{1,5})$/.exec(entry);
  if (!match) throw new Error(`Invalid QA_ARMY_LOOPBACK_FORWARDS entry "${entry}". Use LOCAL_PORT=HOST:PORT.`);
  return { local: Number(match[1]), host: match[2], port: Number(match[3]) };
});

for (const { local, host, port } of forwards) {
  const server = createServer((client) => {
    const upstream = connect({ host, port });
    client.pipe(upstream).pipe(client);
    const close = () => { client.destroy(); upstream.destroy(); };
    client.on("error", close);
    upstream.on("error", close);
  });
  server.on("error", (error) => { console.error(`loopback-forward 127.0.0.1:${local}: ${error.message}`); process.exit(1); });
  server.listen(local, "127.0.0.1", () => console.log(`loopback-forward 127.0.0.1:${local} -> ${host}:${port}`));
}
if (forwards.length === 0) console.log("loopback-forward: no forwards configured");
