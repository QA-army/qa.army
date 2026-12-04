// Start the Soldier entrypoint with a real, in-memory PostgreSQL wire server. A recording
// TCP listener inspects only the first record header, then closes the connection. No
// TLS private key, Cloud credential or task-queue subscription is required.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const db = await PGlite.create();
const databaseServer = new PGLiteSocketServer({db, host: "127.0.0.1", port: 0});
await databaseServer.start();

const listener = createServer();
await new Promise((resolve, reject) => {
  listener.once("error", reject);
  listener.listen(0, "127.0.0.1", resolve);
});
const connections = new Set();
const firstRecord = new Promise((resolve, reject) => {
  listener.on("connection", socket => {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
    let header = Buffer.alloc(0);
    socket.on("data", bytes => {
      header = Buffer.concat([header, bytes.subarray(0, 3 - header.length)]);
      if (header.length < 3) return;
      // TLS handshake record, legacy major version 3.
      if (header[0] === 0x16 && header[1] === 3) resolve();
      else reject(new Error("Soldier worker sent plaintext to TEMPORAL_ADDRESS with TLS required"));
      socket.destroy();
    });
    socket.on("error", reject);
  });
});
const address = `127.0.0.1:${listener.address().port}`;
const root = new URL("../../../", import.meta.url);
const main = fileURLToPath(new URL("apps/worker/main.js", root));
const child = spawn(process.execPath, [main], {
  cwd: root,
  env: { PATH: process.env.PATH, TEMPORAL_ADDRESS: address, TEMPORAL_TLS: "true",
    TEMPORAL_API_KEY: randomBytes(32).toString("hex"), TEMPORAL_NAMESPACE: "image-test",
    TEMPORAL_TASK_QUEUE: "qa-army-soldier", DATABASE_URL: `postgresql://postgres@${databaseServer.getServerConn()}/postgres` },
  stdio: "ignore",
});
const exited = once(child, "exit");
let deadline;
try {
  await Promise.race([
    firstRecord,
    exited.then(() => { throw new Error("Worker exited before a TLS handshake"); }),
    new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("Worker connection timed out")), 20000); }),
  ]);
  console.log("Soldier worker initiated TLS on loopback");
} finally {
  clearTimeout(deadline);
  for (const socket of connections) socket.destroy();
  listener.close();
  child.kill("SIGKILL");
  await exited;
  await databaseServer.stop();
  await db.close();
}
