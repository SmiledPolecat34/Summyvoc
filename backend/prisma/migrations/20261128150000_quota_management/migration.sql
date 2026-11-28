-- Statuses for transcriptions/jobs that are paused until a provider quota window reopens.
ALTER TYPE "RecordingStatus" ADD VALUE 'QUOTA_WAIT';
ALTER TYPE "JobStatus" ADD VALUE 'WAITING_QUOTA';

-- Rate-limit figures reported by the provider (distinguishes measured values from our own estimates).
CREATE TABLE "ProviderRateInfo" (
    "model" TEXT NOT NULL,
    "limitRequestsDay" INTEGER,
    "remainingRequestsDay" INTEGER,
    "limitTokensMinute" INTEGER,
    "remainingTokensMinute" INTEGER,
    "resetRequestsAt" TIMESTAMP(3),
    "resetTokensAt" TIMESTAMP(3),
    "lastLimitHit" TEXT,
    "lastError" TEXT,
    "lastLimitAt" TIMESTAMP(3),
    "blockedUntil" TIMESTAMP(3),
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderRateInfo_pkey" PRIMARY KEY ("model")
);
