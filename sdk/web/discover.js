/* Isoteh Discover: a "Recommended for you" strip. Put <div data-isoteh-discover="SLOT_ID"></div> under your content
   and load this file once.
   - Six cards: more of your own pages, pages from other Discover places on the same topics, and sponsored cards
     (always labelled Sponsored). Picked by what this page is about, never by who is reading.
   - Loads only when the strip is near the screen. No cookies, no storage, nothing about the reader is sent.
   - The strip counts as seen when half of it has been on screen for one second while the page is visible.
   - Options on the div: data-title="More to explore" (the heading), data-keywords="chemistry, acids", data-n="6",
     data-theme="dark" or "light" (otherwise it follows the page's text colour). */
(function () {
  'use strict';
  if (window.__isotehDiscover) return;
  var me = document.currentScript;
  var server = (me && me.src ? new URL(me.src) : location).origin;
  window.__isotehDiscover = { server: server, version: 1 };

  var CSS = ':host{display:block;box-sizing:border-box;margin:32px auto;max-width:1232px;padding:0 16px;font-family:inherit;font-size:15px;line-height:1.4;font-weight:400;letter-spacing:normal;text-transform:none;color:inherit;text-align:left}' +
    ':host([data-theme=dark]){color:#f2efe9}:host([data-theme=light]){color:#1d1b18}' +
    '.hd{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 12px}' +
    'h2{font:inherit;font-size:18px;font-weight:700;margin:0;letter-spacing:-.01em}' +
    '.by{font-size:12px;opacity:.6;color:inherit;text-decoration:none;white-space:nowrap}.by:hover{opacity:.9;text-decoration:underline}' +
    '.g{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}' +
    '@media (max-width:720px){.g{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}h2{font-size:16px}}' +
    'a.c{display:flex;flex-direction:column;color:inherit;text-decoration:none;min-width:0;border-radius:10px;outline-offset:3px}' +
    '.im{position:relative;aspect-ratio:16/9;border-radius:10px;overflow:hidden;background:rgba(127,127,127,.15)}' +
    '.im img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block;transition:transform .3s ease}' +
    '.ph{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:700;color:#fff}' +
    'a.c:hover img{transform:scale(1.03)}a.c:hover .t{text-decoration:underline}' +
    '@media (prefers-reduced-motion:reduce){.im img{transition:none}a.c:hover img{transform:none}}' +
    '.s{font-size:12px;opacity:.65;margin:8px 0 2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.sp{font-weight:700;letter-spacing:.02em}' +
    '.t{font-weight:650;margin:0;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}';

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
  function hue(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360; return h; }
  function meta(name) { var m = document.querySelector('meta[name="' + name + '"],meta[property="' + name + '"]'); return m ? m.getAttribute('content') || '' : ''; }

  function render(host, data) {
    var root = host.shadowRoot || host.attachShadow({ mode: 'open' });
    // the page's own CSS beats :host, so the box is set on the element itself (allowed under a strict CSP)
    var hs = host.style, cs = getComputedStyle(host);
    if (!hs.boxSizing) hs.boxSizing = 'border-box';
    if (cs.maxWidth === 'none') hs.maxWidth = '1232px';
    if (!hs.marginLeft) { hs.marginLeft = 'auto'; hs.marginRight = 'auto'; }
    if (!hs.marginTop && parseFloat(cs.marginTop) < 8) { hs.marginTop = '32px'; hs.marginBottom = '32px'; }
    if (!hs.paddingLeft && parseFloat(cs.paddingLeft) < 8) { hs.paddingLeft = '16px'; hs.paddingRight = '16px'; }
    root.innerHTML = '';
    if (!data.cards || !data.cards.length) { host.style.display = 'none'; return null; }
    // a constructed sheet works under a strict Content-Security-Policy (no inline styles); <style> is the fallback
    try { var sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); root.adoptedStyleSheets = [sheet]; }
    catch (e) { var style = el('style'); style.textContent = CSS; root.appendChild(style); }
    var hd = el('div', 'hd');
    hd.appendChild(el('h2', '', host.getAttribute('data-title') || data.label || 'Recommended for you'));
    var by = el('a', 'by', 'Discover by Isoteh'); by.href = data.about || server + '/discover'; by.target = '_blank'; by.rel = 'noopener';
    hd.appendChild(by); root.appendChild(hd);
    var g = el('div', 'g');
    data.cards.forEach(function (c) {
      var a = el('a', 'c'); a.href = c.href;
      if (!c.same) { a.target = '_blank'; a.rel = c.kind === 'sponsored' ? 'sponsored noopener' : 'noopener'; }
      var im = el('div', 'im');
      var tile = function () { var ph = el('div', 'ph', initial(c.title || c.site)); ph.style.background = 'hsl(' + hue(c.site || c.title || '') + ' 45% 42%)'; im.appendChild(ph); };
      if (c.image) { var img = el('img'); img.src = c.image; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.onerror = function () { img.remove(); tile(); }; im.appendChild(img); }
      else tile();
      a.appendChild(im);
      var s = el('p', 's');
      if (c.kind === 'sponsored') { s.appendChild(el('span', 'sp', 'Sponsored')); s.appendChild(document.createTextNode(' · ' + (c.site || ''))); }
      else if (c.site && !c.same) s.textContent = c.site;
      else s.textContent = c.site || '';
      a.appendChild(s);
      a.appendChild(el('p', 't', c.title));
      g.appendChild(a);
    });
    root.appendChild(g);
    return data.view;
  }

  function initial(t) {
    var w = String(t || '?').replace(/^(the|a|an|amaete)\s+/i, '').trim();
    return (w.match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase();
  }

  function watchView(host, url) {
    var timer = null, done = false;
    var io = new IntersectionObserver(function (es) {
      var e = es[es.length - 1];
      if (done) return;
      if (e.intersectionRatio >= 0.5 && document.visibilityState === 'visible') {
        if (!timer) timer = setTimeout(function () {
          done = true; io.disconnect();
          if (!(navigator.sendBeacon && navigator.sendBeacon(url))) fetch(url, { method: 'POST', keepalive: true, mode: 'no-cors' });
        }, 1000);
      } else if (timer) { clearTimeout(timer); timer = null; }
    }, { threshold: [0, 0.5, 1] });
    io.observe(host);
  }

  function load(host) {
    var kw = (host.getAttribute('data-keywords') || '') + ',' + meta('keywords');
    var q = '?slot=' + encodeURIComponent(host.getAttribute('data-isoteh-discover')) +
      '&url=' + encodeURIComponent(location.origin + location.pathname) +
      '&title=' + encodeURIComponent(meta('og:title') || document.title) +
      '&kw=' + encodeURIComponent((kw + ',' + meta('description')).slice(0, 400)) +
      (host.getAttribute('data-n') ? '&n=' + encodeURIComponent(host.getAttribute('data-n')) : '');
    fetch(server + '/v1/discover' + q, { credentials: 'omit' }).then(function (r) { return r.ok ? r.json() : { cards: [] }; })
      .then(function (data) { var view = render(host, data); if (view) watchView(host, view); })
      .catch(function () { host.style.display = 'none'; });
  }

  var near = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { near.unobserve(e.target); load(e.target); } });
  }, { rootMargin: '400px' }) : null;
  function scan() {
    var list = document.querySelectorAll('[data-isoteh-discover]:not([data-isoteh-on])');
    for (var i = 0; i < list.length; i++) { var h = list[i]; h.setAttribute('data-isoteh-on', ''); if (near) near.observe(h); else load(h); }
  }
  scan();
  if ('MutationObserver' in window) new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
})();
