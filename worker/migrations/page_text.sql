-- Readable page text for search (one row per link). Applied with:
--   npx wrangler d1 execute links-db --remote --file=migrations/page_text.sql
-- A plain table (not FTS5) on purpose: D1 can't `wrangler d1 export` a
-- database containing virtual tables, and that export is the documented backup.
CREATE TABLE IF NOT EXISTS page_text (
  link_id INTEGER PRIMARY KEY,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,            -- pending | ok | empty | error
  fetched_at DATETIME DEFAULT (datetime('now'))
);
-- The cron reads the queue through this index, so an empty queue is ~free.
CREATE INDEX IF NOT EXISTS page_text_status ON page_text(status);
-- Queue every existing link for indexing.
INSERT OR IGNORE INTO page_text (link_id, status) SELECT id, 'pending' FROM links WHERE deleted_at IS NULL;
