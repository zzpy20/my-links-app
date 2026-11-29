import aboutHtml from './about.html';

interface Env {
	links_db: D1Database;
	API_TOKEN: string;
	LOGIN_PASSWORD?: string;
	LOCK_PASSWORD?: string;
  }

  const THUMBNAIL_BATCH_LIMIT = 10;
  const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<rect width="64" height="64" rx="14" fill="#fce7f3"/>
<path d="M25.7 36.8 20.4 42a9 9 0 0 1-12.7-12.7l7.1-7.1a9 9 0 0 1 12.7 0" fill="none" stroke="#1d1d1f" stroke-width="5" stroke-linecap="round"/>
<path d="M38.3 27.2 43.6 22a9 9 0 0 1 12.7 12.7l-7.1 7.1a9 9 0 0 1-12.7 0" fill="none" stroke="#1d1d1f" stroke-width="5" stroke-linecap="round"/>
<path d="m24 40 16-16" fill="none" stroke="#0071e3" stroke-width="5" stroke-linecap="round"/>
</svg>`;
  
  function decodeEntities(str: string): string {
	return str.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  }

  function escapeHtml(str: string): string {
	return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function getAttr(tag: string, name: string): string {
	const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i'));
	return match ? match[1].trim() : '';
  }

  function findMetaContent(html: string, attrName: string, values: string[]): string {
	const tags = html.match(/<meta\b[^>]*>/gi) || [];
	const expected = values.map((v) => v.toLowerCase());
	for (const tag of tags) {
	  const attrValue = getAttr(tag, attrName).toLowerCase();
	  if (expected.includes(attrValue)) return getAttr(tag, 'content');
	}
	return '';
  }

  function findLinkHref(html: string, relValues: string[]): string {
	const tags = html.match(/<link\b[^>]*>/gi) || [];
	const expected = relValues.map((v) => v.toLowerCase());
	for (const tag of tags) {
	  const rels = getAttr(tag, 'rel').toLowerCase().split(/\s+/).filter(Boolean);
	  if (expected.some((rel) => rels.includes(rel))) return getAttr(tag, 'href');
	}
	return '';
  }

  function isUsableImageSrc(src: string): boolean {
	const lower = src.toLowerCase();
	if (!src || lower.startsWith('data:')) return false;
	if (/\.(svg|gif)(\?|#|$)/i.test(lower)) return false;
	if (/(logo|icon|sprite|spinner|loading|placeholder|avatar|badge|pixel|tracking|\/1\/batch)/i.test(lower)) return false;
	return /\.(jpe?g|png|webp|avif)(\?|#|$)/i.test(lower);
  }

  function findPreferredImageSrc(html: string): string {
	const tags = html.match(/<img\b[^>]*>/gi) || [];
	for (const tag of tags) {
	  const id = getAttr(tag, 'id').toLowerCase();
	  const imageName = getAttr(tag, 'data-a-image-name').toLowerCase();
	  if (id !== 'landingimage' && imageName !== 'landingimage') continue;
	  const src = getAttr(tag, 'data-old-hires') || getAttr(tag, 'src');
	  if (isUsableImageSrc(src)) return src;
	}
	return '';
  }

  function findImageSrc(html: string): string {
	const tags = html.match(/<img\b[^>]*>/gi) || [];
	for (const tag of tags) {
	  const src = getAttr(tag, 'src') || getAttr(tag, 'data-src') || getAttr(tag, 'data-original');
	  if (isUsableImageSrc(src)) return src;
	}
	return '';
  }

  function resolveUrl(value: string, baseUrl: string): string {
	if (!value) return '';
	try {
	  return new URL(decodeEntities(value), baseUrl).href;
	} catch {
	  return decodeEntities(value);
	}
  }

  function cleanMetadataUrl(url: string): string {
	try {
	  const u = new URL(decodeEntities(url));
	  const amazonAsin = u.hostname.includes('amazon.') && u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
	  if (amazonAsin) {
		return `${u.protocol}//${u.hostname}/dp/${amazonAsin[1]}`;
	  }
	  const dropExact = new Set(['fbclid', 'gclid', 'dclid', 'mcid', 'ref', 'ref_', 'ascsubtag']);
	  for (const key of Array.from(u.searchParams.keys())) {
		const lower = key.toLowerCase();
		if (lower.startsWith('utm_') || dropExact.has(lower)) u.searchParams.delete(key);
	  }
	  u.hash = '';
	  return u.href;
	} catch {
	  return url;
	}
  }
  
  async function processYouTube(url: string): Promise<{ title: string; description: string; thumbnail: string } | null> {
	const match = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|m\.youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/);
	if (!match) return null;
	const videoId = match[1];
	try {
	  const res = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`);
	  const data = await res.json() as any;
	  return {
		title: data.title || 'YouTube Video',
		description: data.author_name ? `By ${data.author_name}` : '',
		thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
	  };
	} catch {
	  return { title: 'YouTube Video', description: '', thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` };
	}
  }
  
  function normalizeTags(tags: string): string {
    return tags.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean).join(', ');
  }

  // Netscape ADD_DATE is unix seconds, but some tools write ms or µs. Returns
  // SQLite's `datetime('now')` format (UTC), or null if missing/implausible.
  function bookmarkDateToSql(v: unknown): string | null {
    let n = typeof v === 'string' ? parseInt(v, 10) : typeof v === 'number' ? v : NaN;
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n > 1e14) n = n / 1e6; else if (n > 1e11) n = n / 1e3;
    const ms = Math.floor(n) * 1000;
    if (ms < Date.UTC(1990, 0, 1) || ms > Date.now() + 86400000) return null;
    return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  }

  function sqlDateToUnix(s: string | null | undefined): number {
    if (!s) return 0;
    const t = Date.parse(s.endsWith('Z') ? s : s.replace(' ', 'T') + 'Z');
    return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
  }

  // Netscape bookmark file -- the format every browser (and Linkwarden,
  // Raindrop, Pinboard) imports. Tags go in the TAGS attribute (browsers
  // ignore it, bookmark managers read it); archived/locked links get their
  // own sub-folders so they stay distinguishable after a round trip.
  function buildBookmarksFile(rows: any[]): string {
    const line = (l: any) => {
      const tags = l.tags ? normalizeTags(l.tags).split(', ').join(',') : '';
      let s = `<DT><A HREF="${escapeHtml(l.url || '')}" ADD_DATE="${sqlDateToUnix(l.created_at)}"`;
      if (tags) s += ` TAGS="${escapeHtml(tags)}"`;
      s += `>${escapeHtml(l.title || l.url || '')}</A>\n`;
      const desc = String(l.description || '').replace(/\s+/g, ' ').trim();
      if (desc) s += `<DD>${escapeHtml(desc)}\n`;
      return s;
    };
    const folder = (name: string, list: any[], indent: string) =>
      `${indent}<DT><H3>${escapeHtml(name)}</H3>\n${indent}<DL><p>\n` +
      list.map((l) => indent + '    ' + line(l)).join('') +
      `${indent}</DL><p>\n`;
    const active = rows.filter((l) => !l.archived_at && !l.is_private);
    const archived = rows.filter((l) => l.archived_at && !l.is_private);
    const locked = rows.filter((l) => l.is_private);
    let inner = active.map((l) => '        ' + line(l)).join('');
    if (archived.length) inner += folder('Archive', archived, '        ');
    if (locked.length) inner += folder('Locked', locked, '        ');
    return '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n' +
      '<!-- This is an automatically generated file. It will be read and overwritten. DO NOT EDIT! -->\n' +
      '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n' +
      '<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n' +
      `    <DT><H3>My Links</H3>\n    <DL><p>\n${inner}    </DL><p>\n</DL><p>\n`;
  }

  async function applyRules(url: string, existingTags: string, env: Env, title: string = '', caption: string = ''): Promise<string> {
	try {
	  const { results } = await env.links_db.prepare('SELECT * FROM tag_rules WHERE enabled = 1').all();
	  if (!results.length) return existingTags;
	  const domain = (() => { try { return new URL(url).hostname.replace('www.', ''); } catch { return ''; } })();
	  const urlLower = url.toLowerCase();
	  const titleLower = title.toLowerCase();
	  const captionLower = caption.toLowerCase();
	  const existing = existingTags ? existingTags.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean) : [];
	  const toAdd: string[] = [];
	  for (const rule of results as any[]) {
		if (!rule.enabled) continue;
		const patterns = rule.pattern.split(',').map((p: string) => p.trim().toLowerCase()).filter(Boolean);
		let matched = false;
		if (rule.type === 'domain') {
		  matched = patterns.some((p: string) => domain.includes(p));
		} else if (rule.type === 'keyword') {
		  matched = patterns.some((p: string) => urlLower.includes(p) || titleLower.includes(p) || captionLower.includes(p));
		}
		if (matched) {
		  const ruleTags = rule.tags.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean);
		  ruleTags.forEach((t: string) => { if (!existing.includes(t) && !toAdd.includes(t)) toAdd.push(t); });
		}
	  }
	  return [...existing, ...toAdd].join(', ');
	} catch {
	  return existingTags;
	}
  }
  
  async function fetchMetadata(url: string) {
	try {
	  const res = await fetch(url, {
		headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
		signal: AbortSignal.timeout(8000),
	  });
	  const html = await res.text();
	  const getTag = (pattern: RegExp) => { const m = html.match(pattern); return m ? m[1].trim() : ''; };
	  const title = findMetaContent(html, 'property', ['og:title']) || findMetaContent(html, 'name', ['twitter:title']) || getTag(/<title[^>]*>([^<]*)<\/title>/i) || '';
	  const description = findMetaContent(html, 'property', ['og:description']) || findMetaContent(html, 'name', ['description', 'twitter:description']) || '';
	  const thumbnail =
		findMetaContent(html, 'property', ['og:image', 'og:image:url', 'og:image:secure_url']) ||
		findMetaContent(html, 'name', ['twitter:image', 'twitter:image:src']) ||
		findPreferredImageSrc(html) ||
		findImageSrc(html) ||
		findLinkHref(html, ['apple-touch-icon', 'apple-touch-icon-precomposed', 'icon', 'shortcut']);
	  return { title: decodeEntities(title), description: decodeEntities(description), thumbnail: resolveUrl(thumbnail, url) };
	} catch {
	  return { title: '', description: '', thumbnail: '' };
	}
  }
  
  async function getMeta(url: string) {
	const yt = await processYouTube(url);
	if (yt) return yt;
	return fetchMetadata(cleanMetadataUrl(url));
  }

