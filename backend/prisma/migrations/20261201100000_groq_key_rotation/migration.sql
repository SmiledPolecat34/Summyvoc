-- Consommation suivie par clé Groq (rotation de clés).
ALTER TABLE "UsageLog" ADD COLUMN "keyId" TEXT NOT NULL DEFAULT '';
CREATE INDEX "UsageLog_model_keyId_createdAt_idx" ON "UsageLog"("model", "keyId", "createdAt");
