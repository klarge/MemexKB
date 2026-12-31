import { createHash } from "node:crypto";
import { articleImagesTable, articlesTable, articleVersionsTable, db, type ArticleImage } from "@workspace/db";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

export type MarkupMode = "annotate" | "redact";
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class ImageMarkupError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.name = "ImageMarkupError";
  }
}

// Shared with article saves and media cleanup so no reference changes mid-rewrite.
const CONTENT_LOCK = 824199;
const DATA_URI = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n\t]+/gi;
const md5 = (value: string | Buffer) => createHash("md5").update(value).digest("hex");

/** Throws unless the user may edit everything that owns these images. */
export type AuthorizeImages = (images: ArticleImage[]) => Promise<void>;

async function lineage(tx: Transaction, roots: number[]) {
  return tx.select().from(articleImagesTable)
    .where(or(inArray(articleImagesTable.id, roots), inArray(articleImagesTable.lineageId, roots)))
    .for("update");
}

/** Replace inline (base64) copies of the old pixels, which no image row covers. */
function scrub(text: string, replacements: Map<string, string>): string {
  return text.replace(DATA_URI, (uri) =>
    replacements.get(md5(Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64"))) ?? uri);
}

async function scrubArticle(tx: Transaction, articleId: number, replacements: Map<string, string>) {
  const clean = <T extends { content: string; procedureSteps: unknown }>(row: T) => {
    const content = scrub(row.content, replacements);
    const before = JSON.stringify(row.procedureSteps);
    const steps = scrub(before, replacements);
    if (content === row.content && steps === before) return null;
    return { content, procedureSteps: JSON.parse(steps) };
  };
  const [article] = await tx.select().from(articlesTable).where(eq(articlesTable.id, articleId)).for("update");
  if (article) {
    const update = clean(article);
    if (update) await tx.update(articlesTable).set(update).where(eq(articlesTable.id, articleId));
  }
  const versions = await tx.select().from(articleVersionsTable)
    .where(eq(articleVersionsTable.articleId, articleId)).for("update");
  for (const version of versions) {
    const update = clean(version);
    if (update) await tx.update(articleVersionsTable).set(update).where(eq(articleVersionsTable.id, version.id));
  }
}

/** Every stored copy of the source image that a redaction has to rewrite. */
async function relatedImages(tx: Transaction, source: ArticleImage, userId: number, authorize: AuthorizeImages) {
  await authorize([source]);
  const root = source.lineageId ?? source.id;
  let affected = await lineage(tx, [root]);
  // Byte-identical re-uploads for the same article are copies of the secret too.
  const hashes = [...new Set(affected.map((image) => md5(image.data)))];
  const ownUnattached = and(isNull(articleImagesTable.articleId), eq(articleImagesTable.uploadedById, userId))!;
  const sameOwner = source.articleId === null
    ? ownUnattached
    : or(eq(articleImagesTable.articleId, source.articleId), ownUnattached)!;
  const copies = await tx.select().from(articleImagesTable)
    .where(and(sameOwner, inArray(sql`md5(${articleImagesTable.data})`, hashes)));
  if (copies.length) {
    affected = await lineage(tx, [...new Set([root, ...copies.map((image) => image.lineageId ?? image.id)])]);
  }
  await authorize(affected);
  return affected;
}

async function findSource(tx: Transaction, id: number, authorize: AuthorizeImages, isDiagram: (bytes: Buffer) => boolean) {
  const [source] = await tx.select().from(articleImagesTable).where(eq(articleImagesTable.id, id)).for("update");
  if (!source) throw new ImageMarkupError(404, "Image not found");
  await authorize([source]);
  if (isDiagram(Buffer.from(source.data, "base64"))) {
    throw new ImageMarkupError(400, "Edit Draw.IO diagrams with the diagram editor");
  }
  return source;
}

export async function listRelatedImages(input: {
  sourceId: number;
  userId: number;
  authorize: AuthorizeImages;
  isDiagram: (bytes: Buffer) => boolean;
}): Promise<number[]> {
  return db.transaction(async (tx) => {
    const source = await findSource(tx, input.sourceId, input.authorize, input.isDiagram);
    return (await relatedImages(tx, source, input.userId, input.authorize)).map((image) => image.id);
  });
}

/**
 * Stores a marked-up image. In "redact" mode every earlier or sibling copy is
 * also overwritten with its own redacted pixels, so current pages, old versions,
 * templates and direct image URLs can no longer reveal what was hidden.
 */
export async function saveImageMarkup(input: {
  sourceId: number;
  mode: MarkupMode;
  mimeType: string;
  data: Buffer;
  /** Redaction only: each related image with the hidden areas removed. */
  copies: Map<number, { mimeType: string; data: Buffer }>;
  userId: number;
  authorize: AuthorizeImages;
  isDiagram: (bytes: Buffer) => boolean;
}): Promise<{ url: string; replacedIds: number[] }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${CONTENT_LOCK})`);
    const source = await findSource(tx, input.sourceId, input.authorize, input.isDiagram);
    const root = source.lineageId ?? source.id;
    const data = input.data.toString("base64");
    let affected: ArticleImage[] = [];

    if (input.mode === "redact") {
      affected = await relatedImages(tx, source, input.userId, input.authorize);
      // Leaving any copy untouched would keep the secret readable.
      if (affected.some((image) => !input.copies.has(image.id))) {
        throw new ImageMarkupError(409, "Copies of this image changed. Please try again.");
      }
    }

    const [created] = await tx.insert(articleImagesTable).values({
      articleId: source.articleId,
      uploadedById: input.userId,
      filename: source.filename,
      mimeType: input.mimeType,
      data,
      lineageId: root,
    }).returning({ id: articleImagesTable.id });
    const url = `/api/articles/images/${created.id}`;

    if (input.mode === "redact") {
      // Inline copies of old pixels are repointed to the matching redacted image.
      const replacements = new Map<string, string>();
      for (const image of affected) {
        const copy = input.copies.get(image.id)!;
        replacements.set(md5(Buffer.from(image.data, "base64")), `/api/articles/images/${image.id}`);
        await tx.update(articleImagesTable)
          .set({ data: copy.data.toString("base64"), mimeType: copy.mimeType, lineageId: root })
          .where(eq(articleImagesTable.id, image.id));
      }
      const articleIds = [...new Set(affected.flatMap((image) => image.articleId ?? []))];
      for (const articleId of articleIds) await scrubArticle(tx, articleId, replacements);
      // Offline readers re-download images only when their article changes.
      if (articleIds.length) {
        await tx.update(articlesTable).set({ updatedAt: new Date() }).where(inArray(articlesTable.id, articleIds));
      }
    }

    return { url, replacedIds: affected.map((image) => image.id) };
  });
}
