import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
const API_TOKEN = "test-token";

async function resetDb() {
	await env.links_db.prepare("DROP TABLE IF EXISTS links").run();
	await env.links_db.prepare("DROP TABLE IF EXISTS tag_metadata").run();
	await env.links_db.prepare("DROP TABLE IF EXISTS page_text").run();
	await env.links_db
		.prepare("CREATE TABLE page_text (link_id INTEGER PRIMARY KEY, body TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, fetched_at DATETIME DEFAULT (datetime('now')))")
		.run();
	await env.links_db.prepare("CREATE INDEX page_text_status ON page_text(status)").run();
	await env.links_db
		.prepare(`
		CREATE TABLE links (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			url TEXT,
			title TEXT,
			description TEXT,
			thumbnail TEXT,
			tags TEXT,
			notes TEXT,
			read INTEGER DEFAULT 0,
			is_private INTEGER DEFAULT 0,
			archived_at DATETIME,
			deleted_at DATETIME,
			pinned_at DATETIME,
			created_at DATETIME DEFAULT (datetime('now'))
		)
	`)
		.run();
	await env.links_db
		.prepare(`
		CREATE TABLE tag_metadata (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			tag TEXT NOT NULL UNIQUE,
			name TEXT,
			description TEXT,
			locked INTEGER DEFAULT 0,
			color INTEGER,
			created_at DATETIME DEFAULT (datetime('now'))
		)
	`)
		.run();
}

function authedRequest(url: string) {
	return new IncomingRequest(url, {
		headers: { Authorization: `Bearer ${API_TOKEN}` },
	});
}

