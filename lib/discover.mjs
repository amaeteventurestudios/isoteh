// Isoteh Discover: a "Recommended for you" strip for websites, newsletters, apps and games.
//
// A strip shows six cards by default, in three kinds:
//   own       more pages from the same place, so readers stay (the reason to install it);
//   traded    pages from other Discover places on related topics. Every two traded cards a place shows (and readers
//             really see) earns it one card shown somewhere else. No money moves;
//   sponsored paid cards from Isoteh campaigns, always labelled "Sponsored". The place keeps 70% (a discover slot's
//             fee is 30%). Until there is paid demand, these spaces go to traded cards.
// Cards are matched by what the page is about (its words against each card's words, rarer words counting more) and
// by what readers of the network click on, never by who is reading. Nothing about a reader is stored.
//
// Places join by giving a page list: their llms.txt, sitemap.xml or a JSON feed. Isoteh reads it every 12 hours, and
// fills in each page's title, line and picture from the page itself.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { privateIp } from './preview.mjs';
import { sign, unsign, token, now, words, isBot, id, httpError, int, esc } from './util.mjs';

const DAY = 86_400_000;
const KINDS = { o: 'own', t: 'traded', p: 'sponsored' };
export const DISCOVER_FEE_BPS = 3000;               // the place keeps 70% of what sponsored cards earn
const START_CREDITS = 200;                           // a new place's cards are shown this many times before it has earned any
const CRAWL_EVERY = 12 * 3_600_000;

const SCHEMA = [
  // one card: a page of a place
  `CREATE TABLE IF NOT EXISTS discover_items (id TEXT PRIMARY KEY, property_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
    about TEXT NOT NULL DEFAULT '', image TEXT, words TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
    seen_at INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE (property_id, url))`,
  // the trade: traded cards a place showed (and readers saw), and its own cards seen elsewhere
  `CREATE TABLE IF NOT EXISTS discover_trade (property_id TEXT PRIMARY KEY, shown INTEGER NOT NULL DEFAULT 0, given INTEGER NOT NULL DEFAULT 0,
    bonus INTEGER NOT NULL DEFAULT ${START_CREDITS}, sent_clicks INTEGER NOT NULL DEFAULT 0, got_clicks INTEGER NOT NULL DEFAULT 0)`,
  // counts per day, card, strip and kind; no row ever names a person
  `CREATE TABLE IF NOT EXISTS discover_stats (day TEXT NOT NULL, item_id TEXT NOT NULL, slot_id TEXT NOT NULL, kind TEXT NOT NULL,
    serves INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, item_id, slot_id, kind))`,
  // a newsletter issue shows the same cards in every inbox, so its links always match what was sent
  `CREATE TABLE IF NOT EXISTS discover_issues (slot_id TEXT NOT NULL, issue TEXT NOT NULL, cards TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (slot_id, issue))`,
  `CREATE INDEX IF NOT EXISTS discover_items_prop ON discover_items (property_id, status)`,
];

/** Add Discover's tables and columns (called from openDb's caller once). */
export function discoverSchema(db) {
  for (const s of SCHEMA) db.raw.exec(s);
  const cols = (t) => db.raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  for (const [t, c, def] of [['properties', 'feed', 'TEXT'], ['properties', 'crawled', 'INTEGER'], ['properties', 'discover', 'INTEGER NOT NULL DEFAULT 0'],
    ['properties', 'crawl_note', 'TEXT'], ['slots', 'mix', "TEXT NOT NULL DEFAULT ''"], ['campaigns', 'cpc', 'INTEGER NOT NULL DEFAULT 0'],
    ['stats', 'settled_clicks', 'INTEGER NOT NULL DEFAULT 0']]) if (!cols(t).includes(c)) db.raw.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
}

// ---- headlines: the network stays clean ----
const BAIT = [
  /doctors? (hate|are (stunned|baffled|speechless))/i, /one (weird|simple|strange) trick/i, /you won'?t believe/i, /what happens next/i,
  /(this|one) (weird|bizarre|simple) (thing|tip)/i, /(shocking|jaw[- ]dropping|mind[- ]blowing) (truth|secret|photos?)/i,
  /\b(they|big \w+) (don'?t|doesn'?t) want you to know/i, /\bnumber \d+ will (shock|surprise|amaze)/i, /\bmiracle (cure|pill|drug)\b/i,
  /\b(lose|drop) \d+ ?(lbs?|pounds|kg) in \d+ days?/i, /\bget rich quick\b/i, /\bclick here\b/i, /(!!|\?\?|!\?)/,
];
/** Why a headline (or its line) can't run, or '' when it can. */
export function clickbait(...texts) {
  for (const t of texts) {
    const s = String(t ?? '');
    if (BAIT.some((re) => re.test(s))) return 'Write what the page really is: no "you won\'t believe", secret tricks, miracle cures or stacked "!!"';
    const letters = s.replace(/[^A-Za-z]/g, '');
    if (letters.length >= 12 && letters === letters.toUpperCase()) return 'Write the headline in normal case, not all capitals';
  }
  return '';
}

// ---- reading a place's page list, safely ----
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', hellip: '…' };
const clean = (s, n) => String(s ?? '').replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m)
  .replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
