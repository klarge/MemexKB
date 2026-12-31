ALTER TABLE "article_images" ADD COLUMN IF NOT EXISTS "lineage_id" integer;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "article_images_lineage_idx" ON "article_images" ("lineage_id");
