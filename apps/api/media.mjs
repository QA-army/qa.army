// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ebmlSignature = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
const webmDocType = Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]);

/** Recognized display type for both replay publication and scoped HTTP delivery. */
export function evidenceMediaType(metadata, bytes) {
  const prefix = Buffer.from(bytes.subarray(0, 256));
  if (metadata.kind === "screenshot" && metadata.mediaType === "image/png" &&
      prefix.subarray(0, 8).equals(pngSignature) && prefix.toString("ascii", 12, 16) === "IHDR") return "image/png";
  if (metadata.kind === "video" && metadata.mediaType === "video/webm" &&
      prefix.subarray(0, 4).equals(ebmlSignature) && prefix.includes(webmDocType)) return "video/webm";
  if (metadata.kind === "trace" && metadata.mediaType === "application/x-ndjson") return "application/x-ndjson";
  return "application/octet-stream";
}

function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || !size || (!match[1] && !match[2])) return undefined;
  const length = BigInt(size);
  if (!match[1]) {
    const suffix = BigInt(match[2]);
    if (!suffix) return undefined;
    return { start: suffix >= length ? 0 : Number(length - suffix), end: size - 1 };
  }
  const start = BigInt(match[1]);
  const end = match[2] ? BigInt(match[2]) : length - 1n;
  if (start >= length || end < start) return undefined;
  return { start: Number(start), end: end >= length ? size - 1 : Number(end) };
}

export async function sendEvidence(req, res, evidence) {
  const { size, metadata, prefix, read } = evidence;
  const type = evidenceMediaType(metadata, prefix);
  const header = req.headers.range?.trim();
  // Only single bytes ranges are implemented. For other units or multi-range
  // requests, send the complete representation.
  const requested = header && /^bytes=/i.test(header) && !header.includes(",") ? header : undefined;
  let start = 0, end = size - 1;
  res.setHeader("accept-ranges", "bytes");
  res.setHeader("cross-origin-resource-policy", "same-origin");
  if (requested !== undefined) {
    const range = byteRange(requested, size);
    if (!range) {
      res.writeHead(416, { "content-range": "bytes */" + size, "content-length": "0" });
      res.end();
      return;
    }
    ({ start, end } = range);
  }
  // Read the requested slice in SQL so seeking never transfers the full video.
  const bytes = await read(start, end - start + 1);
  if (bytes.length !== end - start + 1) throw new Error("Evidence length changed.");
  if (requested !== undefined) res.setHeader("content-range", "bytes " + start + "-" + end + "/" + size);
  res.writeHead(requested === undefined ? 200 : 206, {
    "content-type": type, "content-length": String(bytes.length),
    "content-disposition": type === "application/octet-stream" ? "attachment" : "inline",
  });
  res.end(bytes);
}
