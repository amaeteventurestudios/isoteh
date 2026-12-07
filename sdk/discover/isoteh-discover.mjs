// Isoteh Discover for games and apps: a "More to play" or "Recommended" shelf the app draws in its own style.
// This module only fetches the cards and reports what happened. Paid cards carry label "Sponsored": show it.
//
//   const shelf = await getDiscover({ server, slot, keywords: 'racing, strategy', n: 4 });
//   for (const card of shelf.cards) draw(card);  // title, about, image, site, label, kind ('own' | 'traded' | 'sponsored')
//   shelf.seen();                                // once the shelf has been on screen for a second
//   // on tap: card.open()

export async function getDiscover({ server, slot, keywords = '', url = '', title = '', n, ctx = 'public', fetchFn = globalThis.fetch } = {}) {
  const empty = { cards: [], seen() {} };
  if (ctx === 'private' || ctx === 'dm') return empty;
  const q = new URLSearchParams({ slot, kw: keywords, url, title, ctx });
  if (n) q.set('n', String(n));
  let data;
  try {
    const r = await fetchFn(`${server.replace(/\/$/, '')}/v1/discover?${q}`, { credentials: 'omit' });
    if (!r.ok) return empty;
    data = await r.json();
  } catch { return empty; }
  let counted = false;
  return {
    label: data.label,
    about: data.about,
    cards: (data.cards ?? []).map((c) => ({
      ...c,
      /** Open the card (through the click counter). Own cards open in place; others in a new tab. */
      open() { if (typeof window !== 'undefined') { if (c.same) window.location.href = c.href; else window.open(c.href, '_blank', 'noopener'); } return c.href; },
    })),
    /** Call once the shelf has been at least half on screen for a second. */
    seen() { if (counted || !data.view) return; counted = true; fetchFn(data.view, { method: 'POST', keepalive: true, credentials: 'omit' }).catch(() => {}); },
  };
}
