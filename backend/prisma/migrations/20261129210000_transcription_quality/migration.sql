-- Glossaire (aide à la reconnaissance) et mode "qualité maximale" par enregistrement.
ALTER TABLE "Recording" ADD COLUMN "glossary" TEXT NOT NULL DEFAULT '',
ADD COLUMN "highQuality" BOOLEAN NOT NULL DEFAULT false;
