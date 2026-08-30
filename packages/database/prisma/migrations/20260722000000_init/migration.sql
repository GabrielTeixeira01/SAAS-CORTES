-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "AuthProvider" AS ENUM ('CLERK', 'NEXTAUTH');
CREATE TYPE "ProjectStatus" AS ENUM ('ACTIVE', 'ARCHIVED');
CREATE TYPE "VideoSourceType" AS ENUM ('UPLOAD', 'URL');
CREATE TYPE "VideoStatus" AS ENUM ('UPLOADING', 'READY', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELED');
CREATE TYPE "ProcessingJobType" AS ENUM ('FULL_PIPELINE', 'TRANSCRIPTION', 'VIRAL_ANALYSIS', 'CLIP_RENDER');
CREATE TYPE "ProcessingJobStatus" AS ENUM ('QUEUED', 'ACTIVE', 'RETRYING', 'COMPLETED', 'FAILED', 'CANCELED');
CREATE TYPE "ProcessingStage" AS ENUM ('QUEUED', 'DOWNLOADING_SOURCE', 'PROBING_VIDEO', 'TRANSCRIBING', 'ANALYZING_TRANSCRIPT', 'PREPARING_CLIPS', 'RENDERING_CLIPS', 'UPLOADING_OUTPUTS', 'FINALIZING', 'COMPLETED');
CREATE TYPE "ClipStatus" AS ENUM ('SUGGESTED', 'QUEUED', 'RENDERING', 'READY', 'FAILED', 'CANCELED');
CREATE TYPE "CropMode" AS ENUM ('CENTER', 'SMART_SPEAKER');
CREATE TYPE "CaptionPosition" AS ENUM ('TOP', 'CENTER', 'BOTTOM');
CREATE TYPE "SubscriptionProvider" AS ENUM ('STRIPE');
CREATE TYPE "SubscriptionPlan" AS ENUM ('FREE', 'CREATOR', 'PRO', 'BUSINESS');
CREATE TYPE "SubscriptionStatus" AS ENUM ('INCOMPLETE', 'INCOMPLETE_EXPIRED', 'TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED', 'UNPAID', 'PAUSED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "auth_provider" "AuthProvider" NOT NULL DEFAULT 'CLERK',
    "auth_provider_user_id" TEXT,
    "email" VARCHAR(320) NOT NULL,
    "email_verified_at" TIMESTAMPTZ(3),
    "name" VARCHAR(160),
    "avatar_url" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "status" "ProjectStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "videos" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "source_type" "VideoSourceType" NOT NULL,
    "status" "VideoStatus" NOT NULL DEFAULT 'UPLOADING',
    "original_filename" VARCHAR(512),
    "source_url" TEXT,
    "source_storage_key" TEXT,
    "source_mime_type" VARCHAR(127),
    "source_size_bytes" BIGINT,
    "source_checksum_sha256" CHAR(64),
    "duration_ms" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "frame_rate" DOUBLE PRECISION,
    "audio_language" VARCHAR(16),
    "transcript_text" TEXT,
    "transcript_json" JSONB,
    "transcript_storage_key" TEXT,
    "word_count" INTEGER,
    "failure_code" VARCHAR(80),
    "failure_message" TEXT,
    "uploaded_at" TIMESTAMPTZ(3),
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "videos_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "processing_jobs" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "video_id" UUID NOT NULL,
    "type" "ProcessingJobType" NOT NULL DEFAULT 'FULL_PIPELINE',
    "status" "ProcessingJobStatus" NOT NULL DEFAULT 'QUEUED',
    "stage" "ProcessingStage" NOT NULL DEFAULT 'QUEUED',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "progress_detail" VARCHAR(255),
    "queue_name" VARCHAR(100) NOT NULL DEFAULT 'video-processing',
    "queue_job_id" VARCHAR(160),
    "priority" INTEGER NOT NULL DEFAULT 0,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "payload" JSONB,
    "result" JSONB,
    "error_code" VARCHAR(80),
    "error_message" TEXT,
    "error_stack" TEXT,
    "enqueued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "heartbeat_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "canceled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "processing_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "clips" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "video_id" UUID NOT NULL,
    "processing_job_id" UUID,
    "ordinal" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "title" VARCHAR(200),
    "hook" TEXT,
    "start_ms" INTEGER NOT NULL,
    "end_ms" INTEGER NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "viral_score" INTEGER NOT NULL,
    "justification" TEXT NOT NULL,
    "status" "ClipStatus" NOT NULL DEFAULT 'SUGGESTED',
    "crop_mode" "CropMode" NOT NULL DEFAULT 'CENTER',
    "crop_track" JSONB,
    "output_storage_key" TEXT,
    "subtitle_storage_key" TEXT,
    "thumbnail_storage_key" TEXT,
    "output_mime_type" VARCHAR(127),
    "output_size_bytes" BIGINT,
    "output_width" INTEGER NOT NULL DEFAULT 1080,
    "output_height" INTEGER NOT NULL DEFAULT 1920,
    "caption_font_family" VARCHAR(100) NOT NULL DEFAULT 'Montserrat',
    "caption_font_size" INTEGER NOT NULL DEFAULT 64,
    "caption_primary_color" CHAR(7) NOT NULL DEFAULT '#FFFFFF',
    "caption_highlight_color" CHAR(7) NOT NULL DEFAULT '#FDE047',
    "caption_outline_color" CHAR(7) NOT NULL DEFAULT '#000000',
    "caption_position" "CaptionPosition" NOT NULL DEFAULT 'BOTTOM',
    "render_settings" JSONB,
    "failure_code" VARCHAR(80),
    "failure_message" TEXT,
    "rendered_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "clips_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" "SubscriptionProvider" NOT NULL DEFAULT 'STRIPE',
    "provider_customer_id" VARCHAR(255) NOT NULL,
    "provider_subscription_id" VARCHAR(255),
    "provider_price_id" VARCHAR(255),
    "plan" "SubscriptionPlan" NOT NULL DEFAULT 'FREE',
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'INCOMPLETE',
    "monthly_minute_limit" INTEGER NOT NULL DEFAULT 0,
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "current_period_start" TIMESTAMPTZ(3),
    "current_period_end" TIMESTAMPTZ(3),
    "trial_ends_at" TIMESTAMPTZ(3),
    "cancel_at" TIMESTAMPTZ(3),
    "canceled_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "usage_periods" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "subscription_id" UUID,
    "period_start" TIMESTAMPTZ(3) NOT NULL,
    "period_end" TIMESTAMPTZ(3) NOT NULL,
    "included_seconds" INTEGER NOT NULL DEFAULT 0,
    "used_seconds" INTEGER NOT NULL DEFAULT 0,
    "reserved_seconds" INTEGER NOT NULL DEFAULT 0,
    "overage_seconds" INTEGER NOT NULL DEFAULT 0,
    "last_usage_recorded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "usage_periods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE INDEX "users_created_at_idx" ON "users"("created_at");
CREATE INDEX "users_deleted_at_idx" ON "users"("deleted_at");
CREATE UNIQUE INDEX "users_auth_provider_auth_provider_user_id_key" ON "users"("auth_provider", "auth_provider_user_id");
CREATE INDEX "projects_user_id_status_updated_at_idx" ON "projects"("user_id", "status", "updated_at");
CREATE INDEX "videos_project_id_created_at_idx" ON "videos"("project_id", "created_at");
CREATE INDEX "videos_project_id_status_idx" ON "videos"("project_id", "status");
CREATE INDEX "videos_status_created_at_idx" ON "videos"("status", "created_at");
CREATE INDEX "processing_jobs_project_id_status_created_at_idx" ON "processing_jobs"("project_id", "status", "created_at");
CREATE INDEX "processing_jobs_video_id_status_created_at_idx" ON "processing_jobs"("video_id", "status", "created_at");
CREATE INDEX "processing_jobs_status_enqueued_at_idx" ON "processing_jobs"("status", "enqueued_at");
CREATE UNIQUE INDEX "processing_jobs_queue_name_queue_job_id_key" ON "processing_jobs"("queue_name", "queue_job_id");
CREATE INDEX "clips_project_id_status_created_at_idx" ON "clips"("project_id", "status", "created_at");
CREATE INDEX "clips_video_id_start_ms_idx" ON "clips"("video_id", "start_ms");
CREATE INDEX "clips_video_id_status_idx" ON "clips"("video_id", "status");
CREATE INDEX "clips_viral_score_idx" ON "clips"("viral_score");
CREATE UNIQUE INDEX "clips_processing_job_id_ordinal_key" ON "clips"("processing_job_id", "ordinal");
CREATE UNIQUE INDEX "subscriptions_user_id_key" ON "subscriptions"("user_id");
CREATE UNIQUE INDEX "subscriptions_provider_customer_id_key" ON "subscriptions"("provider_customer_id");
CREATE UNIQUE INDEX "subscriptions_provider_subscription_id_key" ON "subscriptions"("provider_subscription_id");
CREATE INDEX "subscriptions_status_current_period_end_idx" ON "subscriptions"("status", "current_period_end");
CREATE INDEX "usage_periods_user_id_period_end_idx" ON "usage_periods"("user_id", "period_end");
CREATE INDEX "usage_periods_subscription_id_period_start_idx" ON "usage_periods"("subscription_id", "period_start");
CREATE UNIQUE INDEX "usage_periods_user_id_period_start_period_end_key" ON "usage_periods"("user_id", "period_start", "period_end");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "videos" ADD CONSTRAINT "videos_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_video_id_fkey" FOREIGN KEY ("video_id") REFERENCES "videos"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clips" ADD CONSTRAINT "clips_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clips" ADD CONSTRAINT "clips_video_id_fkey" FOREIGN KEY ("video_id") REFERENCES "videos"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clips" ADD CONSTRAINT "clips_processing_job_id_fkey" FOREIGN KEY ("processing_job_id") REFERENCES "processing_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
