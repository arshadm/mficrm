-- New first pipeline stage "Imported": the default for new businesses, and every existing business moves to it.
ALTER TABLE "businesses" ALTER COLUMN "stage" SET DEFAULT 'imported';

UPDATE "businesses" SET "stage" = 'imported';
