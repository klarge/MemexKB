import { pgTable, serial, text, timestamp, integer, primaryKey, boolean, uniqueIndex, index, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { groupsTable } from "./groups";
import { projectsTable } from "./projects";
import { policySubjectsTable } from "./policy-subjects";

export type ArticleVisibility = "personal" | "group" | "public";
export type ContentKind = "knowledge" | "policy" | "procedure";
export type ProcedureStep = { title: string; description: string };

export const articlesTable = pgTable("articles", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  // Log URLs are owner-scoped. Normal article URLs continue to use `slug`.
  logSlug: text("log_slug"),
  title: text("title").notNull(),
  content: text("content").notNull().default(""),
  kind: text("kind").$type<ContentKind>().notNull().default("knowledge"),
  policySubjectId: integer("policy_subject_id").references(() => policySubjectsTable.id, { onDelete: "restrict" }),
  procedureSteps: jsonb("procedure_steps").$type<ProcedureStep[]>().notNull().default([]),
  isLogEntry: boolean("is_log_entry").notNull().default(false),
  isStatic: boolean("is_static").notNull().default(false),
  visibility: text("visibility").$type<ArticleVisibility>().notNull().default("personal"),
  projectId: integer("project_id").references(() => projectsTable.id, {
    onDelete: "cascade",
  }),
  createdById: integer("created_by_id").references(() => usersTable.id, {
    onDelete: "set null",
  }),
  updatedById: integer("updated_by_id").references(() => usersTable.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("articles_log_owner_slug_unique")
    .on(t.createdById, t.logSlug)
    .where(sql`log_slug IS NOT NULL`),
  index("articles_project_updated_idx").on(t.projectId, t.updatedAt),
  index("articles_visibility_owner_idx").on(t.visibility, t.createdById),
]);

export const articleGroupsTable = pgTable(
  "article_groups",
  {
    articleId: integer("article_id")
      .notNull()
      .references(() => articlesTable.id, { onDelete: "cascade" }),
    groupId: integer("group_id")
      .notNull()
      .references(() => groupsTable.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.articleId, t.groupId] })],
);

export const articleLinksTable = pgTable(
  "article_links",
  {
    fromArticleId: integer("from_article_id")
      .notNull()
      .references(() => articlesTable.id, { onDelete: "cascade" }),
    toSlug: text("to_slug").notNull(),
  },
  (t) => [primaryKey({ columns: [t.fromArticleId, t.toSlug] })],
);

export const articleImagesTable = pgTable("article_images", {
  id: serial("id").primaryKey(),
  articleId: integer("article_id").references(() => articlesTable.id, { onDelete: "set null" }),
  uploadedById: integer("uploaded_by_id").references(() => usersTable.id, { onDelete: "set null" }),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  data: text("data").notNull(),
  // Root image id shared by every marked-up copy, so redaction can reach all
  // of them. Deliberately not a foreign key: the root may be cleaned up.
  lineageId: integer("lineage_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("article_images_lineage_idx").on(t.lineageId)]);

export const articleVersionsTable = pgTable("article_versions", {
  id: serial("id").primaryKey(),
  articleId: integer("article_id")
    .notNull()
    .references(() => articlesTable.id, { onDelete: "cascade" }),
  versionNumber: integer("version_number").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  policySubjectId: integer("policy_subject_id"),
  procedureSteps: jsonb("procedure_steps").$type<ProcedureStep[]>().notNull().default([]),
  // Null marks a fixed checkpoint. Existing history is never coalesced.
  autosaveStartedAt: timestamp("autosave_started_at", { withTimezone: true }),
  createdById: integer("created_by_id").references(() => usersTable.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type ArticleVersion = typeof articleVersionsTable.$inferSelect;

// ─── Tags ─────────────────────────────────────────────────────────────────────

export const tagsTable = pgTable("tags", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  color: text("color").notNull().default("#6366f1"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const articleTagsTable = pgTable(
  "article_tags",
  {
    articleId: integer("article_id")
      .notNull()
      .references(() => articlesTable.id, { onDelete: "cascade" }),
    tagId: integer("tag_id")
      .notNull()
      .references(() => tagsTable.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.articleId, t.tagId] })],
);

export type Tag = typeof tagsTable.$inferSelect;
export type ArticleTag = typeof articleTagsTable.$inferSelect;

export const editLocksTable = pgTable("edit_locks", {
  articleId: integer("article_id")
    .notNull()
    .references(() => articlesTable.id, { onDelete: "cascade" })
    .primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  lockedAt: timestamp("locked_at", { withTimezone: true }).notNull().defaultNow(),
});

export type EditLock = typeof editLocksTable.$inferSelect;

export const insertArticleSchema = createInsertSchema(articlesTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertArticle = z.infer<typeof insertArticleSchema>;
export type Article = typeof articlesTable.$inferSelect;
export type ArticleGroup = typeof articleGroupsTable.$inferSelect;
export type ArticleLink = typeof articleLinksTable.$inferSelect;
export type ArticleImage = typeof articleImagesTable.$inferSelect;
