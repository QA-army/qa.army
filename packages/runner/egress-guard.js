// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// A loopback proxy that decides, per connection, which network addresses a browser may reach. The browser never
// resolves names itself: the proxy resolves once, checks every address and connects to the one it checked. So a
// redirect, a frame, a script or a name that resolves differently the second time all meet the same check.
import { lookup } from "node:dns/promises";
import { createServer, request as httpRequest } from "node:http";
import { connect, isIP } from "node:net";

const CONNECT_TIMEOUT_MS = 15000;
const HOP_HEADERS = ["proxy-connection", "proxy-authorization", "connection", "keep-alive", "te", "trailer", "upgrade"];

const unbracket = host => host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

async function resolveHost(host) {
  if (isIP(host)) return [host];
  // Browsers send every localhost name to loopback without asking DNS.
  if (/(?:^|\.)localhost\.?$/i.test(host)) return ["127.0.0.1"];
  return (await lookup(host, { all: true })).map(entry => entry.address);
}

/**
 * Starts the proxy. `allowAddress` sees each resolved IP address; one refusal refuses the host, as a public site
 * has no reason to resolve to a private address as well.
 */
export async function startEgressGuard({ allowAddress, resolve = resolveHost, onRefused = () => {} }) {
  const sockets = new Set();

  async function pick(host) {
    const name = unbracket(host);
    const addresses = await resolve(name);
    if (addresses.length === 0) throw new Error("no address");
    if (!addresses.every(address => allowAddress(address))) {
      onRefused(name);
      throw Object.assign(new Error("address refused"), { refused: true });
    }
    return addresses;
  }

  /** Connects to the first checked address that answers, by address and never by name. */
  async function open(host, port) {
    let failure;
    for (const address of await pick(host)) {
      try {
        return await new Promise((done, fail) => {
          const socket = connect({ host: address, port });
          const timer = setTimeout(() => socket.destroy(new Error("connect timeout")), CONNECT_TIMEOUT_MS);
          socket.once("connect", () => { clearTimeout(timer); socket.removeListener("error", fail); done(socket); });
          socket.once("error", error => { clearTimeout(timer); fail(error); });
        });
      } catch (error) { failure = error; }
    }
    throw failure;
  }

  function track(socket) {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    return socket;
  }

  const server = createServer(async (req, res) => {
    let upstream;
    try {
      const url = new URL(req.url);
      if (url.protocol !== "http:") throw new Error("unsupported");
      const socket = track(await open(url.hostname, Number(url.port || 80)));
      const headers = { ...req.headers, host: url.host };
      for (const name of HOP_HEADERS) delete headers[name];
      upstream = httpRequest({ createConnection: () => socket, method: req.method, path: url.pathname + url.search, headers }, answer => {
        const answerHeaders = { ...answer.headers };
        for (const name of HOP_HEADERS) delete answerHeaders[name];
        res.writeHead(answer.statusCode, answerHeaders);
        answer.pipe(res);
        answer.once("error", () => res.destroy());
      });
      upstream.once("error", () => res.headersSent ? res.destroy() : res.writeHead(502).end());
      res.once("close", () => upstream.destroy());
      req.pipe(upstream);
    } catch (error) {
      if (!res.headersSent) res.writeHead(error.refused ? 403 : 502, { "content-type": "text/plain" });
      res.end(error.refused ? "This address is not on the public internet." : "The site could not be reached.");
    }
  });
  server.on("connection", track);
  server.on("connect", async (req, client, head) => {
    try {
      const target = new URL("http://" + req.url);
      const upstream = track(await open(target.hostname, Number(target.port || 80)));
      if (client.destroyed) return upstream.destroy();
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
      upstream.once("close", () => client.destroy());
      client.once("close", () => upstream.destroy());
    } catch (error) {
      if (!client.destroyed) client.end("HTTP/1.1 " + (error.refused ? "403 Forbidden" : "502 Bad Gateway") + "\r\n\r\n");
    }
  });
  await new Promise((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
  server.unref();
  return {
    url: "http://127.0.0.1:" + server.address().port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise(done => server.close(done));
    },
  };
}
