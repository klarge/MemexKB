import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { attachReferencedArticleImages, ArticleImageAttachmentError } from "../src/lib/article-images";
import { apiErrorHandler } from "../src/lib/api-error-handler";
import { sanitizeArticleHtml } from "../src/lib/sanitize";

type Transaction = Parameters<typeof attachReferencedArticleImages>[0];

function imageTransaction(images: Array<{ id: number; articleId: number | null; uploadedById: number }>) {
  let attachedTo: number | null = null;
  let reads = 0;
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          for: async () => {
            reads++;
            return images;
          },
        }),
      }),
    }),
    update: () => ({
      set: ({ articleId }: { articleId: number }) => ({
        where: async () => { attachedTo = articleId; },
      }),
    }),
  } as unknown as Transaction;
  return { tx, state: () => ({ attachedTo, reads }) };
}

test("entity-encoded image references are authorized against the saved HTML", async () => {
  for (const fragment of [
    "<img src='&#47;api&#47;articles&#47;images&#47;42'>",
    '<div data-type="infobox" data-image="&sol;api&sol;articles&sol;images&sol;42">Info</div>',
  ]) {
    const stored = sanitizeArticleHtml(fragment);
    assert.match(stored, /\/api\/articles\/images\/42/);
    const { tx, state } = imageTransaction([{ id: 42, articleId: 99, uploadedById: 1 }]);
    await assert.rejects(
      attachReferencedArticleImages(tx, stored, 12, 1, "editor"),
      (error: unknown) => error instanceof ArticleImageAttachmentError && error.status === 403,
    );
    assert.equal(state().reads, 1);
    assert.equal(state().attachedTo, null);
  }
});

test("an authorized upload can be attached to its article", async () => {
  const { tx, state } = imageTransaction([{ id: 42, articleId: null, uploadedById: 1 }]);
  await attachReferencedArticleImages(tx, sanitizeArticleHtml('<img src="/api/articles/images/42">'), 12, 1, "editor");
  assert.equal(state().attachedTo, 12);
});

test("authorized editors can retain existing diagrams uploaded by another editor", async () => {
  const { tx, state } = imageTransaction([{ id: 42, articleId: 12, uploadedById: 2 }]);
  await attachReferencedArticleImages(tx, sanitizeArticleHtml('<img src="/api/articles/images/42" data-diagram="drawio">'), 12, 1, "editor");
  assert.equal(state().attachedTo, 12);
});

test("another user's unattached diagram cannot be claimed", async () => {
  const { tx, state } = imageTransaction([{ id: 42, articleId: null, uploadedById: 2 }]);
  await assert.rejects(attachReferencedArticleImages(tx, '<img src="/api/articles/images/42">', 12, 1, "editor"),
    (error: unknown) => error instanceof ArticleImageAttachmentError && error.status === 403);
  assert.equal(state().attachedTo, null);
});

test("oversized JSON API requests return structured JSON 413 instead of Express HTML", async () => {
  const app = express();
  app.use(express.json({ limit: "1kb" }));
  app.patch("/api/articles/:slug", (_req, res) => { res.json({ ok: true }); });
  app.use("/api", apiErrorHandler);

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/articles/demo`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "x".repeat(4096) }),
    });
    assert.equal(response.status, 413);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/i);
    const payload = await response.json() as { error?: string };
    assert.match(payload.error ?? "", /too large/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});