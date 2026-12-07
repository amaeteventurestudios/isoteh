// Isoteh Discover: joining with a page list, the six-card strip, the trade, sponsored cards paid per click, newsletters,
// the clean-headline rule, the house network and the export for outside networks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { start, UA, image } from './helpers.mjs';
import { parseList, cardTitle, clickbait, exportCampaign } from '../lib/discover.mjs';

// a tiny pretend internet: two science sites and a game, each with a page list and pages
const SITES = {
  'https://chem.test/llms.txt': `# Chem\n\n- [Acids and bases](https://chem.test/acids/): pH, indicators and neutralising\n- [Flame tests](https://chem.test/flames/): metals burn in colours\n- [Rusting](https://chem.test/rust/): iron, water and air\n- [Elsewhere](https://other.test/x/): not ours`,
  'https://chem.test/sitemap.xml': `<?xml version="1.0"?><urlset><url><loc>https://chem.test/</loc></url><url><loc>https://chem.test/electrolysis/</loc></url></urlset>`,
  'https://chem.test/electrolysis/': `<html><head><title>Electrolysis of water | Chem</title><meta property="og:image" content="/e.png"><meta name="description" content="Split water with a battery"></head></html>`,
  'https://chem.test/acids/': `<html><head><title>Acids and bases | Chem</title><meta property="og:image" content="https://chem.test/acids.png"></head></html>`,
  'https://chem.test/flames/': `<html><head><title>Flame tests</title></head></html>`,
  'https://chem.test/rust/': `<html><head><title>Rusting</title><meta name="robots" content="noindex"></head></html>`,
  'https://cut.test/llms.txt': `# Cut\n\n- [Inside a battery](https://cut.test/battery/): the chemistry that stores power\n- [Inside a jet engine](https://cut.test/jet/): how it pushes a plane\n- [Inside a fridge](https://cut.test/fridge/): how it moves heat`,
  'https://cut.test/sitemap.xml': `<urlset></urlset>`,
  'https://game.test/llms.txt': `- [Race in Lagos](https://game.test/lagos/): racing game\n- [Garage](https://game.test/garage/): cars`,
};
const fakeFetch = async (u) => {
  const body = SITES[String(u)];
  if (body === undefined) return new Response('no', { status: 404 });
  return new Response(body, { status: 200 });
};
const resolve = async () => [{ address: '93.184.216.34' }];

async function network(s) {
  const admin = s.browser(), chem = s.browser(), cut = s.browser(), brand = s.browser();
  await admin.signup('admin@x.test'); await chem.signup('chem@x.test'); await cut.signup('cut@x.test'); await brand.signup('brand@x.test');
  const p1 = (await chem.post('/v1/properties', { kind: 'site', name: 'Chem', url: 'https://chem.test/', keywords: 'chemistry, science', currency: 'USD' })).json.property;
  const p2 = (await cut.post('/v1/properties', { kind: 'site', name: 'Cut', url: 'https://cut.test/', keywords: 'machines, science', currency: 'USD' })).json.property;
  const j1 = (await chem.post('/v1/discover/join', { property_id: p1.id })).json;
  const j2 = (await cut.post('/v1/discover/join', { property_id: p2.id })).json;
  return { admin, chem, cut, brand, p1, p2, s1: j1.slot, s2: j2.slot, j1, j2 };
}
const strip = (s, slot, extra = '') => fetch(`${s.base}/v1/discover?slot=${slot}${extra}`, { headers: { 'user-agent': UA } }).then((r) => r.json());
const go = (s, href) => fetch(href, { redirect: 'manual', headers: { 'user-agent': UA } });

