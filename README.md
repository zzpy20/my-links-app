# My Links App

A personal bookmark manager built entirely through conversation with [Claude](https://claude.ai). Save, tag, search, and browse your links from any device — with a clean Apple-style UI running serverlessly on Cloudflare Workers + D1.

> **Built with Claude Code** — every feature in this app was designed and implemented through natural-language conversation with Claude, from the initial data model to the Safari tab importer and collections view.

## Live Demo

The public view shows non-private links: **https://public-worker.ausz.workers.dev**

The private admin interface (requires auth): **https://links.1000600.xyz**

---

## Features

### Core
- Save links with auto-fetched title, description, and thumbnail
- YouTube support via oEmbed (title, channel, thumbnail)
- Grid and list view toggle
- **Search inside saved pages** — the readable text of each page is stored when it's saved, so search covers title, description, URL, notes *and* page content. Title/notes matches come first; matches found only in the page show a highlighted snippet
- Inline notes editing
- Pagination

### Tags & Organisation
- Tag links manually (comma-separated)
- Auto-tagging rules by domain or keyword
- Tag cloud for filtering (on the All and Archive tabs)
- **Coloured tags** — each tag shows in its own soft colour on cards and list rows, always the same colour for the same tag, so tags are easy to spot. Click a tag on a card to filter by it. Pick a colour yourself in Tag Manager (or leave it on *Auto*)
- **Collections view** — every tag is also a collection (a link can be in several). Browse them with link count and last-updated date, edit a display name/description, open all links at once. Archived links are hidden behind a *Show archived* toggle and badged

### Import, Export & Safari
- **Bookmarks file import** — standard `bookmarks.html` from Safari, Chrome, Edge, Firefox, Linkwarden, Raindrop or Pinboard. Folders and `TAGS` become tags, original save dates are kept, already-saved links are skipped, and every link in a batch gets a tag like `imported-2026-11-29-1014, chrome` so a whole import can be found or removed later
- **Bookmarks file export** — download everything as a `bookmarks.html` any browser or bookmark manager can import (tags kept, archived links in an Archive folder, locked links only while unlocked)
- **Paste URLs importer** — copy tabs from Safari's address bar and paste them in bulk
- **Apple Shortcut** — one-tap shortcut saves all open Safari tabs as a tagged session (uses AppleScript + shell script via `save-safari-session.sh`)

### Management
- Archive and unarchive links
- **Pinned links** — pin a link (📌 on the card, or *Pin* for a selection) and it stays at the top of All, Archive, tag filters, search results and every collection it's in
- Soft-delete with trash/restore
- **One lock** — a locked link lives in the Locked folder and is hidden everywhere (All, Archive, search, tags, Collections) until unlocked with a second password. *Lock collection* is a shortcut: it locks every link with that tag, and any link given the tag later
- Bulk select, delete, archive, tag, export
- Re-fetch metadata on demand

### Public View
- Optional read-only public page showing non-private, non-archived links
- Toggle with `PUBLIC_ENABLED` env var

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | [Cloudflare Workers](https://workers.cloudflare.com/) (TypeScript) |
| Database | [Cloudflare D1](https://developers.cloudflare.com/d1/) (SQLite) |
| Public view | Cloudflare Workers (JavaScript) |
| Auth | Password login (`LOGIN_PASSWORD`, session cookie) + Bearer token (`API_TOKEN`) for scripts; locked folder/collections use `LOCK_PASSWORD` |
| Page text | [HTMLRewriter](https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/) (streaming), stored in D1, indexed by a [Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) every 10 min |
| UI | Vanilla JS, Apple HIG-inspired CSS, no frameworks |
| Safari automation | AppleScript + zsh + macOS Shortcuts |

---

## Project Structure

```
my-links-app/
├── worker/                  # Private admin interface (TypeScript)
│   ├── src/index.ts         # All routes + HTML rendered server-side
│   ├── src/about.html       # About page at /_about/ (no sign-in): what it is, how it runs, what to do when it isn't
│   ├── migrations/          # SQL applied by hand with `wrangler d1 execute`
│   ├── test/                # Vitest tests (run in the Workers runtime)
│   └── wrangler.jsonc       # D1 binding, custom domain, cron trigger
├── public-worker/           # Public read-only view (JavaScript)
│   ├── src/index.js
│   └── wrangler.jsonc
└── save-safari-session.sh   # Shell script called by macOS Shortcut
```

---

## Setup

### Prerequisites
- [Cloudflare account](https://dash.cloudflare.com/sign-up) (free tier works)
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/)

### 1. Create the database

```bash
npx wrangler d1 create links-db
```

Copy the `database_id` from the output and update it in both `worker/wrangler.jsonc` and `public-worker/wrangler.jsonc`.

### 2. Deploy the admin worker

```bash
cd worker
npm install
npx wrangler secret put LOGIN_PASSWORD   # password for the web login
npx wrangler secret put LOCK_PASSWORD    # second password for the Locked folder / locked collections
npx wrangler secret put API_TOKEN        # strong random token for scripts and shortcuts
npx wrangler d1 execute links-db --remote --file=migrations/page_text.sql   # page-text table for search
npx wrangler deploy
```

Run the tests with `npx vitest run`.

### 3. Deploy the public worker (optional)

```bash
cd public-worker
npm install
npx wrangler deploy
```

Set `PUBLIC_ENABLED` to `"true"` in `public-worker/wrangler.jsonc` to enable the public view.

### Free plan notes

Everything runs on Cloudflare's free tier, with two limits that shaped the design:

- **10 ms CPU per request.** Page text is read by streaming the page and stopping after 800 KB, and it's fetched *after* a save has been answered, so a heavy page can never make a save fail; at worst it gets no text.
- **5 million D1 rows read per day, shared by every database on the account.** Search runs as a single query, page text is only searched for terms of 3+ characters, and the background indexer reads its queue through an index, so an idle run reads almost nothing. Check usage with `npx wrangler d1 info links-db`.
- Page text uses a plain table rather than SQLite FTS5 because `wrangler d1 export` (the backup) can't export databases with virtual tables.

### 4. Safari Shortcut (optional)

1. Copy `save-safari-session.sh` to your Mac and fill in your `API_TOKEN` and `API_URL`
2. Make it executable: `chmod +x ~/save-safari-session.sh`
3. In the Shortcuts app, create a new shortcut with a **Run Shell Script** action: `bash /Users/yourname/save-safari-session.sh "$1"`
4. Add the shortcut to your Safari toolbar

---

## How It Was Built

This project was built from scratch using [Claude Code](https://claude.ai/code) — Anthropic's agentic coding tool. The development process included:

- Designing the database schema through conversation
- Iterating on UI features by describing what was needed in plain English
- Debugging TypeScript template literal escaping issues together
- Working through macOS Shortcuts + AppleScript quirks step by step
- Adding features like bulk operations, collections, and the Safari importer incrementally
- Comparing against [Linkwarden](https://github.com/linkwarden/linkwarden), then adding bookmarks import/export and page-text search — sized to stay within Cloudflare's free tier

The entire git history reflects the real development conversation — no code was written outside of Claude.
