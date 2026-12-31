import { Router, type RequestHandler } from "express";
import multer from "multer";
import { db } from "@workspace/db";
import {
  articleImagesTable,
  articleGroupsTable,
  articlesTable,
  groupMembersTable,
  projectGroupsTable,
  projectsTable,
} from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { requireAuth } from "../lib/auth";
import { readDiagramPng } from "../lib/diagram-png";
import { ImageMarkupError, listRelatedImages, saveImageMarkup, type AuthorizeImages } from "../lib/image-markup";
import { canEditArticleRecord, getActiveLock } from "./articles";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

const receiveImage: RequestHandler = (req, res, next) => {
  upload.single("file")(req, res, (error) => {
    if (error) {
      const tooLarge = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
      res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? "Image exceeds 10 MB." : "Invalid image upload." });
    } else next();
  });
};

router.post("/articles/images", requireAuth, receiveImage, async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "No file uploaded" });
    return;
  }
  const { originalname, mimetype, buffer } = req.file;

  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimetype)) {
    res.status(400).json({ error: "Only JPEG, PNG, GIF, and WebP images are allowed" });
    return;
  }

  if (mimetype === "image/png") {
    try {
      readDiagramPng(buffer);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Invalid diagram PNG." });
      return;
    }
  }
  const data = buffer.toString("base64");
  const [image] = await db
    .insert(articleImagesTable)
    .values({ filename: originalname, mimeType: mimetype, data, uploadedById: req.session.userId })
    .returning();
  const url = `/api/articles/images/${image.id}`;
  res.status(201).json({ url });
});

function isDiagram(bytes: Buffer): boolean {
  try { return readDiagramPng(bytes) !== null; } catch { return true; }
}

/** Markup changes article media, so it needs edit rights on every owning article. */
function authorizeMarkup(userId: number, userRole: string | undefined): AuthorizeImages {
  return async (images) => {
    if (userRole !== "admin" && images.some((image) => image.articleId === null && image.uploadedById !== userId)) {
      throw new ImageMarkupError(403, "You can only mark up images you uploaded or can edit");
    }
    const ids = [...new Set(images.flatMap((image) => image.articleId ?? []))];
    if (!ids.length) return;
    for (const article of await db.select().from(articlesTable).where(inArray(articlesTable.id, ids))) {
      if (!(await canEditArticleRecord(article, userId, userRole))) {
        throw new ImageMarkupError(403, "You do not have permission to edit an article that uses this image");
      }
      const lock = await getActiveLock(article.id);
      if (lock && lock.userId !== userId) {
        throw new ImageMarkupError(409, "Someone else is editing an article that uses this image");
      }
    }
  };
}

// The new image plus one redacted rendering of each related copy.
const markupUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 101 } });
const receiveMarkup: RequestHandler = (req, res, next) => {
  markupUpload.any()(req, res, (error) => {
    if (error) res.status(413).json({ error: "The image or its earlier copies are too large to save." });
    else next();
  });
};

const validId = (id: number) => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647;

/** Only a flat raster is accepted: no editable source that could keep hidden content. */
function isFlatImage(file: Express.Multer.File): boolean {
  const magic = file.buffer.subarray(0, 4).toString("hex");
  if (file.mimetype === "image/png") return magic === "89504e47" && !isDiagram(file.buffer);
  return file.mimetype === "image/jpeg" && magic.startsWith("ffd8ff");
}