test('page lists: llms.txt, sitemaps, JSON feeds; titles lose the site name', () => {
  const l = parseList(SITES['https://chem.test/llms.txt'], 'https://chem.test/llms.txt');
  assert.equal(l.pages.length, 4);
  assert.deepEqual(l.pages[0], { url: 'https://chem.test/acids/', title: 'Acids and bases', about: 'pH, indicators and neutralising', image: '' });
  assert.deepEqual(parseList('<sitemapindex><sitemap><loc>https://a.test/s1.xml</loc></sitemap></sitemapindex>', 'https://a.test/').sitemaps, ['https://a.test/s1.xml']);
  assert.equal(parseList('{"items":[{"url":"https://a.test/p","title":"P","summary":"S"}]}', 'https://a.test/').pages[0].about, 'S');
  assert.equal(cardTitle('Popcorn machine | Amaete Cutaways', 'Amaete Cutaways'), 'Popcorn machine');
  assert.equal(cardTitle('Amaete Chem Lab · Flame tests', 'Amaete Chem Lab'), 'Flame tests');
});

test('clean headlines: clickbait is refused everywhere', async () => {
  assert.ok(clickbait('Doctors hate this one weird trick'));
  assert.ok(clickbait('YOU NEED TO SEE THIS NOW'));
  assert.ok(clickbait('Free shipping!!'));
  assert.equal(clickbait('Kente woven in Bonwire', 'Hand-woven cloth, shipped from Austin'), '');
  const s = await start({}, { discoverFetch: fakeFetch, discoverResolve: resolve });
  try {
    const b = s.browser(); await b.signup('b@x.test');
    const c = (await b.post('/v1/campaigns', { name: 'C', currency: 'USD' })).json.campaign;
    const r = await b.post('/v1/ads', { campaign_id: c.id, kind: 'native', sponsor: 'Brand', title: "You won't believe what happens next", url: 'https://brand.test' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /really is/);
  } finally { await s.stop(); }
});

test('joining reads the page list, fills cards from the pages, skips noindex and other sites', async () => {
  const s = await start({}, { discoverFetch: fakeFetch, discoverResolve: resolve });
  try {
    const { chem, p1, j1 } = await network(s);
    assert.equal(j1.slot.format, 'discover');
    assert.equal(j1.slot.fee_bps, 3000);
    assert.ok(j1.snippets.some((x) => x.code.includes(`data-isoteh-discover="${j1.slot.id}"`)));
    const cards = (await chem.get(`/v1/discover/places/${p1.id}/cards`)).json.cards;
    const byUrl = Object.fromEntries(cards.map((c) => [c.url, c]));
    assert.equal(byUrl['https://chem.test/electrolysis/'].title, 'Electrolysis of water');
    assert.equal(byUrl['https://chem.test/electrolysis/'].image, 'https://chem.test/e.png');
    assert.equal(byUrl['https://chem.test/acids/'].image, 'https://chem.test/acids.png');
    assert.equal(byUrl['https://chem.test/rust/'], undefined);             // noindex
    assert.equal(byUrl['https://other.test/x/'], undefined);              // not this place's page
    assert.equal(byUrl['https://chem.test/'].status, 'pending');          // the home page isn't a card
    const place = (await chem.get('/v1/discover/places')).json.places.find((x) => x.id === p1.id);
    assert.equal(place.joined, true);
    assert.equal(place.active, 3);
    assert.equal(place.trade.credits, 200);
    // private addresses are refused
    const bad = await start({}, { discoverFetch: fakeFetch, discoverResolve: async () => [{ address: '10.0.0.5' }] });
    try {
      const x = bad.browser(); await x.signup('x@x.test');
      const pr = (await x.post('/v1/properties', { kind: 'site', name: 'X', url: 'https://chem.test/' })).json.property;
      const j = (await x.post('/v1/discover/join', { property_id: pr.id })).json;
      assert.equal(j.crawl.pages, 0);
      assert.match(j.crawl.note, /not a public website/);
    } finally { await bad.stop(); }
  } finally { await s.stop(); }
});

test('the strip: own cards first, then traded cards from other places on the topic; the trade moves only when seen', async () => {
  const s = await start({}, { discoverFetch: fakeFetch, discoverResolve: resolve });
  try {
    const { s1, p1, p2, chem } = await network(s);
    const d = await strip(s, s1.id, `&url=${encodeURIComponent('https://chem.test/acids/')}&title=Acids%20and%20bases&kw=battery,chemistry`);
    assert.equal(d.label, 'Recommended for you');
    const kinds = d.cards.map((c) => c.kind);
    assert.equal(kinds[0], 'own');
    assert.ok(kinds.includes('traded'));
    assert.ok(!d.cards.some((c) => c.title === 'Acids and bases'));       // not the page you are on
    assert.equal(d.cards.filter((c) => c.kind === 'traded').length, 1);    // one card per neighbouring place
    const traded = d.cards.find((c) => c.kind === 'traded');
    assert.equal(traded.title, 'Inside a battery');                         // matched on "battery" and "chemistry"
    assert.equal(traded.site, 'Cut');
    // seen: views count once, and the trade moves
    assert.equal((await fetch(d.view, { method: 'POST', headers: { 'user-agent': UA } })).status, 204);
    await fetch(d.view, { method: 'POST', headers: { 'user-agent': UA } });
    const tr = (id) => s.app.db.get('SELECT * FROM discover_trade WHERE property_id = ?', id);
    assert.equal(tr(p1.id).shown, 1);
    assert.equal(tr(p2.id).given, 1);
    // a traded click goes to the page with our tag, and counts once
    const c1 = await go(s, traded.href);
    assert.equal(c1.status, 302);
    assert.equal(c1.headers.get('location'), 'https://cut.test/battery/?utm_source=isoteh&utm_medium=discover');
    await go(s, traded.href);
    assert.equal(tr(p2.id).got_clicks, 1);
    assert.equal(tr(p1.id).sent_clicks, 1);
    // an own card goes straight to the page
    const own = d.cards.find((c) => c.kind === 'own');
    assert.match((await go(s, own.href)).headers.get('location'), /^https:\/\/chem\.test\/\w+\/$/);
    // the dashboard shows the trade
    const place = (await chem.get('/v1/discover/places')).json.places.find((x) => x.id === p1.id);
    assert.equal(place.trade.sent, 1);
    assert.ok(place.last30.views >= 1);
    // a place that ran out of credit stops being shown elsewhere until it shows others again
    s.app.db.run('UPDATE discover_trade SET bonus = 0, given = 5 WHERE property_id = ?', p2.id);
    const d2 = await strip(s, s1.id, '&kw=battery');
    assert.ok(!d2.cards.some((c) => c.site === 'Cut'));
    // robots aren't counted, private contexts get nothing
    assert.deepEqual((await strip(s, s1.id, '&ctx=private')).cards, []);
  } finally { await s.stop(); }
});

test('mix, hiding cards and leaving the trade', async () => {
  const s = await start({}, { discoverFetch: fakeFetch, discoverResolve: resolve });
  try {
    const { chem, cut, p1, s1, p2 } = await network(s);
    assert.equal((await chem.patch(`/v1/discover/places/${p1.id}`, { mix: '9,9,9' })).status, 400);
    assert.equal((await chem.patch(`/v1/discover/places/${p1.id}`, { mix: '3,0,0' })).status, 200);
    let d = await strip(s, s1.id);
    assert.equal(d.cards.length, 3);
    assert.ok(d.cards.every((c) => c.kind === 'own'));
    const cards = (await chem.get(`/v1/discover/places/${p1.id}/cards`)).json.cards.filter((c) => c.status === 'active');
    assert.equal((await chem.patch(`/v1/discover/cards/${cards[0].id}`, { status: 'hidden' })).status, 200);
    assert.equal((await cut.patch(`/v1/discover/cards/${cards[1].id}`, { status: 'hidden' })).status, 404);   // not yours
    d = await strip(s, s1.id);
    assert.ok(!d.cards.some((c) => c.title === cards[0].title));
    // a re-read keeps hidden cards hidden
    s.app.db.run('UPDATE properties SET crawled = 0 WHERE id = ?', p1.id);
    await chem.post(`/v1/discover/places/${p1.id}/crawl`);
    assert.equal(s.app.db.get('SELECT status FROM discover_items WHERE id = ?', cards[0].id).status, 'hidden');
    // leaving the trade: Cut's cards no longer show on Chem
    await chem.patch(`/v1/discover/places/${p1.id}`, { mix: '2,2,2' });
    await cut.patch(`/v1/discover/places/${p2.id}`, { trade: false });
    s.app.discover.library(0);   // refresh now
    s.app.db.run('UPDATE properties SET discover = 0 WHERE id = ?', p2.id);
    d = await strip(s, s1.id, '&kw=battery&n=6');
    assert.ok(!d.cards.some((c) => c.site === 'Cut'));
  } finally { await s.stop(); }
});

test('sponsored cards: paid per click, place keeps 70%, the ledger balances', async () => {
  const s = await start({}, { discoverFetch: fakeFetch, discoverResolve: resolve });
  try {
    const { admin, brand, s1, chem } = await network(s);
    const camp = (await brand.post('/v1/campaigns', { name: 'Lab kits', currency: 'USD', budget: 1000, cpc: 50, keywords: 'chemistry' })).json.campaign;
    assert.equal(camp.cpc, 50);
    assert.equal((await brand.post('/v1/campaigns', { name: 'Both', currency: 'USD', budget: 1000, cpc: 50, cpm: 500 })).status, 400);
    const ad = (await brand.post('/v1/ads', { campaign_id: camp.id, kind: 'native', sponsor: 'Lab Co', title: 'A home chemistry set', body: 'Safe experiments for 12 and up', cta: 'Shop', url: 'https://lab.test/', image: image(400, 225) })).json.ad;
    await admin.post(`/v1/staff/ads/${ad.id}/review`, { decision: 'approved' });
    // no credit, no campaign
    assert.equal((await brand.patch(`/v1/campaigns/${camp.id}`, { status: 'active' })).status, 402);
    const pay = (await brand.post('/v1/topups', { amount: 1000, currency: 'USD', provider: 'manual' })).json;
    await admin.post(`/v1/staff/payments/${pay.ref}/paid`);
    assert.equal((await brand.patch(`/v1/campaigns/${camp.id}`, { status: 'active' })).status, 200);
    const d = await strip(s, s1.id, '&kw=chemistry');
    const sp = d.cards.filter((c) => c.kind === 'sponsored');
    assert.equal(sp.length, 1);                                              // one card per campaign
    assert.equal(sp[0].label, 'Sponsored');
    assert.equal(sp[0].site, 'Lab Co');
    assert.match(sp[0].image, /\/cr\/[0-9a-f]{32}\.png$/);
    await fetch(d.view, { method: 'POST', headers: { 'user-agent': UA } });
    const r = await go(s, sp[0].href);
    assert.match(r.headers.get('location'), /^https:\/\/lab\.test\/\?utm_source=isoteh&utm_medium=discover&isoteh_ref=/);
    await go(s, sp[0].href);                                                // counts once
    s.app.market.tick();
    const owner = s.app.db.get(`SELECT account_id FROM properties WHERE id = ?`, s1.property_id).account_id;
    assert.equal(s.app.market.balance(owner, 'USD'), 35);                  // 70% of 50 cents
    assert.equal(s.app.market.balance('platform', 'USD'), 15);
    assert.equal(s.app.db.get('SELECT spent FROM campaigns WHERE id = ?', camp.id).spent, 50);
    assert.equal(s.app.db.get('SELECT COALESCE(SUM(amount),0) n FROM ledger').n, 0);
    // not on a strip whose place turned sponsored cards off
    await chem.patch(`/v1/discover/places/${s1.property_id}`, { sponsored: false });
    assert.ok(!(await strip(s, s1.id, '&kw=chemistry')).cards.some((c) => c.kind === 'sponsored'));
    // ordinary slots don't take per-click campaigns, and the strip isn't an ordinary slot
    assert.equal((await fetch(`${s.base}/v1/ad?slot=${s1.id}`, { headers: { 'user-agent': UA } }).then((x) => x.json())).ad ?? null, null);
    // the export for outside networks
    const csv = await fetch(`${s.base}/v1/campaigns/${camp.id}/export?to=taboola`, { headers: { cookie: '' } });
    assert.equal(csv.status, 401);
    const own = exportCampaign('outbrain', { name: 'Lab kits' }, [{ ...ad, review: 'approved' }], (f) => `https://x.test/cr/${f}`);
    assert.match(own, /^"Headline","Description","Image URL","URL","Brand Name","CTA"\r\n"A home chemistry set"/);
    assert.match(own, /utm_source=outbrain&utm_medium=native&utm_campaign=Lab\+kits/);
  } finally { await s.stop(); }
});

test('newsletters: one set of cards per issue, links and opens', async () => {
  const s = await start({}, { discoverFetch: fakeFetch, discoverResolve: resolve });
  try {
    const { s1, p2 } = await network(s);
    const kit = await fetch(`${s.base}/e/d/${s1.id}/kit?i=2026-12-07`).then((r) => r.json());
    assert.ok(kit.cards.length >= 2 && kit.cards.length <= 4);
    assert.match(kit.html, /Recommended for you/);
    assert.match(kit.html, new RegExp(`/e/d/${s1.id}/0\\?i=2026-12-07`));
    const again = await fetch(`${s.base}/e/d/${s1.id}/kit?i=2026-12-07`).then((r) => r.json());
    assert.deepEqual(again.cards.map((c) => c.title), kit.cards.map((c) => c.title));
    const open = await fetch(`${s.base}/e/d/${s1.id}.gif?i=2026-12-07`, { headers: { 'user-agent': UA } });
    assert.equal(open.headers.get('content-type'), 'image/gif');
    const n = kit.cards.findIndex((c) => c.kind === 'traded');
    const click = await go(s, `${s.base}/e/d/${s1.id}/${n}?i=2026-12-07`);
    assert.equal(click.status, 302);
    assert.match(click.headers.get('location'), /^https:\/\/cut\.test\//);
    assert.equal(s.app.db.get('SELECT got_clicks FROM discover_trade WHERE property_id = ?', p2.id).got_clicks, 1);
  } finally { await s.stop(); }
});

test('games and apps: the module fetches cards and reports a view', async () => {
  const s = await start({}, { discoverFetch: fakeFetch, discoverResolve: resolve });
  try {
    const { s2, p1 } = await network(s);
    const { getDiscover } = await import('../sdk/discover/isoteh-discover.mjs');
    const f = (u, o) => fetch(u, { ...o, headers: { 'user-agent': UA } });
    const shelf = await getDiscover({ server: s.base, slot: s2.id, keywords: 'chemistry', n: 4, fetchFn: f });
    assert.equal(shelf.cards.length, 4);                                    // Cut's three pages and a traded card from Chem
    assert.ok(shelf.cards.some((c) => c.kind === 'traded' && c.site === 'Chem'));
    shelf.seen(); await new Promise((r) => setTimeout(r, 200));
    assert.equal(s.app.db.get('SELECT given FROM discover_trade WHERE property_id = ?', p1.id).given, 1);
    assert.deepEqual((await getDiscover({ server: s.base, slot: s2.id, ctx: 'private', fetchFn: f })).cards, []);
    // the files the pages load are served
    for (const f2 of ['discover.js', 'isoteh-discover.mjs']) assert.equal((await fetch(`${s.base}/s/${f2}`)).status, 200);
  } finally { await s.stop(); }
});

test('the house network: the studio\'s places, with fixed strip ids', async () => {
  const s = await start({}, { discoverFetch: fakeFetch, discoverResolve: resolve });
  try {
    const n = s.app.discover.seedHouse(join(import.meta.dirname, '..', 'discover', 'house.json'));
    assert.ok(n >= 16);
    const slot = s.app.db.get(`SELECT * FROM slots WHERE id = 'sl_d_cutaways'`);
    assert.equal(slot.format, 'discover');
    assert.equal(slot.fee_bps, 3000);
    assert.equal(s.app.discover.seedHouse(join(import.meta.dirname, '..', 'discover', 'house.json')), n);   // runs again safely
    assert.equal(s.app.db.get(`SELECT COUNT(*) n FROM slots WHERE id LIKE 'sl_d_%'`).n, n);
    assert.equal((await strip(s, 'sl_d_cutaways')).cards.length, 0);       // nothing read yet, so nothing shows
  } finally { await s.stop(); }
});
