import sharp from "sharp";
import { getSectionAttachments } from "./eventSheetAttachments.js";

const maxSourceBytes = 12 * 1024 * 1024;
const maxInputPixels = 24_000_000;
const edge = 1500;
const maxConcurrent = 2;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export const isSectionAttachmentImage = ({ url }) => /\.(?:jpe?g|png|webp)$/i.test(url);

const isSupportedImage = (bytes) =>
  (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
  bytes.subarray(0, 8).equals(pngSignature) ||
  (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP");

async function fetchPreview(url, fetcher, signal) {
  try {
    const response = await fetcher(url, { signal, redirect: "error" });
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxSourceBytes) {
      await response.body?.cancel().catch(() => {});
      return null;
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxSourceBytes) return null;
      chunks.push(chunk);
    }

    const bytes = Buffer.concat(chunks, size);
    if (signal.aborted || !isSupportedImage(bytes)) return null;

    const { data, info } = await sharp(bytes, { autoOrient: true, limitInputPixels: maxInputPixels })
      .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 88 })
      .timeout({ seconds: 2 })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch {
    // The sheet and its original attachment link remain available if a preview fails.
    return null;
  }
}

export async function loadEventSheetAttachmentPreviews(
  answers,
  { fetcher = globalThis.fetch, cloudName, timeoutMs = 6000 } = {},
) {
  const previews = new Map();
  if (typeof fetcher !== "function") return previews;

  // Validate source URLs here, at the network boundary, before fetching anything.
  const urls = [...new Set(getSectionAttachments(answers, cloudName)
    .filter(isSectionAttachmentImage)
    .map(({ url }) => url))];
  if (!urls.length) return previews;

  const signal = AbortSignal.timeout(timeoutMs);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(maxConcurrent, urls.length) }, async () => {
    while (!signal.aborted && next < urls.length) {
      const url = urls[next++];
      const preview = await fetchPreview(url, fetcher, signal);
      if (preview) previews.set(url, preview);
    }
  }));
  return previews;
}