function meta(html, key) {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0], k = tag.match(/\b(?:property|name)\s*=\s*["']?([^"'\s>]+)/i)?.[1]?.toLowerCase();
    if (k === key) return tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)?.slice(1).find((v) => v !== undefined) ?? '';
  }
  return '';
}
/** "Popcorn machine | Amaete Cutaways" -> "Popcorn machine" (when the site's name is the other half). */
export function cardTitle(t, site = '') {
  const parts = String(t).split(/\s+[|·•–—]\s+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return String(t).trim();
  const s = String(site).toLowerCase();
  const keep = parts.filter((p) => !s || !s.includes(p.toLowerCase()) && !p.toLowerCase().includes(s));
  return (keep[0] ?? parts[0]).trim();
}
export function pageCard(html, base, site = '') {
  const title = cardTitle(clean(meta(html, 'og:title') || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1], 140), site).slice(0, 110);
  const about = clean(meta(html, 'og:description') || meta(html, 'description') || meta(html, 'twitter:description'), 200);
  let image = meta(html, 'og:image') || meta(html, 'og:image:url') || meta(html, 'twitter:image');
  try { image = image ? new URL(clean(image, 600), base).href : ''; } catch { image = ''; }
  if (!image.startsWith('https://')) image = '';
  const keywords = clean(meta(html, 'keywords'), 300);
  const noindex = /noindex/i.test(meta(html, 'robots'));
  return { title, about, image, keywords, noindex };
}

/** Read a list of pages: llms.txt (markdown links), sitemap.xml (or an index of sitemaps) or a JSON feed. */
export function parseList(text, base) {
  const out = [];
  const add = (url, title = '', about = '', image = '') => {
    try {
      const u = new URL(url, base); u.hash = '';
      if (!/^https:$/.test(u.protocol)) return;
      out.push({ url: u.href, title: clean(title, 110), about: clean(about, 200), image: /^https:\/\//.test(image) ? image : '' });
    } catch { /* skip */ }
  };
  const t = String(text).trim();
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t);
      for (const it of j.items ?? []) add(it.url ?? it.external_url, it.title, it.summary ?? it.content_text, it.image ?? it.banner_image);
    } catch { /* not JSON after all */ }
    return { pages: out, sitemaps: [] };
  }
  if (/<(urlset|sitemapindex)\b/i.test(t)) {
    const locs = [...t.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => clean(m[1], 600));
    if (/<sitemapindex\b/i.test(t)) return { pages: [], sitemaps: locs.slice(0, 5) };
    for (const l of locs) add(l);
    return { pages: out, sitemaps: [] };
  }
  for (const m of t.matchAll(/^\s*(?:[-*+]|\d+\.)\s*\[([^\]]{2,200})\]\((https?:\/\/[^)\s]+)\)\s*(?:[:–—-]\s*(.*))?$/gm)) add(m[2], m[1], m[3] ?? '');
  return { pages: out, sitemaps: [] };
}

