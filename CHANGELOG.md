# Changelog

## 2026-11-29 — Collapsible Pinned section

### Improvements
- The *📌 Pinned* heading is a toggle: click to hide or show the pinned cards. It shows how many are pinned (and "hidden · click to show" while collapsed); the choice is remembered in this browser (`localStorage` key `pins-collapsed`)

---
## 2026-11-29 — Cards: real links, clickable tags, less clutter

### Improvements
- Only the title, the web address and the thumbnail open a link, and they are real links (right-click → Copy link, Cmd-click, middle-click work). The rest of the card no longer opens anything by accident
- Clicking a tag on a card filters by it (click again to remove); from search or the Locked tab it goes to All filtered by that tag. Tags show a hover outline, and an active filter tag is outlined
- The description is hidden when it just repeats the title (same text, part of the title, or the title plus a short suffix like "| Bunnings")
- The notes box only shows when a link has notes; a 📝 action button adds or edits them
- Fixed: tags in list view touched each other (no gap)

---
## 2026-11-29 — Tag colour picker

### New Features
- Tag Manager shows each tag in its colour, with a dot that opens a picker: *Auto* (colour from the name) or one of the 10 colours. Saved in `tag_metadata.color` (migration `worker/migrations/tag_color.sql`), so it follows the tag on rename and is cleared when the tag is removed
- `GET /tag-colors` returns `{tag: index}` (locked collections' tags only while unlocked); `POST /tag-color {tag, color}` sets it, `color: null` = Auto
- README and About page cover coloured tags, the picker, and the Archive tab's tag filter

---
## 2026-11-29 — Coloured tags

### Improvements
- Tags on cards and list rows get a colour of their own (pale background, darker text, semi-bold), picked by a stable hash of the tag name from 10 pairs that all pass 4.5:1 contrast. The filter panel's tag buttons are unchanged

---
## 2026-11-29 — Pinned links

### New Features
- 📌 button on each card pins/unpins a link; *Pin / Unpin* in the selection bar does it for several (`PATCH /links/:id/pin`, `PATCH /links/batch-pin`)
- Pinned links sort first (newest pin on top) in All, Archive, tag filters, search and Collections; the main page shows them under a *Pinned* heading
- A pin is global (not per collection), survives archiving, and doesn't affect locking
- Migration `worker/migrations/pinned.sql` adds `links.pinned_at`

---
## 2026-11-29 — Tag filter on the Archive tab

### New Features
- The Archive tab now has the same collapsible tag panel as All: it lists only tags found on archived links (with archive counts), and clicking tags filters the archive; *Clear all* resets
- `GET /tags?view=archive` returns tag counts for archived, unlocked links; `GET /links?view=archive&tags=…` applies the tag filter (previously ignored outside All)
- The filter panel uses its own tag list (`ftm`); the Manage Tags dropdown keeps using every active tag (`atm`). Selected tags that don't exist in the Archive are dropped when switching
- Switching tabs clears the tag selection, as before

---
## 2026-11-29 — Empty tags

### Bug Fixes
- **Collections listed a tag with 0 links.** A collection's settings (name, description, lock) live in `tag_metadata`, separate from links, so a locked collection whose last link was removed still showed as "0 links" (it was padded in so locked collections stay visible). Collections now never lists a tag with no links; a locked collection's padlock entry only appears while it has hidden links
- **Tag Manager couldn't remove such tags** because it only listed tags found on links. It now also lists empty tags that still have settings (grey, "0 links"; locked ones only while unlocked), deletable one by one or with *Remove all N* at the top. Deleting an empty tag clears its name, description and lock
- Tag Manager always loads fresh (`?fresh=`), so a removed or renamed tag doesn't reappear from the 20 s edge cache

---
## 2026-11-29 — One lock; archived links in Collections

### Changed

**One lock instead of two**
- Before: two separate locks shared one password — a per-link lock (Locked folder, `is_private`) and a per-tag lock (locked collection) that hid links by tag in every query. In the live data they overlapped completely (every link with a locked tag was already in the Locked folder), so the same job was being done twice by hand
- Now `links.is_private` is the only thing that hides a link. *Lock collection* is a shortcut: it sets `is_private = 1` on every link with that tag, and `enforceAutoLock()` locks any link that gets the tag later (save, batch import, edit, bulk tag, tag rename, auto-tagging rules)
- *Remove lock* on a collection needs the lock session and releases its links except those also in another locked collection
- Unlocking a single link needs the lock session (`403` otherwise) and is refused while it's in a locked collection (`409 in_locked_collection`), with an explanation in the UI
- Removed the per-locked-tag `NOT LIKE` filters from `/links` and `/tags`
- Migration `worker/migrations/single_lock.sql` (dry run on live data: 0 links change)

### Bug Fixes

**Locked links visible in Collections**
- `/collections-data` and `/collection-links` ignored the Locked folder: a locked link with an ordinary tag showed in that collection without the password (same class of leak fixed for search/Archive on 2026-09-13; not triggered in the live data). Both now leave locked links out unless unlocked; locked collections still list (padlock, no count) so they can be unlocked
- Tag Manager (`/tags-admin`) no longer lists tags that only exist on locked links while locked

### New Features

**Archived links in Collections**
- Hidden by default with a *Show archived (n)* toggle (remembered per browser); archived rows get an orange *Archived* badge; *Open all* / *Copy URLs* follow what's shown
- Sidebar shows "N links (n archived)"
- Collections page: Unlock/Lock buttons always shown; lock/unlock asks with an in-page confirmation that says what will happen

---
## 2026-11-29 — Search inside saved pages

### New Features

**Page text search**
- When a link is saved, the page's readable text (up to 30,000 chars) is stored in a new `page_text` table and searched along with title, description, URL and notes
- Results matching on title/description/URL/notes come first; links found only through page text follow, with a highlighted snippet showing where the term appears
- Extraction uses HTMLRewriter (Workers' native streaming parser) and skips scripts, styles, nav, header, footer, forms. If an unclosed tag would hide the page, it falls back to skipping only scripts/styles
- Statuses: `ok`, `empty` (fetched but not HTML / no text), `error` (blocked, 403/404, network), `pending` (queued)
- Imported, pasted and Safari-script links are queued as `pending`; a cron trigger (`*/10 * * * *`) indexes 2 per run, and the Import page has a status line plus an "Index now" button (4 parallel workers, 1 link per request)
- Refetch on a link also refreshes its page text; permanent delete / empty trash remove it
- Follow-up (same day): the first deploy hit `error code: 1102` (CPU limit — the account is on Workers Free) on heavy pages during the backfill, and the save path extracted text inline, so a heavy page could have failed the save itself. Fixed by:
  - fetching page text separately from metadata, streaming it through HTMLRewriter and stopping after 800 KB, with the strict and fallback text collected in one pass
  - indexing after the response is sent (`ctx.waitUntil`) for saves and refetches — a CPU kill can no longer fail a save; the link is just marked `error`
  - cron indexes 1 link per run
  - `/page-text/index` returns only that call's counts instead of the full status (which scans every page_text row): the first backfill read ~750k D1 rows that way. The Import page keeps a running tally and reloads the full status once at the end

### Design notes
- Plain table + `LIKE`, not FTS5: D1 can't `wrangler d1 export` databases containing virtual tables, and that export is the documented backup
- D1 rows read (free 5M/day, shared across the account): search now runs one query with `COUNT(*) OVER ()` instead of COUNT + SELECT, so each search scans links and page_text once — about the same rows read as the old two-query search. Page text is only searched for terms of 3+ characters. The cron reads the queue through an index on `status`, so an idle run reads ≤2 rows
- Migration: `worker/migrations/page_text.sql` (creates the table + index and queues every existing link)

---
## 2026-11-29 — Bookmarks file import & export

### New Features

**Bookmarks .html export** (`GET /export/bookmarks.html`)
- Standard Netscape bookmark file that Chrome, Safari, Firefox, Edge, Linkwarden, Raindrop and Pinboard can all import
- Tags kept in the `TAGS` attribute, save date in `ADD_DATE`, description in `<DD>`
- Archived links go in an `Archive` sub-folder. Locked links are included (in a `Locked` sub-folder) only while the Locked folder is unlocked. Trash is never exported
- Download button on `/import`; header tooltip now reads "Import / Export Bookmarks"

**Bookmarks .html import, rewritten**
- Folder detection walks the real `<DL>` nesting, so every folder in the path can become a tag (the old code found at most one, unreliably). Browser root containers (Bookmarks bar, Other bookmarks, Favourites, My Links, etc.) are skipped
- Reads `TAGS` (Firefox, Linkwarden, Raindrop, Pinboard, our own export), `ADD_DATE` and `<DD>` descriptions
- Options: skip links already saved, keep original save dates, import file tags
- Batch tags: extra tags added to every link in the import, pre-filled with `imported-YYYY-MM-DD-HHMM` plus a guessed source (`chrome`, `edge`, `firefox`, `safari`, `mylinks`) so each import can be found, re-tagged or bulk-deleted later. The pre-fill refreshes when another file is loaded unless the user has edited it
- Duplicate URLs in the file are merged; `javascript:`/`place:`/other non-web links ignored
- Saves through `/links/batch` in chunks of 90 instead of one metadata-fetching `POST /links` per link, so large files import in seconds. A follow-up button fetches thumbnails for just the imported links
- Log lines use `textContent` (previously bookmark titles were inserted with `innerHTML`)

**`POST /links/batch` extensions (backward compatible)**
- Optional per-item `description` and `created_at` (unix seconds; ms/µs tolerated; implausible dates ignored)
- Optional `skip_existing: true` dedupes against non-trashed links, looked up 90 URLs per query to stay under D1's 100-parameter limit
- Response now also returns `skipped` and the new row `ids`

---
## 2026-09-13 — Locked folder, tag/search leak fixes, wrangler.jsonc route fix

### New Features

**Locked folder** (renamed from "Private")
- The old Private tab was just a filter — anyone with normal app access could see it, no password required. Now genuinely password-protected, reusing the same `isUnlocked()`/cookie mechanism already used for locked collections
- Server excludes locked links entirely when not unlocked (not just hidden client-side) — the tab's count stays blank rather than leaking how many locked links exist
- Independent `LOCK_PASSWORD` secret — previously the unlock check reused `LOGIN_PASSWORD || API_TOKEN`, the same credential as the main app login, so there was no way to rotate one without rotating the other
- Manual "Lock now" button — re-locks immediately instead of waiting for the 1-hour cookie to expire
- "Make Private"/"Make Public"/"🔒 Private" wording renamed to Lock/Unlock/Locked throughout (tab label, per-link toggle, bulk toggle, badges) to match

### Bug Fixes

**Locked links leaking outside Locked folder**
- Archive's view filter never checked `is_private` — a link that was both archived and locked showed up unprotected under Archive, and was simultaneously invisible in Locked folder (which required `archived_at IS NULL`). Archive now excludes locked links, and Locked folder shows a locked link regardless of archive status, so every locked entry lives in exactly one place
- Global search wasn't filtering `is_private` at all — locked links were searchable regardless of lock state, contradicting the point of locking them. Now excluded unconditionally; the search-hint text was corrected from "Searching across All, Archive & Locked folder" to "Searching across All & Archive"

**Selection bar**
- The Lock button was hardcoded hidden whenever the Archive tab was active (and whenever everything selected was already archived, even from search) — a leftover from before archived+locked was a valid combination

**Manage Tags dropdown**
- Built its checkbox list from `GET /tags`, which deliberately excludes locked/private links so they don't leak into the All tab's filter chips — meant any tag used only on locked links had no checkbox at all, since the list didn't know it existed. Could show "No tags yet" on a selection that actually had tags. Now unions the global tag list with tags actually present on the selected links, so it always reflects the real selection regardless of which tab it's opened from

### Infrastructure

**wrangler.jsonc config drift**
- The custom domain route (`links.1000600.xyz`) was configured live via the Cloudflare dashboard but was never present in `wrangler.jsonc`. A non-interactive `wrangler deploy` silently accepted the "override remote config with local" prompt and dropped the route from the live Worker. Caught and restored within minutes; the route (plus `observability.enabled`) is now committed to the config file so this can't silently repeat on a future deploy from either session

---

## 2026-05-06 — Collections sorting, iPhone shortcut fix

### New Features

**Collections sidebar sorting**
- Four sort buttons above the collection list: Recent (default), Oldest, A–Z, Z–A
- Sorting is client-side and works together with the search filter
- "Oldest" sorts by when the first link with that tag was added (new `earliest` field returned by `/collections-data`)

### Bug Fixes

**iPhone "MY LINKS Share" shortcut**
- Was using `worker.ausz.workers.dev` (behind Cloudflare Access) → changed to `https://links.1000600.xyz/links`
- Was using CF-Access service token headers with no Bearer token → added `Authorization: Bearer <token>` header

---

## 2026-05-01 — Tag normalisation, Tag Manager, Logout, Icons & Bug Fixes

### New Features

**Logout**
- Logout button added to the header
- Uses `GET /logout` → 302 redirect to clear cookie reliably
- Session cookie changed from `SameSite=Strict` to `SameSite=Lax` so the browser bookmarklet popup works when clicked from another site

**Tag Manager panel**
- New slide-in panel (gear icon in header) to manage all tags globally
- Rename a tag across all links in one action
- Delete a tag from all links without deleting the links themselves
- Separate from the "Manage tags" action bar (which applies tags to selected links)

**Per-rule Preview Run**
- Each Auto-tag rule now has its own "Run" button
- Shows a dry-run preview of which links would be affected before applying
- Apply or cancel from the preview panel

**Trash count badge**
- Red badge on the trash icon shows how many items are in the trash
- Updates automatically after delete/restore actions

**SVG icon set**
- All header buttons replaced with Heroicons SVGs (consistent 19×19, stroke-width 1.5)
- Hover tooltips on all header buttons (0.5s delay)

**Public site tag whitelist**
- Public site now only shows links tagged `public`
- Previously showed all non-private links

### Changes

**Tag case normalisation**
- All tags are now stored lowercase — "Jobs" and "jobs" are treated as the same tag
- Normalisation applied at every write point (new links, edits, batch import, auto-tag rules, rename)
- One-time migration ran to lowercase all existing tags in the database (53 links updated, 3 tag_metadata rows updated)

**Tag rename now reflects immediately in Collections**
- Renaming a tag via Tag Manager now clears the collection's custom display name
- Previously the old display name persisted in the sidebar even after the tag key changed

### Bug Fixes

- **Collection-links missing links** — SQL query upgraded from 4 to 6 LIKE patterns; links with a tag in a middle position (e.g. `"public, github, first-batch"`) were not returned
- **Bookmarklet broken** — `SameSite=Strict` cookie was not sent on cross-origin popup navigation; fixed with `SameSite=Lax`. Bookmarklet URL also updated to `links.1000600.xyz` (not `worker.ausz.workers.dev` which requires Cloudflare Access SSO)
- **Collections lock state lost** — after tag lowercase migration, `tag_metadata` still had mixed-case tags so the lookup between links and metadata broke; fixed by migrating `tag_metadata` too
- **CF_Authorization bypass** — removed: any Cloudflare cookie previously granted admin access as a wildcard bypass

---

## 2026-04-29 — v1 Milestone

Initial feature-complete release. See README for full feature list.
