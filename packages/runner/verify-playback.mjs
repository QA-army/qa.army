// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { chromium } from "playwright";

export async function verifyPlayback(bytes) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const observed = await page.evaluate(async data => {
      const media = new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: "video/webm" });
      const url = URL.createObjectURL(media);
      const video = document.createElement("video");
      video.muted = true;
      video.src = url;
      const canvas = document.createElement("canvas");
      canvas.width = 2; canvas.height = 2;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      return new Promise((resolve, reject) => {
        const finish = value => { clearTimeout(timer); video.pause(); URL.revokeObjectURL(url); resolve(value); };
        const timer = setTimeout(() => finish(false), 5000);
        video.onerror = () => finish(false);
        function inspect() {
          context.drawImage(video, 0, 0, 2, 2);
          const [r, g, b] = context.getImageData(1, 1, 1, 1).data;
          if (b > 140 && b > r + 60 && g > r + 35) finish({ width: video.videoWidth, height: video.videoHeight });
          else video.requestVideoFrameCallback(inspect);
        }
        video.requestVideoFrameCallback(inspect);
        video.play().catch(reject);
      });
    }, bytes.toString("base64"));
    assert.ok(observed?.width > 0 && observed?.height > 0, "Chromium must decode the fixture page's colored frame.");
    return observed;
  } finally { await browser.close(); }
}
