UPDATE "clips" AS c
SET
  "status" = 'CANCELED',
  "output_storage_key" = NULL,
  "subtitle_storage_key" = NULL,
  "thumbnail_storage_key" = NULL,
  "output_size_bytes" = NULL,
  "rendered_at" = NULL,
  "updated_at" = CURRENT_TIMESTAMP
FROM "projects" AS p
WHERE c."project_id" = p."id"
  AND p."archived_at" IS NOT NULL;
