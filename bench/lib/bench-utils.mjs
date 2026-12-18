// SPDX-License-Identifier: AGPL-3.0-only
// Shared utilities for QA.army reproducible $0-infra open benchmarks and square-corner SVG badges.

import { readFileSync } from "node:fs";
import { createServer } from "node:http";

export const round2 = (n) => Math.round(n * 100) / 100;

export function summarizeSamples(values) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error("summarizeSamples requires at least one measurement.");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Index = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  return {
    samples: values.length,
    minMs: round2(sorted[0]),
    medianMs: round2(median),
    p95Ms: round2(sorted[p95Index]),
    maxMs: round2(sorted[sorted.length - 1]),
  };
}

export async function startFixtureServer(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((done) => server.close(done));
    },
  };
}

export function loadContractExample(name) {
  const url = import.meta.resolve(`@qa-army/contracts/examples/${name}.json`);
  return JSON.parse(readFileSync(new URL(url), "utf8"));
}

function escapeXml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Renders a crisp square-corner (border-radius: 0) SVG status badge matching QA.army's visual design.
 */
export function renderBadgeSvg({ label, value, color = "#4338CA", valueTextColor = "#FFFFFF" }) {
  const labelStr = String(label);
  const valueStr = String(value);
  const charWidth = 6.7;
  const padX = 10;
  const height = 24;
  const labelWidth = Math.max(48, Math.ceil(labelStr.length * charWidth + padX * 2));
  const valueWidth = Math.max(44, Math.ceil(valueStr.length * charWidth + padX * 2));
  const totalWidth = labelWidth + valueWidth;
  const labelX = Math.round(labelWidth / 2);
  const valueX = labelWidth + Math.round(valueWidth / 2);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${height}" viewBox="0 0 ${totalWidth} ${height}" role="img" aria-label="${escapeXml(labelStr)}: ${escapeXml(valueStr)}">`,
    `  <title>${escapeXml(labelStr)}: ${escapeXml(valueStr)}</title>`,
    `  <rect x="0" y="0" width="${labelWidth}" height="${height}" fill="#111111"/>`,
    `  <rect x="${labelWidth}" y="0" width="${valueWidth}" height="${height}" fill="${escapeXml(color)}"/>`,
    `  <rect x="0.5" y="0.5" width="${totalWidth - 1}" height="${height - 1}" fill="none" stroke="#111111" stroke-width="1"/>`,
    `  <g font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="11" font-weight="600" text-anchor="middle" dominant-baseline="central">`,
    `    <text x="${labelX}" y="12" fill="#F2F0E9">${escapeXml(labelStr)}</text>`,
    `    <text x="${valueX}" y="12" fill="${escapeXml(valueTextColor)}">${escapeXml(valueStr)}</text>`,
    `  </g>`,
    `</svg>`,
    "",
  ].join("\n");
}
