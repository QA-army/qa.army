// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { executeRun, getAdapter } from "./index.js";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

async function verifyFrame(screenshot, video) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    return await page.evaluate(async ([png, webm]) => {
      const image = new Image();
      image.src = "data:image/png;base64," + png;
      await image.decode();
      const clip = document.createElement("video");
      clip.src = "data:video/webm;base64," + webm;
      clip.muted = true;
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const sample = source => { ctx.drawImage(source, 0, 0); return ctx.getImageData(0, 0, canvas.width, canvas.height).data; };
      const still = sample(image);
      let frames = 0, best = 0;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("The recorded assertion was not decoded. frames=" + frames +
          " bestMatch=" + best.toFixed(3) + " duration=" + clip.duration + " ended=" + clip.ended + " size=" + clip.videoWidth + "x" + clip.videoHeight)), 6000);
        function frame() {
          frames++;
          const moving = sample(clip);
          let ink = 0, matchingInk = 0;
          for (let i = 0; i < still.length; i += 4) if (still[i] < 120) {
            ink++;
            if (moving[i] < 160) matchingInk++;
          }
          if (ink) best = Math.max(best, matchingInk / ink);
          if (ink > 100 && matchingInk / ink > 0.90 && clip.videoWidth === canvas.width && clip.videoHeight === canvas.height) {
            clearTimeout(timer); resolve();
          } else clip.requestVideoFrameCallback(frame);
        }
        clip.requestVideoFrameCallback(frame);
        clip.play().catch(reject);
      });
      return { width: clip.videoWidth, height: clip.videoHeight };
    }, [screenshot.toString("base64"), video.toString("base64")]);
  } finally { await browser.close(); }
}

export async function verifyAccountMedia(exampleRun, exampleTest, exampleProject, onMedia) {
  const run = structuredClone(exampleRun), test = structuredClone(exampleTest), project = structuredClone(exampleProject);
  const username = "qa-" + randomUUID(), password = randomBytes(24).toString("hex");
  const session = randomBytes(32).toString("hex");
  const signedIn = "Signed in";
  const assertion = "Saved orders";
  const clean = "<!doctype html><html><head><title>Members</title></head><body><h1>" + signedIn + "</h1><p>" + assertion + "</p></body></html>";
  const cookie = "session=" + session;
  let document = clean, publicPage = false, expireOnControl = false, expired = false;
  let reads = 0, blocked = 0, signedInViews = 0;
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url === "/login") return res.end('<form method="post" action="/sign-in"><label>Username<input name="user"></label>'
      + '<label>Password<input name="pass" type="password"></label><button>Sign in</button></form>');
    if (req.url === "/sign-in" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      if (form.get("user") !== username || form.get("pass") !== password) { res.writeHead(403); return res.end(); }
      res.writeHead(303, { location: "/members", "set-cookie": cookie + "; Path=/; HttpOnly; SameSite=Lax" });
      return res.end();
    }
    if (req.url === "/members") {
      if (!publicPage && (expired || req.headers.cookie !== cookie)) {
        blocked++;
        if (expireOnControl) expired = true;
        res.writeHead(403); return res.end("Access denied");
      }
      signedInViews++; return res.end(document);
    }
    res.writeHead(404); res.end();
  });
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + server.address().port;
    const accountId = "tac_" + randomBytes(16).toString("hex");
    project.origin = origin;
    test.testAccountId = accountId;
    run.admission.testAccountId = accountId;
    run.admission.candidate.previewUrl = origin + "/";
    run.admission.engine.adapter = getAdapter("e2e", "web");
    Object.assign(test.steps[0], { url: origin + "/members", expectedText: assertion });
    const account = { id: accountId, workspaceId: project.workspaceId, projectId: project.id, name: "Member",
      loginUrl: origin + "/login", allowedOrigins: [origin], usernameLabel: "Username", passwordLabel: "Password",
      submitLabel: "Sign in", identityText: signedIn };
    const policy = { testId: test.id, testRevision: test.revision, stepId: test.steps[0].id, documentSha256: hash(clean) };
    const runAsMember = approvedObservation => executeRun({ run, project, test, testAccount: account,
      resolveCredentials: async () => { reads++; return { username, password, approvedObservation }; } });
    const good = await runAsMember(policy);
    assert.equal(good.state, "passed");
    assert.equal(good.cleanupState, "complete");
    assert.equal(good.replayState, "ready", good.evidence.at(-1)?.bytes.toString("utf8").slice(0, 200));
    assert.equal(blocked, 1);
    assert.ok(signedInViews >= 3);
    assert.ok(good.evidence.find(file => file.descriptor.kind === "transcript").bytes.includes(policy.documentSha256));
    const png = good.evidence.find(file => file.descriptor.kind === "screenshot");
    const webm = good.evidence.find(file => file.descriptor.kind === "video");
    assert.equal(hash(png.bytes), png.descriptor.sha256);
    assert.equal(hash(webm.bytes), webm.descriptor.sha256);
    assert.deepEqual(await verifyFrame(png.bytes, webm.bytes), { width: 800, height: 450 });
    await onMedia?.(png.bytes, webm.bytes);
    async function withheld(allow) {
      const result = await runAsMember(allow);
      assert.equal(result.state, "passed", "Protected content was genuinely observed even when media was withheld.");
      assert.equal(result.replayState, "unavailable");
      assert.deepEqual(result.evidence.filter(file => file.descriptor.id !== "local-browser-lease").map(file => file.descriptor.kind), ["transcript"]);
      const text = result.evidence[0].bytes.toString("utf8");
      for (const secret of [username, password, session]) assert.equal(text.includes(secret), false);
    }
    await withheld(undefined);
    await withheld({ ...policy, testRevision: test.revision + 1 });
    document = clean.replace("<p>", "<p>Private account balance</p><p>");
    await withheld(policy); // Changed response.
    await withheld({ ...policy, documentSha256: hash(document) }); // Reviewed hash alone cannot authorize sibling content.
    document = clean.replace("<p>", '<p style="position:fixed">Confidential</p><p>');
    await withheld({ ...policy, documentSha256: hash(document) });
    document = clean.replace("<p>", "<p>" + password + "</p><p>");
    await withheld({ ...policy, documentSha256: hash(document) });
    document = clean;
    publicPage = true;
    await withheld(policy);
    publicPage = false;
    expireOnControl = true;
    await withheld(policy);
    assert.equal(reads, 9);
    console.log("Verified approved authenticated pixels and decodable 800x450 replay, cookieless denial and eight controls withholding protected media.");
  } finally {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}
