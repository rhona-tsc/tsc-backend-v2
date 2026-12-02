import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument as PDFLibDocument, PDFDict, PDFName, PDFArray } from "pdf-lib";
import sharp from "sharp";
import { buildEventSheetPdfBuffer } from "../routes/bookingRoutes.js";

test("band event-sheet PDF appends uploaded venue PDFs", async () => {
  const attachment = await PDFLibDocument.create();
  attachment.addPage([300, 400]);
  const attachmentBytes = await attachment.save();
  const documentUrl = `data:application/pdf;base64,${Buffer.from(
    attachmentBytes,
  ).toString("base64")}`;

  const booking = {
    bookingId: "TEST-APPENDIX",
    clientName: "Test Client",
    eventDate: "2027-02-20",
    venueAddress: "Test Venue",
    eventSheet: {
      answers: {
        sound_limits_present: "Yes",
        sound_limits_doc_name: "Venue supplier agreement.pdf",
        sound_limits_doc_url: documentUrl,
        sound_limits_doc_type: "application/pdf",
        sound_limits_doc_purpose: "information",
      },
    },
  };

  const result = await buildEventSheetPdfBuffer(booking);
  const output = await PDFLibDocument.load(result);

  assert.ok(output.getPageCount() >= 3);
});

test('band PDF includes links and PDF appendices for access, parking and room documents', async () => {
  const previousCloud = process.env.REACT_APP_CLOUDINARY_NAME;
  const previousFetch = global.fetch;
  process.env.REACT_APP_CLOUDINARY_NAME = 'attachment-test';
  const attachment = await PDFLibDocument.create();
  attachment.addPage([300, 400]);
  const bytes = await attachment.save();
  const url = name => `https://res.cloudinary.com/attachment-test/raw/upload/v123/event-sheets/docs/${name}.pdf`;
  const fetched = [];
  global.fetch = async value => { fetched.push(value); return new Response(bytes, {headers:{'Content-Type':'application/pdf'}}); };
  try {
    const booking = {bookingId:'TEST-SECTION-ATTACHMENTS',clientName:'Test Client',eventDate:'2027-06-18',eventSheet:{answers:{
      location_documents:[{name:'Access map.pdf',url:url('access')}],
      parking_documents:[{name:'Parking permit.pdf',url:url('parking')}],
      room_area_documents:[{name:'Room plan.pdf',url:url('room')}],
    }}};
    const result = await buildEventSheetPdfBuffer(booking);
    const output = await PDFLibDocument.load(result);
    assert.deepEqual(fetched,[url('access'),url('parking'),url('room')]);
    assert.ok(output.getPageCount() >= 7);
    const annotations = output.getPages().flatMap(page => page.node.Annots()?.asArray() || []);
    assert.ok(annotations.length >= 3, 'attachments have clickable links in the band PDF');
  } finally {
    global.fetch = previousFetch;
    if (previousCloud === undefined) delete process.env.REACT_APP_CLOUDINARY_NAME;
    else process.env.REACT_APP_CLOUDINARY_NAME = previousCloud;
  }
});

test("band PDF displays JPEG, PNG and WebP by their original links without duplicating images in the appendix", async (t) => {
  const previousCloud = process.env.REACT_APP_CLOUDINARY_NAME;
  process.env.REACT_APP_CLOUDINARY_NAME = "attachment-test";
  t.after(() => {
    if (previousCloud === undefined) delete process.env.REACT_APP_CLOUDINARY_NAME;
    else process.env.REACT_APP_CLOUDINARY_NAME = previousCloud;
  });

  const url = (name) => `https://res.cloudinary.com/attachment-test/raw/upload/v123/event-sheets/docs/${name}`;
  const fixtures = new Map();
  const images = [
    { name: "Load-in.jpg", url: url("load-in.jpg"), format: "jpeg" },
    { name: "Permit.png", url: url("permit.png"), format: "png" },
    { name: "Room.webp", url: url("room.webp"), format: "webp" },
  ];
  for (const [index, { url, format }] of images.entries()) {
    fixtures.set(url, await sharp({
      create: { width: index === 2 ? 500 : 1100, height: 900, channels: 3, background: "#334499" },
    }).toFormat(format).toBuffer());
  }
  const failedPreview = { name: "Map unavailable.jpeg", url: url("map.jpeg") };
  const fetches = t.mock.method(globalThis, "fetch", async (value) =>
    fixtures.has(value) ? new Response(fixtures.get(value)) : new Response("", { status: 404 }),
  );

  const data = await buildEventSheetPdfBuffer({
    bookingId: "TEST-INLINE-IMAGES",
    clientName: "Test Client",
    eventSheet: { answers: {
      location_documents: [images[0]],
      parking_documents: [images[1], failedPreview],
      room_area_documents: [images[2]],
    } },
  });
  const output = await PDFLibDocument.load(data);
  const annotationsByUrl = new Map();
  let imageCount = 0;
  for (const page of output.getPages()) {
    const objects = page.node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    imageCount += objects?.keys().length ?? 0;
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const annotation = output.context.lookup(ref, PDFDict);
      const uri = annotation.lookupMaybe(PDFName.of("A"), PDFDict)
        ?.lookup(PDFName.of("URI"))?.decodeText();
      if (!uri?.startsWith("https://res.cloudinary.com/")) continue;
      const rect = annotation.lookup(PDFName.of("Rect"), PDFArray).asRectangle();
      const list = annotationsByUrl.get(uri) ?? [];
      list.push({ page, rect });
      annotationsByUrl.set(uri, list);
      assert.ok(rect.x >= 0 && rect.y >= 0);
      assert.ok(rect.x + rect.width <= page.getWidth());
      assert.ok(rect.y + rect.height <= page.getHeight());
    }
  }

  assert.equal(imageCount, images.length, "one embedded preview per available image, with no appendix duplicates");
  for (const { url } of images) {
    const links = annotationsByUrl.get(url);
    assert.equal(links.length, 2, "caption and image both link to the original");
    assert.equal(links[0].page, links[1].page);
  }
  assert.equal(annotationsByUrl.get(failedPreview.url).length, 1, "failed preview keeps the original link");
  assert.equal(fetches.mock.callCount(), 4, "no image is fetched twice");
});
