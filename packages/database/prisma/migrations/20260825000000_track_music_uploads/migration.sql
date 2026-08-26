CREATE TABLE "music_uploads" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "storage_key" TEXT NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(127) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "uploaded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "music_uploads_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "music_uploads_storage_key_key" ON "music_uploads"("storage_key");
CREATE INDEX "music_uploads_project_id_created_at_idx" ON "music_uploads"("project_id", "created_at");
CREATE INDEX "music_uploads_project_id_uploaded_at_created_at_idx" ON "music_uploads"("project_id", "uploaded_at", "created_at");

ALTER TABLE "music_uploads"
ADD CONSTRAINT "music_uploads_project_id_fkey"
FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
