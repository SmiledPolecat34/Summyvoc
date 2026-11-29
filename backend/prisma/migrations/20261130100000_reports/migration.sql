-- Signalements des utilisateurs (envoyés par e-mail à l'administrateur).
CREATE TYPE "ReportType" AS ENUM ('BUG', 'TRANSCRIPTION', 'SUGGESTION', 'ACCOUNT', 'PRIVACY', 'OTHER');

CREATE TABLE "Report" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "ReportType" NOT NULL,
    "message" TEXT NOT NULL,
    "userAgent" TEXT NOT NULL DEFAULT '',
    "emailStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "emailError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Report_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Report_createdAt_idx" ON "Report"("createdAt");
CREATE INDEX "Report_userId_createdAt_idx" ON "Report"("userId", "createdAt");

ALTER TABLE "Report" ADD CONSTRAINT "Report_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
