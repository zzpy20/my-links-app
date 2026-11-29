-- Pinned links: pinned_at is set while a link is pinned (newest pin first).
ALTER TABLE links ADD COLUMN pinned_at DATETIME;
