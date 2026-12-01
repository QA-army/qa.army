// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { openStore } from "./store.mjs";
import { createApiServer } from "./http.mjs";

const store = await openStore({ connectionString: process.env.DATABASE_URL });
const server = createApiServer({
  store, workspaceId: process.env.QA_ARMY_WORKSPACE_ID,
  publicOrigin: process.env.QA_ARMY_PUBLIC_ORIGIN,
});
server.listen(Number(process.env.PORT ?? 4400), process.env.HOST ?? "127.0.0.1");
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  server.closeIdleConnections();
  server.close(async () => { await store.close(); });
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
