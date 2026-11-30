// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { executeRun, getAdapter } from "./index.js";

async function listen(server) {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

export async function verifyTestAccount(exampleRun, exampleTest, exampleProject) {
  const run = structuredClone(exampleRun), test = structuredClone(exampleTest), project = structuredClone(exampleProject);
  const credentials = { username: "test-" + randomUUID(), password: randomBytes(32).toString("hex") };
  const session = randomBytes(24).toString("hex");
  let secretReads = 0, signIns = 0, outsideRequests = 0;
  const outside = createServer((_req, res) => { outsideRequests++; res.end(); });
  const outsideOrigin = await listen(outside);
  let formAction = "/sign-in";
  const target = createServer(async (req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url === "/login") {
      return res.end('<form action="' + formAction + '" method="post"><label>Email<input type="email" name="email"></label>'
        + '<label>Passphrase<input name="pass" type="password"></label><input type="hidden" name="csrf" value="fixture">'
        + '<button>Sign in</button></form>');
    }
    if (req.method === "POST" && req.url === "/sign-in") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const fields = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      if (fields.get("email") !== credentials.username || fields.get("pass") !== credentials.password || fields.get("csrf") !== "fixture") {
        res.writeHead(403); return res.end();
      }
      signIns++;
      res.writeHead(303, { location: "/private", "set-cookie": "session=" + session + "; Path=/; HttpOnly; SameSite=Lax" });
      return res.end();
    }
    if (req.url === "/private" && req.headers.cookie === "session=" + session) {
      // A signed-in screen may include private user data anywhere in its pixels.
      return res.end("<h1>Account open</h1><p>Saved orders</p><p>" + credentials.username + "</p>");
    }
    res.writeHead(401); res.end();
  });
  try {
    const origin = await listen(target);
    const id = "tac_" + randomBytes(16).toString("hex");
    const account = { id, workspaceId: project.workspaceId, projectId: project.id, name: "Member",
      loginUrl: origin + "/login", usernameLabel: "Email", passwordLabel: "Passphrase", submitLabel: "Sign in",
      identityText: "Account open", allowedOrigins: [origin] };
    project.origin = origin;
    test.testAccountId = id;
    run.admission.testAccountId = id;
    run.admission.candidate.previewUrl = origin + "/";
    run.admission.engine.adapter = getAdapter("e2e", "web");
    Object.assign(test.steps[0], { url: origin + "/private", expectedText: "Saved orders" });
    async function runWithAccount(metadata = account) {
      return executeRun({ run, test, project, testAccount: metadata, resolveCredentials: async () => {
        secretReads++; return credentials;
      } });
    }
    const success = await runWithAccount();
    assert.equal(success.state, "passed", success.steps[0]?.observed);
    assert.equal(success.cleanupState, "complete");
    assert.equal(success.replayState, "unavailable");
    assert.deepEqual(success.evidence.filter(file => file.descriptor.id !== "local-browser-lease").map(file => file.descriptor.kind), ["transcript"]);
    const transcript = success.evidence[0].bytes.toString("utf8");
    assert.match(transcript, /Expected text was visible/);
    assert.match(transcript, /pixels, replay and URL are withheld/);
    for (const secret of [credentials.username, credentials.password, session]) assert.equal(transcript.includes(secret), false);
    assert.equal(signIns, 1);

    formAction = outsideOrigin + "/sign-in";
    const wrongForm = await runWithAccount();
    assert.equal(wrongForm.state, "error");
    const wrongLogin = await runWithAccount({ ...account, loginUrl: outsideOrigin + "/login" });
    assert.equal(wrongLogin.state, "error");
    const wrongScope = await runWithAccount({ ...account, projectId: "another-project" });
    assert.equal(wrongScope.state, "error");
    assert.equal(secretReads, 1, "Only the approved form may request the secret");
    assert.equal(outsideRequests, 0, "The unapproved origin must receive no traffic");
    console.log("Verified scoped browser sign-in, authenticated assertion, withheld media, and zero secret reads or requests for refused forms.");
  } finally {
    outside.closeAllConnections(); target.closeAllConnections();
    await Promise.all([new Promise(done => outside.close(done)), new Promise(done => target.close(done))]);
  }
}
