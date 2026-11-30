ALTER TABLE "ChatConversation" ADD COLUMN "initialRecordingIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
UPDATE "ChatConversation" SET "initialRecordingIds" = "recordingIds";
