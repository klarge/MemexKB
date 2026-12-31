import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import express from "express";
import { eq, sql } from "drizzle-orm";
import { db, pool, usersTable, articlesTable, articleImagesTable, articleVersionsTable, editLocksTable } from "@workspace/db";

assert.match(process.env.BACKUP_TEST_SCHEMA ?? "", /^backup_test_[a-f0-9]{32}$/);
const actual = await db.execute(sql`SELECT current_schema() AS schema`);
assert.equal(actual.rows[0].schema, process.env.BACKUP_TEST_SCHEMA);

const people = await db.insert(usersTable).values([
  { email: "owner@example.test", name: "Owner", role: "editor", passwordHash: "unused" },
  { email: "other@example.test", name: "Other", role: "editor", passwordHash: "unused" },
]).returning();
const [owner, other] = people;
const { default: images } = await import("../../src/routes/images");
const app = express();
app.use((req, _res, next) => {
  const person = people.find((p) => p.id === Number(req.headers["x-test-actor"]))!;
  (req as any).session = { userId: person.id, userRole: person.role };
  next();
});
app.use("/api", images);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const address = server.address();
assert.ok(address && typeof address !== "string");

// Structurally valid PNGs that differ only by a comment chunk.
function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const png = (label: string) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
  chunk("IHDR", header), chunk("tEXt", Buffer.from(`Comment\0${label}`)), chunk("IEND", Buffer.alloc(0))]);
const b64 = (label: string) => png(label).toString("base64");
const url = (id: number) => `/api/articles/images/${id}`;
const stored = async (id: number) => (await db.select().from(articleImagesTable).where(eq(articleImagesTable.id, id)))[0];
async function markup(id: number, mode: string, label: string, actor = owner.id, bytes = png(label), copies: Record<number, string> = {}) {
  const form = new FormData();
  form.append("mode", mode);
  form.append("file", new Blob([bytes], { type: "image/png" }), "markup.png");
  for (const [copy, text] of Object.entries(copies)) form.append(`copy_${copy}`, new Blob([png(text)], { type: "image/png" }), "copy.png");
  const res = await fetch(`http://127.0.0.1:${(address as { port: number }).port}/api/articles/images/${id}/markup`,
    { method: "POST", headers: { "x-test-actor": String(actor) }, body: form });
  return { status: res.status, body: await res.json() as { url: string; replacedIds: number[] } };
}
const idOf = (value: string) => Number(value.split("/").pop());

try {
  const [article] = await db.insert(articlesTable).values({
    title: "Secret", slug: "secret", createdById: owner.id, visibility: "personal", updatedAt: new Date("2020-01-01"),
  }).returning();
  const image = (label: string, articleId: number | null = article.id) => db.insert(articleImagesTable)
    .values({ articleId, uploadedById: owner.id, filename: "shot.png", mimeType: "image/png", data: b64(label) })
    .returning().then((rows) => rows[0]);
  const original = await image("password");
  const duplicate = await image("password", null);
  const unrelated = await image("unrelated");
  const inline = `<img src="data:image/png;base64,${b64("password")}">`;
  const keptInline = `<img src="data:image/png;base64,${b64("unrelated")}">`;
  await db.update(articlesTable).set({ content: `<img src="${url(original.id)}">` }).where(eq(articlesTable.id, article.id));
  await db.insert(articleVersionsTable).values({
    articleId: article.id, versionNumber: 1, title: "Secret", content: inline + keptInline,
    procedureSteps: [{ title: "One", description: inline }],
  });

  // Permissions, locks and input validation.
  assert.equal((await markup(original.id, "redact", "x", other.id)).status, 403);
  assert.equal((await markup(original.id, "erase", "x")).status, 400);
  assert.equal((await markup(original.id, "redact", "x", owner.id, Buffer.from("<svg/>"))).status, 400);
  assert.equal((await markup(999999, "redact", "x")).status, 404);
  await db.insert(editLocksTable).values({ articleId: article.id, userId: other.id });
  assert.equal((await markup(original.id, "redact", "x")).status, 409);
  await db.delete(editLocksTable);
  assert.equal((await stored(original.id)).data, b64("password"), "Rejected requests must change nothing");

  // Shapes add a copy and leave earlier pixels available to history.
  const annotated = await markup(original.id, "annotate", "password-circled");
  assert.equal(annotated.status, 201);
  assert.deepEqual(annotated.body.replacedIds, []);
  const circledId = idOf(annotated.body.url);
  assert.equal((await stored(original.id)).data, b64("password"));
  assert.equal((await stored(circledId)).lineageId, original.id);

  // Redacting the newest copy destroys the pixels in every related copy.
  const incomplete = await markup(circledId, "redact", "x", owner.id, png("x"), { [circledId]: "x" });
  assert.equal(incomplete.status, 409, "Every related copy must be supplied");
  assert.equal((await stored(original.id)).data, b64("password"));
  const related = await (await fetch(`http://127.0.0.1:${address.port}/api/articles/images/${circledId}/related`,
    { headers: { "x-test-actor": String(owner.id) } })).json() as { ids: number[] };
  assert.deepEqual([...related.ids].sort((a, b) => a - b), [original.id, duplicate.id, circledId].sort((a, b) => a - b));
  const redacted = await markup(circledId, "redact", "circled-blacked-out", owner.id, png("circled-blacked-out"), {
    [original.id]: "blacked-out", [duplicate.id]: "blacked-out", [circledId]: "old-circle-blacked-out",
  });
  assert.equal(redacted.status, 201);
  assert.deepEqual(redacted.body.replacedIds.sort((a, b) => a - b), [original.id, duplicate.id, circledId].sort((a, b) => a - b));
  assert.equal((await stored(original.id)).data, b64("blacked-out"), "History keeps its own look, redacted");
  assert.equal((await stored(duplicate.id)).data, b64("blacked-out"));
  assert.equal((await stored(circledId)).data, b64("old-circle-blacked-out"));
  assert.equal((await stored(idOf(redacted.body.url))).data, b64("circled-blacked-out"));
  assert.equal((await stored(unrelated.id)).data, b64("unrelated"));
  const [version] = await db.select().from(articleVersionsTable);
  assert.ok(!version.content.includes(b64("password")) && /\/api\/articles\/images\/\d+/.test(version.content));
  assert.ok(version.content.includes(b64("unrelated")));
  assert.ok(!JSON.stringify(version.procedureSteps).includes(b64("password")));
  const [updated] = await db.select().from(articlesTable);
  assert.ok(updated.updatedAt > new Date("2020-01-01"), "Offline copies need a new timestamp");
  console.log("image markup checks passed");
} finally {
  server.close();
  await pool.end();
}
