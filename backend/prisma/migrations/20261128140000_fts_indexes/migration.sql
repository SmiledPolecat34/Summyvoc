-- Full-text search indexes. "searchText" is accent/case-normalised by the application
-- (same length as the original text), so no PostgreSQL extension (unaccent) is required.
CREATE INDEX "TranscriptSegment_fts_idx" ON "TranscriptSegment" USING GIN (to_tsvector('simple', "searchText"));
CREATE INDEX "Document_fts_idx" ON "Document" USING GIN (to_tsvector('simple', "searchText"));
CREATE INDEX "Recording_fts_idx" ON "Recording" USING GIN (to_tsvector('simple', "searchText"));