export function makeDiscover({ db, cfg, engine, market, hooks = {}, fetchImpl = fetch, resolve = (h) => lookup(h, { all: true }) }) {
  discoverSchema(db);

  // ---- fetching other people's pages: public addresses only, at every redirect; size and time capped ----
  async function get(raw, { max = 1_500_000, head = false, accept = '*/*' } = {}) {
    let u = new URL(raw);
    for (let hop = 0; hop < 4; hop++) {
      if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.port && !['80', '443'].includes(u.port))) throw httpError(400, 'Use a normal web address');
      const host = u.hostname.replace(/^\[|\]$/g, '');
      const addrs = isIP(host) ? [{ address: host }] : await resolve(host);
      if (!addrs.length || addrs.some((x) => privateIp(x.address))) throw httpError(400, 'That address is not a public website');
      const r = await fetchImpl(u, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'user-agent': `Mozilla/5.0 (compatible; ${cfg.brand}Discover/1.0)`, accept } });
      if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.get('location')) { u = new URL(r.headers.get('location'), u); continue; }
      if (!r.ok) throw httpError(502, `${u.host} answered ${r.status}`);
      let text = '', got = 0;
      const dec = new TextDecoder();
      for await (const chunk of r.body) { got += chunk.length; text += dec.decode(chunk, { stream: true }); if (got > max || (head && /<\/head>/i.test(text))) break; }
      return { text, url: u };
    }
    throw httpError(502, 'Too many redirects');
  }

  const sameSite = (a, b) => { const x = a.replace(/^www\./, ''), y = b.replace(/^www\./, ''); return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`); };

  /** Read a place's page list and refresh its cards. Returns { pages, added, note }. */
  async function crawl(propertyId, { pageFetches = 400 } = {}) {
    const prop = db.get('SELECT * FROM properties WHERE id = ?', propertyId);
    if (!prop) throw httpError(404, 'No such place');
    let base;
    try { base = new URL(prop.url || prop.feed); } catch { throw httpError(400, 'Add the place\'s web address first'); }
    const lists = prop.feed ? [prop.feed] : [new URL('/llms.txt', base).href, new URL('/sitemap.xml', base).href];
    const found = new Map();
    let read = 0, note = '';
    const take = (pages) => {
      for (const pg of pages) {
        let h; try { h = new URL(pg.url).hostname; } catch { continue; }
        if (!sameSite(h, base.hostname)) continue;
        const o = found.get(pg.url);
        if (o) { for (const [k, v] of Object.entries(pg)) if (v && !o[k]) o[k] = v; } else if (found.size < 600) found.set(pg.url, pg);
      }
    };
    for (const l of lists) {
      try {
        const { text } = await get(l);
        const { pages, sitemaps } = parseList(text, l);
        take(pages); read++;
        for (const sm of sitemaps) try { take(parseList((await get(sm)).text, sm).pages); } catch { /* one bad child list */ }
      } catch (e) { note = `${l}: ${e.message}`; }
      // a sitemap adds pages llms.txt left out; both are read when there's no feed of its own
    }
    // the place's own front page is always a candidate: for a game or a one-page tool it is the card to share
    if (!found.has(base.href) && /^https:$/.test(base.protocol)) found.set(base.href, { url: base.href, title: '', about: '', image: '' });
    if (!read) note = note || 'No page list found';
    const t = now();
    const old = new Map(db.all('SELECT * FROM discover_items WHERE property_id = ?', prop.id).map((r) => [r.url, r]));
    // fill in titles and pictures from the pages themselves: the ones we know least about first
    const todo = [...found.values()].filter((pg) => {
      const o = old.get(pg.url);
      return !(pg.title && pg.image) && !(o && o.title && (o.image || o.updated > t - 7 * DAY));
    }).slice(0, pageFetches);
    let i = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < todo.length) {
        const pg = todo[i++];
        try {
          const { text, url } = await get(pg.url, { max: 300_000, head: true, accept: 'text/html' });
          const c = pageCard(text, url, prop.name);
          if (c.noindex) { pg.skip = true; continue; }
          pg.title = pg.title || c.title; pg.about = pg.about || c.about; pg.image = pg.image || c.image; pg.keywords = c.keywords;
        } catch { /* keep what the list said */ }
      }
    }));
    let added = 0;
    const isHome = (u) => new URL(u).pathname === '/';
    const few = [...found.values()].filter((pg) => !pg.skip && !isHome(pg.url) && (pg.title || old.get(pg.url)?.title)).length < 3;
    if (!read && !found.get(base.href)?.title) { db.patch('properties', prop.id, { crawled: t, crawl_note: note }); return { pages: 0, added: 0, note }; }
    db.tx(() => {
      for (const pg of found.values()) {
        if (pg.skip) continue;
        const o = old.get(pg.url);
        const title = pg.title || o?.title || '';
        const path = decodeURIComponent(new URL(pg.url).pathname).replace(/[-_/]+/g, ' ');
        const row = { title, about: pg.about || o?.about || '', image: pg.image || o?.image || null,
          words: words(`${title} ${pg.about ?? o?.about ?? ''} ${pg.keywords ?? ''} ${path}`).join(' '), seen_at: t, updated: t };
        // pages with no title don't make cards; the front page only does when the place has few other pages
        const status = o && ['hidden', 'rejected'].includes(o.status) ? o.status : title && (!isHome(pg.url) || few) ? 'active' : 'pending';
        if (o) db.patch('discover_items', o.id, { ...row, status });
        else { db.insert('discover_items', { id: id('di'), property_id: prop.id, url: pg.url, ...row, status, created: t }); added++; }
      }
      // pages no longer listed stop showing (but keep their counts)
      db.run(`UPDATE discover_items SET status = 'gone' WHERE property_id = ? AND (seen_at IS NULL OR seen_at < ?) AND status IN ('active','pending')`, prop.id, t);
      db.patch('properties', prop.id, { crawled: t, crawl_note: note || null });
    });
    cache.at = 0;
    return { pages: found.size, added, note };
  }

  let crawling = false;
  /** Every few minutes: read the next place whose list is due. */
  async function crawlDue() {
    if (crawling) return;
    crawling = true;
    try {
      const p = db.get(`SELECT id FROM properties WHERE discover = 1 AND status = 'active' AND (url IS NOT NULL OR feed IS NOT NULL)
        AND (crawled IS NULL OR crawled < ?) ORDER BY COALESCE(crawled, 0) LIMIT 1`, now() - CRAWL_EVERY);
      if (p) await crawl(p.id).catch((e) => console.error('discover crawl', p.id, e.message));
    } finally { crawling = false; }
  }

  // ---- the card library in memory, refreshed every five minutes ----
  const cache = { at: 0, items: [], byId: new Map(), df: new Map(), ctr: new Map(), base: 0 };
  function library(t = now()) {
    if (t - cache.at < 300_000 && cache.at) return cache;
    const items = db.all(`SELECT i.id, i.property_id, i.url, i.title, i.about, i.image, i.words, p.name site, p.kind, p.discover
      FROM discover_items i JOIN properties p ON p.id = i.property_id WHERE i.status = 'active' AND p.status = 'active'`)
      .map((r) => ({ ...r, w: new Set(r.words.split(' ').filter(Boolean)) }));
    const df = new Map();
    for (const it of items) for (const w of it.w) df.set(w, (df.get(w) ?? 0) + 1);
    const since = engine.today(t - 30 * DAY);
    const ctr = new Map(db.all(`SELECT item_id, SUM(views) v, SUM(clicks) c FROM discover_stats WHERE day >= ? GROUP BY item_id`, since).map((r) => [r.item_id, r]));
    const all = db.get(`SELECT COALESCE(SUM(views),0) v, COALESCE(SUM(clicks),0) c FROM discover_stats WHERE day >= ?`, since);
    Object.assign(cache, { at: t, items, byId: new Map(items.map((x) => [x.id, x])), df, ctr, base: (all.c + 1) / (all.v + 40), n: items.length });
    return cache;
  }
  const idf = (lib, w) => Math.log(1 + lib.n / (1 + (lib.df.get(w) ?? 0)));
  /** How well a card fits the page, times how often readers pick it, with a little chance so strips stay fresh. */
  function score(lib, it, ctx, rnd = Math.random) {
    let rel = 0;
    for (const w of ctx) if (it.w.has(w)) rel += idf(lib, w);
    const s = lib.ctr.get(it.id);
    const ctr = Math.min(3, Math.max(0.5, ((s?.c ?? 0) + 1) / ((s?.v ?? 0) + 40) / lib.base));
    return (rel + 0.3) * ctr * (0.75 + rnd() * 0.5);
  }

  function credits() {
    return new Map(db.all('SELECT property_id, bonus + shown / 2 - given n FROM discover_trade').map((r) => [r.property_id, r.n]));
  }
  const ensureTrade = (pid) => db.run('INSERT OR IGNORE INTO discover_trade (property_id) VALUES (?)', pid);

  /** Paid cards for a strip: native ads from campaigns priced per click or per thousand views. */
  function sponsored(slot, prop, ctxWords, ctx, n, t) {
    if (!slot.network || n <= 0) return [];
    const rows = db.all(`SELECT a.*, c.cpm, c.cpc, c.priority, c.keywords ckw, c.countries, c.id cid FROM campaigns c JOIN ads a ON a.campaign_id = c.id
      WHERE c.status = 'active' AND (c.starts IS NULL OR c.starts <= ?) AND (c.ends IS NULL OR c.ends > ?) AND (c.cpm > 0 OR c.cpc > 0)
        AND c.spent < c.budget AND c.currency = ? AND a.review = 'approved' AND a.kind = 'native' AND a.title <> ''`, t, t, prop.currency);
    const context = new Set([...ctxWords, ...words(prop.keywords)]);
    const fit = rows.filter((a) => (!a.ckw || words(a.ckw).some((w) => context.has(w)))
      && (!a.countries || (ctx.country && a.countries.split(',').map((c) => c.trim().toUpperCase()).includes(ctx.country)))
      && (!hooks.groupOk || hooks.groupOk(a.group_id, slot, prop, ctx)));
    const out = [], used = new Set();
    while (out.length < n) {
      const pool = fit.filter((a) => !used.has(a.cid));
      if (!pool.length) break;
      const best = Math.min(...pool.map((a) => a.priority));
      const top = pool.filter((a) => a.priority === best);
      // a price per click is weighed as if one view in a hundred is clicked
      const bid = (a) => a.cpm || a.cpc * 10;
      let r = Math.random() * top.reduce((s, a) => s + bid(a), 0), pick = top[top.length - 1];
      for (const a of top) { r -= bid(a); if (r <= 0) { pick = a; break; } }
      used.add(pick.cid); out.push(pick);
    }
    return out;
  }

  /** Choose a strip's cards. ctx: { url, kw: [], title, country, n } */
  function choose(slot, ctx = {}, t = now()) {
    if (ctx.private || !slot || slot.status !== 'active' || slot.format !== 'discover') return null;
    const prop = db.get('SELECT * FROM properties WHERE id = ?', slot.property_id);
    if (!prop || prop.status !== 'active') return null;
    const [own, trade, paid] = mixOf(slot);
    const total = Math.max(1, Math.min(12, int(ctx.n, own + trade + paid)));
    const lib = library(t);
    const here = String(ctx.url ?? '').split(/[?#]/)[0];
    const ctxWords = new Set([...words(ctx.title), ...(ctx.kw ?? []), ...words(slot.keywords), ...words(prop.keywords)]);
    const rank = (list) => list.map((it) => ({ it, s: score(lib, it, ctxWords) })).sort((a, b) => b.s - a.s).map((x) => x.it);
    const hereTitle = String(ctx.title ?? '').trim().toLowerCase();
    const ownList = rank(lib.items.filter((it) => it.property_id === prop.id && it.url !== here && !(hereTitle && String(it.title).trim().toLowerCase() === hereTitle)));
    const left = credits();
    const tradeList = prop.discover ? rank(lib.items.filter((it) => it.property_id !== prop.id && it.discover && (left.get(it.property_id) ?? START_CREDITS) > 0)) : [];
    const ads = sponsored(slot, prop, ctxWords, ctx, Math.min(paid, total), t);
    // one traded card per place, so a strip shows the network, not one neighbour
    const traded = [], sites = new Set();
    for (const it of tradeList) { if (traded.length >= trade + (paid - ads.length)) break; if (!sites.has(it.property_id)) { sites.add(it.property_id); traded.push(it); } }
    const mine = ownList.slice(0, Math.max(own, total - traded.length - ads.length));
    // interleave: own, traded, sponsored, own, traded, sponsored ...
    const queues = [mine.map((it) => ['o', it]), traded.map((it) => ['t', it]), ads.map((a) => ['p', a])];
    const cards = [];
    while (cards.length < total && queues.some((q) => q.length)) for (const q of queues) if (q.length && cards.length < total) cards.push(q.shift());
    return { prop, cards };
  }
  function mixOf(slot) {
    const m = String(slot.mix || '2,2,2').split(',').map((x) => Math.max(0, Math.min(6, int(x))));
    return m.length === 3 && m.some(Boolean) ? m : [2, 2, 2];
  }

  // ---- counting ----
  const bump = (col, itemId, slotId, kind, t, n = 1) => db.run(`INSERT INTO discover_stats (day, item_id, slot_id, kind, ${col}) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (day, item_id, slot_id, kind) DO UPDATE SET ${col} = ${col} + ?`, engine.today(t), itemId, slotId, kind, n, n);

  /** Turn a choice into what a strip shows, with signed links and a view token. */
  function present(slot, choice, ua, t = now()) {
    const n = token(9), bot = isBot(ua);
    const cards = choice.cards.map(([k, x], i) => {
      const href = `${cfg.publicUrl}/dc?k=${encodeURIComponent(sign({ s: slot.id, k, i: x.id, n: `${n}.${i}`, t }, cfg.key))}`;
      if (!bot) { if (k === 'p') engine.bump('serves', x.id, slot.id, '', t); else bump('serves', x.id, slot.id, k, t); }
      if (k === 'p') return { kind: 'sponsored', title: x.title, about: x.body, image: imgUrl(x.image), site: x.sponsor, cta: x.cta, label: 'Sponsored', href };
      return { kind: KINDS[k], title: x.title, about: x.about, image: x.image, site: x.site, label: k === 't' ? x.site : '', href, same: k === 'o' };
    });
    const k = sign({ s: slot.id, c: choice.cards.map(([kk, x]) => [kk, x.id]), n, t }, cfg.key);
    return { label: 'Recommended for you', cards, view: `${cfg.publicUrl}/t/dv?k=${encodeURIComponent(k)}`, about: `${cfg.publicUrl}/discover` };
  }
  const imgUrl = (f) => (f ? (/^https?:/.test(f) ? f : `${cfg.publicUrl}/cr/${f}`) : null);

  /** A strip was seen: count every card once, and move the trade. */
  function viewed(k, ua, t = now()) {
    const v = unsign(k, cfg.key);
    if (!v || !Array.isArray(v.c) || t - v.t > 2 * 3_600_000 || t < v.t - 60_000 || isBot(ua)) return false;
    if (!engine.firstTime(v.n, 'dview', t)) return false;
    const slot = db.get('SELECT property_id FROM slots WHERE id = ?', v.s);
    if (!slot) return false;
    db.tx(() => {
      let traded = 0;
      for (const [kind, itemId] of v.c.slice(0, 12)) {
        if (kind === 'p') { engine.bump('views', itemId, v.s, '', t); continue; }
        bump('views', itemId, v.s, kind, t);
        if (kind === 't') {
          const it = db.get('SELECT property_id FROM discover_items WHERE id = ?', itemId);
          if (it) { ensureTrade(it.property_id); db.run('UPDATE discover_trade SET given = given + 1 WHERE property_id = ?', it.property_id); traded++; }
        }
      }
      if (traded) { ensureTrade(slot.property_id); db.run('UPDATE discover_trade SET shown = shown + ? WHERE property_id = ?', traded, slot.property_id); }
    });
    return true;
  }

  /** A card was clicked: count it once and say where to go. */
  function clicked(k, ua, t = now()) {
    const v = unsign(k, cfg.key);
    if (!v || !v.i || !KINDS[v.k]) return null;
    const fresh = t - v.t <= 7 * DAY && !isBot(ua) && engine.firstTime(v.n, 'dclick', t);
    if (v.k === 'p') {
      const ad = db.get('SELECT url FROM ads WHERE id = ?', v.i);
      if (!ad) return null;
      if (fresh) engine.bump('clicks', v.i, v.s, '', t);
      return engine.withRef(engine.withUtm(ad.url, 'discover'), v.i);
    }
    const it = db.get('SELECT * FROM discover_items WHERE id = ?', v.i);
    if (!it) return null;
    if (fresh) {
      bump('clicks', it.id, v.s, v.k, t);
      if (v.k === 't') {
        const slot = db.get('SELECT property_id FROM slots WHERE id = ?', v.s);
        ensureTrade(it.property_id); db.run('UPDATE discover_trade SET got_clicks = got_clicks + 1 WHERE property_id = ?', it.property_id);
        if (slot) { ensureTrade(slot.property_id); db.run('UPDATE discover_trade SET sent_clicks = sent_clicks + 1 WHERE property_id = ?', slot.property_id); }
      }
    }
    return v.k === 't' ? engine.withUtm(it.url, 'discover') : it.url;
  }

  // ---- newsletters: the same cards for every inbox of one issue ----
  function issue(slot, name, t = now()) {
    const key = String(name || 'default').slice(0, 60);
    let row = db.get('SELECT * FROM discover_issues WHERE slot_id = ? AND issue = ?', slot.id, key);
    if (!row) {
      const choice = choose(slot, { n: Math.min(4, mixOf(slot).reduce((a, b) => a + b, 0)) }, t);
      const cards = (choice?.cards ?? []).map(([k, x]) => [k, x.id]);
      db.run('INSERT OR IGNORE INTO discover_issues (slot_id, issue, cards, at) VALUES (?, ?, ?, ?)', slot.id, key, JSON.stringify(cards), t);
      row = db.get('SELECT * FROM discover_issues WHERE slot_id = ? AND issue = ?', slot.id, key);
    }
    const cards = JSON.parse(row.cards).map(([k, itemId]) => {
      if (k === 'p') { const a = db.get('SELECT * FROM ads WHERE id = ?', itemId); return a && [k, a]; }
      const it = db.get(`SELECT i.*, p.name site FROM discover_items i JOIN properties p ON p.id = i.property_id WHERE i.id = ?`, itemId);
      return it && [k, it];
    }).filter(Boolean);
    return { key, cards };
  }
  function emailBlock(slot, name) {
    const { key, cards } = issue(slot, name);
    const i = encodeURIComponent(key);
    const link = (n) => `${cfg.publicUrl}/e/d/${slot.id}/${n}?i=${i}`;
    const list = cards.map(([k, x], n) => ({ kind: KINDS[k], title: x.title, about: k === 'p' ? x.body : x.about, image: k === 'p' ? imgUrl(x.image) : x.image,
      site: k === 'p' ? x.sponsor : x.site, label: k === 'p' ? 'Sponsored' : '', link: link(n) }));
    const cell = (c) => `<td width="50%" valign="top" style="padding:6px">${c.image ? `<a href="${esc(c.link)}"><img src="${esc(c.image)}" width="270" alt="" style="display:block;width:100%;height:auto;border:0;border-radius:6px"></a>` : ''}
<div style="font:11px sans-serif;color:#777;padding-top:6px">${esc(c.label ? `${c.label} · ${c.site}` : c.site)}</div>
<a href="${esc(c.link)}" style="font:bold 15px/1.3 sans-serif;color:#111;text-decoration:none">${esc(c.title)}</a></td>`;
    const rows = [];
    for (let n = 0; n < list.length; n += 2) rows.push(`<tr>${cell(list[n])}${list[n + 1] ? cell(list[n + 1]) : '<td width="50%"></td>'}</tr>`);
    const html = `<table role="presentation" width="100%" style="max-width:600px;margin:16px auto"><tr><td colspan="2" style="font:bold 13px sans-serif;padding:6px">Recommended for you</td></tr>
${rows.join('\n')}
<tr><td colspan="2"><img src="${cfg.publicUrl}/e/d/${slot.id}.gif?i=${i}" width="1" height="1" alt=""></td></tr></table>`;
    return { issue: key, cards: list, html };
  }
  function emailOpened(slot, name, t = now()) {
    const { cards } = issue(slot, name, t);
    const k = sign({ s: slot.id, c: cards.map(([kk, x]) => [kk, x.id]), n: token(9), t }, cfg.key);
    return viewed(k, 'Mozilla/5.0 (mail)', t);
  }
  function emailClick(slot, name, pos, ua, t = now()) {
    const { cards } = issue(slot, name, t);
    const c = cards[int(pos, -1)];
    if (!c) return null;
    const [k, x] = c;
    return clicked(sign({ s: slot.id, k, i: x.id, n: token(9), t }, cfg.key), ua, t);
  }

  // ---- the studio's own places: the network starts on them (discover/house.json) ----
  function seedHouse(file) {
    if (!existsSync(file)) return 0;
    const house = JSON.parse(readFileSync(file, 'utf8'));
    const org = house.org;
    const t = now();
    db.tx(() => {
      if (!db.get('SELECT 1 FROM accounts WHERE id = ?', org.id)) db.insert('accounts', { id: org.id, email: `${org.id}@orgs.invalid`, name: org.name, pw: '!', role: 'member', kind: 'org', website: org.website ?? null, created: t });
      const admin = cfg.adminEmail && db.get('SELECT id FROM accounts WHERE email = ?', cfg.adminEmail);
      if (admin) db.run(`INSERT OR IGNORE INTO members (org_id, account_id, role, created) VALUES (?, ?, 'admin', ?)`, org.id, admin.id, t);
      for (const s of house.places) {
        const pid = `pr_h_${s.key}`, sid = `sl_d_${s.key}`;
        const row = { name: s.name, url: s.url, about: s.about ?? '', keywords: s.keywords ?? '', feed: s.feed ?? null, discover: 1 };
        if (db.get('SELECT 1 FROM properties WHERE id = ?', pid)) db.patch('properties', pid, row);
        else db.insert('properties', { id: pid, account_id: org.id, kind: s.kind ?? 'site', country: 'US', audience: 0, currency: 'USD', status: 'active', created: t, ...row });
        if (!db.get('SELECT 1 FROM slots WHERE id = ?', sid)) db.insert('slots', { id: sid, property_id: pid, name: 'Discover strip', format: 'discover', keywords: '',
          booking_open: 0, approve: 1, network: 1, fee_bps: DISCOVER_FEE_BPS, mix: '2,2,2', status: 'active', created: t });
        ensureTrade(pid);
      }
      // promoted pages of our own (the books, when picked) ride the trade like any other place's cards
      if (house.promos?.length) {
        const pid = 'pr_h_promos';
        if (!db.get('SELECT 1 FROM properties WHERE id = ?', pid)) db.insert('properties', { id: pid, account_id: org.id, kind: 'site', name: org.name, url: org.website ?? null,
          about: 'Promoted pages', keywords: '', country: 'US', audience: 0, currency: 'USD', status: 'active', discover: 1, crawled: t, created: t });
        ensureTrade(pid);
        db.run('UPDATE discover_trade SET bonus = 1000000000 WHERE property_id = ?', pid);
        for (const pr of house.promos) {
          const row = { title: pr.title, about: pr.about ?? '', image: pr.image ?? null, words: words(`${pr.title} ${pr.about ?? ''} ${pr.keywords ?? ''}`).join(' '), status: 'active', seen_at: t, updated: t };
          const o = db.get('SELECT id FROM discover_items WHERE property_id = ? AND url = ?', pid, pr.url);
          if (o) db.patch('discover_items', o.id, row); else db.insert('discover_items', { id: id('di'), property_id: pid, url: pr.url, created: t, ...row });
        }
      }
    });
    cache.at = 0;
    return house.places.length;
  }

  // ---- the signed-in API: joining, the cards, the trade ----
  function placeView(p) {
    const tr = db.get('SELECT * FROM discover_trade WHERE property_id = ?', p.id) ?? { shown: 0, given: 0, bonus: START_CREDITS, sent_clicks: 0, got_clicks: 0 };
    const items = db.get(`SELECT COUNT(*) n, SUM(status = 'active') active FROM discover_items WHERE property_id = ?`, p.id);
    const slot = db.get(`SELECT id, mix, network, status FROM slots WHERE property_id = ? AND format = 'discover' ORDER BY created LIMIT 1`, p.id);
    const since = engine.today(now() - 30 * DAY);
    const own = slot ? db.get(`SELECT COALESCE(SUM(views),0) views, COALESCE(SUM(clicks),0) clicks FROM discover_stats WHERE slot_id = ? AND day >= ?`, slot.id, since) : { views: 0, clicks: 0 };
    const paid = slot ? db.get(`SELECT COALESCE(SUM(views),0) views, COALESCE(SUM(clicks),0) clicks FROM stats WHERE slot_id = ? AND day >= ?`, slot.id, since) : { views: 0, clicks: 0 };
    return { id: p.id, name: p.name, kind: p.kind, url: p.url, feed: p.feed, joined: !!p.discover, crawled: p.crawled, crawl_note: p.crawl_note,
      cards: items.n ?? 0, active: items.active ?? 0, slot,
      trade: { credits: tr.bonus + Math.floor(tr.shown / 2) - tr.given, shown: tr.shown, given: tr.given, sent: tr.sent_clicks, got: tr.got_clicks },
      last30: { views: own.views + paid.views, clicks: own.clicks + paid.clicks, sponsored_views: paid.views, sponsored_clicks: paid.clicks } };
  }

  async function route({ a, p, q, m, b, send, res, ownProperty, str, snippetsFor }) {
    let mm;
    if (p === '/v1/discover/places' && m === 'GET') {
      const props = db.all('SELECT * FROM properties WHERE account_id = ? ORDER BY created DESC', a.id);
      return send(res, 200, { places: props.map(placeView) });
    }
    if (p === '/v1/discover/join' && m === 'POST') {
      const prop = ownProperty(a, b.property_id);
      if (prop.kind === 'creator') throw httpError(400, 'Discover goes on websites, newsletters, apps and games');
      let feed = null;
      if (b.feed) { try { feed = new URL(String(b.feed)); } catch { throw httpError(400, 'The page list must be a web address'); } if (feed.protocol !== 'https:') throw httpError(400, 'The page list must start with https://'); }
      if (!prop.url && !feed) throw httpError(400, 'Add the place\'s web address first');
      db.patch('properties', prop.id, { discover: b.trade === false ? 0 : 1, feed: feed ? feed.href : prop.feed ?? null });
      ensureTrade(prop.id);
      let slot = db.get(`SELECT * FROM slots WHERE property_id = ? AND format = 'discover'`, prop.id);
      if (!slot) {
        slot = { id: id('sl'), property_id: prop.id, name: 'Discover strip', format: 'discover', width: 0, height: 0, keywords: '', price_day: 0, price_week: 0, price_post: 0,
          booking_open: 0, approve: 1, network: b.sponsored === false ? 0 : 1, fee_bps: DISCOVER_FEE_BPS, mix: '2,2,2', status: 'active', created: now() };
        db.insert('slots', slot);
      }
      const r = await crawl(prop.id).catch((e) => ({ pages: 0, added: 0, note: e.message }));
      return send(res, 201, { place: placeView(db.get('SELECT * FROM properties WHERE id = ?', prop.id)), slot, crawl: r, snippets: snippetsFor(slot) });
    }
    if ((mm = p.match(/^\/v1\/discover\/places\/(\w+)$/)) && m === 'PATCH') {
      const prop = ownProperty(a, mm[1]);
      const slot = db.get(`SELECT * FROM slots WHERE property_id = ? AND format = 'discover'`, prop.id);
      if (!slot) throw httpError(404, 'This place has not joined Discover');
      const o = {}, ps = {};
      if (b.mix !== undefined) {
        const mix = String(b.mix).split(',').map((x) => int(x, -1));
        if (mix.length !== 3 || mix.some((x) => x < 0 || x > 6) || mix.reduce((s, x) => s + x, 0) < 1 || mix.reduce((s, x) => s + x, 0) > 12) throw httpError(400, 'The mix is three numbers: own, traded, sponsored (up to 12 cards)');
        o.mix = mix.join(',');
      }
      if (b.sponsored !== undefined) o.network = b.sponsored ? 1 : 0;
      if (b.status !== undefined) { if (!['active', 'paused'].includes(b.status)) throw httpError(400, 'Bad status'); o.status = b.status; }
      if (b.trade !== undefined) ps.discover = b.trade ? 1 : 0;
      if (b.feed !== undefined) { const f = String(b.feed || ''); if (f && !/^https:\/\/\S+$/.test(f)) throw httpError(400, 'The page list must start with https://'); ps.feed = f || null; }
      db.patch('slots', slot.id, o); db.patch('properties', prop.id, ps); cache.at = 0;
      return send(res, 200, { place: placeView(db.get('SELECT * FROM properties WHERE id = ?', prop.id)) });
    }
    if ((mm = p.match(/^\/v1\/discover\/places\/(\w+)\/crawl$/)) && m === 'POST') {
      const prop = ownProperty(a, mm[1]);
      if (prop.crawled && prop.crawled > now() - 60_000) throw httpError(429, 'Read a minute ago; try again soon');
      return send(res, 200, { crawl: await crawl(prop.id) });
    }
    if ((mm = p.match(/^\/v1\/discover\/places\/(\w+)\/cards$/)) && m === 'GET') {
      const prop = ownProperty(a, mm[1]);
      const since = engine.today(now() - 30 * DAY);
      return send(res, 200, { cards: db.all(`SELECT i.id, i.url, i.title, i.about, i.image, i.status, COALESCE(SUM(s.views),0) views, COALESCE(SUM(s.clicks),0) clicks
        FROM discover_items i LEFT JOIN discover_stats s ON s.item_id = i.id AND s.day >= ? WHERE i.property_id = ? GROUP BY i.id ORDER BY views DESC, i.title LIMIT 500`, since, prop.id) });
    }
    if ((mm = p.match(/^\/v1\/discover\/cards\/(\w+)$/)) && m === 'PATCH') {
      const it = db.get('SELECT i.* FROM discover_items i JOIN properties p ON p.id = i.property_id WHERE i.id = ? AND p.account_id = ?', mm[1], a.id);
      if (!it) throw httpError(404, 'No such card');
      if (!['active', 'hidden'].includes(b.status) || it.status === 'rejected') throw httpError(400, 'Show or hide the card');
      db.patch('discover_items', it.id, { status: b.status }); cache.at = 0;
      return send(res, 200, { ok: true });
    }
    if (p === '/v1/staff/discover' && m === 'GET' && ['staff', 'admin'].includes(a.role)) {
      return send(res, 200, { places: db.all('SELECT * FROM properties WHERE discover = 1 ORDER BY name').map(placeView),
        cards: db.get(`SELECT COUNT(*) n FROM discover_items WHERE status = 'active'`).n });
    }
    if ((mm = p.match(/^\/v1\/staff\/discover\/cards\/(\w+)\/reject$/)) && m === 'POST' && ['staff', 'admin'].includes(a.role)) {
      db.patch('discover_items', mm[1], { status: 'rejected' }); cache.at = 0;
      market.audit(a.id, 'discover.reject', { id: mm[1], note: str(b.note, 300, 'a note') });
      return send(res, 200, { ok: true });
    }
    return false;
  }

  return { crawl, crawlDue, choose, present, viewed, clicked, emailBlock, emailOpened, emailClick, seedHouse, route, library, score, placeView, mixOf };
}

// ---- outside networks: the same card, ready for their bulk upload (Phase 7) ----
const CSV = (rows) => rows.map((r) => r.map((v) => `"${String(v ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n';
/** One campaign's ads as a CSV for Taboola, Outbrain or Meta's bulk upload, with the links tagged for each network. */
export function exportCampaign(to, campaign, ads, imageUrl) {
  const tag = (url) => { try { const u = new URL(url); u.searchParams.set('utm_source', to); u.searchParams.set('utm_medium', to === 'meta' ? 'paid_social' : 'native'); u.searchParams.set('utm_campaign', campaign.name); return u.href; } catch { return url; } };
  const list = ads.filter((x) => x.review === 'approved');
  if (to === 'taboola') return CSV([['Title', 'Description', 'Thumbnail URL', 'URL', 'Branding Text'], ...list.map((x) => [x.title, x.body, imageUrl(x.image), tag(x.url), x.sponsor])]);
  if (to === 'outbrain') return CSV([['Headline', 'Description', 'Image URL', 'URL', 'Brand Name', 'CTA'], ...list.map((x) => [x.title, x.body, imageUrl(x.image), tag(x.url), x.sponsor, x.cta])]);
  if (to === 'meta') return CSV([['Ad Name', 'Title', 'Body', 'Image URL', 'Link', 'Call to Action'], ...list.map((x) => [`${campaign.name} - ${x.title}`, x.title, x.body, imageUrl(x.image), tag(x.url), (x.cta || 'LEARN_MORE').toUpperCase().replace(/\s+/g, '_')])]);
  throw httpError(400, 'Export to taboola, outbrain or meta');
}
