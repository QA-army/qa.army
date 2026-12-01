// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readBoundedReplay } from "./replay.js";

// Only the developer-controlled local secret store can opt an immutable Test step
// into capture. A Test author, page or model cannot supply the approval.
export function mediaApproval(credentials, test) {
  const policy = credentials.approvedObservation;
  if (!policy || test.steps.length !== 1 || policy.testId !== test.id || policy.testRevision !== test.revision
      || policy.stepId !== test.steps[0].id || typeof policy.documentSha256 !== "string"
      || !/^[a-f0-9]{64}$/.test(policy.documentSha256)) return undefined;
  const strings = [credentials.username, credentials.password].map(value => value.normalize("NFKC").toLowerCase());
  return { documentSha256: policy.documentSha256, privateText: text => {
    const value = text.normalize("NFKC").toLowerCase();
    return strings.some(secret => value.includes(secret));
  } };
}

const maxDocumentBytes = 32 * 1024;
const simpleTag = /^(?:<!doctype html>|<html(?: lang="[a-z-]{2,24}")?>|<meta charset="utf-8"\s*\/?>|<\/?(?:html|head|title|body|main|section|h[1-6]|p)>)/i;
const csp = "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Accept a small text-only subset before offering any bytes to the evidence page.
// The hash covers every response byte. Scripts, comments, arbitrary attributes,
// styles, links, forms, images, templates, frames and SVG are outside this mode.
async function approvedBody(response, url, approval) {
  if (!response || response.url() !== url || response.status() !== 200) return;
  const headers = response.headers();
  if (!/^text\/html(?:\s*;\s*charset\s*=\s*"?utf-8"?)?\s*$/i.test(headers["content-type"] ?? "")) return;
  if (headers.refresh || headers.link || headers["content-disposition"] || Number(headers["content-length"]) > maxDocumentBytes) return;
  const bytes = await response.body();
  if (!bytes.length || bytes.length > maxDocumentBytes || createHash("sha256").update(bytes).digest("hex") !== approval.documentSha256) return;
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (approval.privateText(source) || /[&\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(source)) return;
  // Never let a literal '<' in text or attributes evade the tag allowlist.
  for (let offset = source.indexOf("<"); offset !== -1; offset = source.indexOf("<", offset)) {
    const match = simpleTag.exec(source.slice(offset));
    if (!match) return;
    offset += match[0].length;
  }
  return bytes;
}

// Compare one screencast JPEG with the approved screenshot in a throwaway, offline
// context of the same local browser. The protected pixels never leave it.
async function frameShows(comparator, screenshot, frame) {
  return comparator.evaluate(async ([png, jpeg]) => {
    const load = async src => { const image = new Image(); image.src = src; await image.decode(); return image; };
    const [still, moving] = await Promise.all([load("data:image/png;base64," + png), load("data:image/jpeg;base64," + jpeg)]);
    const width = 800, height = 450;
    const pixels = image => {
      const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(image, 0, 0, width, height);
      return ctx.getImageData(0, 0, width, height).data;
    };
    const a = pixels(still), b = pixels(moving);
    let ink = 0, match = 0;
    for (let i = 0; i < a.length; i += 4) if (a[i] < 120) { ink++; if (b[i] < 160) match++; }
    return ink > 100 && match / ink > 0.9;
  }, [screenshot.toString("base64"), frame.toString("base64")]);
}

// Record until a screencast frame actually shows the approved content, then keep a
// short dwell. A first frame can predate the paint of a static page. Bounded; no
// matching frame means no replay (fail closed).
async function recordVerifiedPage(page, scratchPath, browser, screenshot) {
  const file = join(scratchPath, "account-observation-" + randomUUID() + ".webm");
  const comparison = await browser.newContext({ offline: true, serviceWorkers: "block", acceptDownloads: false });
  let latest, checking = false, matched;
  const shown = new Promise(resolve => { matched = resolve; });
  try {
    const comparator = await comparison.newPage();
    const check = async () => {
      if (checking || !latest) return;
      checking = true;
      try {
        while (latest) {
          const frame = latest; latest = undefined;
          if (await frameShows(comparator, screenshot, frame).catch(() => false)) { matched(true); return; }
        }
      } finally { checking = false; }
    };
    await page.screencast.start({ path: file, size: { width: 800, height: 450 }, onFrame: ({ data }) => { latest = data; void check(); } });
    let captured;
    try {
      // A static page produces no damage, so a stale first frame can repeat. Ask the
      // compositor for a fresh frame by resizing one pixel and back; content is unchanged.
      const deadline = Date.now() + 4000;
      while (!captured && Date.now() < deadline) {
        captured = await Promise.race([shown, delay(700, false, { ref: false })]);
        if (!captured) {
          await page.setViewportSize({ width: 800, height: 451 });
          await page.setViewportSize({ width: 800, height: 450 });
        }
      }
      // A static assertion is still an actual browser frame with a measurable dwell.
      if (captured) await delay(500);
    } finally { await page.screencast.stop(); }
    if (captured) return readBoundedReplay(scratchPath, file);
  } finally { await comparison.close().catch(() => {}); }
}

export async function captureApprovedObservation(options) {
  const { page, response, url, approval, account, step, scratchPath, recordReplay, signal } = options;
  let isolated;
  try {
    const target = new URL(url);
    if (target.search || target.hash || signal?.aborted || !await approvedBody(response, url, approval)) return;
    const browser = page.context().browser();
    const cookies = await page.context().cookies([url]);
    if (!browser || cookies.length === 0) return;
    isolated = await browser.newContext({
      javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false, viewport: { width: 800, height: 450 },
    });
    // Establish the protected boundary with a cookieless control at the exact URL.
    // Even an approved public page cannot stand in for an authenticated observation.
    const anonymous = await isolated.request.get(url, { maxRedirects: 0, maxRetries: 0, timeout: 5000 });
    try {
      const denied = [401, 403].includes(anonymous.status());
      const location = anonymous.headers().location;
      const toLogin = [302, 303].includes(anonymous.status()) && location
        && new URL(location, url).href === account.loginUrl;
      if (!denied && !toLogin) return;
    } finally { await anonymous.dispose(); }
    await isolated.clearCookies();
    await isolated.addCookies(cookies);
    const witness = await isolated.newPage();
    await isolated.routeWebSocket("**/*", socket => socket.close());
    let fetched = false, rejected = false;
    await isolated.route("**/*", async route => {
      const request = route.request();
      let upstream;
      try {
        if (fetched || request.method() !== "GET" || !request.isNavigationRequest()
            || request.frame() !== witness.mainFrame() || request.url() !== url) throw new Error();
        fetched = true;
        upstream = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 5000 });
        const body = await approvedBody(upstream, url, approval);
        if (!body) throw new Error();
        // Serve only the original authenticated bytes. Drop response headers that
        // could cause navigation, preloading, cookie changes or additional traffic.
        await route.fulfill({ status: 200, body, headers: {
          "content-type": "text/html; charset=utf-8", "content-security-policy": csp,
          "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer",
        } });
      } catch {
        rejected = true;
        await route.abort().catch(() => {});
      } finally { await upstream?.dispose(); }
    });
    await witness.goto(url, { waitUntil: "load", timeout: 6000 });
    const approvedWords = [account.identityText, step.expectedText];
    const safe = await witness.evaluate(words => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode()); ) {
        const text = node.textContent.trim();
        if (text && !words.includes(text)) return false;
      }
      return true;
    }, approvedWords);
    if (!safe || rejected || !fetched || witness.url() !== url || witness.frames().length !== 1 || isolated.pages().length !== 1) return;
    for (const text of approvedWords) {
      const leaf = witness.getByText(text, { exact: true });
      if (await leaf.count() !== 1 || !await leaf.isVisible() || !await leaf.evaluate(element => element.childElementCount === 0)) return;
    }
    // A reviewer cannot accidentally approve an assertion containing a session
    // cookie. Values stay inside this isolated browser worker.
    const visible = await witness.locator("body").innerText();
    if (approval.privateText(visible) || cookies.some(cookie => cookie.value && visible.includes(cookie.value))) return;
    const screenshot = await witness.screenshot({ timeout: 3000 });
    const replay = recordReplay ? await recordVerifiedPage(witness, scratchPath, browser, screenshot) : undefined;
    if (signal?.aborted || rejected || witness.url() !== url) return;
    return { screenshot, replay };
  } catch {
    // A declined or unavailable media witness cannot change the live assertion.
    return undefined;
  } finally { await isolated?.close(); }
}
