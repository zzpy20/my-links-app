-- One lock (2026-11-29): links.is_private is the only thing that hides a link.
-- A locked collection (tag_metadata.locked = 1) now means "every link with this
-- tag is locked". Bring existing data in line once; the app keeps it that way
-- on every tag write (enforceAutoLock in src/index.ts).
--   npx wrangler d1 execute links-db --remote --file=migrations/single_lock.sql
UPDATE links SET is_private = 1
WHERE is_private = 0 AND tags IS NOT NULL AND EXISTS (
  SELECT 1 FROM tag_metadata m
  WHERE m.locked = 1
    AND (',' || replace(links.tags, ', ', ',') || ',') LIKE '%,' || replace(replace(replace(m.tag, '\', '\\'), '%', '\%'), '_', '\_') || ',%' ESCAPE '\'
);
