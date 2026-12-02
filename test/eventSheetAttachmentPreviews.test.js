import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { loadEventSheetAttachmentPreviews } from "../utils/eventSheetAttachmentPreviews.js";

const cloudName = "attachment-test";
const url = (name) => `https://res.cloudinary.com/${cloudName}/raw/upload/v123/event-sheets/docs/${name}`;

test("previews are bounded, orientation-aware, and fetched once from allowed storage", async () => {
  const source = await sharp({
    create: { width: 1800, height: 900, channels: 3, background: "#cc8822" },
  }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const image = url("room.jpeg");
  const requests = [];
  const result = await loadEventSheetAttachmentPreviews({
    room_area_documents: [{ url: image }, { url: url("room.pdf") }],
    location_documents: [{ url: image }, { url: "https://example.com/parking.png" }],
  }, {
    cloudName,
    fetcher: async (value, options) => {
      requests.push([value, options.redirect]);
      assert.ok(options.signal instanceof AbortSignal);
      return new Response(source, { headers: { "content-type": "application/octet-stream" } });
    },
  });

  assert.deepEqual(requests, [[image, "error"]]);
  const preview = result.get(image);
  assert.equal(preview.width, 750);
  assert.equal(preview.height, 1500);
  assert.equal((await sharp(preview.data).metadata()).orientation, undefined);
});

test("WebP renders, while bad, unavailable and oversized image responses are skipped", async () => {
  const body = await sharp({
    create: { width: 24, height: 40, channels: 4, background: "#0000ff80" },
  }).webp().toBuffer();
  const webp = url("room.webp");
  const notImage = url("wrong.png");
  const missing = url("missing.jpeg");
  const oversized = url("big.png");
  const oversizedStream = url("unreported.png");
  let cancelled = false;
  const result = await loadEventSheetAttachmentPreviews({
    parking_documents: [webp, notImage, missing, oversized, oversizedStream].map((url) => ({ url })),
  }, {
    cloudName,
    fetcher: async (value) => {
      if (value === webp) return new Response(body);
      if (value === missing) return new Response("", { status: 404 });
      if (value === oversized)
        return new Response(body, { headers: { "content-length": "13000000" } });
      if (value === oversizedStream) return new Response(new ReadableStream({
        start(controller) {
          const chunk = new Uint8Array(1024 * 1024);
          for (let i = 0; i < 13; i++) controller.enqueue(chunk);
        },
        cancel() { cancelled = true; },
      }));
      return new Response("<html>Not an image.</html>");
    },
  });

  assert.deepEqual([...result.keys()], [webp]);
  assert.equal((await sharp(result.get(webp).data).metadata()).format, "jpeg");
  assert.equal(cancelled, true);
});