router.get("/articles/images/:id/related", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!validId(id)) {
    res.status(400).json({ error: "Invalid image id" });
    return;
  }
  try {
    const ids = await listRelatedImages({
      sourceId: id, userId: req.session.userId!, isDiagram,
      authorize: authorizeMarkup(req.session.userId!, req.session.userRole),
    });
    res.json({ ids });
  } catch (error) {
    if (!(error instanceof ImageMarkupError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
});

router.post("/articles/images/:id/markup", requireAuth, receiveMarkup, async (req, res) => {
  const id = Number(req.params.id);
  const mode = req.body?.mode;
  if (!validId(id)) {
    res.status(400).json({ error: "Invalid image id" });
    return;
  }
  if (mode !== "annotate" && mode !== "redact") {
    res.status(400).json({ error: "mode must be annotate or redact" });
    return;
  }
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  const file = files.find((item) => item.fieldname === "file");
  if (!file || !files.every(isFlatImage)) {
    res.status(400).json({ error: "Upload the flattened PNG or JPEG image" });
    return;
  }
  const copies = new Map<number, { mimeType: string; data: Buffer }>();
  for (const item of files) {
    const match = /^copy_([1-9]\d{0,9})$/.exec(item.fieldname);
    if (match) copies.set(Number(match[1]), { mimeType: item.mimetype, data: item.buffer });
  }
  try {
    const result = await saveImageMarkup({
      sourceId: id, mode, mimeType: file.mimetype, data: file.buffer, copies,
      userId: req.session.userId!, isDiagram,
      authorize: authorizeMarkup(req.session.userId!, req.session.userRole),
    });
    res.status(201).json(result);
  } catch (error) {
    if (!(error instanceof ImageMarkupError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
});

router.get("/articles/images/:id", requireAuth, async (req, res) => {
  const id = parseInt(String(req.params.id));
  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid image id" });
    return;
  }

  const [image] = await db
    .select()
    .from(articleImagesTable)
    .where(eq(articleImagesTable.id, id))
    .limit(1);

  if (!image) {
    res.status(404).json({ error: "Image not found" });
    return;
  }

  const userId = req.session.userId!;
  const userRole = req.session.userRole;

  // Before an upload is attached to an article, only its uploader or an
  // administrator may preview it.
  if (!image.articleId && userRole !== "admin" && image.uploadedById !== userId) {
    res.status(404).json({ error: "Image not found" });
    return;
  }

  if (image.articleId) {
    const [article] = await db
      .select({
        id: articlesTable.id,
        visibility: articlesTable.visibility,
        createdById: articlesTable.createdById,
        isLogEntry: articlesTable.isLogEntry,
        projectId: articlesTable.projectId,
      })
      .from(articlesTable)
      .where(eq(articlesTable.id, image.articleId))
      .limit(1);
    if (!article) {
      res.status(404).json({ error: "Image not found" });
      return;
    }

    let canAccess = userRole === "admin" || article.createdById === userId;
    if (!canAccess && article.isLogEntry) {
      canAccess = false;
    } else if (userRole !== "admin" && article.projectId !== null) {
      canAccess = false;
      const [project] = await db
        .select({ createdById: projectsTable.createdById, managerId: projectsTable.managerId })
        .from(projectsTable)
        .where(eq(projectsTable.id, article.projectId))
        .limit(1);
      if (project?.createdById === userId || project?.managerId === userId) {
        canAccess = true;
      } else {
        const userGroups = await db
          .select({ groupId: groupMembersTable.groupId })
          .from(groupMembersTable)
          .where(eq(groupMembersTable.userId, userId));
        if (userGroups.length > 0) {
          const shared = await db
            .select({ projectId: projectGroupsTable.projectId })
            .from(projectGroupsTable)
            .where(and(
              eq(projectGroupsTable.projectId, article.projectId),
              inArray(projectGroupsTable.groupId, userGroups.map((group) => group.groupId)),
            ))
            .limit(1);
          canAccess = shared.length > 0;
        }
      }
    } else if (!canAccess && article.visibility === "public") {
      canAccess = true;
    } else if (!canAccess && article.visibility === "group") {
    const articleGroups = await db
      .select({ groupId: articleGroupsTable.groupId })
      .from(articleGroupsTable)
      .where(eq(articleGroupsTable.articleId, image.articleId));
      const userGroups = await db
        .select({ groupId: groupMembersTable.groupId })
        .from(groupMembersTable)
        .where(eq(groupMembersTable.userId, userId));
      const userGroupIds = new Set(userGroups.map((group) => group.groupId));
      canAccess = articleGroups.some((group) => userGroupIds.has(group.groupId));
    }

    if (!canAccess) {
      res.status(404).json({ error: "Image not found" });
      return;
    }
  }

  const safeType = ALLOWED_IMAGE_MIME_TYPES.has(image.mimeType) ? image.mimeType : "application/octet-stream";
  const buf = Buffer.from(image.data, "base64");
  res.setHeader("Content-Type", safeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Vary", "Cookie, Authorization");
  res.send(buf);
});

export default router;