describe("admin worker", () => {
	beforeEach(resetDb);
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("renders the login page for unauthenticated HTML requests", async () => {
		const ctx = createExecutionContext();
		const response = await worker.fetch(new IncomingRequest("http://example.com/"), env, ctx);
		await waitOnExecutionContext(ctx);

		expect(response.status).toBe(302);
		expect(response.headers.get("Location")).toBe("/login");
	});

	it("serves the favicon without authentication", async () => {
		const ctx = createExecutionContext();
		const response = await worker.fetch(new IncomingRequest("http://example.com/favicon.svg"), env, ctx);
		await waitOnExecutionContext(ctx);

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toContain("image/svg+xml");
		const body = new TextDecoder().decode(await response.arrayBuffer());
		expect(body).toContain("<svg");
	});

	it("serves the About page without authentication", async () => {
		const ctx = createExecutionContext();
		const response = await worker.fetch(new IncomingRequest("http://example.com/_about/"), env, ctx);
		await waitOnExecutionContext(ctx);

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toContain("text/html");
		expect(await response.text()).toContain("<title>About My Links</title>");

		const bare = await worker.fetch(new IncomingRequest("http://example.com/_about"), env, createExecutionContext());
		expect(bare.status).toBe(301);
		expect(bare.headers.get("Location")).toBe("/_about/");
	});

	it("escapes bookmarklet title and URL values on the add page", async () => {
		const ctx = createExecutionContext();
		const response = await worker.fetch(
			authedRequest("http://example.com/add?url=https%3A%2F%2Fexample.com%2F%3Cscript%3E&title=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E"),
			{ ...env, API_TOKEN },
			ctx,
		);
		await waitOnExecutionContext(ctx);

		const html = await response.text();
		expect(response.status).toBe(200);
		expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
		expect(html).toContain("https://example.com/&lt;script&gt;");
		expect(html).not.toContain('<img src=x onerror=alert(1)>');
	});

	it("hides only locked (is_private) links; untagged links stay visible", async () => {
		await env.links_db
			.prepare("INSERT INTO links (url, title, tags, is_private) VALUES ('https://u/', 'Untagged', NULL, 0), ('https://o/', 'Open', 'reading', 0), ('https://l/', 'Locked', 'secret', 1)")
			.run();
		await env.links_db.prepare("INSERT INTO tag_metadata (tag, locked) VALUES ('secret', 1)").run();
		const response = await worker.fetch(authedRequest("http://example.com/links"), { ...env, API_TOKEN }, createExecutionContext());
		const data = (await response.json()) as { results: Array<{ title: string }> };
		expect(data.results.map((link) => link.title).sort()).toEqual(["Open", "Untagged"]);
	});

	it("stores a resolved thumbnail when metadata uses reordered attributes and relative URLs", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				new Response(
					`<!doctype html>
					<html>
						<head>
							<meta content="Metadata title" property="og:title">
							<meta content="Metadata description" name="description">
							<meta content="/images/card.jpg" property="og:image">
						</head>
					</html>`,
					{ headers: { "Content-Type": "text/html" } },
				),
			),
		);

		const ctx = createExecutionContext();
		const response = await worker.fetch(
			new IncomingRequest("http://example.com/links", {
				method: "POST",
				headers: { Authorization: `Bearer ${API_TOKEN}`, "Content-Type": "application/json" },
				body: JSON.stringify({ url: "https://site.example/articles/one" }),
			}),
			{ ...env, API_TOKEN },
			ctx,
		);
		await waitOnExecutionContext(ctx);

		expect(response.status).toBe(200);
		const row = (await env.links_db.prepare("SELECT title, description, thumbnail FROM links").first()) as {
			title: string;
			description: string;
			thumbnail: string;
		};
		expect(row).toEqual({
			title: "Metadata title",
			description: "Metadata description",
			thumbnail: "https://site.example/images/card.jpg",
		});
	});

	it("falls back to the first regular page image when preview metadata is missing", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				new Response(
					`<!doctype html>
					<html>
						<head>
							<title>Product page</title>
							<link rel="icon" href="/favicon.ico">
						</head>
						<body>
							<img src="/assets/logo.svg">
							<img src="/products/photo.jpg">
						</body>
					</html>`,
					{ headers: { "Content-Type": "text/html" } },
				),
			),
		);

		const ctx = createExecutionContext();
		const response = await worker.fetch(
			new IncomingRequest("http://example.com/links", {
				method: "POST",
				headers: { Authorization: `Bearer ${API_TOKEN}`, "Content-Type": "application/json" },
				body: JSON.stringify({ url: "https://shop.example/items/one" }),
			}),
			{ ...env, API_TOKEN },
			ctx,
		);
		await waitOnExecutionContext(ctx);

		expect(response.status).toBe(200);
		const row = (await env.links_db.prepare("SELECT thumbnail FROM links").first()) as { thumbnail: string };
		expect(row.thumbnail).toBe("https://shop.example/products/photo.jpg");
	});

	it("prefers Amazon landing images over small thumbnails and tracking pixels", async () => {
		const fetchMock = vi.fn(async () =>
			new Response(
				`<!doctype html>
				<html>
					<body>
						<img height="1" width="1" src="//fls-fe.amazon.com.au/1/batch/track">
						<img alt="" src="https://m.media-amazon.com/images/I/41a90fnL3rL._AC_US40_.jpg">
						<img id="landingImage" src="https://m.media-amazon.com/images/I/61DdZ9JekLL._AC_SX300_SY300_QL70_ML2_.jpg" data-old-hires="https://m.media-amazon.com/images/I/61DdZ9JekLL._AC_SL1500_.jpg">
					</body>
				</html>`,
				{ headers: { "Content-Type": "text/html" } },
			)
		);
		vi.stubGlobal(
			"fetch",
			fetchMock,
		);

		const ctx = createExecutionContext();
		const response = await worker.fetch(
			new IncomingRequest("http://example.com/links", {
				method: "POST",
				headers: { Authorization: `Bearer ${API_TOKEN}`, "Content-Type": "application/json" },
				body: JSON.stringify({ url: "https://www.amazon.com.au/dp/B09GFFNX5Y?ref_=pfb_spv01&tag=fbcmapntv-au-22&fbclid=abc&th=1" }),
			}),
			{ ...env, API_TOKEN },
			ctx,
		);
		await waitOnExecutionContext(ctx);

		expect(response.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledWith("https://www.amazon.com.au/dp/B09GFFNX5Y", expect.any(Object));
		const row = (await env.links_db.prepare("SELECT thumbnail FROM links").first()) as { thumbnail: string };
		expect(row.thumbnail).toBe("https://m.media-amazon.com/images/I/61DdZ9JekLL._AC_SL1500_.jpg");
	});

	it("bulk refetches thumbnails only for selected links missing thumbnails", async () => {
		await env.links_db
			.prepare("INSERT INTO links (id, url, title, thumbnail) VALUES (?, ?, ?, ?), (?, ?, ?, ?)")
			.bind(
				1,
				"https://missing.example/one",
				"Missing",
				"",
				2,
				"https://existing.example/two",
				"Existing",
				"https://existing.example/current.jpg",
			)
			.run();
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				new Response('<html><head><meta property="og:image" content="/new.jpg"></head></html>', {
					headers: { "Content-Type": "text/html" },
				}),
			),
		);

		const ctx = createExecutionContext();
		const response = await worker.fetch(
			new IncomingRequest("http://example.com/links/batch-refetch-thumbnails", {
				method: "POST",
				headers: { Authorization: `Bearer ${API_TOKEN}`, "Content-Type": "application/json" },
				body: JSON.stringify({ ids: [1, 2] }),
			}),
			{ ...env, API_TOKEN },
			ctx,
		);
		await waitOnExecutionContext(ctx);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true, limit: 10, checked: 1, updated: 1, missing: 0, skipped: 1, failed: 0 });
		const { results } = await env.links_db.prepare("SELECT id, thumbnail FROM links ORDER BY id").all();
		expect(results).toEqual([
			{ id: 1, thumbnail: "https://missing.example/new.jpg" },
			{ id: 2, thumbnail: "https://existing.example/current.jpg" },
		]);
	});

	function postBatch(body: unknown) {
		return worker.fetch(
			new IncomingRequest("http://example.com/links/batch", {
				method: "POST",
				headers: { Authorization: `Bearer ${API_TOKEN}`, "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
			{ ...env, API_TOKEN },
			createExecutionContext(),
		);
	}

	it("batch import skips existing URLs, keeps ADD_DATE, description and normalised tags", async () => {
		await env.links_db.prepare("INSERT INTO links (url, title) VALUES (?, ?)").bind("https://a.example/", "Existing").run();
		const response = await postBatch({
			skip_existing: true,
			links: [
				{ url: "https://a.example/", title: "Dupe of existing" },
				{ url: "https://b.example/", title: "B", tags: "Dev, Reading", description: "About B", created_at: 1262304000 },
				{ url: "https://b.example/", title: "Dupe in file" },
				{ url: "https://c.example/", title: "C", created_at: 99 },
			],
		});
		expect(response.status).toBe(200);
		const data = (await response.json()) as { saved: number; skipped: number; ids: number[] };
		expect(data.saved).toBe(2);
		expect(data.skipped).toBe(2);
		expect(data.ids).toHaveLength(2);
		const b = (await env.links_db.prepare("SELECT * FROM links WHERE url = ?").bind("https://b.example/").first()) as any;
		expect(b.tags).toBe("dev, reading");
		expect(b.description).toBe("About B");
		expect(b.created_at).toBe("2010-01-01 00:00:00");
		const c = (await env.links_db.prepare("SELECT created_at FROM links WHERE url = ?").bind("https://c.example/").first()) as any;
		expect(c.created_at.startsWith("19")).toBe(false); // implausible date falls back to now
	});

	it("batch import without skip_existing still inserts duplicates (legacy callers)", async () => {
		await postBatch({ links: [{ url: "https://x.example/" }, { url: "https://x.example/" }] });
		const row = (await env.links_db.prepare("SELECT COUNT(*) AS n FROM links").first()) as any;
		expect(row.n).toBe(2);
	});

	it("exports a Netscape bookmarks file, hiding locked links unless unlocked", async () => {
		await env.links_db
			.prepare(
				"INSERT INTO links (url, title, tags, description, archived_at, is_private, deleted_at, created_at) VALUES " +
					"(?, ?, ?, ?, NULL, 0, NULL, '2010-01-01 00:00:00'), (?, ?, NULL, NULL, '2020-01-01', 0, NULL, '2011-01-01 00:00:00'), " +
					"(?, ?, NULL, NULL, NULL, 1, NULL, '2012-01-01 00:00:00'), (?, ?, NULL, NULL, NULL, 0, '2020-01-01', '2013-01-01 00:00:00')",
			)
			.bind(
				"https://a.example/?q=1&r=2", 'A "quoted" <title>', "dev, reading", "Desc A",
				"https://archived.example/", "Archived",
				"https://locked.example/", "Locked one",
				"https://trashed.example/", "Trashed",
			)
			.run();

		const res = await worker.fetch(authedRequest("http://example.com/export/bookmarks.html"), { ...env, API_TOKEN }, createExecutionContext());
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Disposition")).toContain("attachment");
		const html = await res.text();
		expect(html.startsWith("<!DOCTYPE NETSCAPE-Bookmark-file-1>")).toBe(true);
		expect(html).toContain('<A HREF="https://a.example/?q=1&amp;r=2" ADD_DATE="1262304000" TAGS="dev,reading">A &quot;quoted&quot; &lt;title&gt;</A>');
		expect(html).toContain("<DD>Desc A");
		expect(html).toContain("<H3>Archive</H3>");
		expect(html).toContain("https://archived.example/");
		expect(html).not.toContain("locked.example");
		expect(html).not.toContain("trashed.example");

		const unlocked = await worker.fetch(
			new IncomingRequest("http://example.com/export/bookmarks.html", {
				headers: { Authorization: `Bearer ${API_TOKEN}`, Cookie: "unlocked=true" },
			}),
			{ ...env, API_TOKEN },
			createExecutionContext(),
		);
		const html2 = await unlocked.text();
		expect(html2).toContain("<H3>Locked</H3>");
		expect(html2).toContain("https://locked.example/");
		expect(html2).not.toContain("trashed.example");
	});

	it("requires auth for the bookmarks export", async () => {
		const res = await worker.fetch(new IncomingRequest("http://example.com/export/bookmarks.html"), env, createExecutionContext());
		expect([302, 401]).toContain(res.status);
	});

	const ARTICLE_HTML = `<!doctype html><html><head><title>Plain Title</title><style>.x{color:red}</style>
		<script>var secretScriptWord = 1;</script></head><body>
		<header><nav>Home About NavOnlyWord</nav></header>
		<main><article><h1>Token rotation</h1><p>How a JWT refresh token&nbsp;works &amp; why it expires.</p><p>Second paragraph.</p></article></main>
		<footer>FooterOnlyWord</footer></body></html>`;

	// Waits for ctx.waitUntil work too (page text is indexed after the response).
	async function post(path: string, body?: unknown) {
		const ctx = createExecutionContext();
		const res = await worker.fetch(
			new IncomingRequest("http://example.com" + path, {
				method: "POST",
				headers: { Authorization: `Bearer ${API_TOKEN}`, "Content-Type": "application/json" },
				body: body === undefined ? undefined : JSON.stringify(body),
			}),
			{ ...env, API_TOKEN },
			ctx,
		);
		await waitOnExecutionContext(ctx);
		return res;
	}

	it("saving a link stores its readable page text, without scripts or page chrome", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } })));
		const res = await post("/links", { url: "https://article.example/post" });
		expect(res.status).toBe(200);
		const row = (await env.links_db.prepare("SELECT p.body, p.status FROM page_text p JOIN links l ON l.id = p.link_id").first()) as any;
		expect(row.status).toBe("ok");
		expect(row.body).toContain("Token rotation How a JWT refresh token works & why it expires. Second paragraph.");
		expect(row.body).not.toContain("secretScriptWord");
		expect(row.body).not.toContain("NavOnlyWord");
		expect(row.body).not.toContain("FooterOnlyWord");
		expect(row.body).not.toContain("color:red");
	});

	it("falls back to script-free text when an unclosed <header> would swallow the page", async () => {
		const html = "<html><body><header><h1>Site</h1><p>" + "Real content word. ".repeat(20) + "</p></body></html>";
		vi.stubGlobal("fetch", vi.fn(async () => new Response(html, { headers: { "Content-Type": "text/html" } })));
		await post("/links", { url: "https://sloppy.example/" });
		const row = (await env.links_db.prepare("SELECT body, status FROM page_text").first()) as any;
		expect(row.status).toBe("ok");
		expect(row.body).toContain("Real content word.");
	});

	it("records non-HTML as empty and failed fetches as error", async () => {
		vi.stubGlobal("fetch", vi.fn(async (u: string) => {
			if (String(u).includes("pdf")) return new Response("%PDF-1.4", { headers: { "Content-Type": "application/pdf" } });
			throw new Error("network down");
		}));
		await post("/links", { url: "https://files.example/doc.pdf" });
		await post("/links", { url: "https://down.example/" });
		const { results } = await env.links_db.prepare("SELECT l.url, p.status FROM page_text p JOIN links l ON l.id = p.link_id ORDER BY l.id").all();
		expect(results).toEqual([
			{ url: "https://files.example/doc.pdf", status: "empty" },
			{ url: "https://down.example/", status: "error" },
		]);
	});

	it("search finds links by page text, ranks metadata matches first, and returns a snippet", async () => {
		await env.links_db
			.prepare("INSERT INTO links (id, url, title, created_at) VALUES (1, 'https://old.example/', 'About refresh tokens', '2020-01-01 00:00:00'), (2, 'https://new.example/', 'Untitled page', '2026-01-01 00:00:00'), (3, 'https://none.example/', 'Nothing', '2026-02-01 00:00:00')")
			.run();
		await env.links_db
			.prepare("INSERT INTO page_text (link_id, body, status) VALUES (2, ?, 'ok'), (3, 'unrelated words', 'ok')")
			.bind("x".repeat(300) + " explains the Refresh Tokens flow in depth " + "y".repeat(300))
			.run();
		const res = await worker.fetch(authedRequest("http://example.com/links?view=search&search=refresh%20token"), { ...env, API_TOKEN }, createExecutionContext());
		const data = (await res.json()) as { total: number; results: Array<{ id: number; text_snip: string | null }> };
		expect(data.total).toBe(2);
		expect(data.results.map((r) => r.id)).toEqual([1, 2]); // metadata match first despite being older
		expect(data.results[0].text_snip).toBeNull();
		expect(data.results[1].text_snip).toContain("Refresh Tokens flow");
		expect(data.results[1].text_snip!.length).toBeLessThanOrEqual(220);
	});

	it("indexes pending links via /page-text/index and the cron, and reports status", async () => {
		await env.links_db.prepare("INSERT INTO links (url, title) VALUES ('https://p1.example/', 'P1'), ('https://p2.example/', 'P2'), ('https://p3.example/', 'P3')").run();
		await env.links_db.prepare("UPDATE links SET deleted_at = datetime('now') WHERE url = 'https://p3.example/'").run();
		vi.stubGlobal("fetch", vi.fn(async () => new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html" } })));

		const statusBefore = await (await worker.fetch(authedRequest("http://example.com/page-text/status"), { ...env, API_TOKEN }, createExecutionContext())).json();
		expect(statusBefore).toEqual({ total: 2, ok: 0, empty: 0, error: 0, pending: 2 });

		const r1 = (await (await post("/page-text/index?enqueue=1")).json()) as any;
		expect(r1).toEqual({ processed: 1, ok: 1, empty: 0, error: 0 });

		const ctx = createExecutionContext();
		await worker.scheduled!({ cron: "*/10 * * * *", scheduledTime: Date.now(), noRetry() {} } as any, { ...env, API_TOKEN } as any, ctx);
		await waitOnExecutionContext(ctx);
		const statusAfter = await (await worker.fetch(authedRequest("http://example.com/page-text/status"), { ...env, API_TOKEN }, createExecutionContext())).json();
		expect(statusAfter).toEqual({ total: 2, ok: 2, empty: 0, error: 0, pending: 0 });
		// trashed links are never indexed
		const trashed = await env.links_db.prepare("SELECT COUNT(*) AS n FROM page_text p JOIN links l ON l.id = p.link_id WHERE l.deleted_at IS NOT NULL").first() as any;
		expect(trashed.n).toBe(0);
	});

	it("parallel index slots split the queue", async () => {
		await env.links_db.prepare("INSERT INTO links (id, url) VALUES (1, 'https://a/'), (2, 'https://b/'), (3, 'https://c/'), (4, 'https://d/')").run();
		vi.stubGlobal("fetch", vi.fn(async () => new Response("<p>" + "text ".repeat(60) + "</p>", { headers: { "Content-Type": "text/html" } })));
		await post("/page-text/index?slots=2&slot=1&enqueue=1");
		const { results } = await env.links_db.prepare("SELECT link_id, status FROM page_text").all();
		const done = (results as any[]).filter((r) => r.status !== "pending");
		expect(done.map((r: any) => r.link_id % 2)).toEqual([1]);
	});

	it("permanent delete and empty trash remove page text", async () => {
		await env.links_db.prepare("INSERT INTO links (id, url, deleted_at) VALUES (1, 'https://a/', datetime('now')), (2, 'https://b/', datetime('now')), (3, 'https://c/', NULL)").run();
		await env.links_db.prepare("INSERT INTO page_text (link_id, body, status) VALUES (1, 'a', 'ok'), (2, 'b', 'ok'), (3, 'c', 'ok')").run();
		const del = (path: string) =>
			worker.fetch(new IncomingRequest("http://example.com" + path, { method: "DELETE", headers: { Authorization: `Bearer ${API_TOKEN}` } }), { ...env, API_TOKEN }, createExecutionContext());
		await del("/links/1/permanent");
		await del("/trash/empty");
		const { results } = await env.links_db.prepare("SELECT link_id FROM page_text").all();
		expect(results).toEqual([{ link_id: 3 }]);
	});

	it("batch import queues new links for page text; the cron drains the queue", async () => {
		const res = await postBatch({ links: [{ url: "https://q1.example/" }, { url: "https://q2.example/" }] });
		const data = (await res.json()) as { saved: number; ids: number[] };
		expect(data.saved).toBe(2);
		expect(data.ids).toEqual([1, 2]);
		const { results: queued } = await env.links_db.prepare("SELECT link_id, status FROM page_text ORDER BY link_id").all();
		expect(queued).toEqual([{ link_id: 1, status: "pending" }, { link_id: 2, status: "pending" }]);

		vi.stubGlobal("fetch", vi.fn(async () => new Response("<p>" + "words ".repeat(50) + "</p>", { headers: { "Content-Type": "text/html" } })));
		for (let i = 0; i < 2; i++) {
			const ctx = createExecutionContext();
			await worker.scheduled!({ cron: "*/10 * * * *", scheduledTime: Date.now(), noRetry() {} } as any, { ...env, API_TOKEN } as any, ctx);
			await waitOnExecutionContext(ctx);
		}
		const { results: after } = await env.links_db.prepare("SELECT status FROM page_text ORDER BY link_id").all();
		expect(after).toEqual([{ status: "ok" }, { status: "ok" }]);
	});

	it("keeps D1 rows read low: idle queue check ~free, search scans each table once", async () => {
		const values = Array.from({ length: 200 }, (_, i) => `(${i + 1}, 'https://l${i}.example/', 'Link ${i}')`).join(",");
		await env.links_db.prepare(`INSERT INTO links (id, url, title) VALUES ${values}`).run();
		await env.links_db.prepare("INSERT INTO page_text (link_id, body, status) SELECT id, 'body text ' || id, 'ok' FROM links").run();

		const idle = await env.links_db
			.prepare("SELECT p.link_id AS id, l.url FROM page_text p JOIN links l ON l.id = p.link_id WHERE p.status = 'pending' AND l.deleted_at IS NULL AND p.link_id % ? = ? ORDER BY p.link_id DESC LIMIT ?")
			.bind(1, 0, 2).all();
		expect(idle.meta.rows_read).toBeLessThanOrEqual(2);

		// Same SQL shape the /links search uses.
		const META = "(title LIKE ? OR description LIKE ? OR url LIKE ? OR notes LIKE ?)";
		const like = "%nomatch%";
		const q = await env.links_db
			.prepare(
				`SELECT links.*, CASE WHEN ${META} THEN NULL ELSE (SELECT substr(body, 1, 220) FROM page_text WHERE link_id = links.id) END AS text_snip, COUNT(*) OVER () AS _total FROM links ` +
					`WHERE deleted_at IS NULL AND is_private = 0 AND (${META} OR id IN (SELECT link_id FROM page_text WHERE status = 'ok' AND body LIKE ?)) ORDER BY (text_snip IS NULL) DESC, created_at DESC LIMIT 50 OFFSET 0`,
			)
			.bind(like, like, like, like, like, like, like, like, like)
			.all();
		console.log("ROWS_READ search over 200 links + 200 texts:", q.meta.rows_read);
		expect(q.meta.rows_read).toBeLessThanOrEqual(450);
	});

	it("a save succeeds and is queued even if page-text indexing never completes", async () => {
		let calls = 0;
		vi.stubGlobal("fetch", vi.fn(async () => {
			calls++;
			if (calls === 1) return new Response("<title>Meta ok</title>", { headers: { "Content-Type": "text/html" } });
			throw new Error("page text fetch dies");
		}));
		const res = await post("/links", { url: "https://heavy.example/" });
		expect(res.status).toBe(200);
		const row = (await env.links_db.prepare("SELECT l.title, p.status FROM links l JOIN page_text p ON p.link_id = l.id").first()) as any;
		expect(row).toEqual({ title: "Meta ok", status: "error" });
	});

	it("stops reading a huge page after the byte cap", async () => {
		const big = "<html><body><p>START</p>" + "<p>filler words here</p>".repeat(60000) + "<p>ENDMARKER</p></body></html>";
		vi.stubGlobal("fetch", vi.fn(async () => new Response(big, { headers: { "Content-Type": "text/html" } })));
		await post("/links", { url: "https://huge.example/" });
		const row = (await env.links_db.prepare("SELECT body, status FROM page_text").first()) as any;
		expect(row.status).toBe("ok");
		expect(row.body.startsWith("START")).toBe(true);
		expect(row.body).not.toContain("ENDMARKER");
		expect(row.body.length).toBeLessThanOrEqual(30000);
	});

	// ---- One lock: collections lock their links (is_private) ----
	const UNLOCK = "unlocked=true";
	function req(path: string, init: { method?: string; body?: unknown; unlocked?: boolean } = {}) {
		const headers: Record<string, string> = { Authorization: `Bearer ${API_TOKEN}`, "Content-Type": "application/json" };
		if (init.unlocked) headers.Cookie = UNLOCK;
		return worker.fetch(
			new IncomingRequest("http://example.com" + path, { method: init.method || "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }),
			{ ...env, API_TOKEN },
			createExecutionContext(),
		);
	}
	async function seedCollections() {
		await env.links_db
			.prepare(
				"INSERT INTO links (id, url, title, tags, is_private, archived_at) VALUES " +
					"(1, 'https://a/', 'A', 'diary, notes', 0, NULL), (2, 'https://b/', 'B', 'diary', 0, NULL), " +
					"(3, 'https://c/', 'C', 'recipes', 1, NULL), (4, 'https://d/', 'D', 'recipes', 0, '2026-01-01'), " +
					"(5, 'https://e/', 'E', 'recipes', 0, NULL), (6, 'https://f/', 'F', 'diary, health', 0, NULL), (7, 'https://g/', 'G', 'my_x', 0, NULL)",
			)
			.run();
	}
	const privOf = async () =>
		Object.fromEntries(((await env.links_db.prepare("SELECT id, is_private FROM links ORDER BY id").all()).results as any[]).map((r) => [r.id, r.is_private]));

	it("locking a collection locks its links and hides them everywhere", async () => {
		await seedCollections();
		const res = await req("/collection-meta?tag=diary", { method: "PATCH", body: { locked: 1 } });
		expect(await res.json()).toEqual({ ok: true, changed: 3 });
		expect(await privOf()).toMatchObject({ 1: 1, 2: 1, 6: 1, 3: 1, 4: 0, 5: 0, 7: 0 });

		const links = (await (await req("/links")).json()) as any;
		expect(links.results.map((l: any) => l.title).sort()).toEqual(["E", "G"]);
		const tags = (await (await req("/tags")).json()) as any;
		expect(Object.keys(tags).sort()).toEqual(["my_x", "recipes"]);

		const cols = (await (await req("/collections-data?fresh=1")).json()) as any;
		const diary = cols.collections.find((c: any) => c.tag === "diary");
		expect(diary).toMatchObject({ locked: true, count: null });
		expect(cols.collections.find((c: any) => c.tag === "notes")).toBeUndefined(); // only on a locked link
		expect(await (await req("/collection-links?tag=diary")).json()).toEqual({ links: [], locked: true });
	});

	it("tags that only match by LIKE wildcard are not locked (my_x vs myax)", async () => {
		await env.links_db.prepare("INSERT INTO links (id, url, tags) VALUES (1, 'https://a/', 'my_x'), (2, 'https://b/', 'myax')").run();
		await req("/collection-meta?tag=my_x", { method: "PATCH", body: { locked: 1 } });
		expect(await privOf()).toEqual({ 1: 1, 2: 0 });
	});

	it("links later given a locked collection's tag are locked automatically", async () => {
		await seedCollections();
		await req("/collection-meta?tag=diary", { method: "PATCH", body: { locked: 1 } });
		// batch import
		const b = (await (await req("/links/batch", { method: "POST", body: { links: [{ url: "https://n1/", tags: "Diary" }, { url: "https://n2/", tags: "other" }] } })).json()) as any;
		const imported = (await env.links_db.prepare(`SELECT url, is_private FROM links WHERE id IN (${b.ids.join(",")}) ORDER BY id`).all()).results;
		expect(imported).toEqual([{ url: "https://n1/", is_private: 1 }, { url: "https://n2/", is_private: 0 }]);
		// edit
		const e = (await (await req("/links/5/edit", { method: "PATCH", body: { tags: "recipes, diary", description: "", thumbnail: "" } })).json()) as any;
		expect(e.locked).toBe(true);
		// bulk tag
		const bt = (await (await req("/links/batch-tag", { method: "PATCH", body: { ids: [7], tags: "diary", mode: "append" } })).json()) as any;
		expect(bt.locked).toBe(1);
		expect(await privOf()).toMatchObject({ 5: 1, 7: 1 });
	});

	it("removing a collection's lock needs the lock session and keeps links held by another locked collection", async () => {
		await seedCollections();
		await req("/collection-meta?tag=diary", { method: "PATCH", body: { locked: 1 } });
		await req("/collection-meta?tag=health", { method: "PATCH", body: { locked: 1 } });
		const denied = await req("/collection-meta?tag=diary", { method: "PATCH", body: { locked: 0 } });
		expect(denied.status).toBe(403);
		expect(await privOf()).toMatchObject({ 1: 1, 2: 1, 6: 1 });

		const ok = (await (await req("/collection-meta?tag=diary", { method: "PATCH", body: { locked: 0 }, unlocked: true })).json()) as any;
		expect(ok.changed).toBe(2);
		expect(await privOf()).toMatchObject({ 1: 0, 2: 0, 6: 1 }); // 6 is also in locked "health"
	});

	it("unlocking a single link needs the lock session and is refused inside a locked collection", async () => {
		await seedCollections();
		await req("/collection-meta?tag=diary", { method: "PATCH", body: { locked: 1 } });
		expect((await req("/links/3/private", { method: "PATCH", body: { is_private: 0 } })).status).toBe(403);
		const refused = await req("/links/1/private", { method: "PATCH", body: { is_private: 0 }, unlocked: true });
		expect(refused.status).toBe(409);
		expect(await refused.json()).toEqual({ error: "in_locked_collection", collections: ["diary"] });
		expect((await req("/links/3/private", { method: "PATCH", body: { is_private: 0 }, unlocked: true })).status).toBe(200);
		expect(await privOf()).toMatchObject({ 1: 1, 3: 0 });
	});

	it("collections never show locked links unless unlocked, and report archived counts", async () => {
		await seedCollections(); // link 3 is locked with the ordinary tag "recipes"; link 4 is archived
		const locked = (await (await req("/collection-links?tag=recipes")).json()) as any;
		expect(locked.links.map((l: any) => l.id).sort()).toEqual([4, 5]);
		const cols = (await (await req("/collections-data?fresh=2")).json()) as any;
		expect(cols.collections.find((c: any) => c.tag === "recipes")).toMatchObject({ count: 2, archived: 1, locked: false });

		const unlocked = (await (await req("/collection-links?tag=recipes", { unlocked: true })).json()) as any;
		expect(unlocked.links.map((l: any) => l.id).sort()).toEqual([3, 4, 5]);
		const admin = (await (await req("/tags-admin")).json()) as any[];
		expect(admin.find((t) => t.tag === "recipes").count).toBe(2);
	});

	it("empty tags: hidden from Collections, listed (and removable) in Tag Manager", async () => {
		await env.links_db.prepare("INSERT INTO links (id, url, tags, is_private) VALUES (1, 'https://a/', 'live', 0), (2, 'https://b/', 'secret', 1)").run();
		await env.links_db
			.prepare("INSERT INTO tag_metadata (tag, name, locked) VALUES ('gone', 'Old name', 0), ('gonelocked', NULL, 1), ('secret', NULL, 1)")
			.run();
		const cols = (await (await req("/collections-data?fresh=e1")).json()) as any;
		expect(cols.collections.map((c: any) => c.tag).sort()).toEqual(["live", "secret"]); // secret = padlock entry, has a link
		const colsU = (await (await req("/collections-data?fresh=e2", { unlocked: true })).json()) as any;
		expect(colsU.collections.map((c: any) => c.tag).sort()).toEqual(["live", "secret"]);

		const admin = (await (await req("/tags-admin?fresh=e3")).json()) as any[];
		expect(admin).toEqual([{ tag: "live", count: 1 }, { tag: "gone", count: 0, empty: true }]);
		const adminU = (await (await req("/tags-admin?fresh=e4", { unlocked: true })).json()) as any[];
		expect(adminU.filter((t) => t.empty).map((t) => t.tag).sort()).toEqual(["gone", "gonelocked"]);

		await req("/delete-tag", { method: "POST", body: { tag: "gone" } });
		const left = (await env.links_db.prepare("SELECT tag FROM tag_metadata ORDER BY tag").all()).results.map((r: any) => r.tag);
		expect(left).toEqual(["gonelocked", "secret"]);
	});

	it("Archive tab: tag list from archived links only, and the tag filter applies", async () => {
		await env.links_db
			.prepare(
				"INSERT INTO links (id, url, title, tags, archived_at, is_private) VALUES " +
					"(1, 'https://a/', 'A', 'news', NULL, 0), (2, 'https://b/', 'B', 'news, old', '2026-01-01', 0), " +
					"(3, 'https://c/', 'C', 'recipes', '2026-01-01', 0), (4, 'https://d/', 'D', 'recipes', '2026-01-01', 1)",
			)
			.run();
		const archTags = await (await req("/tags?view=archive")).json();
		expect(archTags).toEqual({ news: 1, old: 1, recipes: 1 }); // locked D not counted
		const allTags = await (await req("/tags")).json();
		expect(allTags).toEqual({ news: 1 });

		const filtered = (await (await req("/links?view=archive&tags=recipes")).json()) as any;
		expect(filtered.results.map((l: any) => l.title)).toEqual(["C"]);
		expect(filtered.total).toBe(1);
		const unfiltered = (await (await req("/links?view=archive")).json()) as any;
		expect(unfiltered.total).toBe(2);
	});
	it("pinned links sort first in All, Archive, search and collections", async () => {
		await env.links_db
			.prepare(
				"INSERT INTO links (id, url, title, tags, archived_at, created_at) VALUES " +
					"(1, 'https://a/', 'A cat', 'pets', NULL, '2026-01-01'), (2, 'https://b/', 'B cat', 'pets', NULL, '2026-03-01'), " +
					"(3, 'https://c/', 'C cat', 'pets', NULL, '2026-02-01'), (4, 'https://d/', 'D', 'pets', '2026-04-01', '2026-01-15'), " +
					"(5, 'https://e/', 'E', 'pets', '2026-04-01', '2026-03-15')",
			)
			.run();
		const titles = async (p: string) => ((await (await req(p)).json()) as any).results.map((l: any) => l.title);
		expect(await titles("/links?fresh=p0")).toEqual(["B cat", "C cat", "A cat"]);

		expect((await req("/links/1/pin", { method: "PATCH", body: { pinned: 1 } })).status).toBe(200);
		expect(await titles("/links?fresh=p1")).toEqual(["A cat", "B cat", "C cat"]);
		expect(await titles("/links?fresh=p2&search=cat")).toEqual(["A cat", "B cat", "C cat"]);
		expect(await titles("/links?fresh=p3&tags=pets")).toEqual(["A cat", "B cat", "C cat"]);

		await req("/links/batch-pin", { method: "PATCH", body: { ids: [4, 1], pinned: 1 } });
		expect(await titles("/links?view=archive&fresh=p4")).toEqual(["D", "E"]);
		const col = (await (await req("/collection-links?tag=pets&fresh=p5")).json()) as any;
		expect(col.links.map((l: any) => l.title).slice(0, 2).sort()).toEqual(["A cat", "D"]);
		const a = (await env.links_db.prepare("SELECT pinned_at FROM links WHERE id = 1").first()) as any;
		expect(a.pinned_at).not.toBeNull(); // batch pin keeps the original pin time

		await req("/links/batch-pin", { method: "PATCH", body: { ids: [1, 4], pinned: 0 } });
		expect(await titles("/links?fresh=p6")).toEqual(["B cat", "C cat", "A cat"]);
	});
	it("tag colours: set, list, reset to auto, kept on rename, hidden for locked collections", async () => {
		await env.links_db.prepare("INSERT INTO links (id, url, tags) VALUES (1, 'https://a/', 'news, food')").run();
		await env.links_db.prepare("INSERT INTO tag_metadata (tag, name, locked) VALUES ('news', 'News', 0), ('secret', NULL, 1)").run();
		expect((await req("/tag-color", { method: "POST", body: { tag: "News", color: 3 } })).status).toBe(200);
		expect((await req("/tag-color", { method: "POST", body: { tag: "food", color: 7 } })).status).toBe(200);
		expect((await req("/tag-color", { method: "POST", body: { tag: "secret", color: 1 } })).status).toBe(200);
		expect((await req("/tag-color", { method: "POST", body: { tag: "food", color: 10 } })).status).toBe(400);
		expect((await req("/tag-color", { method: "POST", body: { tag: "", color: 1 } })).status).toBe(400);
		expect(await (await req("/tag-colors?fresh=c1")).json()).toEqual({ news: 3, food: 7 });
		expect(await (await req("/tag-colors?fresh=c2", { unlocked: true })).json()).toEqual({ news: 3, food: 7, secret: 1 });
		const meta = (await env.links_db.prepare("SELECT name FROM tag_metadata WHERE tag = 'news'").first()) as any;
		expect(meta.name).toBe("News"); // colour upsert leaves the collection name alone

		await req("/tag-color", { method: "POST", body: { tag: "food", color: null } });
		await req("/rename-tag", { method: "POST", body: { from: "news", to: "headlines" } });
		expect(await (await req("/tag-colors?fresh=c3")).json()).toEqual({ headlines: 3 });
	});
});
