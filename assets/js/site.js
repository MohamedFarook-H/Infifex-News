/* Shared helpers for the PDF-to-webpage blog — v1.1 */
(function () {
  'use strict';

  var CFG = window.SITE_CONFIG || {};
  var DB_NAME = 'pdfblog';
  var STORE = 'drafts';
  var LS_SETTINGS = 'pdfblog.settings';
  var LS_AUTH = 'pdfblog.auth';
  var DRAFT_INDEX = 'pdfblog.draftIndex';

  /* ---------------- indexeddb ---------------- */
  function db() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = function () {
        if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }

  function idbOp(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var tx = d.transaction(STORE, mode);
        var req = fn(tx.objectStore(STORE));
        tx.oncomplete = function () { res(req ? req.result : undefined); };
        tx.onerror = function () { rej(tx.error); };
        tx.onabort = function () { rej(tx.error || new Error('indexeddb aborted')); };
      });
    });
  }

  var Store = {
    put: function (key, val) { return idbOp('readwrite', function (s) { return s.put(val, key); }); },
    get: function (key) { return idbOp('readonly', function (s) { return s.get(key); }); },
    del: function (key) { return idbOp('readwrite', function (s) { return s.delete(key); }); },
    all: function () {
      return idbOp('readonly', function (s) { return s.getAll(); }).then(function (v) { return v || []; });
    }
  };

  /* ---------------- settings ---------------- */
  function settings() {
    try { return JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}'); } catch (e) { return {}; }
  }
  function saveSettings(s) {
    localStorage.setItem(LS_SETTINGS, JSON.stringify(Object.assign(settings(), s)));
  }

  async function sha256(text) {
    var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  /* ---------------- data ---------------- */
  async function loadIndex() {
    var out = { posts: [] };
    try {
      var r = await fetch('posts/index.json', { cache: 'no-store' });
      if (r.ok) {
        var j = await r.json();
        if (j && Array.isArray(j.posts)) out = j;
      }
    } catch (e) { /* file:// or offline — local drafts still work */ }
    return out;
  }

  async function loadPost(slug) {
    var local = await Store.get('post:' + slug).catch(function () { return null; });
    if (local) return local;
    try {
      var r = await fetch('posts/' + slug + '.json', { cache: 'no-store' });
      if (r.ok) return await r.json();
    } catch (e) { }
    return null;
  }

  function draftIndex() {
    try { return JSON.parse(localStorage.getItem(DRAFT_INDEX) || '[]'); } catch (e) { return []; }
  }
  function setDraftIndex(list) { localStorage.setItem(DRAFT_INDEX, JSON.stringify(list)); }

  /* ---------------- formatting ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso + 'T00:00:00');
    if (isNaN(d)) return iso;
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function slugify(s) {
    return String(s || '').toLowerCase().trim()
      .replace(/[^a-z0-9\u0b80-\u0bff\s-]/g, '')
      .replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
      .slice(0, 60) || 'post-' + Date.now();
  }

  function safeUrl(u) {
    if (!u) return '';
    var s = String(u).trim();
    if (/^(https?:|data:image\/|\.{0,2}\/)/i.test(s)) return s;
    return '';
  }

  function readingTime(blocks) {
    var words = 0;
    (blocks || []).forEach(function (b) {
      if (b.type === 'p' || b.type === 'h') words += (b.text || '').split(/\s+/).length;
      else if (b.type === 'ul') b.items.forEach(function (i) { words += i.split(/\s+/).length; });
      else if (b.type === 'table') b.rows.forEach(function (r) { r.forEach(function (c) { words += c.split(/\s+/).length; }); });
    });
    return Math.max(1, Math.round(words / 200));
  }

  /* ---------------- render ---------------- */
  function runsHtml(runs, plain) {
    if (!runs || !runs.length) return esc(plain || '');
    return runs.map(function (r) {
      var t = esc(r.t);
      if (!t) return '';
      if (r.b && r.i) return '<strong><em>' + t + '</em></strong>';
      if (r.b) return '<strong>' + t + '</strong>';
      if (r.i) return '<em>' + t + '</em>';
      return t;
    }).join('');
  }

  function renderBlocks(blocks) {
    var html = '';
    (blocks || []).forEach(function (b) {
      if (b.type === 'h') {
        var lvl = Math.min(3, Math.max(2, b.level || 2));
        html += '<h' + lvl + ' id="' + esc(b.id || '') + '">' + esc(b.text) + '</h' + lvl + '>';
      } else if (b.type === 'p') {
        html += '<p' + (b.muted ? ' class="muted"' : '') + '>' + runsHtml(b.runs, b.text) + '</p>';
      } else if (b.type === 'ul') {
        html += '<ul>' + b.items.map(function (i) { return '<li>' + esc(i) + '</li>'; }).join('') + '</ul>';
      } else if (b.type === 'table') {
        html += '<div class="table-wrap"><table>';
        b.rows.forEach(function (row, i) {
          html += '<tr>';
          row.forEach(function (c) {
            html += i === 0 ? '<th>' + esc(c) + '</th>' : '<td>' + esc(c) + '</td>';
          });
          html += '</tr>';
        });
        html += '</table></div>';
      } else if (b.type === 'image') {
        var src = safeUrl(b.src);
        if (!src) return;
        html += '<figure><img loading="lazy" src="' + esc(src) + '" alt="' + esc(b.caption || 'figure') + '">' +
          (b.caption ? '<figcaption>' + esc(b.caption) + '</figcaption>' : '') + '</figure>';
      } else if (b.type === 'quote') {
        html += '<blockquote>' + esc(b.text) + '</blockquote>';
      }
    });
    return html;
  }

  /* heading ids + table of contents */
  function withHeadingIds(blocks) {
    var n = 0;
    return (blocks || []).map(function (b) {
      if (b.type === 'h') {
        n++;
        return Object.assign({}, b, { id: 'sec-' + n });
      }
      return b;
    });
  }

  function tocFrom(blocks) {
    return (blocks || []).filter(function (b) { return b.type === 'h'; }).map(function (b) {
      return { id: b.id, text: b.text, level: b.level || 2 };
    });
  }


  /* ---------------- static page for a published post ---------------- */
  function buildStaticPage(post) {
    var blocks = withHeadingIds(post.blocks || []);
    var siteName = CFG.siteName || 'Reports';
    var base = CFG.siteUrl ? String(CFG.siteUrl).replace(/\/$/, '') : '';
    var canon = base ? base + '/p/' + post.slug + '/' : '';
    var desc = (post.summary || post.title || '').slice(0, 160);
    var toc = tocFrom(blocks);
    var tocHtml = '';
    if (toc.length >= 3) {
      tocHtml = '<details class="toc"><summary>Contents <span class="small muted">' + toc.length +
        ' sections</span></summary><ol>' + toc.map(function (h) {
          return '<li class="lv' + (h.level || 2) + '"><a href="#' + h.id + '">' + esc(h.text) + '</a></li>';
        }).join('') + '</ol></details>';
    }
    var pdfBar = post.pdf
      ? '<div class="pdf-bar"><a class="btn sm" href="../../' + esc(post.pdf) + '" target="_blank" rel="noopener">Download original PDF</a>' +
        '<span class="small">Original PDF file' + (post.pdfSize ? ' · ' + (post.pdfSize / 1048576).toFixed(2) + ' MB' : '') + '.</span></div>'
      : '';

    return '<!DOCTYPE html>\n<html lang="en">\n<head>\n' +
      '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<title>' + esc(post.title) + ' — ' + esc(siteName) + '</title>\n' +
      '<meta name="description" content="' + esc(desc) + '">\n' +
      (canon ? '<link rel="canonical" href="' + esc(canon) + '">\n' : '') +
      '<meta property="og:type" content="article">\n' +
      '<meta property="og:title" content="' + esc(post.title) + '">\n' +
      '<meta property="og:description" content="' + esc(desc) + '">\n' +
      (canon ? '<meta property="og:url" content="' + esc(canon) + '">\n' : '') +
      '<meta property="og:site_name" content="' + esc(siteName) + '">\n' +
      '<meta name="twitter:card" content="summary">\n' +
      '<link rel="stylesheet" href="../../assets/css/style.css?v=' + (CFG.build ? CFG.build.version : '1') + '">\n' +
      '</head>\n<body>\n' +
      '<header class="site"><div class="site-inner">' +
      '<a class="brand" href="../../index.html">' + esc(siteName) + '<small>' + esc(CFG.tagline || '') + '</small></a>' +
      '<nav class="site-nav"><a class="btn ghost sm" href="../../index.html">All reports</a></nav>' +
      '</div></header>\n<main><div class="wrap"><article>\n' +
      '<div class="eyebrow">' + esc((post.tags && post.tags[0]) || 'Report') + '</div>\n' +
      '<h1 class="title">' + esc(post.title) + '</h1>\n' +
      '<div class="post-meta"><span>' + esc(fmtDate(post.date)) + '</span>' +
      (post.author ? '<span>· ' + esc(post.author) + '</span>' : '') +
      (post.pages ? '<span>· ' + post.pages + ' pages</span>' : '') +
      '<span>· ' + readingTime(blocks) + ' min read</span></div>\n' +
      pdfBar + tocHtml +
      '<div class="body">' + renderBlocks(blocks) + '</div>\n' +
      '<div class="post-foot"><a class="btn ghost sm" href="../../index.html">← All reports</a></div>\n' +
      '</article></div></main>\n' +
      '<footer class="site"><div class="wrap"><span>' + esc(siteName) + '</span><span>·</span>' +
      '<a href="../../index.html">All reports</a></div></footer>\n' +
      '</body>\n</html>\n';
  }

  function buildSitemap(posts) {
    var base = CFG.siteUrl ? String(CFG.siteUrl).replace(/\/$/, '') : '';
    if (!base) return null;
    var urls = ['<url><loc>' + esc(base + '/') + '</loc></url>'];
    (posts || []).forEach(function (p) {
      urls.push('<url><loc>' + esc(base + '/p/' + p.slug + '/') + '</loc>' +
        (p.date ? '<lastmod>' + esc(p.date) + '</lastmod>' : '') + '</url>');
    });
    return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      urls.join('\n') + '\n</urlset>\n';
  }

  function buildFeed(posts) {
    var base = CFG.siteUrl ? String(CFG.siteUrl).replace(/\/$/, '') : '';
    if (!base) return null;
    var items = (posts || []).slice(0, 20).map(function (p) {
      return '<item><title>' + esc(p.title) + '</title>' +
        '<link>' + esc(base + '/p/' + p.slug + '/') + '</link>' +
        '<guid>' + esc(base + '/p/' + p.slug + '/') + '</guid>' +
        (p.date ? '<pubDate>' + new Date(p.date + 'T00:00:00Z').toUTCString() + '</pubDate>' : '') +
        '<description>' + esc(p.summary || '') + '</description></item>';
    }).join('\n');
    return '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>' +
      '<title>' + esc(CFG.siteName || 'Reports') + '</title>' +
      '<link>' + esc(base + '/') + '</link>' +
      '<description>' + esc(CFG.tagline || '') + '</description>\n' + items + '\n</channel></rss>\n';
  }

  window.PB = {
    cfg: CFG,
    Store: Store,
    settings: settings,
    saveSettings: saveSettings,
    sha256: sha256,
    loadIndex: loadIndex,
    loadPost: loadPost,
    draftIndex: draftIndex,
    setDraftIndex: setDraftIndex,
    esc: esc,
    fmtDate: fmtDate,
    slugify: slugify,
    safeUrl: safeUrl,
    readingTime: readingTime,
    renderBlocks: renderBlocks,
    withHeadingIds: withHeadingIds,
    tocFrom: tocFrom,
    buildStaticPage: buildStaticPage,
    buildSitemap: buildSitemap,
    buildFeed: buildFeed
  };
})();
