import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dataImageUriToFile,
  extractInlineDataImageUris,
  uploadInlineDataImages,
} from "./article-image-upload";

const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const ONE_PIXEL_PNG_URI = `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}`;

test("extractInlineDataImageUris finds distinct inline data images in img and infobox attributes", () => {
  const html =
    `<p><img src="${ONE_PIXEL_PNG_URI}" alt="a"><img src="${ONE_PIXEL_PNG_URI}" alt="b"></p>` +
    `<div data-type="infobox" data-image='${ONE_PIXEL_PNG_URI}'></div>` +
    `<p><img src="/api/articles/images/42"></p>`;
  assert.deepEqual(extractInlineDataImageUris(html), [ONE_PIXEL_PNG_URI]);
});

test("dataImageUriToFile decodes supported base64 image URIs and rejects unsupported ones", async () => {
  const file = dataImageUriToFile(ONE_PIXEL_PNG_URI, 0);
  assert.ok(file);
  assert.equal(file.type, "image/png");
  assert.equal(file.name, "pasted-image-1.png");
  assert.ok(file.size > 0);

  assert.equal(dataImageUriToFile("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", 0), null);
  assert.equal(dataImageUriToFile("https://example.test/image.png", 0), null);
});

test("uploadInlineDataImages uploads each unique data image once and rewrites HTML references", async () => {
  const uploadedFiles: File[] = [];
  const html =
    `<p><img src="${ONE_PIXEL_PNG_URI}"><img src="${ONE_PIXEL_PNG_URI}"></p>` +
    `<div data-type="infobox" data-image="${ONE_PIXEL_PNG_URI}"></div>`;

  const result = await uploadInlineDataImages(html, async (file) => {
    uploadedFiles.push(file);
    return `/api/articles/images/${uploadedFiles.length}`;
  });

  assert.equal(uploadedFiles.length, 1);
  assert.equal(result.replacements.get(ONE_PIXEL_PNG_URI), "/api/articles/images/1");
  assert.ok(!result.html.includes("data:image/"));
  assert.equal(result.html.match(/\/api\/articles\/images\/1/g)?.length, 3);
});