// Number of [background, text] pairs in TAG_COLORS (main page script).
const TAG_COLOR_COUNT = 10;
const PAGE_TEXT_MAX = 30000;
  const PAGE_TEXT_SKIP = 'title, script, style, noscript, svg, template, iframe, canvas, nav, header, footer, aside, form, button, select';
  const PAGE_TEXT_SKIP_MIN = 'title, script, style, noscript, svg, template';
  const PAGE_TEXT_SKIP_MIN_SET = new Set(PAGE_TEXT_SKIP_MIN.split(', '));
  const NAMED_ENTITIES: Record<string, string> = {
	amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
	lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·',
	copy: '©', reg: '®', trade: '™', deg: '°', times: '×', euro: '€', pound: '£', yen: '¥', cent: '¢',
  };
  // HTMLRewriter hands back text with entities still encoded.
  function decodeTextEntities(str: string): string {
	return str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
	  if (e[0] === '#') {
		const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
		return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
	  }
	  return NAMED_ENTITIES[e.toLowerCase()] ?? m;
	});
  }
  const PAGE_TEXT_BLOCK = 'p, div, li, ul, ol, dl, dt, dd, h1, h2, h3, h4, h5, h6, br, hr, table, caption, tr, td, th, section, article, main, blockquote, pre, figure, figcaption, details, summary, address';

  const PAGE_TEXT_MAX_BYTES = 800000;

  // Readable text of a page, for search. Streams the response through
  // HTMLRewriter (Workers' native parser) and stops reading after 800 KB, so
  // CPU stays low on the Free plan (10 ms per request; 1102 errors above it).
  // One pass collects two versions: "strict" skips page chrome (nav, header,
  // footer, forms); "loose" skips only script/style. Loose is used only when
  // strict found far less -- e.g. an unclosed <header> swallowed the page.
  async function extractTextFromBody(body: ReadableStream | string): Promise<string> {
	let seen = 0;
	const limited = typeof body === 'string' ? body : body.pipeThrough(new TransformStream({
	  transform(chunk: Uint8Array, ctl) {
		if (seen >= PAGE_TEXT_MAX_BYTES) { ctl.terminate(); return; }
		seen += chunk.byteLength;
		ctl.enqueue(chunk);
	  },
	}));
	let skipStrict = 0, skipLoose = 0, lenStrict = 0, lenLoose = 0;
	const strict: string[] = [], loose: string[] = [];
	const cap = PAGE_TEXT_MAX * 2;
	// One handler for both lists (PAGE_TEXT_SKIP includes every
	// PAGE_TEXT_SKIP_MIN tag): an element only keeps one onEndTag callback,
	// so two selectors registering their own would overwrite each other.
	const rw = new HTMLRewriter()
	  .on(PAGE_TEXT_SKIP, { element(e) {
		const both = PAGE_TEXT_SKIP_MIN_SET.has(e.tagName);
		skipStrict++; if (both) skipLoose++;
		const done = () => { skipStrict--; if (both) skipLoose--; };
		try { e.onEndTag(done); } catch { done(); }
	  } })
	  .on(PAGE_TEXT_BLOCK, { element() { strict.push(' '); loose.push(' '); } })
	  .onDocument({ text(t) {
		if (skipStrict === 0 && lenStrict < cap) { strict.push(t.text); lenStrict += t.text.length; }
		if (skipLoose === 0 && lenLoose < cap) { loose.push(t.text); lenLoose += t.text.length; }
	  } });
	const out = rw.transform(new Response(limited, { headers: { 'Content-Type': 'text/html' } }));
	await out.body!.pipeTo(new WritableStream());
	const clean = (parts: string[]) => decodeTextEntities(parts.join('')).replace(/\s+/g, ' ').trim();
	let text = clean(strict);
	if (text.length < 500) {
	  const fallback = clean(loose);
	  if (text.length < fallback.length * 0.25) text = fallback;
	}
	return text.slice(0, PAGE_TEXT_MAX);
  }

  // undefined = couldn't fetch (blocked, 4xx/5xx, network); '' = fetched but
  // no text (not HTML, empty page); otherwise the text.
  async function fetchPageText(url: string): Promise<string | undefined> {
	const yt = await processYouTube(url);
	if (yt) return yt.description || '';
	try {
	  const res = await fetch(cleanMetadataUrl(url), {
		headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
		signal: AbortSignal.timeout(8000),
	  });
	  const ct = res.headers.get('Content-Type') || '';
	  if (!res.ok || !res.body) { try { await res.body?.cancel(); } catch {} return undefined; }
	  if (ct && !/html/i.test(ct)) { try { await res.body.cancel(); } catch {} return ''; }
	  return await extractTextFromBody(res.body);
	} catch {
	  return undefined;
	}
  }

  // Index one link. Marked 'error' first so that if this invocation is killed
  // for CPU (1102) the link isn't left 'pending' and retried forever.
  async function indexLinkText(env: Env, id: number | string, url: string): Promise<string | undefined> {
	await pageTextStmt(env, id, undefined).run();
	const text = await fetchPageText(url);
	await pageTextStmt(env, id, text).run();
	return text;
  }

  // Store (or replace) a link's page text. status: ok | empty | error.
  function pageTextStmt(env: Env, linkId: number | string, text: string | undefined) {
	const status = text === undefined ? 'error' : text ? 'ok' : 'empty';
	return env.links_db
	  .prepare("INSERT OR REPLACE INTO page_text (link_id, body, status, fetched_at) VALUES (?, ?, ?, datetime('now'))")
	  .bind(Number(linkId), text || '', status);
  }

  // Index up to `limit` queued links (page_text.status = 'pending', newest
  // first). Reads go through the status index, so an empty queue costs ~0
  // D1 rows read -- this runs from cron every 10 minutes, and the account's
  // free 5M rows/day is shared with other apps.
  // Each link is marked 'error' *before* fetching, so a request killed by the
  // CPU/time limit mid-page isn't retried forever.
  // `slot`/`slots` let parallel callers split the queue (id % slots = slot)
  // instead of all grabbing the same newest link.
  async function indexPendingPageText(env: Env, limit: number, slot = 0, slots = 1) {
	const { results } = await env.links_db
	  .prepare("SELECT p.link_id AS id, l.url FROM page_text p JOIN links l ON l.id = p.link_id WHERE p.status = 'pending' AND l.deleted_at IS NULL AND p.link_id % ? = ? ORDER BY p.link_id DESC LIMIT ?")
	  .bind(slots, slot, limit).all();
	const counts = { processed: 0, ok: 0, empty: 0, error: 0 };
	for (const row of results as any[]) {
	  const text = await indexLinkText(env, row.id, row.url);
	  counts.processed++;
	  counts[text === undefined ? 'error' : text ? 'ok' : 'empty']++;
	}
	return counts;
  }

  // Only called from the /import page. "pending" includes links that somehow
  // have no page_text row at all; enqueueMissingPageText() queues those.
  async function pageTextStatus(env: Env) {
	const row = await env.links_db.prepare(
	  "SELECT (SELECT COUNT(*) FROM links WHERE deleted_at IS NULL) AS total, " +
	  "SUM(p.status = 'ok') AS ok, SUM(p.status = 'empty') AS empty, SUM(p.status = 'error') AS error " +
	  'FROM page_text p JOIN links l ON l.id = p.link_id WHERE l.deleted_at IS NULL'
	).first() as any;
	const total = row?.total || 0, ok = row?.ok || 0, empty = row?.empty || 0, error = row?.error || 0;
	return { total, ok, empty, error, pending: Math.max(0, total - ok - empty - error) };
  }

  async function enqueueMissingPageText(env: Env) {
	await env.links_db.prepare(
	  "INSERT OR IGNORE INTO page_text (link_id, status) SELECT id, 'pending' FROM links WHERE deleted_at IS NULL AND id NOT IN (SELECT link_id FROM page_text)"
	).run();
  }
  
  const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, DELETE, PATCH, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type',
  };
  
  function getHTML(): string {
	return `<!DOCTYPE html>
  <html lang="en">
  <head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>My Links</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="shortcut icon" href="/favicon.ico">
  <style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #f5f5f7; color: #1d1d1f; }
  header { background: white; padding: 16px 24px; border-bottom: 1px solid #e5e5e5; display: flex; gap: 12px; align-items: center; position: sticky; top: 0; z-index: 10; flex-wrap: wrap; }
  header h1 { font-size: 20px; font-weight: 700; margin-right: auto; }
  .search-wrap { position: relative; display: flex; align-items: center; }
  .search-wrap input { border: 1px solid #d2d2d7; border-radius: 10px; padding: 8px 32px 8px 14px; font-size: 14px; outline: none; background: #f5f5f7; width: 200px; }
  .search-wrap input:focus { border-color: #0071e3; background: white; }
  .search-clear { position: absolute; right: 8px; background: none; border: none; cursor: pointer; color: #aeaeb2; font-size: 16px; display: none; line-height: 1; padding: 0; }
  .view-btns { display: flex; border: 1px solid #d2d2d7; border-radius: 8px; overflow: hidden; }
  .view-btn { background: white; border: none; padding: 7px 13px; cursor: pointer; font-size: 17px; line-height: 1; }
  .view-btn.active { background: #0071e3; color: white; }
  .trash-btn { background: none; border: 1px solid #d2d2d7; border-radius: 8px; padding: 8px 10px; cursor: pointer; color: #6e6e73; display: inline-flex; align-items: center; justify-content: center; position: relative; }
  .trash-btn:hover { background: #f5f5f7; border-color: #aeaeb2; color: #1d1d1f; }
  .trash-badge { position: absolute; top: -5px; right: -5px; background: #ff3b30; color: white; border-radius: 9px; font-size: 10px; font-weight: 700; min-width: 16px; height: 16px; display: flex; align-items: center; justify-content: center; padding: 0 3px; pointer-events: none; line-height: 1; }
  .trash-btn[data-tip]::after { content: attr(data-tip); position: absolute; top: calc(100% + 8px); left: 50%; transform: translateX(-50%); background: rgba(29,29,31,0.88); color: white; padding: 5px 10px; border-radius: 6px; font-size: 12px; font-weight: 500; white-space: nowrap; opacity: 0; pointer-events: none; transition: opacity 0.12s; transition-delay: 0s; z-index: 50; }
  .trash-btn[data-tip]:hover::after { opacity: 1; transition-delay: 0.5s; }
  .tab-bar { background: white; border-bottom: 1px solid #e5e5e5; display: flex; padding: 0 24px; transition: opacity 0.2s; }
  .tab-bar.search-mode { opacity: 0.35; pointer-events: none; }
  .tab { padding: 12px 20px; font-size: 14px; font-weight: 600; color: #6e6e73; cursor: pointer; border-bottom: 3px solid transparent; margin-bottom: -1px; display: flex; align-items: center; gap: 6px; user-select: none; }
  .tab:hover { color: #1d1d1f; }
  .tab.active { color: #0071e3; border-bottom-color: #0071e3; }
  .tab-count { background: #e5e5ea; color: #6e6e73; border-radius: 10px; padding: 1px 7px; font-size: 11px; font-weight: 700; }
  .tab.active .tab-count { background: #0071e3; color: white; }
  .search-hint { padding: 8px 24px; font-size: 12px; color: #6e6e73; background: #f5f5f7; border-bottom: 1px solid #e5e5e5; display: none; }
  .search-hint.visible { display: block; }
  .src-badge-archive { background: #ff9500; color: white; border-radius: 6px; padding: 2px 7px; font-size: 10px; font-weight: 700; display: inline-block; margin-left: 4px; vertical-align: middle; }
  .src-badge-private { background: #5856d6; color: white; border-radius: 6px; padding: 2px 7px; font-size: 10px; font-weight: 700; display: inline-block; margin-left: 4px; vertical-align: middle; }
  .tag-panel { background: white; border-bottom: 1px solid #e5e5e5; }
  .tag-panel-header { display: flex; align-items: center; gap: 8px; padding: 10px 24px; cursor: pointer; user-select: none; }
  .tag-panel-header .lbl { font-size: 13px; font-weight: 600; color: #6e6e73; }
  .tag-panel-header .tcnt { background: #0071e3; color: white; border-radius: 10px; padding: 1px 7px; font-size: 11px; }
  .tag-panel-header .tico { margin-left: auto; font-size: 12px; color: #aeaeb2; }
  .tag-cloud { display: flex; gap: 8px; padding: 0 24px 12px; flex-wrap: wrap; }
  .tag-cloud.hidden { display: none; }
  .tag-btn { background: #f0f0f5; border: 2px solid transparent; border-radius: 20px; padding: 4px 12px; font-size: 13px; cursor: pointer; color: #1d1d1f; }
  .tag-btn:hover { border-color: #0071e3; }
  .tag-btn.active { background: #0071e3; color: white; border-color: #0071e3; }
  .tfi { padding: 4px 24px 10px; font-size: 12px; color: #6e6e73; display: flex; align-items: center; gap: 8px; }
  .ctb { font-size: 12px; color: #0071e3; background: none; border: none; cursor: pointer; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; padding: 16px 24px 24px; }
  .card { background: white; border-radius: 14px; overflow: hidden; box-shadow: 0 1px 4px rgba(0,0,0,0.08); position: relative; }
  .card:hover { box-shadow: 0 4px 16px rgba(0,0,0,0.12); }
  .card.unread { border-left: 3px solid #0071e3; }
  .cthumb { width: 100%; height: 160px; object-fit: cover; display: block; background: #e5e5e5; }
  .cnoimg { width: 100%; height: 160px; background: linear-gradient(135deg, #667eea, #764ba2); display: flex; align-items: center; justify-content: center; font-size: 40px; color: white; }
  .cbody { padding: 14px; }
  .ctitle { font-size: 15px; font-weight: 600; line-height: 1.4; margin-bottom: 4px; }
  .cdesc { font-size: 13px; color: #6e6e73; line-height: 1.4; margin-bottom: 8px; }
  .nbox { font-size: 13px; color: #3a3a3c; background: #f5f5f7; border-radius: 8px; padding: 6px 10px; margin-bottom: 8px; min-height: 32px; cursor: pointer; white-space: pre-wrap; word-break: break-word; border: 1px solid transparent; }
  .nbox:hover { border-color: #d2d2d7; }
  .nph { color: #aeaeb2; }
  .curl { display: block; font-size: 12px; color: #0071e3; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; margin-bottom: 8px; text-decoration: none; max-width: 100%; width: fit-content; }
  .curl:hover, .lurl:hover { text-decoration: underline; }
  .tlink { color: inherit; text-decoration: none; }
  .tlink:hover { color: #0071e3; text-decoration: underline; }
  .cimglink, .limglink { display: block; flex-shrink: 0; }
  .tag.clk { cursor: pointer; transition: box-shadow .12s, filter .12s; }
  .tag.clk:hover { filter: brightness(0.95); box-shadow: inset 0 0 0 1px currentColor; }
  .tag.clk.on { box-shadow: inset 0 0 0 1.5px currentColor; }
  .ltags { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
  .ctags { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 4px; align-items: center; }
  .tag { background: #f0f0f5; border-radius: 6px; padding: 2px 8px; font-size: 11px; font-weight: 600; color: #6e6e73; }
  .cdate { font-size: 11px; color: #aeaeb2; }
  .rbadge { position: absolute; top: 8px; left: 8px; background: #34c759; color: white; border-radius: 10px; padding: 2px 8px; font-size: 11px; font-weight: 600; }
  .cact { position: absolute; top: 8px; right: 8px; display: none; gap: 4px; }
  .card:hover .cact, .li:hover .cact { display: flex; }
  .abtn { background: rgba(0,0,0,0.55); color: white; border: none; border-radius: 50%; width: 28px; height: 28px; cursor: pointer; font-size: 13px; display: flex; align-items: center; justify-content: center; }
  .list { display: flex; flex-direction: column; gap: 10px; padding: 16px 24px 24px; }
  .li { background: white; border-radius: 12px; box-shadow: 0 1px 4px rgba(0,0,0,0.08); display: flex; gap: 14px; align-items: flex-start; padding: 14px; position: relative; }
  .li:hover { box-shadow: 0 4px 12px rgba(0,0,0,0.12); }
  .li.unread { border-left: 3px solid #0071e3; }
  .lthumb { width: 80px; height: 80px; object-fit: cover; border-radius: 8px; flex-shrink: 0; display: block; }
  .lnoimg { width: 80px; height: 80px; border-radius: 8px; flex-shrink: 0; background: linear-gradient(135deg, #667eea, #764ba2); display: flex; align-items: center; justify-content: center; font-size: 28px; color: white; }
  .lcon { flex: 1; min-width: 0; }
  .ltitle { font-size: 15px; font-weight: 600; margin-bottom: 4px; }
  .ldesc { font-size: 13px; color: #6e6e73; margin-bottom: 6px; }
  .tsnip { font-size: 12px; color: #6e6e73; background: #fffbea; border-radius: 6px; padding: 5px 8px; margin-bottom: 8px; line-height: 1.45; word-break: break-word; }
  .tsnip mark { background: #ffe066; color: #1d1d1f; border-radius: 2px; padding: 0 1px; }
  .lmeta { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 4px; }
  .lurl { font-size: 12px; color: #0071e3; text-decoration: none; }
  .ldate { font-size: 11px; color: #aeaeb2; }
  .li .cact { top: 10px; right: 10px; }
  .empty { text-align: center; padding: 80px 24px; color: #aeaeb2; }
  .locked-folder-panel { text-align: center; padding: 80px 24px; color: #6e6e73; }
  .locked-folder-panel .lf-icon { font-size: 40px; margin-bottom: 12px; }
  .locked-folder-panel .lf-msg { font-size: 15px; font-weight: 500; color: #1d1d1f; margin-bottom: 4px; }
  .locked-folder-panel .lf-sub { font-size: 13px; margin-bottom: 16px; }
  .sel-bar { position: sticky; top: 57px; z-index: 9; background: #0071e3; color: white; padding: 10px 24px; display: none; align-items: center; gap: 12px; flex-wrap: wrap; }
  .sel-bar.visible { display: flex; }
  .sel-info { font-size: 14px; font-weight: 600; }
  .sel-clear { background: none; color: rgba(255,255,255,0.8); border: none; font-size: 13px; cursor: pointer; margin-left: auto; }
  .sel-delete { background: #ff3b30; color: white; border: none; border-radius: 8px; padding: 6px 14px; font-size: 13px; cursor: pointer; font-weight: 600; }
  .sel-archive { background: #ff9500; color: white; border: none; border-radius: 8px; padding: 6px 14px; font-size: 13px; cursor: pointer; font-weight: 600; }
  .sel-restore { background: #34c759; color: white; border: none; border-radius: 8px; padding: 6px 14px; font-size: 13px; cursor: pointer; font-weight: 600; }
  .sel-private { background: rgba(255,255,255,0.2); color: white; border: 1px solid rgba(255,255,255,0.5); border-radius: 8px; padding: 6px 14px; font-size: 13px; cursor: pointer; }
  .sel-all-btn { background: rgba(255,255,255,0.2); color: white; border: 1px solid rgba(255,255,255,0.5); border-radius: 8px; padding: 6px 14px; font-size: 13px; cursor: pointer; }
  .sel-export { background: white; color: #0071e3; border: none; border-radius: 8px; padding: 6px 14px; font-size: 13px; cursor: pointer; font-weight: 700; }
  .sel-export:hover { background: #e8f1fb; }
  .tag-mgr-btn { background: white; color: #0071e3; border: none; border-radius: 8px; padding: 6px 14px; font-size: 13px; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 6px; }
  .tag-mgr-wrap { position: relative; }
  .tag-dropdown { position: absolute; top: calc(100% + 8px); left: 0; background: white; border-radius: 12px; box-shadow: 0 8px 32px rgba(0,0,0,0.18); min-width: 260px; z-index: 999; overflow: hidden; }
  .tag-dropdown-header { padding: 10px 14px 6px; font-size: 12px; font-weight: 600; color: #6e6e73; text-transform: uppercase; letter-spacing: 0.5px; }
  .tag-dropdown-list { max-height: 240px; overflow-y: auto; padding: 4px 0; }
  .tag-dd-item { display: flex; align-items: center; gap: 10px; padding: 8px 14px; cursor: pointer; transition: background 0.1s; }
  .tag-dd-item:hover { background: #f5f5f7; }
  .tag-dd-item input[type=checkbox] { width: 16px; height: 16px; accent-color: #0071e3; cursor: pointer; flex-shrink: 0; }
  .tag-dd-item label { font-size: 14px; cursor: pointer; flex: 1; color: #1d1d1f; }
  .tag-dd-item .tag-count { font-size: 11px; color: #aeaeb2; }
  .tag-dropdown-footer { padding: 8px 14px 12px; border-top: 1px solid #f0f0f0; margin-top: 4px; }
  .tag-dd-input { width: 100%; border: 1px solid #d2d2d7; border-radius: 8px; padding: 7px 12px; font-size: 14px; outline: none; }
  .tag-dd-input:focus { border-color: #0071e3; }
  .tag-dd-add { width: 100%; margin-top: 6px; background: #0071e3; color: white; border: none; border-radius: 8px; padding: 7px; font-size: 13px; cursor: pointer; font-weight: 600; }
  .li-cb-wrap { display: flex; align-items: center; justify-content: center; width: 44px; min-height: 44px; flex-shrink: 0; cursor: pointer; margin: -14px 0 -14px -14px; padding: 14px 8px 14px 14px; }
  .li-cb { width: 22px; height: 22px; cursor: pointer; flex-shrink: 0; accent-color: #0071e3; pointer-events: none; }
  .li.selected { background: #f0f6ff; border-left: 3px solid #0071e3; }
  .sel-bar.visible ~ #con .li .cact { display: none !important; }
  .pager { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 16px 24px; flex-wrap: wrap; }
  .pbtn { background: white; border: 1px solid #d2d2d7; border-radius: 8px; padding: 6px 14px; font-size: 13px; cursor: pointer; }
  .pbtn:hover:not(:disabled) { border-color: #0071e3; color: #0071e3; }
  .pbtn.active { background: #0071e3; color: white; border-color: #0071e3; }
  .pbtn:disabled { opacity: 0.4; cursor: default; }
  .pinfo { font-size: 13px; color: #6e6e73; }
  .ppsel { border: 1px solid #d2d2d7; border-radius: 8px; padding: 6px 10px; font-size: 13px; outline: none; background: white; cursor: pointer; }
  .mo { position: fixed; inset: 0; background: rgba(0,0,0,0.4); z-index: 100; display: flex; align-items: center; justify-content: center; }
  .md { background: white; border-radius: 16px; padding: 24px; width: 90%; max-width: 500px; box-shadow: 0 8px 32px rgba(0,0,0,0.18); max-height: 90vh; overflow-y: auto; }
  .md h3 { font-size: 17px; font-weight: 700; margin-bottom: 4px; }
  .murl { font-size: 12px; color: #0071e3; margin-bottom: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .md label { font-size: 13px; color: #6e6e73; display: block; margin-bottom: 4px; margin-top: 12px; }
  .md input[type=text] { width: 100%; border: 1px solid #d2d2d7; border-radius: 10px; padding: 8px 14px; font-size: 14px; outline: none; background: #f5f5f7; }
  .md input[type=text]:focus { border-color: #0071e3; background: white; }
  .md textarea { width: 100%; border: 1px solid #d2d2d7; border-radius: 10px; padding: 10px 14px; font-size: 14px; font-family: inherit; resize: vertical; min-height: 80px; outline: none; }
  .md textarea:focus { border-color: #0071e3; }
  .tprev { width: 100%; height: 120px; object-fit: cover; border-radius: 8px; margin-top: 8px; display: block; }
  .tprev.hidden { display: none; }
  .rfbtn { background: #f5f5f7; border: 1px solid #d2d2d7; border-radius: 8px; padding: 6px 12px; font-size: 13px; cursor: pointer; margin-top: 8px; width: 100%; text-align: left; }
  .dropz { border: 1.5px dashed #d2d2d7; border-radius: 8px; padding: 14px; margin-top: 8px; text-align: center; font-size: 13px; color: #6e6e73; transition: border-color .15s, background .15s; outline: none; }
  .dropz.drag { border-color: #0071e3; background: #f0f7ff; }
  .dropz:focus { border-color: #0071e3; background: #f0f7ff; }
  .dropz.busy { color: #0071e3; }
  .dzbrowse { font-size: 12px; color: #6e6e73; text-align: center; margin-top: 6px; }
  .dzbrowse .dzlink { color: #0071e3; text-decoration: underline; cursor: pointer; }
  .mbtns { display: flex; gap: 10px; justify-content: flex-end; margin-top: 16px; }
  .bcancel { background: #f5f5f7; border: none; border-radius: 10px; padding: 8px 18px; font-size: 14px; cursor: pointer; }
  .bsave { background: #0071e3; color: white; border: none; border-radius: 10px; padding: 8px 18px; font-size: 14px; cursor: pointer; }
  .bdel { background: #ff3b30; color: white; border: none; border-radius: 10px; padding: 8px 18px; font-size: 14px; cursor: pointer; margin-right: auto; }
  .bxdanger { background: #ff3b30; color: white; border: none; border-radius: 10px; padding: 8px 18px; font-size: 14px; cursor: pointer; }
  .cfmsg { font-size: 14px; color: #1d1d1f; line-height: 1.4; margin: 0; }
  .rpanel { position: fixed; inset: 0; background: rgba(0,0,0,0.5); z-index: 200; display: none; align-items: flex-start; justify-content: center; padding-top: 40px; }
  .rpanel.open { display: flex; }
  .rbox { background: white; border-radius: 16px; width: 90%; max-width: 640px; max-height: 80vh; display: flex; flex-direction: column; box-shadow: 0 8px 32px rgba(0,0,0,0.2); overflow: hidden; }
  .rhead { display: flex; align-items: center; padding: 16px 20px; border-bottom: 1px solid #e5e5e5; }
  .rhead-title { font-size: 18px; font-weight: 700; }
  .rhead-sub { font-size: 13px; color: #6e6e73; margin-left: 8px; }
  .rhead-close { margin-left: auto; background: none; border: none; font-size: 20px; cursor: pointer; color: #6e6e73; }
  .rlist { overflow-y: auto; padding: 12px 16px; flex: 1; }
  .ritem { display: flex; align-items: flex-start; flex-wrap: wrap; gap: 6px 10px; padding: 10px 12px; background: #f5f5f7; border-radius: 10px; margin-bottom: 8px; }
  .ritem.disabled { opacity: 0.5; }
  .rtype { background: #0071e3; color: white; border-radius: 6px; padding: 2px 8px; font-size: 11px; font-weight: 600; flex-shrink: 0; margin-top: 2px; }
  .rtype.keyword { background: #34c759; }
  .rpattern { font-size: 14px; font-weight: 600; flex: 1; min-width: 120px; word-break: break-word; }
  .rtags { font-size: 12px; color: #6e6e73; width: 100%; padding-left: 2px; }
  .rtoggle { background: none; border: 1px solid #d2d2d7; border-radius: 6px; padding: 3px 8px; font-size: 12px; cursor: pointer; }
  .rdel { background: none; border: none; color: #ff3b30; font-size: 16px; cursor: pointer; padding: 0 4px; }
  .redit { background: none; border: none; color: #0071e3; font-size: 14px; cursor: pointer; padding: 0 4px; }
  .radd { padding: 16px; border-top: 1px solid #e5e5e5; }
  .radd h4 { font-size: 14px; font-weight: 600; margin-bottom: 10px; color: #1d1d1f; }
  .radd-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .rselect { border: 1px solid #d2d2d7; border-radius: 8px; padding: 8px 10px; font-size: 14px; outline: none; background: white; cursor: pointer; }
  .rinput { border: 1px solid #d2d2d7; border-radius: 8px; padding: 8px 12px; font-size: 14px; outline: none; flex: 1; min-width: 120px; }
  .rinput:focus { border-color: #0071e3; }
  .radd-btn { background: #0071e3; color: white; border: none; border-radius: 8px; padding: 8px 16px; font-size: 14px; cursor: pointer; font-weight: 600; white-space: nowrap; }
  .rempty { text-align: center; padding: 40px; color: #aeaeb2; font-size: 14px; }
  .rrun-item { background: none; border: none; color: #34c759; font-size: 14px; cursor: pointer; padding: 0 4px; }
  .rprev { border-top: 1px solid #e5e5e5; overflow-y: auto; max-height: 280px; }
  .rprev-header { display: flex; align-items: center; justify-content: space-between; padding: 10px 16px; background: #f0faf3; border-bottom: 1px solid #c6eed1; position: sticky; top: 0; }
  .rprev-header span { font-size: 13px; font-weight: 600; color: #1d1d1f; }
  .rprev-item { padding: 9px 16px; border-bottom: 1px solid #f5f5f7; }
  .rprev-title { font-size: 13px; font-weight: 500; color: #1d1d1f; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rprev-tags { font-size: 12px; margin-top: 2px; }
  .rprev-old { color: #6e6e73; }
  .rprev-new { color: #1a8d3f; font-weight: 600; }
  .rprev-more { padding: 10px 16px; font-size: 12px; color: #aeaeb2; text-align: center; }
  .rprev-empty { padding: 20px 16px; font-size: 13px; color: #6e6e73; text-align: center; }
  .tgpanel { position: fixed; inset: 0; background: rgba(0,0,0,0.5); z-index: 200; display: none; align-items: flex-start; justify-content: center; padding-top: 40px; }
  .tgpanel.open { display: flex; }
  .tgbox { background: white; border-radius: 16px; width: 90%; max-width: 520px; max-height: 80vh; display: flex; flex-direction: column; box-shadow: 0 8px 32px rgba(0,0,0,0.2); overflow: hidden; }
  .tghead { display: flex; align-items: center; padding: 16px 20px; border-bottom: 1px solid #e5e5e5; }
  .tghead-title { font-size: 18px; font-weight: 700; }
  .tghead-sub { font-size: 13px; color: #6e6e73; margin-left: 8px; }
  .tghead-close { margin-left: auto; background: none; border: none; font-size: 20px; cursor: pointer; color: #6e6e73; }
  .tglist { overflow-y: auto; flex: 1; }
  .tgrow { display: flex; align-items: center; padding: 10px 16px; border-bottom: 1px solid #f5f5f7; gap: 8px; }
  .tgrow:last-child { border-bottom: none; }
  .tgname { font-size: 14px; font-weight: 500; flex: 1; }
  .tgcount { font-size: 12px; color: #aeaeb2; white-space: nowrap; }
  .tgchip { display: inline-block; border-radius: 6px; padding: 2px 9px; font-size: 13px; font-weight: 600; }
  .tgrow-empty .tgchip { opacity: .55; }
  .tgcolbtn { width: 18px; height: 18px; border-radius: 50%; border: 2px solid white; box-shadow: 0 0 0 1px #d2d2d7; cursor: pointer; padding: 0; flex-shrink: 0; }
  .tgpal { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 16px 12px; background: #fafafc; border-bottom: 1px solid #f5f5f7; }
  .tgsw { width: 34px; height: 26px; border-radius: 6px; border: 2px solid transparent; font-size: 11px; font-weight: 700; cursor: pointer; }
  .tgsw.on, .tgsw-auto.on { box-shadow: 0 0 0 2px white, 0 0 0 4px #1d1d1f; }
  .tgsw-auto { height: 26px; border-radius: 6px; border: 1px solid #d2d2d7; background: white; color: #1d1d1f; font-size: 11px; font-weight: 600; padding: 0 10px; cursor: pointer; }
  .tgrow-empty .tgname { color: #aeaeb2; font-style: italic; }
  .tgemptybar { display: flex; align-items: center; justify-content: space-between; gap: 10px; background: #fff8e6; border-radius: 8px; padding: 8px 12px; margin-bottom: 8px; font-size: 13px; color: #6e6e73; }
  .tgclean { background: #ff3b30; color: white; border: none; border-radius: 7px; padding: 5px 12px; font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap; }
  .tgedit { background: none; border: none; color: #0071e3; font-size: 14px; cursor: pointer; padding: 0 4px; }
  .tgdel { background: none; border: none; color: #ff3b30; font-size: 14px; cursor: pointer; padding: 0 4px; }
  .tginput { border: 1px solid #0071e3; border-radius: 6px; padding: 5px 9px; font-size: 14px; outline: none; flex: 1; min-width: 0; }
  .tgempty { text-align: center; padding: 40px; color: #aeaeb2; font-size: 14px; }
  .tpanel { position: fixed; inset: 0; background: rgba(0,0,0,0.5); z-index: 200; display: none; align-items: flex-start; justify-content: center; padding-top: 40px; }
  .tpanel.open { display: flex; }
  .tbox { background: white; border-radius: 16px; width: 90%; max-width: 700px; max-height: 80vh; display: flex; flex-direction: column; box-shadow: 0 8px 32px rgba(0,0,0,0.2); }
  .thead { display: flex; align-items: center; padding: 16px 20px; border-bottom: 1px solid #e5e5e5; }
  .thead-title { font-size: 18px; font-weight: 700; }
  .thead-sub { font-size: 13px; color: #6e6e73; margin-left: 8px; }
  .thead-close { margin-left: auto; background: none; border: none; font-size: 20px; cursor: pointer; color: #6e6e73; }
  .tlist { overflow-y: auto; padding: 12px 16px; flex: 1; }
  .ti { display: flex; gap: 12px; align-items: flex-start; padding: 10px 0; border-bottom: 1px solid #f0f0f0; }
  .ti-thumb { width: 56px; height: 56px; object-fit: cover; border-radius: 8px; flex-shrink: 0; }
  .ti-noimg { width: 56px; height: 56px; border-radius: 8px; flex-shrink: 0; background: linear-gradient(135deg,#667eea,#764ba2); display: flex; align-items: center; justify-content: center; font-size: 22px; color: white; }
  .ti-info { flex: 1; min-width: 0; }
  .ti-title { font-size: 14px; font-weight: 600; margin-bottom: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ti-url { font-size: 12px; color: #0071e3; margin-bottom: 2px; }
  .ti-date { font-size: 11px; color: #aeaeb2; }
  .ti-acts { display: flex; gap: 6px; flex-shrink: 0; align-items: center; }
  .trestore { background: #34c759; color: white; border: none; border-radius: 8px; padding: 6px 12px; font-size: 12px; cursor: pointer; font-weight: 600; }
  .tdelete { background: #ff3b30; color: white; border: none; border-radius: 8px; padding: 6px 12px; font-size: 12px; cursor: pointer; font-weight: 600; }
  .pin-sec { font-size: 12px; font-weight: 600; color: #6e6e73; text-transform: uppercase; letter-spacing: .04em; padding: 14px 24px 0; }
  .pin-tog { display: flex; align-items: center; gap: 6px; background: none; border: none; cursor: pointer; font-family: inherit; text-align: left; }
  .pin-tog:hover { color: #1d1d1f; }
  .pin-caret { display: inline-block; width: 10px; font-size: 11px; }
  .pin-n { background: #e5e5ea; color: #3a3a3c; border-radius: 9px; padding: 1px 7px; font-size: 11px; letter-spacing: 0; }
  .pin-hint { text-transform: none; letter-spacing: 0; font-weight: 400; color: #aeaeb2; }
  .pinned .ctitle::before, .pinned .ltitle::before { content: '\\1F4CC  '; }
  .priv-badge { background: #5856d6; color: white; border-radius: 6px; padding: 2px 8px; font-size: 11px; font-weight: 700; display: inline-block; }
  </style>
  </head>
  <body>
  <header>
	<h1>My Links</h1>
	<div class="search-wrap">
	  <input type="text" id="search" placeholder="Search..." oninput="dbs()">
	  <button class="search-clear" id="sclear" onclick="clearSearch()">&#x2715;</button>
	</div>
	<div class="view-btns">
	  <button class="view-btn active" id="btn-grid" onclick="setView('grid')">&#9783;</button>
	  <button class="view-btn" id="btn-list" onclick="setView('list')">&#9776;</button>
	</div>
	<button class="trash-btn" onclick="openTrash()" data-tip="Trash"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="19" height="19"><path stroke-linecap="round" stroke-linejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0"/></svg><span id="trash-badge" class="trash-badge" style="display:none"></span></button>
	<button class="trash-btn" onclick="openRules()" data-tip="Auto-tag Rules"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="19" height="19"><path stroke-linecap="round" stroke-linejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z"/><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/></svg></button>
	<button class="trash-btn" onclick="openTagPanel()" data-tip="Tag Manager"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="19" height="19"><path stroke-linecap="round" stroke-linejoin="round" d="M9.568 3H5.25A2.25 2.25 0 0 0 3 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 0 0 5.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 0 0 9.568 3Z"/><path stroke-linecap="round" stroke-linejoin="round" d="M6 6h.008v.008H6V6Z"/></svg></button>
	<button class="trash-btn" onclick="location.href='/import'" data-tip="Import / Export Bookmarks" style="color:#0071e3;border-color:#0071e3;"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="19" height="19"><path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5"/></svg></button>
	<button class="trash-btn" onclick="location.href='/collections'" data-tip="Collections" style="color:#5856d6;border-color:#5856d6;"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="19" height="19"><path stroke-linecap="round" stroke-linejoin="round" d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z"/></svg></button>
	<button class="trash-btn" onclick="doLogout()" data-tip="Lock / Log out" style="color:#ff3b30;border-color:#ff3b30;"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="19" height="19"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z"/></svg></button>
  </header>
  <div class="tab-bar" id="tab-bar">
	<div class="tab active" id="tab-all" onclick="switchTab('all')">&#128279; All <span class="tab-count" id="cnt-all">0</span></div>
	<div class="tab" id="tab-archive" onclick="switchTab('archive')">&#128230; Archive <span class="tab-count" id="cnt-archive">0</span></div>
	<div class="tab" id="tab-private" onclick="switchTab('private')">&#128274; Locked folder <span class="tab-count" id="cnt-private"></span></div>
  </div>
  <button id="btn-lock-now" onclick="lockLockedFolder()" style="display:none;margin:8px 0 0;background:#e8e8ed;color:#1d1d1f;border:none;border-radius:8px;padding:6px 14px;font-size:13px;font-weight:600;cursor:pointer;">&#128274; Lock now</button>
  <div class="search-hint" id="search-hint">&#128269; Searching titles, notes and saved page text across All &amp; Archive</div>
  <div class="tag-panel" id="tag-panel">
	<div class="tag-panel-header" onclick="ttp()">
	  <span class="lbl">TAGS</span>
	  <span class="tcnt" id="tcnt">0</span>
	  <span class="tico" id="tico">&#9650;</span>
	</div>
	<div class="tag-cloud" id="tcloud"></div>
	<div class="tfi" id="tfi" style="display:none">
	  Filtering: <span id="tlbl"></span>
	  <button class="ctb" onclick="clrT()">Clear all</button>
	</div>
  </div>
  <div class="sel-bar" id="sel-bar">
	<button class="sel-all-btn" onclick="selAll()">&#9745; Select All</button>
	<button class="sel-all-btn" onclick="deselAll()">&#9744; Deselect All</button>
	<span class="sel-info" id="sel-info">0 selected</span>
	<div class="tag-mgr-wrap">
	  <button class="tag-mgr-btn" onclick="toggleTagMgr()">&#127991; Manage Tags &#9660;</button>
	  <div class="tag-dropdown" id="tag-dropdown" style="display:none">
		<div class="tag-dropdown-header">Tags</div>
		<div class="tag-dropdown-list" id="tag-dd-list"></div>
		<div class="tag-dropdown-footer">
		  <input type="text" class="tag-dd-input" id="tag-dd-new" placeholder="New tag..." onkeydown="if(event.key==='Enter')addNewTag()">
		  <button class="tag-dd-add" onclick="addNewTag()">+ Add New Tag</button>
		</div>
	  </div>
	</div>
		<button class="sel-archive" id="btn-sel-archive" onclick="archiveSelected()">&#128230; Archive Selected</button>
		<button class="sel-restore" id="btn-sel-restore" onclick="restoreSelected()" style="display:none">&#8617; Restore Selected</button>
		<button class="sel-private" id="btn-private" onclick="togglePrivateSelected()">&#128274; Lock</button>
		<button class="sel-export" id="btn-sel-pin" onclick="pinSelected()">&#128204; Pin</button>
		<button class="sel-export" onclick="refetchMissingThumbnails()">&#8635; Fetch Thumbnails</button>
		<button class="sel-export" onclick="viewSelected()">&#128065; View Selected</button>
		<button class="sel-export" onclick="exportLinks()">&#8681; Export</button>
		<button class="sel-delete" onclick="deleteSelected()">&#128465; Delete Selected</button>
		<button class="sel-clear" onclick="clearSel()">&#x2715; Cancel</button>
  </div>
  <div id="con"></div>
  <div id="pager"></div>
  <div id="mr"></div>
  <div class="rpanel" id="rpanel">
	<div class="rbox">
	  <div class="rhead">
		<span class="rhead-title">&#9881; Auto-tag Rules</span>
		<span class="rhead-sub">Applied when saving new links</span>
		<button class="rhead-close" onclick="closeRules()">&#x2715;</button>
	  </div>
	  <div class="rlist" id="rlist"></div>
	  <div class="rprev" id="rprev" style="display:none"></div>
	  <div class="radd">
		<h4>Add New Rule</h4>
		<div class="radd-row">
		  <select class="rselect" id="r-type">
			<option value="domain">Domain</option>
			<option value="keyword">Keyword</option>
		  </select>
		  <input type="text" class="rinput" id="r-pattern" placeholder="e.g. bunnings.com.au, amazon.com">
		  <span style="font-size:13px;color:#6e6e73;">&#8594; tags:</span>
		  <input type="text" class="rinput" id="r-tags" placeholder="e.g. shopping, tools, buy">
		  <button class="radd-btn" onclick="addRule()">+ Add</button>
		</div>
	  </div>
	</div>
  </div>
  <div class="tpanel" id="tpanel">
	<div class="tbox">
	  <div class="thead">
		<span class="thead-title">&#128465; Trash</span>
		<span class="thead-sub">Deleted items can be restored</span>
		<div style="margin-left:auto;display:flex;gap:8px;align-items:center;">
		  <button class="trestore" onclick="restoreAll()">&#8617; Restore All</button>
		  <button class="tdelete" onclick="deleteAll()">&#128465; Empty Trash</button>
		  <button class="thead-close" onclick="closeTrash()">&#x2715;</button>
		</div>
	  </div>
	  <div class="tlist" id="tlist"></div>
	</div>
  </div>
  <div class="tgpanel" id="tgpanel">
	<div class="tgbox">
	  <div class="tghead">
		<span class="tghead-title">&#127991; Tag Manager</span>
		<span class="tghead-sub">Rename or remove tags</span>
		<button class="tghead-close" onclick="closeTagPanel()">&#x2715;</button>
	  </div>
	  <div class="tglist" id="tglist"></div>
	</div>
  </div>
  <script>
  var cv = (function() { try { return localStorage.getItem('viewMode') === 'list' ? 'list' : 'grid'; } catch (e) { return 'grid'; } })();
  // atm = every tag on active links (Manage Tags dropdown); ftm = the tags
  // shown in the filter panel for the current tab (All or Archive).
  var cl = [], st, at = [], tpo = true, atm = {}, ftm = {}, curPage = 1, perPage = 50, curSearch = '';
  function tagPanelTab() { return curTab === 'all' || curTab === 'archive'; }
  var selectedIds = new Set();
  var curPasteHandler = null;
  var curConfirmResolve = null;
  var curTab = 'all';
  
  function switchTab(tab, tags) {
	curTab = tab;
	curPage = 1;
	curSearch = '';
	selectedIds.clear();
	document.getElementById('search').value = '';
	document.getElementById('sclear').style.display = 'none';
	at = tags ? tags.slice() : [];
	document.getElementById('tfi').style.display = 'none';
	if (at.length) { document.getElementById('tfi').style.display = 'flex'; document.getElementById('tlbl').textContent = at.join(', '); }
	document.getElementById('tab-bar').classList.remove('search-mode');
	document.getElementById('search-hint').classList.remove('visible');
	['all','archive','private'].forEach(function(t) {
	  document.getElementById('tab-' + t).classList.toggle('active', t === tab);
	});
	document.getElementById('tag-panel').style.display = tagPanelTab() ? '' : 'none';
	document.getElementById('btn-sel-archive').style.display = tab === 'archive' ? 'none' : '';
	document.getElementById('btn-sel-restore').style.display = tab === 'archive' ? '' : 'none';
	updateSelBar();
	load('', 1);
	if (tagPanelTab()) { ftm = {}; renderTags(ftm); loadTags(); }
  }
  
  function ttp() {
	tpo = !tpo;
	document.getElementById('tcloud').classList.toggle('hidden', !tpo);
	document.getElementById('tico').innerHTML = tpo ? '&#9650;' : '&#9660;';
  }
  
  function setView(v) {
	cv = v;
	try { localStorage.setItem('viewMode', v); } catch (e) {}
	document.getElementById('btn-grid').classList.toggle('active', v === 'grid');
	document.getElementById('btn-list').classList.toggle('active', v === 'list');
	render(cl);
  }
  
  function load(s, page, bust) {
	if (s !== undefined) curSearch = s;
	if (page !== undefined) curPage = page;
	var p = new URLSearchParams();
	if (curSearch) p.set('search', curSearch);
	if (at.length && tagPanelTab()) p.set('tags', at.join(','));
	p.set('page', String(curPage));
	p.set('perPage', String(perPage));
	var isSearchMode = curSearch.trim().length > 0;
	p.set('view', isSearchMode ? (curTab === 'private' ? 'private' : 'search') : curTab);
	if (bust) p.set('_t', String(Date.now()));
	fetch('/links?' + p).then(function(r) { return r.json(); }).then(function(d) {
	  var lockBtn = document.getElementById('btn-lock-now');
	  if (curTab === 'private' && d.locked) {
		cl = [];
		renderLockedFolder();
		renderPager(0);
		document.getElementById('cnt-private').textContent = '';
		lockBtn.style.display = 'none';
		return;
	  }
	  cl = d.results;
	  render(d.results);
	  renderPager(d.total);
	  if (!isSearchMode) document.getElementById('cnt-' + curTab).textContent = d.total;
	  lockBtn.style.display = (curTab === 'private' && !isSearchMode) ? '' : 'none';
	});
  }

  function renderLockedFolder() {
	var c = document.getElementById('con');
	c.innerHTML = '<div class="locked-folder-panel">'
	  + '<div class="lf-icon">&#128274;</div>'
	  + '<div class="lf-msg">This folder is locked</div>'
	  + '<div class="lf-sub">Unlock to view its links</div>'
	  + '<button style="background:#0071e3;color:#fff;border:none;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:600;cursor:pointer;" onclick="unlockLockedFolder()">&#128275; Unlock</button>'
	  + '</div>';
  }

  function lockLockedFolder() {
	fetch('/lock', {method:'POST'}).then(function(){ load('', 1); });
  }

  function unlockLockedFolder() {
	var pw = prompt('Enter your password to unlock:');
	if (!pw) return;
	fetch('/unlock', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({password:pw})})
	.then(function(r){ return r.json(); })
	.then(function(d){
	  if (d.ok) { load('', 1); }
	  else { alert('Wrong password.'); }
	});
  }
  
  function loadTags() {
	var archive = curTab === 'archive';
	fetch('/tags').then(function(r) { return r.json(); }).then(function(d) {
	  atm = d;
	  if (!archive) { ftm = d; renderTags(d); }
	});
	if (archive) {
	  fetch('/tags?view=archive').then(function(r) { return r.json(); }).then(function(d) {
		if (curTab !== 'archive') return;
		ftm = d; renderTags(d);
		// Drop selected tags that no longer exist in the Archive.
		var kept = at.filter(function(t){ return d[t]; });
		if (kept.length !== at.length) { at = kept; if (!at.length) document.getElementById('tfi').style.display = 'none'; load(undefined, 1); }
	  });
	}
  }
  
  function renderTags(d) {
	var ks = Object.keys(d);
	document.getElementById('tcnt').textContent = ks.length;
	var c = document.getElementById('tcloud');
	c.innerHTML = '';
	ks.sort().forEach(function(t) {
	  var b = document.createElement('button');
	  b.className = 'tag-btn' + (at.indexOf(t) >= 0 ? ' active' : '');
	  b.textContent = t + ' (' + d[t] + ')';
	  b.onclick = function() { togT(t); };
	  c.appendChild(b);
	});
  }
  
  function togT(t) {
	var i = at.indexOf(t);
	if (i >= 0) at.splice(i, 1); else at.push(t);
	renderTags(ftm);
	var fi = document.getElementById('tfi');
	if (at.length) { fi.style.display = 'flex'; document.getElementById('tlbl').textContent = at.join(', '); }
	else fi.style.display = 'none';
	load(undefined, 1);
  }
  
  // Clicking a tag on a card filters by it (a second click removes it).
  // Search and the Locked tab have no tag filter, so leave them for All.
  function filterByTag(t) {
	var searching = curSearch.trim().length > 0;
	if (!tagPanelTab()) { switchTab('all', [t]); window.scrollTo({top: 0, behavior: 'smooth'}); return; }
	if (searching) {
	  document.getElementById('search').value = '';
	  document.getElementById('sclear').style.display = 'none';
	  document.getElementById('tab-bar').classList.remove('search-mode');
	  document.getElementById('search-hint').classList.remove('visible');
	  document.getElementById('tag-panel').style.display = '';
	  curSearch = '';
	  if (at.indexOf(t) < 0) at.push(t);
	  renderTags(ftm); showTagFilter();
	  load('', 1);
	} else {
	  togT(t);
	}
	window.scrollTo({top: 0, behavior: 'smooth'});
  }
  function showTagFilter() {
	var fi = document.getElementById('tfi');
	if (at.length) { fi.style.display = 'flex'; document.getElementById('tlbl').textContent = at.join(', '); }
	else fi.style.display = 'none';
  }
  document.getElementById('con').addEventListener('click', function(e) {
	var el = e.target.closest ? e.target.closest('.tag.clk') : null;
	if (!el) return;
	e.stopPropagation();
	filterByTag(el.getAttribute('data-tag'));
  });

  function clrT() {
	at = []; renderTags(ftm);
	document.getElementById('tfi').style.display = 'none';
	load(undefined, 1);
  }
  
  function dbs() {
	var val = document.getElementById('search').value;
	document.getElementById('sclear').style.display = val ? 'block' : 'none';
	var isSearchMode = val.trim().length > 0;
	document.getElementById('tab-bar').classList.toggle('search-mode', isSearchMode);
	document.getElementById('search-hint').classList.toggle('visible', isSearchMode);
	document.getElementById('tag-panel').style.display = isSearchMode ? 'none' : (tagPanelTab() ? '' : 'none');
	clearTimeout(st);
	st = setTimeout(function() { load(val, 1); }, 300);
  }
  
  function clearSearch() {
	document.getElementById('search').value = '';
	document.getElementById('sclear').style.display = 'none';
	document.getElementById('tab-bar').classList.remove('search-mode');
	document.getElementById('search-hint').classList.remove('visible');
	document.getElementById('tag-panel').style.display = tagPanelTab() ? '' : 'none';
	load('', 1);
  }
  
  function renderPager(total) {
	var pager = document.getElementById('pager');
	var totalPages = Math.ceil(total / perPage);
	if (totalPages <= 1) { pager.innerHTML = ''; return; }
	var html = '<div class="pager">';
	html += '<button class="pbtn" onclick="load(undefined,' + Math.max(1, curPage-1) + ')"' + (curPage <= 1 ? ' disabled' : '') + '>&#8249; Prev</button>';
	for (var i = 1; i <= totalPages; i++) {
	  if (i === 1 || i === totalPages || (i >= curPage-2 && i <= curPage+2)) {
		html += '<button class="pbtn' + (i === curPage ? ' active' : '') + '" onclick="load(undefined,' + i + ')">' + i + '</button>';
	  } else if (i === curPage-3 || i === curPage+3) {
		html += '<span class="pinfo">...</span>';
	  }
	}
	html += '<button class="pbtn" onclick="load(undefined,' + Math.min(totalPages, curPage+1) + ')"' + (curPage >= totalPages ? ' disabled' : '') + '>Next &#8250;</button>';
	html += '<span class="pinfo">' + total + ' links</span>';
	html += '<select class="ppsel" onchange="perPage=parseInt(this.value);load(undefined,1)">';
	[50,100,200].forEach(function(n) { html += '<option value="' + n + '"' + (perPage === n ? ' selected' : '') + '>' + n + ' per page</option>'; });
	html += '</select></div>';
	pager.innerHTML = html;
  }
  
  // Shops often repeat the title as the description: hide it when it adds
  // nothing (same text, contained in the title, or title + a short suffix).
  function normText(x) { return (x || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
  function sameText(title, desc) {
	var a = normText(title), b = normText(desc);
	if (!a || !b) return false;
	return a === b || a.indexOf(b) >= 0 || (b.indexOf(a) === 0 && b.length - a.length <= 20);
  }

  function dom(url) { try { return new URL(url).hostname; } catch(e) { return url; } }
  
  function fmtDate(s) {
	return new Date(s.endsWith('Z') ? s : s + 'Z').toLocaleString('en-AU', {day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Australia/Brisbane'});
  }
  
  function mkTags(tags) {
	var a = tags ? tags.split(',').filter(function(t) { return t.trim(); }) : [];
	var h = '';
	a.forEach(function(t) {
	  t = t.trim();
	  var c = tagColor(t), on = at.indexOf(t) >= 0 && tagPanelTab() && !curSearch.trim();
	  h += '<span class="tag clk' + (on ? ' on' : '') + '" data-tag="' + esc(t) + '" title="' + (on ? 'Remove filter' : 'Show links tagged ' + esc(t)) + '" style="background:' + c[0] + ';color:' + c[1] + '">' + esc(t) + '</span>';
	});
	return h;
  }
  // Same tag, same colour, everywhere: a stable hash picks a soft
  // background + darker text pair (all pairs pass 4.5:1 contrast).
  var TAG_COLORS = [
	['#e3efff','#0058b8'], ['#e2f6e9','#16733a'], ['#efe7fd','#6b3fc4'], ['#fff0e0','#a14a06'],
	['#fde7f0','#b0285f'], ['#def5f5','#0f6e67'], ['#fde8e8','#b42318'], ['#e7eafd','#3646b8'],
	['#eef5dc','#4a6610'], ['#f5ece4','#83522d']
  ];
  var TAG_COLOR_NAMES = ['Blue','Green','Purple','Orange','Pink','Teal','Red','Indigo','Olive','Brown'];
  var tagColorPick = {}; // {tag: index} chosen in Tag Manager (GET /tag-colors)
  function tagColorIndex(t) {
	var k = t.toLowerCase();
	if (tagColorPick[k] !== undefined && TAG_COLORS[tagColorPick[k]]) return tagColorPick[k];
	var h = 0;
	for (var i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) >>> 0;
	return h % TAG_COLORS.length;
  }
  function tagColor(t) { return TAG_COLORS[tagColorIndex(t)]; }
  function loadTagColors() {
	return fetch('/tag-colors?fresh=' + Date.now()).then(function(r) { return r.json(); }).then(function(d) {
	  tagColorPick = d || {};
	  if (cl && cl.length) render(cl);
	}).catch(function() {});
  }
  
  function mkImgLink(l, grid) {
	var a = document.createElement('a');
	a.href = l.url; a.target = '_blank'; a.rel = 'noopener';
	a.className = grid ? 'cimglink' : 'limglink';
	a.tabIndex = -1;
	a.appendChild(mkImg(l.thumbnail, grid));
	return a;
  }
  function mkImg(thumb, grid) {
	if (thumb) {
	  var img = document.createElement('img');
	  img.className = grid ? 'cthumb' : 'lthumb';
	  img.src = thumb; img.loading = 'lazy';
	  img.onerror = function() { this.style.display = 'none'; };
	  return img;
	}
	var d = document.createElement('div');
	d.className = grid ? 'cnoimg' : 'lnoimg';
	d.textContent = String.fromCodePoint(128279);
	return d;
  }
  
  function mkNotes(notes, id) {
	var d = document.createElement('div');
	d.className = 'nbox';
	d.onclick = function(e) { e.stopPropagation(); openNotes(id); };
	if (notes && notes.trim()) { d.textContent = notes; }
	else { var s = document.createElement('span'); s.className = 'nph'; s.textContent = 'Add notes...'; d.appendChild(s); }
	return d;
  }
  
  function mkActions(l) {
	var div = document.createElement('div');
	div.className = 'cact';
	var btns = [
	  { title: 'Copy Link', icon: '&#128279;', fn: function() { navigator.clipboard.writeText(l.url); } },
	  { title: 'Edit', icon: '&#9998;', fn: function() { openEdit(l.id); } },
	  { title: l.read ? 'Unread' : 'Read', icon: '&#10003;', fn: function() { togRead(l.id, l.read ? 0 : 1); } },
	  { title: l.pinned_at ? 'Unpin' : 'Pin', icon: '&#128204;', fn: function() { togPin(l.id, l.pinned_at ? 0 : 1); } },
	  { title: (l.notes && l.notes.trim()) ? 'Edit notes' : 'Add notes', icon: '&#128221;', fn: function() { openNotes(l.id); } },
	];
	var isArchived = !!l.archived_at;
	var isPrivate = !!l.is_private;
	var showRestore = (curTab === 'archive') || (curSearch && curSearch.trim() && isArchived);
	if (showRestore) {
	  btns.push({ title: 'Restore', icon: '&#8617;', fn: function() { unarchiveLink(l.id); } });
	} else {
	  btns.push({ title: isPrivate ? 'Unlock' : 'Lock', icon: isPrivate ? '&#128275;' : '&#128274;', fn: function() { togPrivate(l.id, isPrivate ? 0 : 1); } });
	  btns.push({ title: 'Archive', icon: '&#128230;', fn: function() { archiveLink(l.id); } });
	}
	btns.push({ title: 'Delete', icon: '&#x2715;', fn: function() { delLink(l.id); } });
	btns.forEach(function(b) {
	  var btn = document.createElement('button');
	  btn.className = 'abtn'; btn.title = b.title; btn.innerHTML = b.icon;
	  btn.onclick = function(e) {
		e.stopPropagation(); b.fn();
		if (b.title === 'Copy Link') {
		  var orig = btn.innerHTML;
		  btn.innerHTML = '&#10003;';
		  setTimeout(function() { btn.innerHTML = orig; }, 1000);
		}
	  };
	  div.appendChild(btn);
	});
	return div;
  }
  
  var pinCollapsed = false;
  try { pinCollapsed = localStorage.getItem('pins-collapsed') === '1'; } catch (e) {}
  function render(links) {
	var c = document.getElementById('con');
	if (!links.length) { c.innerHTML = '<div class="empty"><p>No links found.</p></div>'; return; }
	var wrap = document.createElement('div');
	wrap.className = cv === 'grid' ? 'grid' : 'list';
	var hasPinned = links.some(function(l) { return !!l.pinned_at; });
	var pinnedWrap = null;
	if (hasPinned) {
	  pinnedWrap = document.createElement('div');
	  pinnedWrap.className = cv === 'grid' ? 'grid' : 'list';
	}
	links.forEach(function(l) {
	  var isGrid = cv === 'grid';
	  var card = document.createElement('div');
	  card.className = (isGrid ? 'card' : 'li') + (!l.read ? ' unread' : '') + (selectedIds.has(l.id) ? ' selected' : '');
	  if (!isGrid) {
		var cbWrap = document.createElement('div');
		cbWrap.className = 'li-cb-wrap';
		cbWrap.onclick = (function(id) { return function(e) {
		  e.stopPropagation();
		  var isChecked = !selectedIds.has(id);
		  toggleSel(id, isChecked);
		  var cb = cbWrap.querySelector('.li-cb');
		  if (cb) cb.checked = isChecked;
		}; })(l.id);
		var cb = document.createElement('input');
		cb.type = 'checkbox'; cb.className = 'li-cb';
		cb.dataset.id = String(l.id); cb.checked = selectedIds.has(l.id);
		cbWrap.appendChild(cb);
		card.appendChild(cbWrap);
	  }
	  card.appendChild(mkActions(l));
	  if (l.read && isGrid) { var rb = document.createElement('div'); rb.className = 'rbadge'; rb.textContent = 'Read'; card.appendChild(rb); }
	  card.appendChild(mkImgLink(l, isGrid));
	  var body = document.createElement('div');
	  body.className = isGrid ? 'cbody' : 'lcon';
	  var title = document.createElement('div');
	  title.className = isGrid ? 'ctitle' : 'ltitle';
	  var tl = document.createElement('a'); tl.className = 'tlink';
	  tl.href = l.url; tl.target = '_blank'; tl.rel = 'noopener';
	  tl.textContent = l.title || l.url;
	  title.appendChild(tl);
	  if (curSearch && curSearch.trim()) {
		if (l.archived_at) {
		  var sb = document.createElement('span'); sb.className = 'src-badge-archive'; sb.textContent = '📦 Archive'; title.appendChild(sb);
		} else if (l.is_private) {
		  var sb2 = document.createElement('span'); sb2.className = 'src-badge-private'; sb2.textContent = '🔒 Locked'; title.appendChild(sb2);
		}
	  }
	  body.appendChild(title);
	  if (l.description && !sameText(l.title, l.description)) {
		var desc = document.createElement('div'); desc.className = isGrid ? 'cdesc' : 'ldesc';
		desc.textContent = l.description.length > 200 ? l.description.slice(0, 200) + '…' : l.description;
		desc.title = l.description;
		body.appendChild(desc);
	  }
	  if (l.text_snip && curSearch && curSearch.trim()) {
		// Found only via the saved page text: show where, with the term marked.
		var sn = document.createElement('div'); sn.className = 'tsnip';
		sn.title = 'Matched in the page text';
		var raw = l.text_snip, q = curSearch.trim(), pos = raw.toLowerCase().indexOf(q.toLowerCase());
		sn.appendChild(document.createTextNode('📄 …'));
		if (pos >= 0) {
		  sn.appendChild(document.createTextNode(raw.slice(0, pos)));
		  var mk = document.createElement('mark'); mk.textContent = raw.slice(pos, pos + q.length); sn.appendChild(mk);
		  sn.appendChild(document.createTextNode(raw.slice(pos + q.length) + '…'));
		} else {
		  sn.appendChild(document.createTextNode(raw + '…'));
		}
		body.appendChild(sn);
	  }
	  if (l.notes && l.notes.trim()) body.appendChild(mkNotes(l.notes, l.id));
	  var tgh = mkTags(l.tags);
	  var dateStr = fmtDate(l.created_at);
	  if (isGrid) {
		var u = document.createElement('a'); u.className = 'curl'; u.href = l.url; u.target = '_blank'; u.rel = 'noopener'; u.title = l.url; u.textContent = dom(l.url); body.appendChild(u);
		var td = document.createElement('div'); td.className = 'ctags';
		if (tgh) td.innerHTML = tgh;
		if (l.is_private) { var pb = document.createElement('span'); pb.className = 'priv-badge'; pb.textContent = '\uD83D\uDD12 Locked'; td.appendChild(pb); }
		if (tgh || l.is_private) body.appendChild(td);
		var dt = document.createElement('div'); dt.className = 'cdate'; dt.textContent = dateStr; body.appendChild(dt);
	  } else {
		var meta = document.createElement('div'); meta.className = 'lmeta';
		var u2 = document.createElement('a'); u2.className = 'lurl'; u2.href = l.url; u2.target = '_blank'; u2.rel = 'noopener'; u2.title = l.url; u2.textContent = dom(l.url); meta.appendChild(u2);
		var td2 = document.createElement('div'); td2.className = 'ltags';
		if (tgh) td2.innerHTML = tgh;
		if (l.is_private) { var pb2 = document.createElement('span'); pb2.className = 'priv-badge'; pb2.textContent = '\uD83D\uDD12 Locked'; td2.appendChild(pb2); }
		if (tgh || l.is_private) meta.appendChild(td2);
		var dt2 = document.createElement('span'); dt2.className = 'ldate'; dt2.textContent = dateStr; meta.appendChild(dt2);
		body.appendChild(meta);
	  }
	  card.appendChild(body);
	  if (l.pinned_at) card.classList.add('pinned');
	  (l.pinned_at && pinnedWrap ? pinnedWrap : wrap).appendChild(card);
	});
	c.innerHTML = '';
	if (pinnedWrap) {
	  var nPinned = pinnedWrap.children.length;
	  var ph = document.createElement('button'); ph.type = 'button'; ph.className = 'pin-sec pin-tog';
	  ph.setAttribute('aria-expanded', pinCollapsed ? 'false' : 'true');
	  ph.title = pinCollapsed ? 'Show pinned links' : 'Hide pinned links';
	  ph.innerHTML = '<span class="pin-caret">' + (pinCollapsed ? '&#9656;' : '&#9662;') + '</span> &#128204; Pinned <span class="pin-n">' + nPinned + '</span>' + (pinCollapsed ? ' <span class="pin-hint">hidden &middot; click to show</span>' : '');
	  ph.onclick = function() { pinCollapsed = !pinCollapsed; try { localStorage.setItem('pins-collapsed', pinCollapsed ? '1' : '0'); } catch (e) {} render(cl); };
	  c.appendChild(ph);
	  if (pinCollapsed) pinnedWrap.style.display = 'none';
	  c.appendChild(pinnedWrap);
	  if (wrap.children.length) { var oh = document.createElement('div'); oh.className = 'pin-sec'; oh.textContent = 'Everything else'; c.appendChild(oh); }
	}
	c.appendChild(wrap);
  }
  
  function showM(html) {
	document.getElementById('mr').innerHTML = '<div class="mo" onclick="clsM()"><div class="md" onclick="event.stopPropagation()">' + html + '</div></div>';
  }
  function clsM() {
	document.getElementById('mr').innerHTML = '';
	if (curPasteHandler) { document.removeEventListener('paste', curPasteHandler); curPasteHandler = null; }
	if (curConfirmResolve) { var r = curConfirmResolve; curConfirmResolve = null; r(false); }
  }
  function confirmModal(msg, opts) {
	opts = opts || {};
	return new Promise(function(resolve) {
	  curConfirmResolve = resolve;
	  showM('<h3>' + esc(opts.title || 'Confirm') + '</h3><p class="cfmsg">' + esc(msg) + '</p>' +
		'<div class="mbtns"><button class="bcancel" id="cfNo">Cancel</button><button class="' + (opts.danger ? 'bxdanger' : 'bsave') + '" id="cfYes">' + esc(opts.okLabel || 'OK') + '</button></div>');
	  document.getElementById('cfNo').onclick = function() { clsM(); };
	  document.getElementById('cfYes').onclick = function() { curConfirmResolve = null; resolve(true); clsM(); };
	});
  }

  function openNotes(id) {
	var l = cl.find(function(x) { return x.id === id; });
	if (!l) return;
	showM('<h3>Notes</h3><div class="murl">' + esc(l.url) + '</div><textarea id="ni" placeholder="Add notes...">' + esc(l.notes || '') + '</textarea><div class="mbtns"><button class="bcancel" onclick="clsM()">Cancel</button><button class="bsave" onclick="saveN(' + id + ')">Save</button></div>');
	setTimeout(function() { var e = document.getElementById('ni'); if (e) e.focus(); }, 50);
  }
  function saveN(id) {
	var n = document.getElementById('ni').value;
	fetch('/links/' + id + '/notes', {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({notes:n})}).then(function() {
	  clsM(); cl.forEach(function(x) { if (x.id === id) x.notes = n; }); render(cl);
	});
  }
  
  function openEdit(id) {
	var l = cl.find(function(x) { return x.id === id; });
	if (!l) return;
	var tv = l.thumbnail || '';
	var tphtml = tv ? '<img id="tp" class="tprev" src="' + esc(tv) + '">' : '<img id="tp" class="tprev hidden" src="">';
	showM('<h3>Edit Link</h3><div class="murl">' + esc(l.url) + '</div>' +
	  '<label>Tags (comma separated)</label><input type="text" id="et" value="' + esc(l.tags || '') + '">' +
	  '<label>Caption</label><input type="text" id="ec" value="' + esc(l.description || '') + '">' +
	  '<label>Thumbnail URL</label><input type="text" id="eth" value="' + esc(tv) + '" oninput="pvT()" placeholder="https://...">' +
	  tphtml +
	  '<div class="dropz" id="edz" tabindex="0">Drop an image here, or click here and press &#8984;V to paste</div>' +
	  '<div class="dzbrowse">or <span class="dzlink" id="edzb">browse for a file&hellip;</span></div>' +
	  '<input type="file" id="efile" accept="image/*" style="display:none">' +
	  '<button class="rfbtn" onclick="rfetch(' + id + ')">&#8635; Re-fetch title &amp; thumbnail</button>' +
	  '<div class="mbtns"><button class="bdel" onclick="delLink(' + id + ')">Delete</button><button class="bdel" style="background:#ff9500" onclick="archiveLink(' + id + ')">&#128230; Archive</button><button class="bcancel" onclick="clsM()">Cancel</button><button class="bsave" onclick="saveE(' + id + ')">Save</button></div>');
	setTimeout(function() {
	  var e = document.getElementById('et'); if (e) e.focus();
	  var fi = document.getElementById('efile');
	  var dz = document.getElementById('edz');
	  var dzb = document.getElementById('edzb');
	  if (fi) fi.onchange = function() { if (fi.files && fi.files[0]) handleImageFile(fi.files[0]); };
	  if (dzb) dzb.onclick = function() { if (fi) fi.click(); };
	  if (dz) {
		dz.ondragover = function(e) { e.preventDefault(); dz.className = 'dropz drag'; };
		dz.ondragleave = function() { dz.className = 'dropz'; };
		dz.ondrop = function(e) {
		  e.preventDefault(); dz.className = 'dropz';
		  if (e.dataTransfer.files && e.dataTransfer.files[0]) handleImageFile(e.dataTransfer.files[0]);
		};
	  }
	  if (curPasteHandler) document.removeEventListener('paste', curPasteHandler);
	  curPasteHandler = function(e) {
		var items = (e.clipboardData && e.clipboardData.items) || [];
		for (var i = 0; i < items.length; i++) {
		  if (items[i].type && items[i].type.indexOf('image/') === 0) {
			e.preventDefault();
			handleImageFile(items[i].getAsFile());
			break;
		  }
		}
	  };
	  document.addEventListener('paste', curPasteHandler);
	}, 50);
  }
  function handleImageFile(file) {
	if (!file || file.type.indexOf('image/') !== 0) return;
	if (file.size > 15 * 1024 * 1024) { alert('Image is too large (max 15MB).'); return; }
	var dz = document.getElementById('edz');
	if (dz) { dz.textContent = 'Compressing...'; dz.className = 'dropz busy'; }
	var url = URL.createObjectURL(file);
	var img = new Image();
	img.onload = function() {
	  URL.revokeObjectURL(url);
	  var maxW = 480;
	  var scale = Math.min(1, maxW / img.width);
	  var w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
	  var canvas = document.createElement('canvas');
	  canvas.width = w; canvas.height = h;
	  canvas.getContext('2d').drawImage(img, 0, 0, w, h);
	  var dataUrl = canvas.toDataURL('image/jpeg', 0.75);
	  var eth = document.getElementById('eth');
	  if (eth) { eth.value = dataUrl; pvT(); }
	  if (dz) { dz.textContent = 'Image ready — click Save to apply'; dz.className = 'dropz'; }
	};
	img.onerror = function() {
	  URL.revokeObjectURL(url);
	  if (dz) { dz.textContent = 'Could not read that image — try another file'; dz.className = 'dropz'; }
	};
	img.src = url;
  }
  function pvT() {
	var v = document.getElementById('eth').value;
	var img = document.getElementById('tp');
	if (!img) return;
	if (v) { img.src = v; img.className = 'tprev'; } else img.className = 'tprev hidden';
  }
  function rfetch(id) {
	var b = document.querySelector('.rfbtn'); if (b) b.textContent = 'Fetching...';
	fetch('/links/' + id + '/refetch', {method:'POST'}).then(function(r) { return r.json(); }).then(function(d) {
	  if (d.thumbnail) { document.getElementById('eth').value = d.thumbnail; pvT(); }
	  if (d.title) { cl.forEach(function(x) { if (x.id === id) x.title = d.title; }); }
	  if (b) b.textContent = (d.thumbnail || d.title) ? 'Done! Click Save to apply.' : 'Nothing found';
	});
  }
  function saveE(id) {
	var t = document.getElementById('et').value, c = document.getElementById('ec').value, th = document.getElementById('eth').value;
	fetch('/links/' + id + '/edit', {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({tags:t,description:c,thumbnail:th})})
	.then(function(r) { return r.json(); }).then(function(d) {
	  clsM(); cl.forEach(function(x) { if (x.id === id) { x.tags = t; x.description = c; x.thumbnail = th; } }); render(cl); loadTags();
	  // A tag of a locked collection was added: the link moved to the Locked folder.
	  if (d && d.locked) { load(curSearch, curPage, true); alert("This link now has a locked collection's tag, so it moved to the Locked folder."); }
	});
  }
  function togRead(id, v) {
	fetch('/links/' + id + '/read', {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({read:v})}).then(function() {
	  cl.forEach(function(x) { if (x.id === id) x.read = v; }); render(cl);
	});
  }
  function togPin(id, v) {
	fetch('/links/' + id + '/pin', {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({pinned:v})})
	  .then(function(r) { if (!r.ok) throw 0; load(curSearch, curPage, true); })
	  .catch(function() { alert('Failed to update pin. Please try again.'); });
  }
  function pinSelected() {
	if (selectedIds.size === 0) return;
	var ids = Array.from(selectedIds);
	var sel = ids.map(function(id) { return cl.find(function(x) { return x.id === id; }); }).filter(Boolean);
	var v = sel.every(function(l) { return !!l.pinned_at; }) ? 0 : 1;
	fetch('/links/batch-pin', {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:ids,pinned:v})})
	  .then(function(r) { if (!r.ok) throw 0; clearSel(); load(curSearch, curPage, true); })
	  .catch(function() { alert('Failed to update pins. Please try again.'); });
  }
  function delLink(id) {
	confirmModal('Move to trash?', {danger:true, okLabel:'Move to Trash'}).then(function(ok) {
	  if (!ok) return;
	  fetch('/links/' + id, {method:'DELETE'}).then(function() { load(undefined, undefined, true); loadTags(); })
		.catch(function() { alert('Failed to move link to trash. Please try again.'); });
	});
  }
  
  function updateTrashBadge() {
	fetch('/trash-count').then(function(r){return r.json();}).then(function(d){
	  var badge = document.getElementById('trash-badge');
	  if (d.count > 0) { badge.textContent = d.count > 99 ? '99+' : String(d.count); badge.style.display = 'flex'; }
	  else { badge.style.display = 'none'; }
	});
  }

  function openTrash() { document.getElementById('tpanel').classList.add('open'); loadTrash(); }
  function closeTrash() { document.getElementById('tpanel').classList.remove('open'); }
  
  function loadTrash() {
	fetch('/trash').then(function(r) { return r.json(); }).then(function(items) {
	  var c = document.getElementById('tlist');
	  if (!items.length) { c.innerHTML = '<div class="empty"><p>Trash is empty</p></div>'; return; }
	  c.innerHTML = '';
	  items.forEach(function(l) {
		var div = document.createElement('div'); div.className = 'ti';
		if (l.thumbnail) {
		  var img = document.createElement('img'); img.className = 'ti-thumb'; img.src = l.thumbnail;
		  img.onerror = function() { this.style.display='none'; }; div.appendChild(img);
		} else {
		  var ni = document.createElement('div'); ni.className = 'ti-noimg'; ni.textContent = String.fromCodePoint(128279); div.appendChild(ni);
		}
		var info = document.createElement('div'); info.className = 'ti-info';
		var tt = document.createElement('div'); tt.className = 'ti-title'; tt.textContent = l.title || l.url;
		var tu = document.createElement('div'); tu.className = 'ti-url'; tu.textContent = dom(l.url);
		var td = document.createElement('div'); td.className = 'ti-date'; td.textContent = 'Deleted: ' + fmtDate(l.deleted_at);
		info.appendChild(tt); info.appendChild(tu); info.appendChild(td); div.appendChild(info);
		var acts = document.createElement('div'); acts.className = 'ti-acts';
		var rb = document.createElement('button'); rb.className = 'trestore'; rb.textContent = 'Restore';
		rb.onclick = (function(id) { return function() { restoreLink(id); }; })(l.id);
		var db = document.createElement('button'); db.className = 'tdelete'; db.textContent = 'Delete';
		db.onclick = (function(id) { return function() { permDelete(id); }; })(l.id);
		acts.appendChild(rb); acts.appendChild(db); div.appendChild(acts);
		c.appendChild(div);
	  });
	});
  }
  function restoreLink(id) {
	fetch('/links/' + id + '/restore', {method:'POST'}).then(function() { loadTrash(); load(undefined, undefined, true); loadTags(); updateTrashBadge(); });
  }
  function permDelete(id) {
	confirmModal('Permanently delete? This cannot be undone.', {danger:true, okLabel:'Delete'}).then(function(ok) {
	  if (!ok) return;
	  fetch('/links/' + id + '/permanent', {method:'DELETE'}).then(function() { loadTrash(); updateTrashBadge(); })
		.catch(function() { alert('Failed to delete. Please try again.'); });
	});
  }
  function restoreAll() {
	confirmModal('Restore all items from trash?').then(function(ok) {
	  if (!ok) return;
	  fetch('/trash/restore-all', {method:'POST'}).then(function() { loadTrash(); load(undefined, undefined, true); loadTags(); updateTrashBadge(); })
		.catch(function() { alert('Failed to restore items. Please try again.'); });
	});
  }
  function deleteAll() {
	confirmModal('Permanently delete all items in trash? This cannot be undone.', {danger:true, okLabel:'Delete All'}).then(function(ok) {
	  if (!ok) return;
	  fetch('/trash/empty', {method:'DELETE'}).then(function() { loadTrash(); updateTrashBadge(); })
		.catch(function() { alert('Failed to empty trash. Please try again.'); });
	});
  }
  
  function updateSelBar() {
	var bar = document.getElementById('sel-bar');
	var info = document.getElementById('sel-info');
	if (selectedIds.size > 0) {
	  bar.classList.add('visible');
	  info.textContent = selectedIds.size + ' selected';
	  var ids = Array.from(selectedIds);
	  var selectedLinks = ids.map(function(id) { return cl.find(function(x) { return x.id === id; }); }).filter(Boolean);
	  var isSearchMode = curSearch && curSearch.trim().length > 0;
	  var allArchived = selectedLinks.every(function(l) { return !!l.archived_at; });
	  var archiveBtn = document.getElementById('btn-sel-archive');
	  var restoreBtn = document.getElementById('btn-sel-restore');
	  if (curTab === 'archive' || (isSearchMode && allArchived)) {
		archiveBtn.style.display = 'none'; restoreBtn.style.display = '';
	  } else {
		archiveBtn.style.display = ''; restoreBtn.style.display = 'none';
	  }
	  var allPinned = selectedLinks.length > 0 && selectedLinks.every(function(l) { return !!l.pinned_at; });
	  document.getElementById('btn-sel-pin').innerHTML = allPinned ? '&#128204; Unpin' : '&#128204; Pin';
	  var privBtn = document.getElementById('btn-private');
	  privBtn.style.display = '';
	  if (curTab === 'private') {
		privBtn.textContent = '\uD83D\uDD13 Unlock';
	  } else {
		var allPrivate = selectedLinks.every(function(l) { return !!l.is_private; });
		privBtn.textContent = allPrivate ? '\uD83D\uDD13 Unlock' : '\uD83D\uDD12 Lock';
	  }
	} else {
	  bar.classList.remove('visible');
	}
  }
  
  function toggleSel(id, checked) {
	if (checked) selectedIds.add(id);
	else selectedIds.delete(id);
	document.querySelectorAll('.li').forEach(function(row) {
	  var cb = row.querySelector('.li-cb');
	  if (cb && parseInt(cb.dataset.id) === id) { cb.checked = checked; row.classList.toggle('selected', checked); }
	});
	updateSelBar();
  }
  
  function selAll() {
	cl.forEach(function(l) { selectedIds.add(l.id); });
	document.querySelectorAll('.li-cb').forEach(function(cb) { cb.checked = true; cb.closest('.li').classList.add('selected'); });
	updateSelBar();
  }
  
  function deselAll() {
	cl.forEach(function(l) { selectedIds.delete(l.id); });
	document.querySelectorAll('.li-cb').forEach(function(cb) { cb.checked = false; cb.closest('.li').classList.remove('selected'); });
	updateSelBar();
  }
  
  function clearSel() {
	selectedIds.clear();
	document.querySelectorAll('.li-cb').forEach(function(cb) { cb.checked = false; cb.closest('.li').classList.remove('selected'); });
	updateSelBar();
  }
  
  function toggleTagMgr() {
	var dd = document.getElementById('tag-dropdown');
	if (dd.style.display === 'none') { openTagMgr(); } else { dd.style.display = 'none'; }
  }
  
  function openTagMgr() {
	var dd = document.getElementById('tag-dropdown');
	dd.style.display = 'block';
	document.getElementById('tag-dd-new').value = '';
	var selectedLinks = cl.filter(function(l) { return selectedIds.has(l.id); });
	// atm (from /tags) excludes locked/private links, so it alone misses any
	// tag used only there -- union it with tags actually on the selection so
	// Manage Tags always reflects what's really on the selected links.
	var tagSet = {};
	Object.keys(atm).forEach(function(t) { tagSet[t] = true; });
	selectedLinks.forEach(function(l) {
	  (l.tags || '').split(',').map(function(t){return t.trim();}).filter(Boolean).forEach(function(t){ tagSet[t] = true; });
	});
	var allTags = Object.keys(tagSet).sort();
	var list = document.getElementById('tag-dd-list');
	list.innerHTML = '';
	if (!allTags.length) { list.innerHTML = '<div style="padding:10px 14px;font-size:13px;color:#aeaeb2;">No tags yet</div>'; return; }
	allTags.forEach(function(tag) {
	  var countWith = selectedLinks.filter(function(l) { return (l.tags||'').split(',').map(function(t){return t.trim();}).indexOf(tag)>=0; }).length;
	  var total = selectedLinks.length;
	  var item = document.createElement('div'); item.className = 'tag-dd-item';
	  var cb = document.createElement('input'); cb.type = 'checkbox'; cb.id = 'tddc-' + tag;
	  cb.checked = countWith === total; cb.indeterminate = countWith > 0 && countWith < total;
	  cb.onchange = (function(t) { return function(e) { batchToggleTag(t, e.target.checked); }; })(tag);
	  var lbl = document.createElement('label'); lbl.htmlFor = 'tddc-' + tag; lbl.textContent = tag;
	  var cnt = document.createElement('span'); cnt.className = 'tag-count'; cnt.textContent = countWith + '/' + total;
	  item.appendChild(cb); item.appendChild(lbl); item.appendChild(cnt);
	  list.appendChild(item);
	});
  }
  
  function batchToggleTag(tag, add) {
	fetch('/links/batch-tag', {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:Array.from(selectedIds),tags:tag,mode:add?'append':'remove'})})
	.then(function(r) { return r.json(); }).then(function(d) {
	  if (d && d.locked) { clearSel(); load(curSearch, curPage, true); loadTags(); alert(d.locked + " link(s) now have a locked collection's tag, so they moved to the Locked folder."); return; }
	  cl.forEach(function(l) {
		if (!selectedIds.has(l.id)) return;
		var tags = l.tags ? l.tags.split(',').map(function(t){return t.trim();}).filter(Boolean) : [];
		if (add) { if (tags.indexOf(tag)<0) tags.push(tag); } else { tags = tags.filter(function(t){return t!==tag;}); }
		l.tags = tags.join(', ');
	  });
	  render(cl); loadTags(); openTagMgr();
	});
  }
  
  function deleteSelected() {
	if (selectedIds.size === 0) return;
	confirmModal('Move ' + selectedIds.size + ' item(s) to trash?', {danger:true, okLabel:'Move to Trash'}).then(function(ok) {
	  if (!ok) return;
	  Promise.all(Array.from(selectedIds).map(function(id){return fetch('/links/'+id,{method:'DELETE'});}))
	  .then(function() { clearSel(); load(curSearch, curPage, true); loadTags(); updateTrashBadge(); })
	  .catch(function() { alert('Some items failed to move to trash. Please try again.'); });
	});
  }
  
  function addNewTag() {
	var input = document.getElementById('tag-dd-new');
	var tag = input.value.trim();
	if (!tag || selectedIds.size === 0) return;
	batchToggleTag(tag, true); input.value = '';
  }
  
  function archiveLink(id) {
	confirmModal('Archive this link? You can restore it later.', {okLabel:'Archive'}).then(function(ok) {
	  if (!ok) return;
	  fetch('/links/' + id + '/archive', {method:'POST'}).then(function() { load(curSearch, curPage, true); loadTags(); })
		.catch(function() { alert('Failed to archive link. Please try again.'); });
	});
  }
  
  function unarchiveLink(id) {
	clsM();
	fetch('/links/' + id + '/unarchive', {method:'POST'}).then(function() { load(curSearch, curPage, true); });
  }
  
  function archiveSelected() {
	if (selectedIds.size === 0) return;
	confirmModal('Archive ' + selectedIds.size + ' selected link(s)?', {okLabel:'Archive'}).then(function(ok) {
	  if (!ok) return;
	  fetch('/links/batch-archive', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:Array.from(selectedIds)})})
	  .then(function() { clearSel(); load(curSearch, curPage, true); loadTags(); })
	  .catch(function() { alert('Failed to archive selected links. Please try again.'); });
	});
  }

	  function restoreSelected() {
		if (selectedIds.size === 0) return;
		confirmModal('Restore ' + selectedIds.size + ' selected link(s)?').then(function(ok) {
		  if (!ok) return;
		  Promise.all(Array.from(selectedIds).map(function(id){return fetch('/links/'+id+'/unarchive',{method:'POST'});}))
		  .then(function() { clearSel(); load(curSearch, curPage, true); })
		  .catch(function() { alert('Some items failed to restore. Please try again.'); });
		});
	  }

	  function refetchMissingThumbnails() {
		if (selectedIds.size === 0) return;
		var missing = cl.filter(function(l) { return selectedIds.has(l.id) && !l.thumbnail; });
		if (!missing.length) { alert('Selected links already have thumbnails.'); return; }
		confirmModal('Fetch thumbnails for ' + missing.length + ' selected link(s) missing thumbnails?', {okLabel:'Fetch'}).then(function(ok) {
		  if (!ok) return;
		  var ids = missing.map(function(l){return l.id;});
		  var done = 0, updated = 0, stillMissing = 0, failed = 0;
		  var info = document.getElementById('sel-info');
		  function next() {
			if (!ids.length) {
			  alert('Checked ' + done + ' link(s). Updated ' + updated + ' thumbnail(s); ' + stillMissing + ' still missing; ' + failed + ' failed.');
			  clearSel(); load(curSearch, curPage, true);
			  return;
			}
			var chunk = ids.splice(0, 10);
			info.textContent = 'Fetching thumbnails... ' + done + ' / ' + missing.length;
			fetch('/links/batch-refetch-thumbnails', {
			  method:'POST',
			  headers:{'Content-Type':'application/json'},
			  body:JSON.stringify({ids:chunk})
			})
			.then(function(r){return r.json();})
			.then(function(d) {
			  done += d.checked || chunk.length;
			  updated += d.updated || 0;
			  stillMissing += d.missing || 0;
			  failed += d.failed || 0;
			  info.textContent = 'Fetching thumbnails... ' + done + ' / ' + missing.length;
			  next();
			})
			.catch(function() {
			  done += chunk.length;
			  failed += chunk.length;
			  next();
			});
		  }
		  next();
		});
	  }
	  
  function lockRefusal(d) {
	if (d && d.error === 'in_locked_collection') return "It's in the locked collection " + d.collections.map(function(c){ return '"' + c + '"'; }).join(', ') + '. To take it out of the Locked folder, remove that tag, or unlock the collection on the Collections page.';
	return 'Unlock the Locked folder first.';
  }

  function togPrivate(id, val) {
	fetch('/links/' + id + '/private', {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({is_private:val})})
	.then(function(r) { return r.json().then(function(d){ return {ok: r.ok, d: d}; }); })
	.then(function(res) {
	  if (!res.ok) { alert(lockRefusal(res.d)); return; }
	  cl.forEach(function(x){if(x.id===id)x.is_private=val;}); render(cl);
	});
  }
  
  function togglePrivateSelected() {
	if (selectedIds.size === 0) return;
	var ids = Array.from(selectedIds);
	var newVal;
	if (curTab === 'private') {
	  newVal = 0;
	} else {
	  var allPrivate = ids.every(function(id){var l=cl.find(function(x){return x.id===id;});return l&&l.is_private;});
	  newVal = allPrivate ? 0 : 1;
	}
	var msg = newVal ? 'Lock ' + ids.length + ' item(s)? They move to the Locked folder.' : 'Unlock ' + ids.length + ' item(s)? They leave the Locked folder.';
	confirmModal(msg, {okLabel: newVal ? 'Lock' : 'Unlock'}).then(function(ok) {
	  if (!ok) return;
	  Promise.all(ids.map(function(id){
		return fetch('/links/'+id+'/private',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({is_private:newVal})})
		  .then(function(r){ return r.json().then(function(d){ return {ok: r.ok, d: d}; }); });
	  }))
	  .then(function(results) {
		var refused = results.filter(function(x){ return !x.ok; });
		clearSel(); load(curSearch, curPage, true);
		if (refused.length) {
		  var inCol = refused.filter(function(x){ return x.d && x.d.error === 'in_locked_collection'; }).length;
		  alert(refused.length + ' item(s) stayed locked' + (inCol ? ' because they are in a locked collection. Remove that tag, or unlock the collection on the Collections page.' : '. Unlock the Locked folder first.'));
		}
	  })
	  .catch(function() { alert('Some items failed to update. Please try again.'); });
	});
  }

  function buildExportHtml() {
	var ids = Array.from(selectedIds);
	var links = ids.length > 0
	  ? ids.map(function(id){ return cl.find(function(x){ return x.id === id; }); }).filter(Boolean)
	  : cl;
	if (!links.length) return;

	var tabLabel = curSearch ? 'Search: ' + curSearch : (curTab === 'all' ? 'All Links' : curTab === 'archive' ? 'Archive' : 'Locked folder');
	var exportLabel = ids.length > 0 ? ids.length + ' selected link(s)' : links.length + ' link(s) on current page';

	var rows = links.map(function(l) {
	  var tags = l.tags ? l.tags.split(',').map(function(t){
		return '<span style="display:inline-block;background:#f0f0f5;border-radius:4px;padding:2px 8px;font-size:11px;color:#555;margin:2px 3px 2px 0;">' + esc(t.trim()) + '</span>';
	  }).join('') : '';
	  var badges = '';
	  if (l.archived_at) badges += '<span style="display:inline-block;background:#ff9500;color:white;border-radius:4px;padding:2px 7px;font-size:10px;font-weight:700;margin-left:6px;">Archive</span>';
	  if (l.is_private) badges += '<span style="display:inline-block;background:#5856d6;color:white;border-radius:4px;padding:2px 7px;font-size:10px;font-weight:700;margin-left:6px;">Locked</span>';
	  var desc = l.description ? '<p style="font-size:13px;color:#555;margin:0 0 10px;line-height:1.5;">' + esc(l.description) + '</p>' : '';
	  var notes = l.notes ? '<div style="font-size:13px;color:#3a3a3c;background:#f9f9fb;border-left:3px solid #0071e3;padding:8px 12px;border-radius:0 6px 6px 0;white-space:pre-wrap;margin-bottom:10px;">' + esc(l.notes) + '</div>' : '';
	  var safeUrl = esc(l.url);
	  var copyBtn = '<a href="' + safeUrl + '" onclick="navigator.clipboard.writeText(this.href);this.style.opacity=0.5;var e=this;setTimeout(function(){e.style.opacity=1;},800);return false;" style="font-size:11px;padding:2px 8px;border:1px solid #d2d2d7;border-radius:4px;background:white;cursor:pointer;color:#6e6e73;margin-left:8px;vertical-align:middle;text-decoration:none;display:inline-block;">Copy URL</a>';
	  return '<div style="background:white;border-radius:10px;box-shadow:0 1px 6px rgba(0,0,0,0.09);margin-bottom:16px;padding:16px;">'
		+ '<div style="margin-bottom:8px;">'
		+ '<a href="' + safeUrl + '" target="_blank" style="font-size:15px;font-weight:700;color:#1d1d1f;text-decoration:none;line-height:1.4;user-select:text;">' + esc(l.title || l.url) + '</a>'
		+ badges
		+ '</div>'
		+ desc
		+ '<div style="font-size:12px;color:#0071e3;margin-bottom:10px;word-break:break-all;">' + safeUrl + copyBtn + '</div>'
		+ notes
		+ (tags ? '<div style="margin-bottom:10px;">' + tags + '</div>' : '')
		+ '<div style="font-size:11px;color:#aeaeb2;">' + fmtDate(l.created_at) + '</div>'
		+ '</div>';
	}).join('');

	var html = '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
	  + '<title>My Links Export</title>'
	  + '<style>*{margin:0;padding:0;box-sizing:border-box;}body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f5f5f7;padding:24px 16px;}'
	  + '.wrap{max-width:1000px;margin:0 auto;}'
	  + '.hdr{margin-bottom:24px;padding-bottom:16px;border-bottom:2px solid #e5e5e5;}'
	  + '.hdr h1{font-size:22px;font-weight:800;color:#1d1d1f;margin-bottom:4px;}'
	  + '.hdr p{font-size:13px;color:#6e6e73;}'
	  + 'a:hover{text-decoration:underline!important;}'
	  + '@media (max-width:600px){body{padding:16px 12px;}.hdr h1{font-size:19px;}.hdr p{font-size:12px;}}'
	  + '</style>'
	  + '</head><body><div class="wrap">'
	  + '<div class="hdr">'
	  + '<h1>&#128279; My Links</h1>'
	  + '<p>' + tabLabel + ' &nbsp;&middot;&nbsp; ' + exportLabel + ' &nbsp;&middot;&nbsp; Exported ' + new Date().toLocaleString('en-AU', {timeZone:'Australia/Brisbane',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) + '</p>'
	  + '</div>'
	  + rows
	  + '</div></body></html>';

	return html;
  }

  function viewSelected() {
	var html = buildExportHtml();
	if (!html) return;
	var w = window.open('', '_blank');
	if (w) { w.document.open(); w.document.write(html); w.document.close(); }
  }

  function exportLinks() {
	var html = buildExportHtml();
	if (!html) return;
	var blob = new Blob([html], {type: 'text/html;charset=utf-8'});
	var a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = 'my-links-' + new Date().toISOString().slice(0,10) + '.html';
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	setTimeout(function(){ URL.revokeObjectURL(a.href); }, 1000);
  }

  function esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

  function doLogout() { location.href = '/logout'; }

  function openRules() { document.getElementById('rpanel').classList.add('open'); loadRules(); }
  function closeRules() { document.getElementById('rpanel').classList.remove('open'); }

  function openTagPanel() { document.getElementById('tgpanel').classList.add('open'); loadTagPanel(); }
  function closeTagPanel() { document.getElementById('tgpanel').classList.remove('open'); }

  function loadTagPanel() {
	var list = document.getElementById('tglist');
	list.innerHTML = '<div class="tgempty">Loading...</div>';
	// fresh=: skip the 20 s edge cache so changes show straight away.
	fetch('/tags-admin?fresh=' + Date.now()).then(function(r){return r.json();}).then(function(tags){
	  if (!tags.length) { list.innerHTML = '<div class="tgempty">No tags found.</div>'; return; }
	  list.innerHTML = '';
	  var empties = tags.filter(function(t){ return t.empty; });
	  if (empties.length) {
		var bar = document.createElement('div'); bar.className = 'tgemptybar';
		var txt = document.createElement('span');
		txt.textContent = empties.length + ' tag' + (empties.length === 1 ? ' has' : 's have') + ' no links left.';
		var btn = document.createElement('button'); btn.className = 'tgclean';
		btn.textContent = 'Remove ' + (empties.length === 1 ? 'it' : 'all ' + empties.length);
		btn.onclick = function(){ removeEmptyTags(empties.map(function(t){ return t.tag; })); };
		bar.appendChild(txt); bar.appendChild(btn); list.appendChild(bar);
	  }
	  tags.forEach(function(t) {
		var row = document.createElement('div'); row.className = 'tgrow' + (t.empty ? ' tgrow-empty' : '');
		var nameWrap = document.createElement('span'); nameWrap.className = 'tgname';
		var name = document.createElement('span'); name.className = 'tgchip'; name.textContent = t.tag;
		var tc = tagColor(t.tag); name.style.background = tc[0]; name.style.color = tc[1];
		nameWrap.appendChild(name); row.appendChild(nameWrap);
		var cnt = document.createElement('span'); cnt.className = 'tgcount'; cnt.textContent = t.count + ' link' + (t.count !== 1 ? 's' : ''); row.appendChild(cnt);
		var colBtn = document.createElement('button'); colBtn.className = 'tgcolbtn'; colBtn.title = 'Colour';
		colBtn.style.background = tc[1];
		colBtn.onclick = (function(tag, row){return function(){toggleColorPicker(tag, row);};})(t.tag, row); row.appendChild(colBtn);
		var editBtn = document.createElement('button'); editBtn.className = 'tgedit'; editBtn.innerHTML = '&#9998;'; editBtn.title = 'Rename';
		editBtn.onclick = (function(tag, row){return function(){startTagRename(tag, row);};})(t.tag, row); row.appendChild(editBtn);
		var delBtn = document.createElement('button'); delBtn.className = 'tgdel'; delBtn.innerHTML = '&#x2715;'; delBtn.title = 'Remove tag';
		delBtn.onclick = (function(tag, count){return function(){deleteTag(tag, count);};})(t.tag, t.count); row.appendChild(delBtn);
		list.appendChild(row);
	  });
	});
  }

  function toggleColorPicker(tag, row) {
	var open = document.querySelector('.tgpal');
	var same = open && open.dataset.tag === tag;
	if (open) open.remove();
	if (same) return;
	var pal = document.createElement('div'); pal.className = 'tgpal'; pal.dataset.tag = tag;
	var cur = tagColorPick[tag];
	var auto = document.createElement('button'); auto.className = 'tgsw-auto' + (cur === undefined ? ' on' : '');
	auto.textContent = 'Auto'; auto.title = 'Colour from the tag name';
	auto.onclick = function() { setTagColor(tag, null); };
	pal.appendChild(auto);
	TAG_COLORS.forEach(function(c, i) {
	  var sw = document.createElement('button'); sw.className = 'tgsw' + (cur === i ? ' on' : '');
	  sw.style.background = c[0]; sw.style.color = c[1]; sw.style.borderColor = c[1];
	  sw.title = TAG_COLOR_NAMES[i]; sw.textContent = 'Aa';
	  sw.onclick = function() { setTagColor(tag, i); };
	  pal.appendChild(sw);
	});
	row.parentNode.insertBefore(pal, row.nextSibling);
  }
  function setTagColor(tag, color) {
	fetch('/tag-color', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({tag:tag, color:color})})
	  .then(function(r) { if (!r.ok) throw 0; return r.json(); })
	  .then(function() {
		if (color === null) delete tagColorPick[tag]; else tagColorPick[tag] = color;
		loadTagPanel(); if (cl && cl.length) render(cl);
	  })
	  .catch(function() { alert('Failed to save the colour. Please try again.'); });
  }

  function startTagRename(tag, row) {
	var orig = row.innerHTML;
	row.innerHTML = '';
	var input = document.createElement('input'); input.type = 'text'; input.className = 'tginput'; input.value = tag;
	var saveBtn = document.createElement('button'); saveBtn.className = 'radd-btn'; saveBtn.textContent = 'Save';
	saveBtn.style.cssText = 'font-size:13px;padding:5px 14px;white-space:nowrap';
	var cancelBtn = document.createElement('button'); cancelBtn.className = 'tgdel'; cancelBtn.style.fontSize = '13px'; cancelBtn.textContent = 'Cancel';
	cancelBtn.onclick = function() { row.innerHTML = orig; };
	saveBtn.onclick = function() {
	  var newTag = input.value.trim();
	  if (!newTag || newTag === tag) { row.innerHTML = orig; return; }
	  fetch('/rename-tag', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({from:tag, to:newTag})})
	  .then(function(r){return r.json();}).then(function(d){
		if (d.ok) { loadTagPanel(); loadTags(); }
		else { alert('Rename failed: ' + (d.error||'unknown')); row.innerHTML = orig; }
	  });
	};
	input.addEventListener('keydown', function(e){
	  if (e.key === 'Enter') saveBtn.onclick();
	  if (e.key === 'Escape') { row.innerHTML = orig; }
	});
	[input, saveBtn, cancelBtn].forEach(function(el){ row.appendChild(el); });
	input.focus(); input.select();
  }

  function removeEmptyTags(list) {
	confirmModal('Remove ' + list.length + ' empty tag' + (list.length === 1 ? '' : 's') + '? They have no links, so this only clears their collection name, description and lock.', {danger:true, okLabel:'Remove'}).then(function(ok) {
	  if (!ok) return;
	  var i = 0;
	  (function next() {
		if (i >= list.length) { loadTagPanel(); loadTags(); return; }
		fetch('/delete-tag', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({tag:list[i++]})})
		  .catch(function(){}).then(next);
	  })();
	});
  }

  function deleteTag(tag, count) {
	var msg = count
	  ? 'Remove tag "' + tag + '" from ' + count + ' link' + (count !== 1 ? 's' : '') + '? The links will not be deleted.'
	  : 'Remove the empty tag "' + tag + '"? It has no links, so this only clears its collection name, description and lock.';
	confirmModal(msg, {danger:true, okLabel:'Remove'}).then(function(ok) {
	  if (!ok) return;
	  fetch('/delete-tag', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({tag:tag})})
	  .then(function(r){return r.json();}).then(function(d){
		if (d.ok) { loadTagPanel(); loadTags(); load('', 1); }
		else alert('Delete failed: ' + (d.error||'unknown'));
	  }).catch(function() { alert('Delete failed. Please try again.'); });
	});
  }
  
  function loadRules() {
	fetch('/rules').then(function(r){return r.json();}).then(function(rules) {
	  var c = document.getElementById('rlist');
	  if (!rules.length) { c.innerHTML = '<div class="rempty">No rules yet. Add one below to auto-tag links when saving.</div>'; return; }
	  c.innerHTML = '';
	  rules.forEach(function(r) {
		var div = document.createElement('div'); div.className = 'ritem' + (r.enabled ? '' : ' disabled');
		var type = document.createElement('span'); type.className = 'rtype' + (r.type==='keyword'?' keyword':''); type.textContent = r.type; div.appendChild(type);
		var pat = document.createElement('div'); pat.className = 'rpattern'; pat.textContent = r.pattern; pat.title = r.pattern; div.appendChild(pat);
		var tags = document.createElement('div'); tags.className = 'rtags'; tags.textContent = '\u2192 ' + r.tags; div.appendChild(tags);
		var tog = document.createElement('button'); tog.className = 'rtoggle'; tog.textContent = r.enabled ? 'On' : 'Off';
		tog.onclick = (function(id,en){return function(){toggleRule(id,en?0:1);};})(r.id,r.enabled); div.appendChild(tog);
		var run = document.createElement('button'); run.className = 'rrun-item'; run.innerHTML = '&#9654;'; run.title = 'Preview run this rule';
		run.onclick = (function(id){return function(){previewRun(id);};})(r.id); div.appendChild(run);
		var edit = document.createElement('button'); edit.className = 'redit'; edit.innerHTML = '&#9998;'; edit.title = 'Edit';
		edit.onclick = (function(id,type,pattern,tags,d){return function(){editRule(id,type,pattern,tags,d);};})(r.id,r.type,r.pattern,r.tags,div); div.appendChild(edit);
		var del = document.createElement('button'); del.className = 'rdel'; del.innerHTML = '&#x2715;';
		del.onclick = (function(id){return function(){deleteRule(id);};})(r.id); div.appendChild(del);
		c.appendChild(div);
	  });
	});
  }
  
  function addRule() {
	var type = document.getElementById('r-type').value;
	var pattern = document.getElementById('r-pattern').value.trim();
	var tags = document.getElementById('r-tags').value.trim();
	if (!pattern || !tags) { alert('Please fill in both pattern and tags.'); return; }
	fetch('/rules', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:type,pattern:pattern,tags:tags})})
	.then(function() { document.getElementById('r-pattern').value=''; document.getElementById('r-tags').value=''; loadRules(); });
  }
  
  function toggleRule(id, enabled) {
	fetch('/rules/'+id, {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:enabled})}).then(function(){loadRules();});
  }
  
  function deleteRule(id) {
	confirmModal('Delete this rule?', {danger:true, okLabel:'Delete'}).then(function(ok) {
	  if (!ok) return;
	  fetch('/rules/'+id, {method:'DELETE'}).then(function(){loadRules();})
		.catch(function() { alert('Failed to delete rule. Please try again.'); });
	});
  }

  var _previewRuleId = null;

  function previewRun(ruleId) {
	_previewRuleId = ruleId;
	var el = document.getElementById('rprev');
	el.innerHTML = '<div class="rprev-empty">Running...</div>';
	el.style.display = 'block';
	fetch('/rules/run?dry=true&rule_id=' + ruleId, {method:'POST'})
	.then(function(r){
	  if (!r.ok) return r.text().then(function(t){ throw new Error('HTTP ' + r.status + ': ' + t.slice(0,200)); });
	  return r.json();
	})
	.then(function(d){ showRunPreview(d); })
	.catch(function(err){ el.innerHTML = '<div class="rprev-empty">Error: ' + esc(String(err.message||err).slice(0,200)) + '</div>'; });
  }

  function showRunPreview(d) {
	var el = document.getElementById('rprev');
	var changes = d.changes || [];
	var total = d.total || 0;
	if (!total) {
	  el.innerHTML = '<div class="rprev-empty">No links would be affected by the current rules.</div>';
	  el.style.display = 'block';
	  return;
	}
	var html = '<div class="rprev-header"><span>' + total + ' link' + (total !== 1 ? 's' : '') + ' would be updated</span>';
	html += '<div style="display:flex;gap:8px;align-items:center">';
	html += '<button class="radd-btn" style="font-size:12px;padding:5px 12px" onclick="applyRun()">&#10003; Apply</button>';
	html += '<button style="background:none;border:none;color:#6e6e73;font-size:13px;cursor:pointer" onclick="cancelPreview()">Cancel</button>';
	html += '</div></div>';
	changes.forEach(function(c) {
	  html += '<div class="rprev-item"><div class="rprev-title">' + esc(c.title || c.url) + '</div>';
	  html += '<div class="rprev-tags"><span class="rprev-old">' + esc(c.oldTags || '(none)') + '</span>';
	  html += ' <span style="color:#aeaeb2">&#8594;</span> <span class="rprev-new">' + esc(c.newTags) + '</span></div></div>';
	});
	if (total > changes.length) {
	  html += '<div class="rprev-more">...and ' + (total - changes.length) + ' more</div>';
	}
	el.innerHTML = html;
	el.style.display = 'block';
  }

  function cancelPreview() {
	document.getElementById('rprev').style.display = 'none';
  }

  function applyRun() {
	fetch('/rules/run?rule_id=' + _previewRuleId, {method:'POST'})
	.then(function(r){return r.json();})
	.then(function(d){
	  document.getElementById('rprev').style.display = 'none';
	  _previewRuleId = null;
	  alert('Done! ' + d.updated + ' link' + (d.updated !== 1 ? 's' : '') + ' updated.');
	  load('', 1);
	});
  }

  function editRule(id, type, pattern, tags, div) {
	var orig = div.innerHTML;
	div.innerHTML = '';
	div.classList.remove('disabled');

	var sel = document.createElement('select'); sel.className = 'rinput'; sel.style.flex = 'none'; sel.style.width = '100px';
	['domain','keyword'].forEach(function(t){ var o = document.createElement('option'); o.value = t; o.textContent = t; if (t===type) o.selected = true; sel.appendChild(o); });

	var patIn = document.createElement('input'); patIn.type = 'text'; patIn.className = 'rinput'; patIn.value = pattern; patIn.placeholder = 'pattern';
	var tagIn = document.createElement('input'); tagIn.type = 'text'; tagIn.className = 'rinput'; tagIn.value = tags; tagIn.placeholder = 'tags';

	var saveBtn = document.createElement('button'); saveBtn.className = 'radd-btn'; saveBtn.textContent = 'Save';
	saveBtn.style.cssText = 'font-size:13px;padding:5px 14px;white-space:nowrap';
	saveBtn.onclick = function() {
	  var np = patIn.value.trim(), nt = tagIn.value.trim();
	  if (!np || !nt) { alert('Pattern and tags are required.'); return; }
	  fetch('/rules/'+id, {method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({type:sel.value, pattern:np, tags:nt})})
	  .then(function(){ loadRules(); });
	};

	var cancelBtn = document.createElement('button'); cancelBtn.className = 'rdel'; cancelBtn.textContent = 'Cancel';
	cancelBtn.style.cssText = 'color:#6e6e73;font-size:13px';
	cancelBtn.onclick = function() { div.innerHTML = orig; };

	[sel, patIn, tagIn, saveBtn, cancelBtn].forEach(function(el){ div.appendChild(el); });
  }
  
  document.addEventListener('click', function(e) {
	var wrap = document.querySelector('.tag-mgr-wrap');
	if (wrap && !wrap.contains(e.target)) { var dd = document.getElementById('tag-dropdown'); if (dd) dd.style.display='none'; }
  });
  
  document.getElementById('btn-grid').classList.toggle('active', cv === 'grid');
  document.getElementById('btn-list').classList.toggle('active', cv === 'list');
  loadTags();
  load('', 1);
  loadTagColors();
  updateTrashBadge();
  </script>
  </body>
  </html>`;
  }
  
  function getCollectionsHTML(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Collections - My Links</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="shortcut icon" href="/favicon.ico">
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #f5f5f7; height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
header { background: white; padding: 14px 20px; border-bottom: 1px solid #e5e5e5; display: flex; align-items: center; gap: 14px; flex-shrink: 0; }
.back { color: #0071e3; text-decoration: none; font-size: 14px; font-weight: 500; }
header h1 { font-size: 18px; font-weight: 700; color: #1d1d1f; }
.hcnt { background: #5856d6; color: white; border-radius: 10px; padding: 1px 8px; font-size: 12px; font-weight: 600; }
.layout { display: flex; flex: 1; overflow: hidden; }
.sidebar { width: 260px; flex-shrink: 0; background: white; border-right: 1px solid #e5e5e5; display: flex; flex-direction: column; overflow: hidden; }
.sidebar-head { padding: 12px; border-bottom: 1px solid #f0f0f0; }
.sidebar-head input { width: 100%; border: 1px solid #d2d2d7; border-radius: 8px; padding: 7px 12px; font-size: 13px; outline: none; background: #f5f5f7; }
.sidebar-head input:focus { border-color: #0071e3; background: white; }
.col-list { overflow-y: auto; flex: 1; }
.col-item { padding: 12px 16px; cursor: pointer; border-bottom: 1px solid #f5f5f7; border-left: 3px solid transparent; }
.col-item:hover { background: #f9f9fb; }
.col-item.active { background: #f0f6ff; border-left-color: #5856d6; }
.col-item.locked .col-name { color: #6e6e73; }
.locked-panel { display: flex; flex-direction: column; align-items: center; justify-content: center; flex: 1; gap: 12px; color: #6e6e73; }
.locked-panel .lock-icon { font-size: 40px; }
.locked-panel .lock-msg { font-size: 15px; font-weight: 500; color: #1d1d1f; }
.locked-panel .lock-sub { font-size: 13px; }
.btn-lock { background: #ff9500; color: white; }
.btn-lock:hover { background: #e08800; }
.btn-unlock { background: #34c759; color: white; }
.pin-mark { margin-right: 5px; font-size: 12px; }
.arch-badge { display: inline-block; background: #ff9500; color: white; border-radius: 5px; padding: 1px 6px; font-size: 10px; font-weight: 700; margin-left: 6px; vertical-align: middle; }
.lrow.archived { opacity: 0.75; }
.cm-ov { position: fixed; inset: 0; background: rgba(0,0,0,0.35); display: flex; align-items: center; justify-content: center; z-index: 100; padding: 16px; }
.cm-box { background: white; border-radius: 14px; padding: 20px; max-width: 420px; width: 100%; box-shadow: 0 10px 40px rgba(0,0,0,0.2); }
.cm-msg { font-size: 14px; color: #1d1d1f; line-height: 1.5; margin-bottom: 16px; }
.cm-row { display: flex; justify-content: flex-end; gap: 8px; }
.btn-unlock:hover { background: #28a745; }
.col-name { font-size: 14px; font-weight: 600; color: #1d1d1f; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.col-meta { font-size: 12px; color: #aeaeb2; margin-top: 2px; }
.main { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
.no-sel { display: flex; align-items: center; justify-content: center; flex: 1; color: #aeaeb2; font-size: 15px; }
.mhead { background: white; border-bottom: 1px solid #e5e5e5; padding: 18px 24px 14px; flex-shrink: 0; }
.mtitle { font-size: 20px; font-weight: 700; color: #1d1d1f; border: 1px solid transparent; outline: none; background: transparent; width: 100%; padding: 4px 8px; border-radius: 8px; margin-left: -8px; font-family: inherit; }
.mtitle:hover { background: #f5f5f7; }
.mtitle:focus { background: white; border-color: #0071e3; }
.mdesc { font-size: 14px; color: #6e6e73; border: 1px solid transparent; outline: none; background: transparent; width: 100%; margin-top: 6px; padding: 4px 8px; border-radius: 8px; margin-left: -8px; resize: none; font-family: inherit; display: block; }
.mdesc:hover { background: #f5f5f7; }
.mdesc:focus { background: white; border-color: #0071e3; }
.mactions { display: flex; gap: 8px; margin-top: 12px; align-items: center; }
.btn { border: none; border-radius: 8px; padding: 7px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
.btn-blue { background: #0071e3; color: white; }
.btn-gray { background: #f0f0f5; color: #1d1d1f; }
.mcnt { font-size: 13px; color: #aeaeb2; margin-left: auto; }
.links-list { overflow-y: auto; flex: 1; padding: 8px 24px 24px; }
.lrow { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid #f5f5f7; }
.lrow:last-child { border-bottom: none; }
.lfav { width: 16px; height: 16px; flex-shrink: 0; border-radius: 3px; }
.ltimg { width: 40px; height: 40px; object-fit: cover; border-radius: 6px; flex-shrink: 0; display: block; background: #f0f0f5; }
.linfo { flex: 1; min-width: 0; }
.ltitle { font-size: 14px; font-weight: 500; color: #1d1d1f; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ltitle a { color: inherit; text-decoration: none; }
.ltitle a:hover { color: #0071e3; }
.lurl { font-size: 12px; color: #0071e3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ldate { font-size: 11px; color: #aeaeb2; flex-shrink: 0; }
.empty { text-align: center; padding: 60px 24px; color: #aeaeb2; font-size: 14px; }
.sort-bar { display: flex; gap: 4px; padding: 6px 12px 4px; flex-wrap: wrap; }
.sort-btn { font-size: 11px; padding: 3px 8px; border: 1px solid #d2d2d7; border-radius: 6px; background: white; color: #6e6e73; cursor: pointer; white-space: nowrap; }
.sort-btn.active { background: #1d1d1f; color: white; border-color: #1d1d1f; }
</style>
</head>
<body>
<header>
  <a href="/" class="back">&#8592; My Links</a>
  <h1>&#128193; Collections</h1>
  <span class="hcnt" id="hcnt">0</span>
  <button id="session-lock-btn" class="btn btn-unlock" style="margin-left:auto;display:none" onclick="lockSession()">&#128275; Lock</button>
  <button id="session-unlock-btn" class="btn btn-blue" style="display:none" onclick="unlockSession()">&#128274; Unlock</button>
</header>
<div class="layout">
  <div class="sidebar">
    <div class="sidebar-head">
      <input type="text" id="search" placeholder="Search collections..." oninput="filterCols()">
    </div>
    <div class="sort-bar">
      <button class="sort-btn" id="sort-recent" onclick="setSort('recent')">Recent</button>
      <button class="sort-btn" id="sort-oldest" onclick="setSort('oldest')">Oldest</button>
      <button class="sort-btn" id="sort-az" onclick="setSort('az')">A–Z</button>
      <button class="sort-btn" id="sort-za" onclick="setSort('za')">Z–A</button>
    </div>
    <div class="col-list" id="col-list"><div class="empty">Loading...</div></div>
  </div>
  <div class="main" id="main">
    <div class="no-sel">&#8592; Select a collection to view its links</div>
  </div>
</div>
<scr` + `ipt>
var allCols = [], curTag = null, curLinks = [], visLinks = [], isSessionUnlocked = false, showArchived = false;
try { showArchived = localStorage.getItem('col-show-archived') === '1'; } catch (e) {}
var curSort = 'recent';

function setSort(s) {
  curSort = s;
  ['recent','oldest','az','za'].forEach(function(k){ document.getElementById('sort-' + k).classList.toggle('active', k === s); });
  filterCols();
}

function sortedCols(cols) {
  var c = cols.slice();
  if (curSort === 'az') c.sort(function(a,b){ return (a.name||a.tag).localeCompare(b.name||b.tag); });
  else if (curSort === 'za') c.sort(function(a,b){ return (b.name||b.tag).localeCompare(a.name||a.tag); });
  else if (curSort === 'oldest') c.sort(function(a,b){ return a.earliest < b.earliest ? -1 : 1; });
  else c.sort(function(a,b){ return b.latest > a.latest ? 1 : -1; });
  return c;
}

function updateSessionButtons() {
  // Always offered: locked links can sit in ordinary collections too.
  document.getElementById('session-lock-btn').style.display = isSessionUnlocked ? '' : 'none';
  document.getElementById('session-unlock-btn').style.display = isSessionUnlocked ? 'none' : '';
}

// fresh=1 skips the 20 s edge cache (counts change after lock/unlock).
function reloadCols(fresh, then) {
  fetch('/collections-data' + (fresh ? '?fresh=' + Date.now() : '')).then(function(r){ return r.json(); }).then(function(d){
    allCols = d.collections || [];
    isSessionUnlocked = d.unlocked || false;
    document.getElementById('hcnt').textContent = allCols.length;
    setSort(curSort);
    updateSessionButtons();
    if (then) then();
  });
}
reloadCols(false);

function unlockSession() {
  var pw = prompt('Enter the lock password to show locked links and collections:');
  if (!pw) return;
  fetch('/unlock', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({password:pw})})
  .then(function(r){ return r.json(); })
  .then(function(d){
    if (d.ok) { reloadCols(true, function(){ if (curTag) loadCol(curTag); }); }
    else { alert('Wrong password.'); }
  });
}

function lockSession() {
  fetch('/lock', {method:'POST'}).then(function(){
    reloadCols(true, function(){ if (curTag) loadCol(curTag); });
  });
}

// Small in-page confirm (resolves true/false), like the main page's.
function askModal(msg, okLabel) {
  return new Promise(function(resolve) {
    var ov = document.createElement('div'); ov.className = 'cm-ov';
    var box = document.createElement('div'); box.className = 'cm-box';
    var p = document.createElement('div'); p.className = 'cm-msg'; p.textContent = msg;
    var row = document.createElement('div'); row.className = 'cm-row';
    var no = document.createElement('button'); no.className = 'btn btn-gray'; no.textContent = 'Cancel';
    var yes = document.createElement('button'); yes.className = 'btn btn-blue'; yes.textContent = okLabel;
    function done(v) { document.body.removeChild(ov); resolve(v); }
    no.onclick = function(){ done(false); }; yes.onclick = function(){ done(true); };
    ov.onclick = function(e){ if (e.target === ov) done(false); };
    row.appendChild(no); row.appendChild(yes); box.appendChild(p); box.appendChild(row); ov.appendChild(box);
    document.body.appendChild(ov); yes.focus();
  });
}

// Lock = every link with this tag goes to the Locked folder, and links given
// this tag later are locked too. Remove lock = they come back out (unless
// another locked collection holds them).
function setCollectionLock(tag, lock) {
  var col = allCols.find(function(c){ return c.tag === tag; });
  var label = '"' + ((col && col.name) || tag) + '"';
  var n = curLinks.length;
  var msg = lock
    ? 'Lock ' + label + '? Its ' + n + ' link' + (n === 1 ? '' : 's') + ' move to the Locked folder, and any link tagged ' + tag + ' later is locked too. Seeing them again needs the lock password.'
    : 'Remove the lock from ' + label + '? Its links leave the Locked folder (except any that are also in another locked collection), and new links tagged ' + tag + ' are no longer locked.';
  askModal(msg, lock ? 'Lock' : 'Remove lock').then(function(ok) {
    if (!ok) return;
    fetch('/collection-meta?tag=' + encodeURIComponent(tag), {
      method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({locked: lock ? 1 : 0})
    }).then(function(r){
      if (r.status === 403) { alert('Unlock first (the Unlock button at the top).'); return; }
      reloadCols(true, function(){ loadCol(tag); });
    });
  });
}

function toggleArchived() {
  showArchived = !showArchived;
  try { localStorage.setItem('col-show-archived', showArchived ? '1' : '0'); } catch (e) {}
  if (curTag) loadCol(curTag);
}

function filterCols() {
  var q = document.getElementById('search').value.toLowerCase();
  var filtered = q ? allCols.filter(function(c){ return (c.name || c.tag).toLowerCase().indexOf(q) >= 0; }) : allCols;
  renderSidebar(sortedCols(filtered));
}

function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function hostname(url) { try { return new URL(url).hostname; } catch(e) { return url; } }

function favFallback(img, host) {
  img.onerror = function() { this.style.display = 'none'; };
  img.className = 'lfav';
  img.src = 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(host) + '&sz=32';
}

function fmtDate(s) {
  if (!s) return '';
  return new Date(s.endsWith('Z') ? s : s + 'Z').toLocaleDateString('en-AU', {day:'numeric', month:'short', year:'numeric', timeZone:'Australia/Brisbane'});
}

function renderSidebar(cols) {
  var list = document.getElementById('col-list');
  if (!cols.length) { list.innerHTML = '<div class="empty">No collections found</div>'; return; }
  var html = '';
  for (var i = 0; i < cols.length; i++) {
    var c = cols[i];
    var cls = 'col-item' + (c.tag === curTag ? ' active' : '') + (c.locked ? ' locked' : '');
    html += '<div class="' + cls + '" data-tag="' + esc(c.tag) + '">';
    html += '<div class="col-name">' + (c.locked ? (isSessionUnlocked ? '&#128275; ' : '&#128274; ') : '') + esc(c.name || c.tag) + '</div>';
    html += '<div class="col-meta">' + (c.count === null ? 'Locked' : c.count + ' link' + (c.count === 1 ? '' : 's') + (c.archived ? ' (' + c.archived + ' archived)' : ''));
    if (c.latest) html += ' &middot; ' + fmtDate(c.latest);
    html += '</div></div>';
  }
  list.innerHTML = html;
  var items = list.querySelectorAll('.col-item');
  for (var j = 0; j < items.length; j++) {
    (function(el) { el.addEventListener('click', function(){ loadCol(el.getAttribute('data-tag')); }); })(items[j]);
  }
}

function loadCol(tag) {
  curTag = tag;
  renderSidebar(sortedCols(allCols));
  var col = allCols.find(function(c){ return c.tag === tag; });
  var main = document.getElementById('main');

  if (col && col.locked && !isSessionUnlocked) {
    main.innerHTML = '<div class="locked-panel">'
      + '<div class="lock-icon">&#128274;</div>'
      + '<div class="lock-msg">This collection is locked</div>'
      + '<div class="lock-sub">Unlock to view its links</div>'
      + '<button class="btn btn-blue" onclick="unlockSession()">&#128275; Unlock</button>'
      + '</div>';
    return;
  }

  main.innerHTML = '<div class="no-sel">Loading...</div>';
  fetch('/collection-links?tag=' + encodeURIComponent(tag)).then(function(r){ return r.json(); }).then(function(d){
    curLinks = d.links || [];
    var nArch = curLinks.filter(function(l){ return l.archived_at; }).length;
    visLinks = showArchived ? curLinks : curLinks.filter(function(l){ return !l.archived_at; });
    var lockBtn = col.locked
      ? '<button class="btn btn-lock" onclick="setCollectionLock(\\'' + esc(tag) + '\\', false)">&#128275; Remove Lock</button>'
      : '<button class="btn btn-gray" onclick="setCollectionLock(\\'' + esc(tag) + '\\', true)">&#128274; Lock collection</button>';
    var html = '<div class="mhead">';
    html += '<input class="mtitle" id="mtitle" value="' + esc(col.name || col.tag) + '" onblur="saveMeta()">';
    html += '<textarea class="mdesc" id="mdesc" rows="2" placeholder="Add a description..." onblur="saveMeta()">' + esc(col.description || '') + '</textarea>';
    html += '<div class="mactions">';
    html += '<button class="btn btn-blue" onclick="openAll()">&#128193; Open all (' + visLinks.length + ')</button>';
    html += '<button class="btn btn-gray" onclick="copyUrls(this)">&#8682; Copy URLs</button>';
    html += lockBtn;
    if (nArch) html += '<button class="btn btn-gray" onclick="toggleArchived()">' + (showArchived ? 'Hide archived' : 'Show archived (' + nArch + ')') + '</button>';
    html += '<span class="mcnt">' + visLinks.length + ' links';
    if (nArch && !showArchived) html += ' &middot; ' + nArch + ' archived hidden';
    if (col.latest) html += ' &middot; ' + fmtDate(col.latest);
    html += '</span></div></div>';
    html += '<div class="links-list">';
    if (visLinks.length) {
      for (var i = 0; i < visLinks.length; i++) {
        var l = visLinks[i];
        var h = hostname(l.url);
        html += '<div class="lrow' + (l.archived_at ? ' archived' : '') + '">';
        if (l.thumbnail) {
          html += '<img class="ltimg" src="' + esc(l.thumbnail) + '" loading="lazy" onerror="favFallback(this,\\'' + h + '\\')">';
        } else {
          html += '<img class="lfav" src="https://www.google.com/s2/favicons?domain=' + encodeURIComponent(h) + '&sz=32" onerror="this.style.display=\\'none\\'">';
        }
        html += '<div class="linfo">';
        html += '<div class="ltitle">' + (l.pinned_at ? '<span class="pin-mark" title="Pinned">&#128204;</span>' : '') + '<a href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.title || l.url) + '</a>' + (l.archived_at ? '<span class="arch-badge">Archived</span>' : '') + '</div>';
        html += '<div class="lurl">' + esc(h) + '</div>';
        html += '</div>';
        html += '<div class="ldate">' + fmtDate(l.created_at) + '</div>';
        html += '</div>';
      }
    } else {
      html += '<div class="empty">' + (nArch ? 'Only archived links here. Use Show archived to see them.' : 'No links in this collection') + '</div>';
    }
    html += '</div>';
    main.innerHTML = html;
  });
}

function saveMeta() {
  if (!curTag) return;
  var titleEl = document.getElementById('mtitle');
  var descEl = document.getElementById('mdesc');
  if (!titleEl || !descEl) return;
  var name = titleEl.value.trim();
  var desc = descEl.value.trim();
  var col = allCols.find(function(c){ return c.tag === curTag; });
  if (!col) return;
  if (name === (col.name || col.tag) && desc === (col.description || '')) return;
  fetch('/collection-meta?tag=' + encodeURIComponent(curTag), {
    method: 'PATCH',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({name: name, description: desc})
  }).then(function(r){ return r.json(); }).then(function(d){
    if (d.ok) { col.name = name; col.description = desc; renderSidebar(sortedCols(allCols)); }
  });
}

function openAll() {
  window._openAllUrls = visLinks.map(function(l) { return l.url; });
  var items = visLinks.map(function(l) {
    var u = String(l.url || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    var t = esc(l.title || l.url);
    var h = hostname(l.url);
    var img = l.thumbnail
      ? '<img src="' + esc(l.thumbnail) + '" loading="lazy" onerror="this.onerror=null;this.src=\\'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(h) + '&sz=32\\'">'
      : '<img src="https://www.google.com/s2/favicons?domain=' + encodeURIComponent(h) + '&sz=32" onerror="this.style.visibility=\\'hidden\\'">';
    return '<a href="' + u + '" target="_blank">' + img + '<span class="lt">' + t + '</span></a>';
  }).join('');
  var cnt = visLinks.length;
  var html = '<html><head><meta charset="UTF-8"><title>Open All Links</title>'
    + '<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f5f5f7;padding:32px}'
    + '.card{background:white;border-radius:14px;padding:24px;max-width:680px;margin:0 auto;box-shadow:0 2px 16px rgba(0,0,0,.08)}'
    + 'h2{font-size:16px;font-weight:700;color:#1d1d1f;margin-bottom:4px}'
    + 'p{font-size:13px;color:#6e6e73;margin-bottom:12px}'
    + '.btn{background:#0071e3;color:white;border:none;border-radius:8px;padding:9px 18px;font-size:14px;font-weight:600;cursor:pointer;margin-bottom:16px;display:block}'
    + '.btn:hover{background:#0077ed}'
    + '.note{font-size:12px;color:#aeaeb2;margin-bottom:16px}'
    + 'a{display:flex;align-items:center;gap:10px;padding:9px 6px;color:#0071e3;text-decoration:none;border-bottom:1px solid #f5f5f7;font-size:14px}'
    + 'a:last-child{border-bottom:none}a:hover{background:#f9f9fb;border-radius:6px}'
    + 'a img{width:80px;height:80px;object-fit:cover;border-radius:8px;flex-shrink:0;background:#f0f0f5}'
    + 'a .lt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    + '</style></head><body>'
    + '<div class="card">'
    + '<h2>Open All Links</h2>'
    + '<button class="btn" onclick="window.opener._openAllUrls.forEach(function(u){window.open(u)})">Open All ' + cnt + ' Tabs (Chrome / Firefox)</button>'
    + '<p class="note">Safari: Cmd+click individual links below instead.</p>'
    + items
    + '</div></body></html>';
  var w = window.open('', '_blank');
  if (w) { w.document.open(); w.document.write(html); w.document.close(); }
}

function copyUrls(btn) {
  var urls = visLinks.map(function(l){ return l.url; }).join('\\n');
  navigator.clipboard.writeText(urls).then(function(){
    var orig = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(function(){ btn.textContent = orig; }, 1500);
  });
}
<\/scr` + `ipt>
</body>
</html>`;
  }

  function isUnlocked(request: Request): boolean {
	const cookies = request.headers.get('Cookie') || '';
	return cookies.split(';').some(c => c.trim() === 'unlocked=true');
  }

  async function getLockedTags(env: Env): Promise<string[]> {
	try {
	  const { results } = await env.links_db.prepare('SELECT tag FROM tag_metadata WHERE locked = 1').all();
	  return (results as any[]).map((r: any) => r.tag);
	} catch { return []; }
  }

  // ONE lock: a link is hidden iff links.is_private = 1 (it lives in the
  // Locked folder). A "locked collection" is a shortcut on top of that:
  // tag_metadata.locked = 1 means every link carrying that tag gets
  // is_private = 1 -- now and whenever tags are written later. Call this
  // after anything that writes tags (pass the ids touched when known).
  // SQL fragment matching a tag inside the comma-separated tags column.
  function tagMatchSql(col = 'tags') {
	return `(',' || replace(${col}, ', ', ',') || ',') LIKE ? ESCAPE '\\'`;
  }
  function tagMatchParam(tag: string) {
	return '%,' + tag.replace(/[\\%_]/g, (c) => '\\' + c) + ',%';
  }
  async function enforceAutoLock(env: Env, ids?: Array<number | string>): Promise<number> {
	const locked = await getLockedTags(env);
	if (!locked.length) return 0;
	const tagCond = '(' + locked.map(() => tagMatchSql()).join(' OR ') + ')';
	const tagParams = locked.map(tagMatchParam);
	const base = 'UPDATE links SET is_private = 1 WHERE is_private = 0 AND tags IS NOT NULL AND ' + tagCond;
	if (!ids) {
	  const r = await env.links_db.prepare(base).bind(...tagParams).run();
	  return r.meta?.changes || 0;
	}
	const clean = ids.map(Number).filter((n) => Number.isFinite(n));
	const size = Math.max(10, 95 - tagParams.length);   // D1: 100 bound params max
	let changed = 0;
	for (let i = 0; i < clean.length; i += size) {
	  const chunk = clean.slice(i, i + size);
	  const r = await env.links_db.prepare(base + ' AND id IN (' + chunk.map(() => '?').join(',') + ')').bind(...tagParams, ...chunk).run();
	  changed += r.meta?.changes || 0;
	}
	return changed;
  }

  // Locked collections a link belongs to (for refusing to unlock it alone).
  function lockedTagsOf(tags: string | null, locked: string[]): string[] {
	const own = (tags || '').split(',').map((t) => t.trim()).filter(Boolean);
	return own.filter((t) => locked.includes(t));
  }

  // Short edge-cache (Cloudflare's own Cache API, separate from and much
  // shorter than any browser cache) for read endpoints that scan the whole
  // `links` table with no LIMIT -- /tags, /tags-admin, /collections-data.
  // These are cheap today (~1,000 rows), but this is the same
  // page-load-frequency full-scan shape that caused D1's account-wide daily
  // row-read quota to be exhausted five times in the `status` project this
  // week (see that repo's docs/incidents/2026-09-06-d1-quota-exhaustion.md)
  // -- a shared quota this app's own D1 database (links-db) draws from too.
  // Bounding request frequency here is cheap insurance against the same
  // pattern recurring as `links` grows. The client always gets
  // `Cache-Control: no-store`; only Cloudflare's edge caches, and only for
  // 20 seconds -- shorter than a human is likely to notice after adding or
  // editing a tag.
  //
  // cacheKeySuffix lets callers vary the cache by session state that
  // affects the response (isUnlocked()) without a full Vary mechanism --
  // /tags, /collections-data, and /links all filter differently based on
  // the `unlocked` cookie, and caching a response computed for one state
  // could otherwise leak into a request in the other state. Added as a
  // real query param (not raw string concatenation) so this stays correct
  // for /links, whose URL already has its own query string (search/tags/
  // page/perPage/view) -- naive concatenation would produce a second `?`.
  const EDGE_CACHE_TTL_SECONDS = 20;
  async function withEdgeCache(request: Request, ctx: ExecutionContext, cacheKeySuffix: string, compute: () => Promise<Response>): Promise<Response> {
	const cache = caches.default;
	const cacheUrl = new URL(request.url);
	if (cacheKeySuffix) cacheUrl.searchParams.set('_edgeCacheKey', cacheKeySuffix);
	const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
	const hit = await cache.match(cacheKey);
	if (hit) {
	  const clientRes = new Response(hit.body, hit);
	  clientRes.headers.set('cache-control', 'no-store');
	  clientRes.headers.set('x-edge-cache', 'HIT');
	  return clientRes;
	}
	const res = await compute();
	if (res.ok) {
	  const cacheCopy = res.clone();
	  cacheCopy.headers.set('cache-control', `public, max-age=${EDGE_CACHE_TTL_SECONDS}`);
	  ctx.waitUntil(cache.put(cacheKey, cacheCopy));
	}
	res.headers.set('cache-control', 'no-store');
	res.headers.set('x-edge-cache', 'MISS');
	return res;
  }

  function getLoginHTML(error = ''): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>My Links — Login</title>
	<link rel="icon" href="/favicon.svg" type="image/svg+xml">
	<link rel="shortcut icon" href="/favicon.ico">
	<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #f5f5f7; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
.card { background: white; border-radius: 18px; padding: 40px 36px; width: 340px; box-shadow: 0 4px 24px rgba(0,0,0,0.08); }
h1 { font-size: 22px; font-weight: 700; color: #1d1d1f; margin-bottom: 6px; }
p { font-size: 14px; color: #6e6e73; margin-bottom: 24px; }
label { display: block; font-size: 13px; font-weight: 500; color: #1d1d1f; margin-bottom: 6px; }
input { width: 100%; border: 1px solid #d2d2d7; border-radius: 10px; padding: 10px 14px; font-size: 15px; outline: none; }
input:focus { border-color: #0071e3; box-shadow: 0 0 0 3px rgba(0,113,227,0.15); }
button { width: 100%; margin-top: 16px; background: #0071e3; color: white; border: none; border-radius: 10px; padding: 11px; font-size: 15px; font-weight: 600; cursor: pointer; }
button:hover { background: #0077ed; }
.err { margin-top: 12px; font-size: 13px; color: #ff3b30; text-align: center; }
</style>
</head>
<body>
<div class="card">
  <h1>My Links</h1>
  <p>Enter your password to continue.</p>
  <form method="POST" action="/login">
    <label for="token">Password</label>
    <input type="password" id="token" name="token" placeholder="••••••••" autofocus>
    <button type="submit">Sign In</button>
    ${error ? `<div class="err">${error}</div>` : ''}
  </form>
</div>
</body>
</html>`;
  }

  export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	  const url = new URL(request.url);
	  const path = url.pathname;

		  if (request.method === 'OPTIONS') {
			return new Response(null, { headers: corsHeaders });
		  }

		  if (request.method === 'GET' && (path === '/favicon.svg' || path === '/favicon.ico')) {
			return new Response(faviconSvg, {
			  headers: {
				'Content-Type': 'image/svg+xml; charset=utf-8',
				'Cache-Control': 'public, max-age=86400',
			  },
			});
		  }
	
		  // About page (no auth required): what the app is and what to do when it isn't working
		  if (request.method === 'GET' && path === '/_about') {
			return new Response(null, { status: 301, headers: { 'Location': '/_about/' } });
		  }
		  if (request.method === 'GET' && path === '/_about/') {
			return new Response(aboutHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } });
		  }

		  // Login route (no auth required)
	  if (path === '/logout') {
		return new Response(null, {
		  status: 302,
		  headers: {
			'Location': '/login',
			'Set-Cookie': 'session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0',
		  },
		});
	  }

	  if (path === '/login') {
		if (request.method === 'GET') {
		  return new Response(getLoginHTML(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
		}
		if (request.method === 'POST') {
		  const body = await request.formData();
		  const password = (body.get('token') as string || '').trim();
		  const validPassword = (env.LOGIN_PASSWORD || env.API_TOKEN || '').trim();
		  const apiToken = (env.API_TOKEN || '').trim();
		  if (validPassword && password === validPassword) {
			return new Response(null, {
			  status: 302,
			  headers: {
				'Location': '/',
				'Set-Cookie': `session=${apiToken}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=31536000`,
			  },
			});
		  }
		  return new Response(getLoginHTML('Incorrect password. Try again.'), {
			status: 401,
			headers: { 'Content-Type': 'text/html; charset=utf-8' },
		  });
		}
	  }

	  // Auth check for all other routes
	  const authHeader = request.headers.get('Authorization') || '';
	  const tokenFromHeader = authHeader.replace('Bearer ', '');
	  const tokenFromQuery = url.searchParams.get('token') || '';
	  const cookies = request.headers.get('Cookie') || '';
	  const sessionCookie = (cookies.split(';').find(c => c.trim().startsWith('session=')) || '').split('=').slice(1).join('=').trim();
	  const apiToken = (env.API_TOKEN || '').trim();
	  const hasValidToken = apiToken && (
		tokenFromHeader.trim() === apiToken ||
		tokenFromQuery.trim() === apiToken ||
		sessionCookie === apiToken
	  );

	  if (!hasValidToken) {
		const acceptsHtml = (request.headers.get('Accept') || '').includes('text/html');
		if (acceptsHtml || request.method === 'GET') {
		  return new Response(null, { status: 302, headers: { 'Location': '/login' } });
		}
		return new Response(JSON.stringify({ error: 'Unauthorized' }), {
		  status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
		});
	  }
  
	  if (request.method === 'GET' && path === '/') {
		return new Response(getHTML(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
	  }

	  if (request.method === 'GET' && path === '/tags') {
		// ?view=archive: tags on archived links (the Archive tab's filter);
		// default: tags on active links (All tab). The view is part of the
		// URL, so each gets its own edge-cache entry.
		const archiveView = url.searchParams.get('view') === 'archive';
		return withEdgeCache(request, ctx, isUnlocked(request) ? 'u1' : 'u0', async () => {
		  const { results } = await env.links_db.prepare(
			'SELECT tags FROM links WHERE tags IS NOT NULL AND tags != "" AND deleted_at IS NULL AND archived_at IS ' + (archiveView ? 'NOT NULL' : 'NULL') + ' AND is_private = 0'
		  ).all();
		  const tagMap: Record<string, number> = {};
		  results.forEach((row: any) => {
			if (row.tags) row.tags.split(',').forEach((t: string) => {
			  const tag = t.trim();
			  if (tag) tagMap[tag] = (tagMap[tag] || 0) + 1;
			});
		  });
		  return new Response(JSON.stringify(tagMap), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		});
	  }

	  if (request.method === 'GET' && path === '/tags-admin') {
		// Tags that only exist on locked links stay hidden until unlocked.
		// Also lists "empty" tags: a tag_metadata row (collection name /
		// description / lock) whose tag is on no link any more, so it can be
		// removed here (delete-tag drops the row). Empty locked ones are only
		// shown while unlocked.
		const unlocked = isUnlocked(request);
		return withEdgeCache(request, ctx, unlocked ? 'u1' : 'u0', async () => {
		  const { results } = await env.links_db.prepare(
			'SELECT tags, is_private FROM links WHERE tags IS NOT NULL AND tags != "" AND deleted_at IS NULL'
		  ).all();
		  const tagMap: Record<string, number> = {};
		  const onAnyLink = new Set<string>();
		  results.forEach((row: any) => {
			row.tags.split(',').forEach((t: string) => {
			  const tag = t.trim();
			  if (!tag) return;
			  onAnyLink.add(tag);
			  if (unlocked || !row.is_private) tagMap[tag] = (tagMap[tag] || 0) + 1;
			});
		  });
		  const sorted: Array<{ tag: string; count: number; empty?: boolean }> = Object.entries(tagMap).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
		  const { results: meta } = await env.links_db.prepare('SELECT tag, locked FROM tag_metadata').all();
		  for (const m of meta as any[]) {
			if (!onAnyLink.has(m.tag) && (!m.locked || unlocked)) sorted.push({ tag: m.tag, count: 0, empty: true });
		  }
		  return new Response(JSON.stringify(sorted), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		});
	  }

	  if (request.method === 'POST' && path === '/rename-tag') {
		const body = await request.json() as { from: string; to: string };
		const fromTag = (body.from || '').trim().toLowerCase();
		const toTag = (body.to || '').trim().toLowerCase();
		if (!fromTag || !toTag || fromTag === toTag) return new Response(JSON.stringify({ error: 'Invalid tags' }), { status: 400, headers: corsHeaders });
		const { results: affected } = await env.links_db.prepare(
		  'SELECT id, tags FROM links WHERE deleted_at IS NULL AND (tags = ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ?)'
		).bind(fromTag, fromTag + ',%', '%,' + fromTag, '%, ' + fromTag, '%,' + fromTag + ',%', '%, ' + fromTag + ',%').all();
		const stmts = (affected as any[]).map((row: any) => {
		  const newTags = row.tags.split(',').map((t: string) => t.trim() === fromTag ? toTag : t.trim()).join(', ');
		  return env.links_db.prepare('UPDATE links SET tags = ? WHERE id = ?').bind(newTags, row.id);
		});
		if (stmts.length) await env.links_db.batch(stmts);
		try { await env.links_db.prepare('DELETE FROM tag_metadata WHERE tag = ?').bind(toTag).run(); } catch {}
		try { await env.links_db.prepare('UPDATE tag_metadata SET tag = ?, name = NULL WHERE tag = ?').bind(toTag, fromTag).run(); } catch {}
		await enforceAutoLock(env, (affected as any[]).map((r: any) => r.id));
		return new Response(JSON.stringify({ ok: true, updated: stmts.length }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }

	  if (request.method === 'GET' && path === '/tag-colors') {
		// Colours chosen in Tag Manager, {tag: index}. tag_metadata is tiny, so
		// this is a few rows read; locked collections' tags only when unlocked.
		const unlocked = isUnlocked(request);
		return withEdgeCache(request, ctx, unlocked ? 'u1' : 'u0', async () => {
		  const { results } = await env.links_db.prepare('SELECT tag, color FROM tag_metadata WHERE color IS NOT NULL' + (unlocked ? '' : ' AND (locked IS NULL OR locked = 0)')).all();
		  const out: Record<string, number> = {};
		  (results as any[]).forEach((r: any) => { out[r.tag] = r.color; });
		  return new Response(JSON.stringify(out), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		});
	  }

	  if (request.method === 'POST' && path === '/tag-color') {
		const body = await request.json() as { tag?: string; color?: number | null };
		const tag = (body.tag || '').trim().toLowerCase();
		const color = body.color === null || body.color === undefined ? null : Number(body.color);
		if (!tag || (color !== null && !(Number.isInteger(color) && color >= 0 && color < TAG_COLOR_COUNT))) {
		  return new Response(JSON.stringify({ error: 'tag and color 0-' + (TAG_COLOR_COUNT - 1) + ' (or null) required' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		}
		await env.links_db.prepare('INSERT INTO tag_metadata (tag, color) VALUES (?, ?) ON CONFLICT(tag) DO UPDATE SET color = excluded.color').bind(tag, color).run();
		return new Response(JSON.stringify({ ok: true, tag, color }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }

	  if (request.method === 'POST' && path === '/delete-tag') {
		const body = await request.json() as { tag: string };
		const tag = (body.tag || '').trim();
		if (!tag) return new Response(JSON.stringify({ error: 'tag required' }), { status: 400, headers: corsHeaders });
		const { results: affected } = await env.links_db.prepare(
		  'SELECT id, tags FROM links WHERE deleted_at IS NULL AND (tags = ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ?)'
		).bind(tag, tag + ',%', '%,' + tag, '%, ' + tag, '%,' + tag + ',%', '%, ' + tag + ',%').all();
		const stmts = (affected as any[]).map((row: any) => {
		  const newTags = row.tags.split(',').map((t: string) => t.trim()).filter((t: string) => t !== tag).join(', ');
		  return env.links_db.prepare('UPDATE links SET tags = ? WHERE id = ?').bind(newTags, row.id);
		});
		if (stmts.length) await env.links_db.batch(stmts);
		try { await env.links_db.prepare('DELETE FROM tag_metadata WHERE tag = ?').bind(tag).run(); } catch {}
		return new Response(JSON.stringify({ ok: true, updated: stmts.length }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }

	  if (request.method === 'GET' && path === '/collections') {
		return new Response(getCollectionsHTML(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
	  }

	  if (request.method === 'GET' && path === '/collections-data') {
		// tag_metadata (with its `locked` column) is created/altered by
		// migrations/setup, not on every read -- confirmed live via
		// `PRAGMA`/sqlite_master before removing the CREATE TABLE IF NOT
		// EXISTS / ALTER TABLE that used to run here on every single
		// request. It's also written to unconditionally elsewhere
		// (rename-tag, delete-tag, /collection-meta) with no such guard, so
		// those already assumed it exists.
		// Locked links (Locked folder) are left out unless unlocked. Locked
		// collections still appear (with a padlock, no count) so they can be
		// unlocked from here. `archived` = how many of `count` are archived.
		const unlocked = isUnlocked(request);
		return withEdgeCache(request, ctx, unlocked ? 'u1' : 'u0', async () => {
		  const { results: rows } = await env.links_db.prepare('SELECT tags, created_at, archived_at, is_private FROM links WHERE deleted_at IS NULL AND tags IS NOT NULL AND tags != \'\'').all();
		  const tagMap = new Map<string, { count: number; archived: number; latest: string; earliest: string }>();
		  const hiddenOnly = new Set<string>();   // tags with links, but all of them locked
		  for (const row of rows as any[]) {
			const tags = row.tags.split(',').map((t: string) => t.trim()).filter(Boolean);
			if (row.is_private && !unlocked) { tags.forEach((t: string) => hiddenOnly.add(t)); continue; }
			for (const tag of tags) {
			  const ex = tagMap.get(tag);
			  const arch = row.archived_at ? 1 : 0;
			  if (ex) { ex.count++; ex.archived += arch; if (row.created_at > ex.latest) ex.latest = row.created_at; if (row.created_at < ex.earliest) ex.earliest = row.created_at; }
			  else tagMap.set(tag, { count: 1, archived: arch, latest: row.created_at, earliest: row.created_at });
			}
		  }
		  const { results: meta } = await env.links_db.prepare('SELECT * FROM tag_metadata').all();
		  const metaMap: Record<string, any> = {};
		  (meta as any[]).forEach((m: any) => { metaMap[m.tag] = m; });
		  // A locked collection whose links are all hidden still gets a padlock
		  // entry (so it can be unlocked from here) -- but only if it has links.
		  // Tags with no links at all are never listed (clean them up in Tag Manager).
		  for (const m of meta as any[]) {
			if (m.locked && !tagMap.has(m.tag) && hiddenOnly.has(m.tag)) tagMap.set(m.tag, { count: 0, archived: 0, latest: '', earliest: '' });
		  }
		  const collections = Array.from(tagMap.entries())
			.map(([tag, d]) => {
			  const locked = metaMap[tag]?.locked ? true : false;
			  const hide = locked && !unlocked;
			  return { tag, count: hide ? null : d.count, archived: hide ? null : d.archived, latest: d.latest, earliest: d.earliest, name: metaMap[tag]?.name || null, description: metaMap[tag]?.description || null, locked };
			})
			.sort((a, b) => (b.latest > a.latest ? 1 : -1));
		  return new Response(JSON.stringify({ collections, unlocked: isUnlocked(request) }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		});
	  }

	  if (request.method === 'GET' && path === '/collection-links') {
		const tag = url.searchParams.get('tag') || '';
		if (!tag) return new Response(JSON.stringify({ links: [] }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		const unlocked = isUnlocked(request);
		const lockedTags = await getLockedTags(env);
		if (lockedTags.includes(tag) && !unlocked) {
		  return new Response(JSON.stringify({ links: [], locked: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		}
		// Archived links are included (the page shows them behind a toggle);
		// locked links only when unlocked.
		const { results } = await env.links_db.prepare(
		  'SELECT * FROM links WHERE deleted_at IS NULL' + (unlocked ? '' : ' AND is_private = 0') + ' AND (tags = ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ?) ORDER BY (pinned_at IS NULL), pinned_at DESC, created_at DESC'
		).bind(tag, tag + ',%', '%,' + tag, '%, ' + tag, '%,' + tag + ',%', '%, ' + tag + ',%').all();
		const filtered = (results as any[]).filter((r: any) => r.tags.split(',').map((t: string) => t.trim()).includes(tag));
		return new Response(JSON.stringify({ links: filtered }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }

	  if (request.method === 'PATCH' && path === '/collection-meta') {
		const tag = url.searchParams.get('tag') || '';
		if (!tag) return new Response(JSON.stringify({ error: 'tag required' }), { status: 400, headers: corsHeaders });
		const body = await request.json() as { name?: string; description?: string; locked?: number };
		// Unlocking a collection releases its links, so it needs the lock
		// password session; locking only hides things, so it doesn't.
		if (body.locked !== undefined && !body.locked && !isUnlocked(request)) {
		  return new Response(JSON.stringify({ error: 'Unlock first' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		}
		await env.links_db.prepare('INSERT OR IGNORE INTO tag_metadata (tag) VALUES (?)').bind(tag).run();
		const fields: string[] = [], vals: any[] = [];
		if (body.name !== undefined) { fields.push('name = ?'); vals.push(body.name); }
		if (body.description !== undefined) { fields.push('description = ?'); vals.push(body.description); }
		if (body.locked !== undefined) { fields.push('locked = ?'); vals.push(body.locked); }
		if (fields.length) await env.links_db.prepare('UPDATE tag_metadata SET ' + fields.join(', ') + ' WHERE tag = ?').bind(...vals, tag).run();
		let changed = 0;
		if (body.locked !== undefined && body.locked) {
		  // Lock = move every link with this tag into the Locked folder.
		  const r = await env.links_db.prepare('UPDATE links SET is_private = 1 WHERE is_private = 0 AND deleted_at IS NULL AND ' + tagMatchSql()).bind(tagMatchParam(tag)).run();
		  changed = r.meta?.changes || 0;
		} else if (body.locked !== undefined) {
		  // Unlock = take its links out of the Locked folder, except those that
		  // also belong to another locked collection.
		  const others = (await getLockedTags(env)).filter((t) => t !== tag);
		  const keep = others.map(() => ' AND NOT ' + tagMatchSql()).join('');
		  const r = await env.links_db.prepare('UPDATE links SET is_private = 0 WHERE is_private = 1 AND deleted_at IS NULL AND ' + tagMatchSql() + keep)
			.bind(tagMatchParam(tag), ...others.map(tagMatchParam)).run();
		  changed = r.meta?.changes || 0;
		}
		return new Response(JSON.stringify({ ok: true, changed }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }

  if (request.method === 'POST' && path === '/unlock') {
	const body = await request.json() as { password: string };
	const validPassword = (env.LOCK_PASSWORD || '').trim();
	const submitted = (body.password || '').trim();
	if (validPassword && submitted === validPassword) {
	  return new Response(JSON.stringify({ ok: true }), {
		headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Set-Cookie': 'unlocked=true; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=3600' },
	  });
	}
	return new Response(JSON.stringify({ error: 'Wrong password' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  if (request.method === 'POST' && path === '/lock') {
	return new Response(JSON.stringify({ ok: true }), {
	  headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Set-Cookie': 'unlocked=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0' },
	});
  }

  if (request.method === 'GET' && path === '/page-text/status') {
	return new Response(JSON.stringify(await pageTextStatus(env)), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  if (request.method === 'POST' && path === '/page-text/index') {
	// One link per call by default: the client runs a few calls in parallel,
	// which keeps each request well inside the Free plan's CPU budget.
	const n = Math.min(3, Math.max(1, parseInt(url.searchParams.get('limit') || '1') || 1));
	const slots = Math.min(8, Math.max(1, parseInt(url.searchParams.get('slots') || '1') || 1));
	const slot = Math.min(slots - 1, Math.max(0, parseInt(url.searchParams.get('slot') || '0') || 0));
	if (url.searchParams.get('enqueue') === '1') await enqueueMissingPageText(env);
	const counts = await indexPendingPageText(env, n, slot, slots);
	// Only this call's counts: the full status scans every page_text row, and
	// running it per call made a ~500-link backfill read ~750k D1 rows. The
	// /import page keeps a running total and reloads the full status at the end.
	return new Response(JSON.stringify(counts), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }

  if (request.method === 'GET' && path === '/export/bookmarks.html') {
	// Locked links only leave the app when the Locked folder is unlocked;
	// trashed links never do.
	const unlocked = isUnlocked(request);
	const { results } = await env.links_db
	  .prepare('SELECT url, title, description, tags, archived_at, is_private, created_at FROM links WHERE deleted_at IS NULL' + (unlocked ? '' : ' AND is_private = 0') + ' ORDER BY created_at DESC')
	  .all();
	const filename = 'my-links-bookmarks-' + new Date().toISOString().slice(0, 10) + '.html';
	return new Response(buildBookmarksFile(results as any[]), {
	  headers: {
		'Content-Type': 'text/html; charset=utf-8',
		'Content-Disposition': `attachment; filename="${filename}"`,
		'Cache-Control': 'no-store',
		'X-Locked-Included': unlocked ? '1' : '0',
	  },
	});
  }

  if (request.method === 'GET' && path === '/import') {
	const importHtml = `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Import Bookmarks</title>
	<link rel="icon" href="/favicon.svg" type="image/svg+xml">
	<link rel="shortcut icon" href="/favicon.ico">
	<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #f5f5f7; padding: 24px 16px; }
.wrap { max-width: 640px; margin: 0 auto; }
h1 { font-size: 20px; font-weight: 700; margin-bottom: 6px; color: #1d1d1f; }
.sub { font-size: 13px; color: #6e6e73; margin-bottom: 24px; }
.card { background: white; border-radius: 14px; padding: 24px; box-shadow: 0 1px 4px rgba(0,0,0,0.08); margin-bottom: 16px; }
.drop { border: 2px dashed #d2d2d7; border-radius: 10px; padding: 40px; text-align: center; cursor: pointer; transition: all 0.2s; }
.drop:hover, .drop.over { border-color: #0071e3; background: #f0f6ff; }
.drop p { font-size: 14px; color: #6e6e73; margin-top: 8px; }
.drop .icon { font-size: 36px; }
input[type=file] { display: none; }
label { font-size: 13px; color: #6e6e73; display: block; margin-bottom: 6px; margin-top: 16px; font-weight: 600; }
.preview { margin-top: 16px; }
.prev-info { font-size: 13px; color: #1d1d1f; padding: 10px 14px; background: #f5f5f7; border-radius: 8px; margin-bottom: 12px; }
.tag-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.tf { display: flex; align-items: center; gap: 6px; background: #f0f0f5; border-radius: 20px; padding: 4px 10px 4px 12px; font-size: 13px; cursor: pointer; }
.tf input[type=checkbox] { accent-color: #0071e3; width: 14px; height: 14px; }
.tf.checked { background: #0071e3; color: white; }
.go { width: 100%; background: #0071e3; color: white; border: none; border-radius: 10px; padding: 12px; font-size: 15px; font-weight: 600; cursor: pointer; margin-top: 16px; }
.go:disabled { opacity: 0.5; cursor: default; }
.prog { margin-top: 16px; }
.pbar-wrap { background: #e5e5e5; border-radius: 10px; height: 8px; margin-bottom: 8px; overflow: hidden; }
.pbar { background: #0071e3; height: 8px; border-radius: 10px; width: 0%; transition: width 0.3s; }
.plog { font-size: 12px; color: #6e6e73; max-height: 120px; overflow-y: auto; }
.done { color: #34c759; font-weight: 600; font-size: 14px; }
.skip { color: #ff9500; }
a.back { display: inline-block; margin-top: 16px; font-size: 14px; color: #0071e3; text-decoration: none; }
a.mini { color: #0071e3; text-decoration: none; font-weight: 400; }
label.opt { display: flex; align-items: center; gap: 8px; font-weight: 400; color: #1d1d1f; margin-top: 10px; cursor: pointer; }
label.opt input { accent-color: #0071e3; width: 15px; height: 15px; }
.tag-row { max-height: 220px; overflow-y: auto; }
</style>
</head>
<body>
<div class="wrap">
  <h1>&#128228; Import Bookmarks</h1>
  <p class="sub">Bookmarks .html files from Safari, Chrome, Firefox, Edge, Linkwarden, Raindrop, Pinboard, or a My Links export</p>
  <div class="card">
	<div class="drop" id="drop" onclick="document.getElementById('fi').click()">
	  <div class="icon">&#128230;</div>
	  <p>Click to choose file, or drag &amp; drop here</p>
	  <input type="file" id="fi" accept=".html,.htm" onchange="loadFile(this.files[0])">
	</div>
	<div class="preview" id="preview" style="display:none">
	  <div class="prev-info" id="prev-info"></div>
	  <div id="folder-block">
		<label>Turn these folders into tags: <a href="#" class="mini" onclick="setAllFolders(true);return false;">all</a> &middot; <a href="#" class="mini" onclick="setAllFolders(false);return false;">none</a></label>
		<div class="tag-row" id="tag-row"></div>
	  </div>
	  <label for="batch-tags">Add these tags to every imported link (comma separated, optional):</label>
	  <input type="text" id="batch-tags" placeholder="e.g. imported, chrome" style="width:100%;border:1px solid #d2d2d7;border-radius:10px;padding:8px 14px;font-size:14px;outline:none;background:#f5f5f7">
	  <label class="opt"><input type="checkbox" id="opt-skip" checked> Skip links that are already saved</label>
	  <label class="opt"><input type="checkbox" id="opt-dates" checked> Keep original save dates (older bookmarks sort further down)</label>
	  <label class="opt" id="opt-tags-row"><input type="checkbox" id="opt-tags" checked> <span id="opt-tags-label">Import tags from the file</span></label>
	  <button class="go" id="go-btn" onclick="startImport()">Import Links</button>
	</div>
	<div class="prog" id="prog" style="display:none">
	  <div class="pbar-wrap"><div class="pbar" id="pbar"></div></div>
	  <div class="plog" id="plog"></div>
	  <button class="go" id="thumb-btn" style="display:none" onclick="fetchThumbs()"></button>
	</div>
  </div>
  <div class="card">
	<h2 style="font-size:16px;font-weight:700;margin-bottom:6px;color:#1d1d1f">&#128270; Page text for search</h2>
	<p style="font-size:13px;color:#6e6e73;margin-bottom:12px;line-height:1.5">Search also looks inside each page's saved text. Links saved from the bookmarklet or iPhone shortcut get it straight away. Imported and pasted links get it in the background (a couple every 10 minutes), or all at once with the button.</p>
	<div class="prev-info" id="pt-status">Loading&hellip;</div>
	<div class="pbar-wrap" id="pt-bar-wrap" style="display:none"><div class="pbar" id="pt-bar"></div></div>
	<button class="go" id="pt-btn" style="margin-top:4px;display:none" onclick="indexPageText()"></button>
  </div>
  <div class="card">
	<h2 style="font-size:16px;font-weight:700;margin-bottom:6px;color:#1d1d1f">&#128229; Export bookmarks file</h2>
	<p style="font-size:13px;color:#6e6e73;margin-bottom:14px;line-height:1.5">Standard bookmarks .html that any browser or bookmark manager can import. Tags are kept, and archived links go in an Archive folder. Locked links are only included while the Locked folder is unlocked. Trash is never exported.</p>
	<a class="go" href="/export/bookmarks.html" download style="display:block;text-align:center;text-decoration:none;margin-top:0">Download bookmarks.html</a>
  </div>
  <div class="card" style="margin-top:0">
    <h2 style="font-size:16px;font-weight:700;margin-bottom:6px;color:#1d1d1f">&#128203; Paste URLs</h2>
    <p style="font-size:13px;color:#6e6e73;margin-bottom:14px">Paste one URL per line — saved instantly without fetching metadata</p>
    <textarea id="paste-urls" placeholder="https://example.com&#10;https://another.com&#10;..." style="width:100%;height:140px;border:1px solid #d2d2d7;border-radius:10px;padding:10px 14px;font-size:13px;font-family:inherit;resize:vertical;outline:none;background:#f5f5f7"></textarea>
    <label style="font-size:13px;color:#6e6e73;display:block;margin:10px 0 4px;font-weight:600">Tag (optional, applied to all)</label>
    <input type="text" id="paste-tag" placeholder="e.g. read-later, research" style="width:100%;border:1px solid #d2d2d7;border-radius:10px;padding:8px 14px;font-size:14px;outline:none;background:#f5f5f7">
    <button id="paste-btn" onclick="savePasted()" style="width:100%;background:#0071e3;color:white;border:none;border-radius:10px;padding:12px;font-size:15px;font-weight:600;cursor:pointer;margin-top:12px">Save URLs</button>
    <div id="paste-result" style="margin-top:10px;font-size:13px"></div>
  </div>
  <a class="back" href="/">&#8592; Back to My Links</a>
</div>
<scr` + `ipt>
var parsed = [];

var drop = document.getElementById('drop');
drop.addEventListener('dragover', function(e){ e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', function(){ drop.classList.remove('over'); });
drop.addEventListener('drop', function(e){ e.preventDefault(); drop.classList.remove('over'); var f=e.dataTransfer.files[0]; if(f) loadFile(f); });

function loadFile(file) {
  var reader = new FileReader();
  reader.onload = function(e) { parseBookmarks(e.target.result); };
  reader.readAsText(file);
}

// Top-level containers browsers wrap everything in -- not real folders.
var ROOT_RE = /^(bookmarks|bookmarks bar|bookmarks toolbar|bookmarks menu|other bookmarks|mobile bookmarks|favorites|favourites|favorites bar|favourites bar|menu|toolbar|unsorted bookmarks|my links)$/i;
var importedIds = [];
var autoBatchTags = '';

// Best guess at which app exported the file, from each one's folder layout.
// Only used to pre-fill the batch tags, which the user can still edit.
function detectSource(doc) {
  var hs = [].slice.call(doc.querySelectorAll('h3'));
  var name = function(h){ return cleanName(h.textContent).toLowerCase(); };
  var h1 = doc.querySelector('h1');
  if (hs.length && name(hs[0]) === 'my links') return 'mylinks';
  if (doc.querySelector('h3[id="com.apple.ReadingList"]') || hs.some(function(h){ return /^favou?rites$/.test(name(h)) && h.hasAttribute('folded'); })) return 'safari';
  if ((h1 && /^bookmarks menu$/i.test(h1.textContent.trim())) || hs.some(function(h){ return h.hasAttribute('unfiled_bookmarks_folder') || name(h) === 'bookmarks toolbar'; })) return 'firefox';
  var bar = hs.filter(function(h){ return h.hasAttribute('personal_toolbar_folder'); })[0];
  if (bar && /^favou?rites bar$/.test(name(bar))) return 'edge';
  if (bar && name(bar) === 'bookmarks bar') return 'chrome';
  return '';
}

function cleanName(s) { return String(s || '').replace(/,/g, ' ').replace(/\\s+/g, ' ').trim(); }

function isRootFolder(h) {
  return h.hasAttribute('personal_toolbar_folder') || h.hasAttribute('unfiled_bookmarks_folder') || ROOT_RE.test(cleanName(h.textContent));
}

function folderPath(a) {
  var hs = [];
  for (var node = a.parentElement; node; node = node.parentElement) {
    if (node.tagName === 'DL') {
      var h = node.previousElementSibling;
      if (h && h.tagName === 'H3') hs.unshift(h);
    }
  }
  while (hs.length && isRootFolder(hs[0])) hs.shift();
  return hs.map(function(h){ return cleanName(h.textContent); }).filter(Boolean);
}

function parseBookmarks(html) {
  var doc = new DOMParser().parseFromString(html, 'text/html');
  var byUrl = {};
  parsed = [];
  var folders = {}, nonWeb = 0, dupes = 0, withTags = 0;
  doc.querySelectorAll('a[href]').forEach(function(a) {
    var url = (a.getAttribute('href') || '').trim();
    if (!/^https?:/i.test(url)) { nonWeb++; return; }
    var path = folderPath(a);
    var fileTags = (a.getAttribute('tags') || '').split(',').map(cleanName).filter(Boolean);
    if (fileTags.length) withTags++;
    var dt = a.closest('dt');
    var dd = dt && dt.nextElementSibling;
    var desc = (dd && dd.tagName === 'DD') ? dd.textContent.trim().slice(0, 2000) : '';
    var item = byUrl[url];
    if (item) {
      dupes++;
      path.forEach(function(f){ if (item.folders.indexOf(f) < 0) item.folders.push(f); });
      fileTags.forEach(function(t){ if (item.fileTags.indexOf(t) < 0) item.fileTags.push(t); });
      return;
    }
    item = { url: url, title: a.textContent.trim() || url, folders: path, fileTags: fileTags,
             addDate: parseInt(a.getAttribute('add_date') || '0', 10) || 0, desc: desc };
    byUrl[url] = item;
    parsed.push(item);
  });
  parsed.forEach(function(it){ it.folders.forEach(function(f){ folders[f] = (folders[f] || 0) + 1; }); });

  var names = Object.keys(folders).sort(function(x, y){ return x.toLowerCase() < y.toLowerCase() ? -1 : 1; });
  var info = parsed.length + ' links found in ' + names.length + ' folder' + (names.length === 1 ? '' : 's');
  var extra = [];
  if (dupes) extra.push(dupes + ' duplicate' + (dupes === 1 ? '' : 's') + ' merged');
  if (nonWeb) extra.push(nonWeb + ' non-web link' + (nonWeb === 1 ? '' : 's') + ' ignored');
  if (extra.length) info += ' (' + extra.join(', ') + ')';
  document.getElementById('prev-info').textContent = info;

  var tr = document.getElementById('tag-row');
  tr.innerHTML = '';
  names.forEach(function(f) {
    var lbl = document.createElement('label');
    lbl.className = 'tf checked';
    var cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = true; cb.value = f;
    cb.onchange = function(){ lbl.className = 'tf' + (cb.checked ? ' checked' : ''); };
    lbl.appendChild(cb);
    lbl.appendChild(document.createTextNode(' ' + f.toLowerCase() + ' (' + folders[f] + ')'));
    tr.appendChild(lbl);
  });
  document.getElementById('folder-block').style.display = names.length ? '' : 'none';
  document.getElementById('opt-tags-row').style.display = withTags ? '' : 'none';
  document.getElementById('opt-tags-label').textContent = 'Import tags from the file (' + withTags + ' link' + (withTags === 1 ? '' : 's') + ' have them)';
  var bt = document.getElementById('batch-tags');
  if (!bt.value || bt.value === autoBatchTags) {
    var d = new Date(), p2 = function(n){ return ('0' + n).slice(-2); };
    var src = detectSource(doc);
    autoBatchTags = 'imported-' + d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + (src ? ', ' + src : '');
    bt.value = autoBatchTags;
  }
  document.getElementById('go-btn').disabled = !parsed.length;
  document.getElementById('go-btn').textContent = 'Import ' + parsed.length + ' Links';
  document.getElementById('prog').style.display = 'none';
  document.getElementById('preview').style.display = '';
}

function setAllFolders(on) {
  document.querySelectorAll('#tag-row input[type=checkbox]').forEach(function(cb){ cb.checked = on; cb.onchange(); });
}

function logLine(text, cls) {
  var log = document.getElementById('plog');
  var d = document.createElement('div');
  if (cls) d.className = cls;
  d.textContent = text;
  log.appendChild(d);
  log.scrollTop = log.scrollHeight;
}

function startImport() {
  var selected = {};
  document.querySelectorAll('#tag-row input[type=checkbox]:checked').forEach(function(cb){ selected[cb.value] = true; });
  var skipExisting = document.getElementById('opt-skip').checked;
  var keepDates = document.getElementById('opt-dates').checked;
  var useFileTags = document.getElementById('opt-tags').checked;
  var batchTags = document.getElementById('batch-tags').value.split(',').map(cleanName).filter(Boolean);
  var payload = parsed.map(function(it) {
    var tags = it.folders.filter(function(f){ return selected[f]; });
    if (useFileTags) tags = tags.concat(it.fileTags);
    tags = tags.concat(batchTags);
    var o = { url: it.url, title: it.title, tags: tags.join(', ') };
    if (it.desc) o.description = it.desc;
    if (keepDates && it.addDate) o.created_at = it.addDate;
    return o;
  });

  document.getElementById('go-btn').disabled = true;
  document.getElementById('prog').style.display = '';
  document.getElementById('plog').innerHTML = '';
  document.getElementById('thumb-btn').style.display = 'none';
  var pbar = document.getElementById('pbar');
  pbar.style.width = '0%';
  var total = payload.length, sent = 0, saved = 0, skipped = 0, failed = 0;
  importedIds = [];

  function next() {
    if (sent >= total) {
      pbar.style.width = '100%';
      var msg = 'Done: imported ' + saved + ' link' + (saved === 1 ? '' : 's');
      if (skipped) msg += ', skipped ' + skipped + ' already saved';
      if (failed) msg += ', ' + failed + ' failed';
      logLine(msg + '.', failed ? 'skip' : 'done');
      if (importedIds.length) {
        var tb = document.getElementById('thumb-btn');
        tb.textContent = 'Fetch thumbnails for the ' + importedIds.length + ' imported links';
        tb.disabled = false;
        tb.style.display = '';
      }
      document.getElementById('go-btn').disabled = false;
      loadPageTextStatus();
      return;
    }
    var chunk = payload.slice(sent, sent + 90);
    fetch('/links/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ links: chunk, skip_existing: skipExisting })
    }).then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function(d) {
      saved += d.saved || 0;
      skipped += d.skipped || 0;
      if (d.ids) importedIds = importedIds.concat(d.ids);
      logLine('Saved ' + (d.saved || 0) + ' of ' + chunk.length + (d.skipped ? ' (' + d.skipped + ' already saved)' : ''));
    }).catch(function(e) {
      failed += chunk.length;
      logLine('Failed to save ' + chunk.length + ' links: ' + e.message + '. Are you logged in?', 'skip');
    }).then(function() {
      sent += chunk.length;
      pbar.style.width = Math.round(sent / total * 100) + '%';
      next();
    });
  }
  next();
}

function fetchThumbs() {
  var ids = importedIds.slice();
  var total = ids.length, done = 0, updated = 0;
  var tb = document.getElementById('thumb-btn');
  var pbar = document.getElementById('pbar');
  tb.disabled = true;
  pbar.style.width = '0%';
  function next() {
    if (!ids.length) {
      pbar.style.width = '100%';
      tb.textContent = 'Thumbnails: found ' + updated + ' of ' + total;
      logLine('Thumbnails fetched: ' + updated + ' of ' + total + '.', 'done');
      return;
    }
    var chunk = ids.splice(0, 10);
    tb.textContent = 'Fetching thumbnails... ' + done + ' / ' + total;
    fetch('/links/batch-refetch-thumbnails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: chunk })
    }).then(function(r){ return r.json(); }).then(function(d){ updated += d.updated || 0; })
      .catch(function(){})
      .then(function(){ done += chunk.length; pbar.style.width = Math.round(done / total * 100) + '%'; next(); });
  }
  next();
}

function showPageTextStatus(d) {
  var done = d.ok + d.empty + d.error;
  var msg = d.ok + ' of ' + d.total + ' links have searchable page text';
  var extra = [];
  if (d.empty) extra.push(d.empty + ' had no readable text');
  if (d.error) extra.push(d.error + ' couldn' + String.fromCharCode(39) + 't be fetched');
  if (d.pending) extra.push(d.pending + ' waiting');
  document.getElementById('pt-status').textContent = msg + (extra.length ? ' (' + extra.join(', ') + ')' : '') + '.';
  var btn = document.getElementById('pt-btn');
  if (!ptRunning) {
    btn.style.display = d.pending ? '' : 'none';
    btn.disabled = false;
    btn.textContent = 'Index the ' + d.pending + ' waiting link' + (d.pending === 1 ? '' : 's') + ' now';
  }
  if (d.total) document.getElementById('pt-bar').style.width = Math.round(done / d.total * 100) + '%';
}

var ptRunning = false;
function loadPageTextStatus() {
  fetch('/page-text/status').then(function(r){ return r.json(); }).then(showPageTextStatus).catch(function(){
    document.getElementById('pt-status').textContent = 'Could not load page-text status.';
  });
}

function indexPageText() {
  var btn = document.getElementById('pt-btn');
  ptRunning = true; btn.disabled = true; btn.textContent = 'Indexing...';
  document.getElementById('pt-bar-wrap').style.display = '';
  var active = 0, stopped = [false, false, false, false], tally = null;
  function call(slot, enqueue) {
    return fetch('/page-text/index?slots=4&slot=' + slot + (enqueue ? '&enqueue=1' : ''), { method: 'POST' })
      .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function(d) {
        if (tally) {
          tally.ok += d.ok; tally.empty += d.empty; tally.error += d.error;
          tally.pending = Math.max(0, tally.pending - d.processed);
          showPageTextStatus(tally);
          btn.textContent = 'Indexing... ' + tally.pending + ' left';
        }
        if (!d.processed) stopped[slot] = true;
      });
  }
  function worker(slot) {
    if (stopped[slot]) { if (--active === 0) finish(); return; }
    call(slot, false).catch(function() { stopped[slot] = true; }).then(function(){ worker(slot); });
  }
  function finish() { ptRunning = false; loadPageTextStatus(); }
  // First call also queues any link that has no page_text row yet; then read
  // the full status once and let four parallel workers each take their share.
  call(0, true).catch(function(){})
    .then(function(){ return fetch('/page-text/status').then(function(r){ return r.json(); }); })
    .then(function(d) { tally = d; showPageTextStatus(d); })
    .catch(function(){})
    .then(function() { for (var i = 0; i < 4; i++) { active++; worker(i); } });
}

loadPageTextStatus();

function savePasted() {
  var raw = document.getElementById('paste-urls').value;
  var tag = document.getElementById('paste-tag').value.trim();
  var btn = document.getElementById('paste-btn');
  var result = document.getElementById('paste-result');

  var lines = raw.split(/\\r\\n|\\r|\\n/).map(function(l){ return l.trim(); });

  // Parse title+URL pairs (Safari copy format: title line then URL line)
  var links = [];
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('http')) {
      var url = lines[i];
      // Check if the next line continues the URL (starts with /)
      while (i + 1 < lines.length && lines[i+1].startsWith('/')) {
        url += lines[++i];
      }
      // Check if the previous non-empty line was a title
      var title = '';
      for (var j = i - 1; j >= 0; j--) {
        if (lines[j] && !lines[j].startsWith('http')) { title = lines[j]; break; }
        if (!lines[j]) break;
      }
      links.push({ url: url, title: title || url, tags: tag });
    }
  }

  if (!links.length) {
    result.innerHTML = '<span style="color:#ff3b30">No valid URLs found. Make sure each URL starts with http.</span>';
    result.scrollIntoView({ behavior: 'smooth' });
    return;
  }

  btn.disabled = true; btn.textContent = 'Saving ' + links.length + ' links...';
  result.innerHTML = '';

  fetch('/links/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ links: links })
  }).then(function(r){ return r.json(); }).then(function(d){
    if (d.saved !== undefined) {
      result.innerHTML = '<span style="color:#34c759;font-weight:600">&#10003; Saved ' + d.saved + ' links</span>';
      document.getElementById('paste-urls').value = '';
    } else {
      result.innerHTML = '<span style="color:#ff3b30">Error: ' + (d.error || 'Unknown error') + '</span>';
    }
    btn.disabled = false; btn.textContent = 'Save URLs';
    result.scrollIntoView({ behavior: 'smooth' });
  }).catch(function(e){
    result.innerHTML = '<span style="color:#ff3b30">Network error. Are you logged in?</span>';
    btn.disabled = false; btn.textContent = 'Save URLs';
    result.scrollIntoView({ behavior: 'smooth' });
  });
}
<\/scr` + `ipt>
</body>
</html>`;
	return new Response(importHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }

	  if (request.method === 'GET' && path === '/add') {
		const pageUrl = url.searchParams.get('url') || '';
		const pageTitle = url.searchParams.get('title') || '';
		const encodedUrl = encodeURIComponent(pageUrl);
		const encodedTitle = encodeURIComponent(pageTitle);
		const addHtml = `<!DOCTYPE html>
  <html lang="en">
  <head>
	  <meta charset="UTF-8">
	  <meta name="viewport" content="width=device-width, initial-scale=1.0">
	  <title>Save Link</title>
	  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
	  <link rel="shortcut icon" href="/favicon.ico">
	  <style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #f5f5f7; padding: 20px; }
  .card { background: white; border-radius: 14px; padding: 20px; box-shadow: 0 2px 12px rgba(0,0,0,0.1); }
  h2 { font-size: 16px; font-weight: 700; margin-bottom: 16px; color: #1d1d1f; }
  .ptitle { font-size: 13px; font-weight: 600; color: #1d1d1f; margin-bottom: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .purl { font-size: 12px; color: #0071e3; margin-bottom: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  label { font-size: 13px; color: #6e6e73; display: block; margin-bottom: 4px; margin-top: 12px; }
  input { width: 100%; border: 1px solid #d2d2d7; border-radius: 8px; padding: 8px 12px; font-size: 14px; outline: none; background: #f5f5f7; }
  input:focus { border-color: #0071e3; background: white; }
  .btns { display: flex; gap: 10px; margin-top: 16px; }
  .bsave { flex: 1; background: #0071e3; color: white; border: none; border-radius: 10px; padding: 10px; font-size: 15px; cursor: pointer; font-weight: 600; }
  .bcancel { background: #f5f5f7; border: 1px solid #d2d2d7; border-radius: 10px; padding: 10px 16px; font-size: 15px; cursor: pointer; }
  .status { font-size: 13px; text-align: center; margin-top: 12px; }
  .ok { color: #34c759; font-weight: 600; }
  .err { color: #ff3b30; }
  </style>
  </head>
  <body>
  <div class="card">
	<h2>&#128204; Save Link</h2>
		<div class="ptitle">${escapeHtml(pageTitle)}</div>
		<div class="purl">${escapeHtml(pageUrl)}</div>
	<label>Tags (comma separated)</label>
	<input type="text" id="tags" placeholder="e.g. tech, read-later" autofocus>
	<label>Caption (optional)</label>
	<input type="text" id="caption" placeholder="Add a note...">
	<div class="btns">
	  <button class="bcancel" onclick="window.close()">Cancel</button>
	  <button class="bsave" onclick="save()">Save</button>
	</div>
	<div class="status" id="status"></div>
  </div>
  <scr` + `ipt>
  var pu = decodeURIComponent('${encodedUrl}');
  var pt = decodeURIComponent('${encodedTitle}');
  document.getElementById('tags').addEventListener('keydown', function(e) { if (e.key === 'Enter') document.getElementById('caption').focus(); });
  document.getElementById('caption').addEventListener('keydown', function(e) { if (e.key === 'Enter') save(); });
  function save() {
	var tags = document.getElementById('tags').value;
	var caption = document.getElementById('caption').value;
	var btn = document.querySelector('.bsave');
	btn.textContent = 'Saving...'; btn.disabled = true;
	fetch('/links', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:pu,title:pt,tags:tags,caption:caption})})
	.then(function(r){return r.json();}).then(function(d) {
	  var s = document.getElementById('status');
	  s.className = 'status ok'; s.textContent = 'Saved: ' + d.title;
	  setTimeout(function(){window.close();}, 1200);
	}).catch(function() {
	  var s = document.getElementById('status');
	  s.className = 'status err'; s.textContent = 'Error saving link';
	  btn.textContent = 'Save'; btn.disabled = false;
	});
  }
  <\/script>
  </body>
  </html>`;
		return new Response(addHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
	  }
  
	  if (request.method === 'POST' && path === '/links') {
		const body = await request.json() as { url: string; tags?: string; caption?: string; title?: string };
		if (!body.url) return new Response(JSON.stringify({ error: 'url required' }), { status: 400, headers: corsHeaders });
		const cleanUrl = decodeEntities(body.url);
		const meta = await getMeta(cleanUrl);
		const finalTitle = body.title ? decodeEntities(body.title) : (meta.title || cleanUrl);
		const autoTags = await applyRules(cleanUrl, normalizeTags(body.tags || ''), env, meta.title || '', body.caption || '');
		const saved = await env.links_db.batch([
		  env.links_db.prepare('INSERT INTO links (url, title, description, thumbnail, tags) VALUES (?, ?, ?, ?, ?)')
			.bind(cleanUrl, finalTitle, body.caption || meta.description || '', meta.thumbnail || '', autoTags),
		  env.links_db.prepare("INSERT OR IGNORE INTO page_text (link_id, status) VALUES (last_insert_rowid(), 'pending')"),
		]);
		// Page text is fetched after the response is sent: if a heavy page blows
		// the CPU limit, the save has already succeeded and the cron/Index-now
		// path simply sees it as 'error'.
		const newId = (saved[0] as any).meta?.last_row_id;
		if (newId) await enforceAutoLock(env, [newId]);
		if (newId) ctx.waitUntil(indexLinkText(env, newId, cleanUrl).catch(() => {}));
		return new Response(JSON.stringify({ ok: true, title: finalTitle }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }

	  if (request.method === 'POST' && path === '/links/batch') {
		// Optional fields used by the bookmarks-file importer:
		//   item.created_at  -- unix seconds (Netscape ADD_DATE), keeps the original save date
		//   item.description -- Netscape <DD> text
		//   body.skip_existing -- skip URLs already saved (not counting trashed ones)
		// Older callers (Safari session script, Paste URLs box) send none of these and
		// behave exactly as before.
		const body = await request.json() as { skip_existing?: boolean; links: Array<{ url: string; title?: string; tags?: string; description?: string; created_at?: number }> };
		if (!Array.isArray(body.links) || body.links.length === 0) {
		  return new Response(JSON.stringify({ error: 'links array required' }), { status: 400, headers: corsHeaders });
		}
		const items = body.links
		  .filter((item) => item && typeof item.url === 'string' && item.url.trim())
		  .map((item) => ({ ...item, url: decodeEntities(item.url.trim()) }));
		let skipped = 0;
		let toInsert = items;
		if (body.skip_existing && items.length) {
		  // D1 allows at most 100 bound parameters per query, so look up in slices.
		  const existing = new Set<string>();
		  const urls = [...new Set(items.map((i) => i.url))];
		  for (let i = 0; i < urls.length; i += 90) {
			const slice = urls.slice(i, i + 90);
			const { results } = await env.links_db
			  .prepare(`SELECT url FROM links WHERE deleted_at IS NULL AND url IN (${slice.map(() => '?').join(',')})`)
			  .bind(...slice).all();
			for (const r of results as any[]) existing.add(r.url);
		  }
		  const seen = new Set<string>();
		  toInsert = items.filter((i) => {
			if (existing.has(i.url) || seen.has(i.url)) return false;
			seen.add(i.url);
			return true;
		  });
		  skipped = items.length - toInsert.length;
		}
		// Each link insert is followed by queuing it for page-text indexing
		// (rowid of page_text = link id, via last_insert_rowid()).
		const statements = toInsert.flatMap((item) => {
		  const title = item.title ? decodeEntities(item.title) : item.url;
		  const tags = normalizeTags(item.tags || '');
		  const description = item.description ? decodeEntities(String(item.description)).slice(0, 2000) : '';
		  const created = bookmarkDateToSql(item.created_at);
		  const insert = created
			? env.links_db.prepare('INSERT INTO links (url, title, tags, description, created_at) VALUES (?, ?, ?, ?, ?)').bind(item.url, title, tags, description, created)
			: env.links_db.prepare('INSERT INTO links (url, title, tags, description) VALUES (?, ?, ?, ?)').bind(item.url, title, tags, description);
		  return [insert, env.links_db.prepare("INSERT OR IGNORE INTO page_text (link_id, status) VALUES (last_insert_rowid(), 'pending')")];
		});
		if (statements.length === 0) {
		  return new Response(JSON.stringify({ saved: 0, skipped, ids: [] }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		}
		const res = await env.links_db.batch(statements);
		const ids = res.filter((_: any, i: number) => i % 2 === 0).map((r: any) => r.meta?.last_row_id).filter((id: any) => typeof id === 'number');
		await enforceAutoLock(env, ids);
		return new Response(JSON.stringify({ saved: toInsert.length, skipped, ids }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }
  
	  if (request.method === 'GET' && path === '/links') {
		const search = url.searchParams.get('search') || '';
		const tagsParam = url.searchParams.get('tags') || '';
		const page = Math.max(1, parseInt(url.searchParams.get('page') || '1') || 1);
		// Clamped to the largest option the UI itself offers (see the
		// perPage <select> below) -- perPage flows straight into LIMIT with
		// no other bound, so an uncapped value let a caller force an
		// arbitrarily large scan/OFFSET.
		const pp = Math.min(200, Math.max(1, parseInt(url.searchParams.get('perPage') || '50') || 50));
		const view = url.searchParams.get('view') || 'all';
  
		const conditions: string[] = ['deleted_at IS NULL'];
		const params: string[] = [];
		let privateLocked = false;

		if (view === 'archive') {
		  conditions.push('archived_at IS NOT NULL');
		  conditions.push('is_private = 0');
		} else if (view === 'private') {
		  conditions.push('is_private = 1');
		  if (!isUnlocked(request)) {
			privateLocked = true;
			conditions.push('1 = 0');
		  }
		} else if (view === 'search') {
		  // Locked links never surface in global search -- they only live
		  // in Locked folder, regardless of unlock state.
		  conditions.push('is_private = 0');
		} else {
		  conditions.push('archived_at IS NULL');
		  conditions.push('is_private = 0');
		}
  
		const META_MATCH = '(title LIKE ? OR description LIKE ? OR url LIKE ? OR notes LIKE ?)';
		const like = `%${search}%`;
		// Page text is only searched for 3+ characters: it's a full scan of
		// page_text (D1 bills rows scanned), pointless for "a" or "re".
		const searchText = search.trim().length >= 3;
		if (search && searchText) {
		  conditions.push('(' + META_MATCH + " OR id IN (SELECT link_id FROM page_text WHERE status = 'ok' AND body LIKE ?))");
		  params.push(like, like, like, like, like);
		} else if (search) {
		  conditions.push(META_MATCH);
		  params.push(like, like, like, like);
		}
		if (tagsParam && (view === 'all' || view === 'archive')) {
		  tagsParam.split(',').map((t: string) => t.trim()).filter(Boolean).forEach((tag: string) => {
			conditions.push('(tags = ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ? OR tags LIKE ?)');
			params.push(tag, tag + ',%', '%,' + tag, '%, ' + tag, '%,' + tag + ',%', '%, ' + tag + ',%');
		  });
		}
		// No per-tag hiding: locked collections lock their links (is_private),
		// and every view above already excludes is_private = 1.
  
		const where = ' WHERE ' + conditions.join(' AND ');
		// The single most frequently-called read in the app (every page
		// load, search keystroke, tab/page switch) -- was the one of the
		// four page-load-frequency full-scan endpoints that didn't get the
		// edge-cache pattern applied to /tags, /tags-admin, and
		// /collections-data. Cache key includes the full query string
		// (search/tags/page/perPage/view all vary the result) plus the same
		// isUnlocked() suffix those three use, since lockedTags filtering
		// below also depends on it.
		return withEdgeCache(request, ctx, isUnlocked(request) ? 'u1' : 'u0', async () => {
		  if (search) {
			// One query instead of COUNT + SELECT, so links and page_text are each
			// scanned once per search (total comes from the window function).
			// Links whose title/description/URL/notes match come first; links
			// found only through page text follow, with a ~220-char snippet
			// around the first hit (text_snip).
			const snip = searchText
			  ? "CASE WHEN " + META_MATCH + " THEN NULL ELSE (SELECT substr(body, max(1, instr(lower(body), lower(?)) - 80), 220) FROM page_text WHERE link_id = links.id) END"
			  : 'NULL';
			const snipParams = searchText ? [like, like, like, like, search] : [];
			const { results: rows } = await env.links_db.prepare(
			  'SELECT links.*, ' + snip + ' AS text_snip, COUNT(*) OVER () AS _total FROM links' + where +
			  ' ORDER BY (pinned_at IS NULL), pinned_at DESC, (text_snip IS NULL) DESC, created_at DESC LIMIT ? OFFSET ?'
			).bind(...snipParams, ...params, pp, (page-1)*pp).all();
			let total = rows.length ? (rows[0] as any)._total : 0;
			if (!rows.length && page > 1) {
			  const c = await env.links_db.prepare('SELECT COUNT(*) as total FROM links' + where).bind(...params).first() as any;
			  total = c ? c.total : 0;
			}
			const results = rows.map((r: any) => { const { _total, ...rest } = r; return rest; });
			return new Response(JSON.stringify({ results, total, page, perPage: pp, locked: privateLocked }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		  }
		  const countRow = await env.links_db.prepare('SELECT COUNT(*) as total FROM links' + where).bind(...params).first() as any;
		  const total = countRow ? countRow.total : 0;
		  const { results } = await env.links_db.prepare('SELECT * FROM links' + where + ' ORDER BY (pinned_at IS NULL), pinned_at DESC, created_at DESC LIMIT ? OFFSET ?').bind(...params, pp, (page-1)*pp).all();
		  return new Response(JSON.stringify({ results, total, page, perPage: pp, locked: privateLocked }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		});
	  }
  
	  if (request.method === 'GET' && path === '/trash-count') {
	  const { results } = await env.links_db.prepare('SELECT COUNT(*) as count FROM links WHERE deleted_at IS NOT NULL').all();
	  return new Response(JSON.stringify({ count: (results[0] as any)?.count || 0 }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
  if (request.method === 'GET' && path === '/trash') {
		const { results } = await env.links_db.prepare('SELECT * FROM links WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC').all();
		return new Response(JSON.stringify(results), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }
	  if (request.method === 'POST' && path === '/trash/restore-all') {
		await env.links_db.prepare('UPDATE links SET deleted_at = NULL WHERE deleted_at IS NOT NULL').run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'DELETE' && path === '/trash/empty') {
		await env.links_db.batch([
		  env.links_db.prepare('DELETE FROM page_text WHERE link_id IN (SELECT id FROM links WHERE deleted_at IS NOT NULL)'),
		  env.links_db.prepare('DELETE FROM links WHERE deleted_at IS NOT NULL'),
		]);
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'POST' && path === '/migrate-tags-lowercase') {
		const { results } = await env.links_db.prepare('SELECT id, tags FROM links WHERE tags IS NOT NULL AND tags != ""').all();
		const linkStmts = (results as any[])
		  .map((row: any) => ({ id: row.id, original: row.tags, normalized: normalizeTags(row.tags) }))
		  .filter((r: any) => r.normalized !== r.original)
		  .map((r: any) => env.links_db.prepare('UPDATE links SET tags = ? WHERE id = ?').bind(r.normalized, r.id));
		if (linkStmts.length) await env.links_db.batch(linkStmts);
		const { results: metaRows } = await env.links_db.prepare('SELECT id, tag FROM tag_metadata').all();
		const metaStmts = (metaRows as any[])
		  .map((row: any) => ({ id: row.id, original: row.tag, normalized: row.tag.trim().toLowerCase() }))
		  .filter((r: any) => r.normalized !== r.original)
		  .map((r: any) => env.links_db.prepare('UPDATE tag_metadata SET tag = ? WHERE id = ?').bind(r.normalized, r.id));
		if (metaStmts.length) await env.links_db.batch(metaStmts);
		return new Response(JSON.stringify({ ok: true, links_updated: linkStmts.length, meta_updated: metaStmts.length }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }

		  if (request.method === 'PATCH' && path === '/links/batch-pin') {
			const body = await request.json() as { ids: number[]; pinned: number };
			const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter(Number.isInteger);
			const sql = body.pinned ? "UPDATE links SET pinned_at = datetime('now') WHERE id = ? AND pinned_at IS NULL" : 'UPDATE links SET pinned_at = NULL WHERE id = ?';
			if (ids.length) await env.links_db.batch(ids.map((id) => env.links_db.prepare(sql).bind(id)));
			return new Response(JSON.stringify({ ok: true, count: ids.length }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		  }

		  if (request.method === 'POST' && path === '/links/batch-archive') {
			const body = await request.json() as { ids: number[] };
			for (const id of body.ids) {
			  await env.links_db.prepare("UPDATE links SET archived_at = datetime('now') WHERE id = ?").bind(id).run();
			}
			return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
		  }

		  if (request.method === 'POST' && path === '/links/batch-refetch-thumbnails') {
			const body = await request.json() as { ids: number[] };
			if (!Array.isArray(body.ids) || body.ids.length === 0) {
			  return new Response(JSON.stringify({ error: 'ids required' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
			}
			const ids = body.ids.slice(0, THUMBNAIL_BATCH_LIMIT);
			let checked = 0, updated = 0, missing = 0, skipped = body.ids.length - ids.length, failed = 0;
			for (const id of ids) {
			  const row = await env.links_db.prepare('SELECT id, url, thumbnail FROM links WHERE id = ? AND deleted_at IS NULL').bind(id).first() as any;
			  if (!row || row.thumbnail) { skipped++; continue; }
			  checked++;
			  try {
				const meta = await getMeta(row.url);
				if (meta.thumbnail) {
				  await env.links_db.prepare('UPDATE links SET thumbnail = ? WHERE id = ?').bind(meta.thumbnail, row.id).run();
				  updated++;
				} else {
				  missing++;
				}
			  } catch {
				failed++;
			  }
			}
			return new Response(JSON.stringify({ ok: true, limit: THUMBNAIL_BATCH_LIMIT, checked, updated, missing, skipped, failed }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		  }
	  
		  if (request.method === 'PATCH' && path === '/links/batch-tag') {
			const body = await request.json() as { ids: number[]; tags: string; mode: string };
		for (const id of body.ids) {
		  const row = await env.links_db.prepare('SELECT tags FROM links WHERE id = ?').bind(id).first() as any;
		  if (!row) continue;
		  const existing = row.tags ? row.tags.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean) : [];
		  const incoming = body.tags.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean);
		  let newTags: string;
		  if (body.mode === 'replace') { newTags = incoming.join(', '); }
		  else if (body.mode === 'remove') { newTags = existing.filter((t: string) => !incoming.includes(t)).join(', '); }
		  else { newTags = Array.from(new Set([...existing, ...incoming])).join(', '); }
		  await env.links_db.prepare('UPDATE links SET tags = ? WHERE id = ?').bind(newTags, id).run();
		}
		const lockedNow = await enforceAutoLock(env, body.ids);
		return new Response(JSON.stringify({ ok: true, locked: lockedNow }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }
  
	  if (request.method === 'POST' && path.match(/^\/links\/\d+\/restore$/)) {
		const id = path.split('/')[2];
		await env.links_db.prepare('UPDATE links SET deleted_at = NULL WHERE id = ?').bind(id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'DELETE' && path.match(/^\/links\/\d+\/permanent$/)) {
		const id = path.split('/')[2];
		await env.links_db.batch([
		  env.links_db.prepare('DELETE FROM page_text WHERE link_id = ?').bind(id),
		  env.links_db.prepare('DELETE FROM links WHERE id = ?').bind(id),
		]);
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'POST' && path.match(/^\/links\/\d+\/refetch$/)) {
		const id = path.split('/')[2];
		const row = await env.links_db.prepare('SELECT url FROM links WHERE id = ?').bind(id).first() as any;
		if (!row) return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: corsHeaders });
		const meta = await getMeta(row.url);
		ctx.waitUntil(indexLinkText(env, id, row.url).catch(() => {}));
		const updates: string[] = [], vals: any[] = [];
		if (meta.thumbnail) { updates.push('thumbnail = ?'); vals.push(meta.thumbnail); }
		if (meta.title) { updates.push('title = ?'); vals.push(meta.title); }
		if (meta.description) { updates.push('description = ?'); vals.push(meta.description); }
		if (updates.length) await env.links_db.prepare('UPDATE links SET ' + updates.join(', ') + ' WHERE id = ?').bind(...vals, id).run();
		return new Response(JSON.stringify({ ok: true, thumbnail: meta.thumbnail, title: meta.title }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }
	  if (request.method === 'PATCH' && path.match(/^\/links\/\d+\/notes$/)) {
		const id = path.split('/')[2];
		const body = await request.json() as { notes: string };
		await env.links_db.prepare('UPDATE links SET notes = ? WHERE id = ?').bind(body.notes, id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'PATCH' && path.match(/^\/links\/\d+\/edit$/)) {
		const id = path.split('/')[2];
		const body = await request.json() as { tags: string; description: string; thumbnail: string };
		await env.links_db.prepare('UPDATE links SET tags = ?, description = ?, thumbnail = ? WHERE id = ?').bind(normalizeTags(body.tags || ''), body.description, body.thumbnail, id).run();
		const nowLocked = await enforceAutoLock(env, [id]);
		return new Response(JSON.stringify({ ok: true, locked: nowLocked > 0 }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }
	  if (request.method === 'PATCH' && path.match(/^\/links\/\d+\/pin$/)) {
		const id = path.split('/')[2];
		const body = await request.json() as { pinned: number };
		await env.links_db.prepare(body.pinned ? "UPDATE links SET pinned_at = datetime('now') WHERE id = ?" : 'UPDATE links SET pinned_at = NULL WHERE id = ?').bind(id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }
	  if (request.method === 'PATCH' && path.match(/^\/links\/\d+\/read$/)) {
		const id = path.split('/')[2];
		const body = await request.json() as { read: number };
		await env.links_db.prepare('UPDATE links SET read = ? WHERE id = ?').bind(body.read, id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'POST' && path.match(/^\/links\/\d+\/archive$/)) {
		const id = path.split('/')[2];
		await env.links_db.prepare("UPDATE links SET archived_at = datetime('now') WHERE id = ?").bind(id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'POST' && path.match(/^\/links\/\d+\/unarchive$/)) {
		const id = path.split('/')[2];
		await env.links_db.prepare('UPDATE links SET archived_at = NULL WHERE id = ?').bind(id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'PATCH' && path.match(/^\/links\/\d+\/private$/)) {
		const id = path.split('/')[2];
		const body = await request.json() as { is_private: number };
		if (!body.is_private) {
		  // Taking a link out of the Locked folder needs the lock session, and
		  // isn't possible while it's in a locked collection (the rule would
		  // just lock it again).
		  if (!isUnlocked(request)) {
			return new Response(JSON.stringify({ error: 'Unlock first' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		  }
		  const row = await env.links_db.prepare('SELECT tags FROM links WHERE id = ?').bind(id).first() as any;
		  const inLocked = lockedTagsOf(row?.tags || '', await getLockedTags(env));
		  if (inLocked.length) {
			return new Response(JSON.stringify({ error: 'in_locked_collection', collections: inLocked }), { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
		  }
		}
		await env.links_db.prepare('UPDATE links SET is_private = ? WHERE id = ?').bind(body.is_private ? 1 : 0, id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }
	  if (request.method === 'DELETE' && path.match(/^\/links\/\d+$/)) {
		const id = path.split('/')[2];
		await env.links_db.prepare("UPDATE links SET deleted_at = datetime('now') WHERE id = ?").bind(id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
  
	  if (request.method === 'GET' && path === '/rules') {
		const { results } = await env.links_db.prepare('SELECT * FROM tag_rules ORDER BY created_at DESC').all();
		return new Response(JSON.stringify(results), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  }
	  if (request.method === 'POST' && path === '/rules') {
		const body = await request.json() as { type: string; pattern: string; tags: string };
		await env.links_db.prepare('INSERT INTO tag_rules (type, pattern, tags) VALUES (?, ?, ?)').bind(body.type, body.pattern, normalizeTags(body.tags || '')).run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'PATCH' && path.match(/^\/rules\/\d+$/)) {
		const id = path.split('/')[2];
		const body = await request.json() as { type?: string; pattern?: string; tags?: string; enabled?: number };
		const fields: string[] = [], vals: any[] = [];
		if (body.type !== undefined) { fields.push('type = ?'); vals.push(body.type); }
		if (body.pattern !== undefined) { fields.push('pattern = ?'); vals.push(body.pattern); }
		if (body.tags !== undefined) { fields.push('tags = ?'); vals.push(normalizeTags(body.tags)); }
		if (body.enabled !== undefined) { fields.push('enabled = ?'); vals.push(body.enabled); }
		if (fields.length) await env.links_db.prepare('UPDATE tag_rules SET ' + fields.join(', ') + ' WHERE id = ?').bind(...vals, id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }
	  if (request.method === 'DELETE' && path.match(/^\/rules\/\d+$/)) {
		const id = path.split('/')[2];
		await env.links_db.prepare('DELETE FROM tag_rules WHERE id = ?').bind(id).run();
		return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders });
	  }

	  if (request.method === 'POST' && path === '/rules/run') { try {
		const dry = url.searchParams.get('dry') === 'true';
		const ruleId = url.searchParams.get('rule_id');
		if (!ruleId) return new Response(JSON.stringify({ error: 'rule_id required' }), { status: 400, headers: corsHeaders });
		const { results: ruleRows } = await env.links_db.prepare('SELECT * FROM tag_rules WHERE id = ?').bind(ruleId).all();
		if (!ruleRows.length) return new Response(JSON.stringify({ error: 'Rule not found' }), { status: 404, headers: corsHeaders });
		const rule = ruleRows[0] as any;
		const patterns = rule.pattern.split(',').map((p: string) => p.trim().toLowerCase()).filter(Boolean);
		const ruleTags = rule.tags.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean);
		const { results: allLinks } = await env.links_db.prepare(
		  'SELECT id, url, title, tags FROM links WHERE deleted_at IS NULL'
		).all();
		const changes: { id: number; url: string; title: string; oldTags: string; newTags: string }[] = [];
		for (const link of allLinks as any[]) {
		  if (!link.url) continue;
		  const existing = (link.tags || '').split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean);
		  const domain = (() => { try { return new URL(link.url).hostname.replace('www.', ''); } catch { return ''; } })();
		  const urlLower = link.url.toLowerCase();
		  const titleLower = (link.title || '').toLowerCase();
		  let matched = false;
		  if (rule.type === 'domain') matched = patterns.some((p: string) => domain.includes(p));
		  else if (rule.type === 'keyword') matched = patterns.some((p: string) => urlLower.includes(p) || titleLower.includes(p));
		  if (!matched) continue;
		  const toAdd = ruleTags.filter((t: string) => !existing.includes(t));
		  if (!toAdd.length) continue;
		  changes.push({ id: link.id, url: link.url, title: link.title || '', oldTags: link.tags || '', newTags: [...existing, ...toAdd].join(', ') });
		}
		if (!dry && changes.length) {
		  const stmts = changes.map(c => env.links_db.prepare('UPDATE links SET tags = ? WHERE id = ?').bind(c.newTags, c.id));
		  await env.links_db.batch(stmts);
		  await enforceAutoLock(env, changes.map(c => c.id));
		}
		const PREVIEW_LIMIT = 50;
		return new Response(JSON.stringify({
		  ok: true,
		  total: changes.length,
		  updated: dry ? 0 : changes.length,
		  changes: dry ? changes.slice(0, PREVIEW_LIMIT) : [],
		}), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  } catch(e: any) {
		return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
	  } }

	  return new Response('Not found', { status: 404, headers: corsHeaders });
	},

	// Every 10 minutes: give one link saved without page text
	// (bookmark imports, Paste URLs, Safari session script) their text, so
	// search catches up on its own. Kept tiny for the Free plan's 10 ms CPU
	// per cron run; the "Index now" button on /import does bulk catch-up.
	async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
	  ctx.waitUntil(indexPendingPageText(env, 1).then(() => {}, () => {}));
	},
  };
