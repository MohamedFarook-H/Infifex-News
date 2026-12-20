/* Admin: PDF upload -> convert -> edit -> publish (GitHub API) — v1.1 */
(function () {
  'use strict';
  var PB = window.PB;
  var LS_AUTH = 'pdfblog.auth';
  var LS_PWHASH = 'pdfblog.pwhash';
  var AUTOSAVE_KEY = 'autosave';
  var MAX_PDF_BYTES = 45 * 1024 * 1024;

  var state = {
    file: null,
    fileName: '',
    blocks: [],
    meta: { title: '', slug: '', date: new Date().toISOString().slice(0, 10), tags: '', summary: '', numPages: 0 },
    currentSlug: null,
    published: null,
    busy: false,
    autoTitle: false,
    stats: null,
    dirty: false,
    autosaveTimer: null
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function toast(msg, kind) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast show ' + (kind || '');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.className = 'toast'; }, kind === 'bad' ? 6500 : 4200);
  }

  /* ---------------- auth ---------------- */
  function isAuthed() {
    try {
      var a = JSON.parse(localStorage.getItem(LS_AUTH) || 'null');
      return !!a && a.until > Date.now();
    } catch (e) { return false; }
  }

  function showGate() {
    $('#gate').hidden = false;
    $('#app').hidden = true;
    var hasPw = !!localStorage.getItem(LS_PWHASH);
    $('#gateTitle').textContent = hasPw ? 'Login' : 'Password set pannunga';
    $('#gateHint').textContent = hasPw
      ? 'Admin password podunga.'
      : 'Idhu ungal browser-la mattum save aagum. Mudhal thadava oru password set pannunga (4+ characters).';
    $('#gateBtn').textContent = hasPw ? 'Login' : 'Set password';
    $('#gateConfirm').hidden = hasPw;
    $('#gatePw').focus();
  }

  async function gateSubmit(e) {
    e.preventDefault();
    var pw = $('#gatePw').value.trim();
    var pw2 = $('#gatePw2').value.trim();
    if (!pw) return toast('Password empty', 'bad');
    var hasPw = localStorage.getItem(LS_PWHASH);
    if (!hasPw) {
      if (pw.length < 4) return toast('Minimum 4 characters', 'bad');
      if (pw !== pw2) return toast('Rendu password-um same-a illa', 'bad');
      localStorage.setItem(LS_PWHASH, await PB.sha256(pw));
      toast('Password set aachu', 'ok');
    } else if (await PB.sha256(pw) !== hasPw) {
      return toast('Password thappu', 'bad');
    }
    localStorage.setItem(LS_AUTH, JSON.stringify({ until: Date.now() + 1000 * 60 * 60 * 12 }));
    $('#gatePw').value = ''; $('#gatePw2').value = '';
    boot();
  }

  /* ---------------- github ---------------- */
  function ghConfig() {
    var s = PB.settings();
    var r = PB.cfg.repo || {};
    return {
      owner: (s.owner || r.owner || '').trim(),
      name: (s.name || r.name || '').trim(),
      branch: (s.branch || r.branch || 'main').trim(),
      token: (s.token || '').trim(),
      postsDir: (s.postsDir || r.postsDir || 'posts').trim(),
      siteUrl: (s.siteUrl || PB.cfg.siteUrl || '').trim()
    };
  }

  function ghExplain(status, text) {
    if (status === 401) return 'Token invalid illa expire aachu (401). Settings-la token-a thirumba podunga.';
    if (status === 403) return 'Permission illa (403). Token-la "Contents: Read and write" permission check pannunga.';
    if (status === 404) return 'Repo/branch kidaikkala (404). Settings-la owner, repo name, branch sariyaa check pannunga.';
    if (status === 409) return 'Conflict (409) — vera edathula update aachu. Page refresh panni thirumba try pannunga.';
    if (status === 422) return 'GitHub rejected the change (422). File romba periyadhaa irukkalaam — check pannunga.';
    return 'GitHub ' + status + ': ' + String(text || '').slice(0, 200);
  }

  async function ghFetch(path, init) {
    var c = ghConfig();
    if (!c.owner || !c.name) throw new Error('Settings-la repo owner & name podunga');
    if (!c.token) throw new Error('Settings-la GitHub token podunga');
    var res = await fetch('https://api.github.com/repos/' + c.owner + '/' + c.name + '/contents/' + path, Object.assign({
      headers: {
        'Authorization': 'Bearer ' + c.token,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    }, init || {}));
    return res;
  }

  async function ghGetFile(path) {
    var c = ghConfig();
    var res = await ghFetch(path + '?ref=' + encodeURIComponent(c.branch));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(ghExplain(res.status, await res.text()));
    var j = await res.json();
    return { sha: j.sha, content: j.content ? decodeURIComponent(escape(atob(j.content.replace(/\n/g, '')))) : '' };
  }

  async function ghPutFile(path, base64, message, sha) {
    var c = ghConfig();
    var body = { message: message, content: base64, branch: c.branch };
    if (sha) body.sha = sha;
    var res = await ghFetch(path, {
      method: 'PUT',
      headers: {
        'Authorization': 'Bearer ' + c.token,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(ghExplain(res.status, await res.text()));
    return res.json();
  }

  async function ghDeleteFile(path, message, sha) {
    var c = ghConfig();
    var res = await ghFetch(path, {
      method: 'DELETE',
      headers: {
        'Authorization': 'Bearer ' + c.token,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: JSON.stringify({ message: message, sha: sha, branch: c.branch })
    });
    if (!res.ok) throw new Error(ghExplain(res.status, await res.text()));
    return res.json();
  }

  function b64FromArrayBuffer(buf) {
    var bytes = new Uint8Array(buf), binary = '', chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  function b64FromText(str) {
    return btoa(unescape(encodeURIComponent(str)));
  }

  /* ---------------- file handling + conversion ---------------- */
  function handleFile(file) {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return toast('PDF file mattum', 'bad');
    if (file.size > MAX_PDF_BYTES) {
      return toast('PDF ' + (file.size / 1048576).toFixed(1) + ' MB — GitHub API limit-ku romba periyadhu (max 45 MB).', 'bad');
    }
    state.file = file;
    state.fileName = file.name;
    $('#fileName').textContent = file.name + ' · ' + (file.size / 1024 / 1024).toFixed(2) + ' MB';
    $('#convertBtn').disabled = false;
    if (!state.meta.title) {
      var guess = file.name.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' ');
      state.meta.title = guess.charAt(0).toUpperCase() + guess.slice(1);
      state.meta.slug = PB.slugify(guess);
      state.autoTitle = true;
      syncMeta();
    }
    markDirty();
  }

  function countBlocks(blocks) {
    return blocks.reduce(function (a, b) {
      if (b.type === 'table') a.table++;
      else if (b.type === 'image') a.image++;
      else if (b.type === 'h') a.h++;
      else if (b.type === 'ul') a.ul++;
      else a.p++;
      return a;
    }, { p: 0, h: 0, table: 0, image: 0, ul: 0 });
  }

  async function convert() {
    if (!state.file) return toast('PDF select pannunga', 'bad');
    setBusy(true);
    $('#progressWrap').hidden = false;
    $('#bar').style.width = '0%';
    try {
      var buf = await state.file.arrayBuffer();
      var res = await window.PBConv.convert(buf, {
        images: $('#optImages').checked,
        snapshots: $('#optSnapshots').checked,
        scanned: true
      }, function (p, label) {
        $('#bar').style.width = Math.round(p * 100) + '%';
        $('#progressLabel').textContent = label || '';
      });

      state.blocks = res.blocks;
      state.stats = res.stats;
      state.meta.numPages = res.numPages;
      if (state.autoTitle && res.title) state.meta.title = res.title;
      if (!state.meta.title) state.meta.title = res.title || state.fileName.replace(/\.pdf$/i, '');
      state.autoTitle = false;
      if (!state.meta.summary) state.meta.summary = res.summary || '';
      state.meta.slug = PB.slugify(state.meta.title);
      syncMeta();
      renderBlocks();
      renderStats();

      var c = countBlocks(res.blocks);
      var msg = c.h + ' heading · ' + c.p + ' paragraph · ' + c.ul + ' list · ' + c.table + ' table · ' + c.image + ' image';
      if (res.stats.scanned.length) msg += ' · scanned page: ' + res.stats.scanned.join(',');
      toast('Convert mudindhadhu — ' + msg, 'ok');
      $('#editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
      markDirty();
    } catch (err) {
      console.error(err);
      toast('Convert fail: ' + err.message, 'bad');
      $('#progressLabel').textContent = 'Error: ' + err.message;
    } finally {
      setBusy(false);
    }
  }

  function renderStats() {
    var host = $('#stats');
    if (!state.stats) { host.innerHTML = ''; return; }
    var s = state.stats;
    var bits = [
      s.pages + ' pages',
      s.twoColumn ? s.twoColumn + ' two-column page' : null,
      s.headings + ' heading',
      s.paragraphs + ' paragraph',
      s.lists + ' list',
      s.tables + ' table',
      s.images + ' image',
      s.scanned.length ? s.scanned.length + ' scanned (image-a vandhadhu)' : null
    ].filter(Boolean);
    host.innerHTML = bits.map(function (b) { return '<span>' + PB.esc(b) + '</span>'; }).join('');
  }

  function setBusy(b) {
    state.busy = b;
    $$('button').forEach(function (btn) {
      if (btn.dataset.always === '1') return;
      btn.disabled = b;
    });
    if (!b) $('#convertBtn').disabled = !state.file;
  }

  /* ---------------- meta ---------------- */
  function syncMeta() {
    $('#mTitle').value = state.meta.title || '';
    $('#mSlug').value = state.meta.slug || '';
    $('#mDate').value = state.meta.date || '';
    $('#mTags').value = state.meta.tags || '';
    $('#mSummary').value = state.meta.summary || '';
  }

  function readMeta() {
    state.meta.title = $('#mTitle').value.trim();
    state.meta.slug = PB.slugify($('#mSlug').value || state.meta.title);
    state.meta.date = $('#mDate').value || new Date().toISOString().slice(0, 10);
    state.meta.tags = $('#mTags').value.split(',').map(function (t) { return t.trim(); }).filter(Boolean).join(',');
    state.meta.summary = $('#mSummary').value.trim();
  }

  /* ---------------- autosave ---------------- */
  function markDirty() {
    state.dirty = true;
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = setTimeout(saveAutosave, 1500);
  }

  async function saveAutosave() {
    if (!state.blocks.length && !state.meta.title) return;
    try {
      await PB.Store.put(AUTOSAVE_KEY, {
        meta: state.meta,
        blocks: state.blocks,
        stats: state.stats,
        currentSlug: state.currentSlug,
        savedAt: new Date().toISOString()
      });
      var el = $('#savedPill');
      if (el) el.textContent = 'autosaved ' + new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    } catch (e) { }
  }

  async function clearAutosave() {
    try { await PB.Store.del(AUTOSAVE_KEY); } catch (e) { }
    var el = $('#savedPill');
    if (el) el.textContent = '';
  }

  async function offerRestore() {
    var rec = await PB.Store.get(AUTOSAVE_KEY).catch(function () { return null; });
    if (!rec || (!rec.blocks || !rec.blocks.length) || !rec.meta || !rec.meta.title) return;
    var bar = $('#restoreBar');
    bar.hidden = false;
    bar.querySelector('span').textContent = 'Save pannadha draft irukku: "' + rec.meta.title + '" (' +
      new Date(rec.savedAt).toLocaleString('en-GB') + ')';
    $('#restoreYes').onclick = function () {
      state.meta = Object.assign({}, rec.meta);
      state.blocks = rec.blocks || [];
      state.stats = rec.stats || null;
      state.currentSlug = rec.currentSlug || null;
      syncMeta(); renderBlocks(); renderStats();
      bar.hidden = true;
      toast('Draft restore aachu', 'ok');
    };
    $('#restoreNo').onclick = async function () {
      await clearAutosave();
      bar.hidden = true;
    };
  }

  /* ---------------- block editor ---------------- */
  function renderBlocks() {
    var host = $('#blocks');
    host.innerHTML = '';
    if (!state.blocks.length) {
      host.innerHTML = '<p class="muted small">Innum block illa. PDF convert pannunga, illa keezha irundhu block add pannunga.</p>';
      return;
    }

    state.blocks.forEach(function (b, i) {
      var wrap = document.createElement('div');
      wrap.className = 'blk';
      wrap.dataset.i = i;

      var head = document.createElement('div');
      head.className = 'blk-head';
      head.innerHTML = '<span class="tag">' + (b.type === 'h' ? 'H' + b.level : b.type === 'ul' ? 'list' : b.type) + '</span>';

      var ctrls = document.createElement('div');
      ctrls.className = 'blk-ctrls';
      [['up', '\u2191', 'Move up'], ['down', '\u2193', 'Move down'], ['del', '\u2715', 'Delete']].forEach(function (c) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mini';
        btn.dataset.always = '1';
        btn.textContent = c[1];
        btn.title = c[2];
        btn.addEventListener('click', function () {
          if (c[0] === 'del') state.blocks.splice(i, 1);
          else if (c[0] === 'up' && i > 0) state.blocks.splice(i - 1, 0, state.blocks.splice(i, 1)[0]);
          else if (c[0] === 'down' && i < state.blocks.length - 1) state.blocks.splice(i + 1, 0, state.blocks.splice(i, 1)[0]);
          renderBlocks(); markDirty();
        });
        ctrls.appendChild(btn);
      });
      head.appendChild(ctrls);
      wrap.appendChild(head);

      if (b.type === 'h' || b.type === 'p' || b.type === 'quote') {
        var ta = document.createElement('textarea');
        ta.value = b.text || '';
        ta.rows = b.type === 'p' ? 3 : 1;
        ta.addEventListener('input', function () {
          b.text = ta.value;
          delete b.runs;
          markDirty();
        });
        if (b.type === 'h') {
          var sel = document.createElement('select');
          [1, 2, 3].forEach(function (lv) {
            var o = document.createElement('option');
            o.value = lv; o.textContent = 'H' + lv;
            if (lv === b.level) o.selected = true;
            sel.appendChild(o);
          });
          sel.addEventListener('change', function () { b.level = +sel.value; markDirty(); });
          head.insertBefore(sel, ctrls);
        }
        wrap.appendChild(ta);
      } else if (b.type === 'ul') {
        var ta2 = document.createElement('textarea');
        ta2.rows = Math.max(2, b.items.length);
        ta2.value = b.items.join('\n');
        ta2.addEventListener('input', function () {
          b.items = ta2.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
          markDirty();
        });
        wrap.appendChild(ta2);
      } else if (b.type === 'table') {
        var tbl = document.createElement('table');
        tbl.className = 'edit-table';
        b.rows.forEach(function (row, ri) {
          var tr = document.createElement('tr');
          row.forEach(function (cell, ci) {
            var td = document.createElement(ri === 0 ? 'th' : 'td');
            td.contentEditable = 'true';
            td.textContent = cell;
            td.addEventListener('input', function () { b.rows[ri][ci] = td.textContent.trim(); markDirty(); });
            tr.appendChild(td);
          });
          tbl.appendChild(tr);
        });
        wrap.appendChild(tbl);

        var tbar = document.createElement('div');
        tbar.className = 'blk-insert';
        [['+ row', function () { b.rows.push(new Array(b.rows[0].length).fill('')); }],
         ['- row', function () { if (b.rows.length > 2) b.rows.pop(); }],
         ['+ col', function () { b.rows.forEach(function (r) { r.push(''); }); }],
         ['- col', function () { if (b.rows[0].length > 2) b.rows.forEach(function (r) { r.pop(); }); }]
        ].forEach(function (a) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.always = '1';
          btn.textContent = a[0];
          btn.addEventListener('click', function () { a[1](); renderBlocks(); markDirty(); });
          tbar.appendChild(btn);
        });
        wrap.appendChild(tbar);
      } else if (b.type === 'image') {
        var fig = document.createElement('div');
        fig.className = 'img-edit';
        var im = document.createElement('img');
        im.src = b.src; im.alt = b.caption || '';
        fig.appendChild(im);

        var cap = document.createElement('input');
        cap.type = 'text';
        cap.value = b.caption || '';
        cap.placeholder = 'Caption';
        cap.addEventListener('input', function () { b.caption = cap.value; markDirty(); });
        fig.appendChild(cap);

        var rep = document.createElement('button');
        rep.type = 'button';
        rep.className = 'mini';
        rep.dataset.always = '1';
        rep.style.width = 'auto';
        rep.style.padding = '3px 10px';
        rep.textContent = 'Replace image';
        var fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'image/*';
        fileInput.hidden = true;
        fileInput.addEventListener('change', function () {
          var f = fileInput.files && fileInput.files[0];
          if (!f) return;
          var fr = new FileReader();
          fr.onload = function () {
            b.src = fr.result;
            im.src = b.src;
            markDirty();
            toast('Image replace aachu (publish-la save aagum)', 'ok');
          };
          fr.readAsDataURL(f);
        });
        rep.addEventListener('click', function () { fileInput.click(); });
        fig.appendChild(rep);
        fig.appendChild(fileInput);
        wrap.appendChild(fig);
      }
      host.appendChild(wrap);
    });
  }

  function addBlock(type, at) {
    var b;
    if (type === 'h') b = { type: 'h', level: 2, text: 'New heading' };
    else if (type === 'p') b = { type: 'p', text: '' };
    else if (type === 'ul') b = { type: 'ul', items: ['Item one'] };
    else if (type === 'table') b = { type: 'table', rows: [['Column A', 'Column B'], ['', '']] };
    else if (type === 'image') {
      var url = prompt('Image URL (illa data: URL):');
      if (!url) return;
      b = { type: 'image', src: url, caption: '' };
    }
    if (!b) return;
    if (typeof at === 'number') state.blocks.splice(at, 0, b);
    else state.blocks.push(b);
    renderBlocks(); markDirty();
  }

  /* ---------------- preview ---------------- */
  function openPreview() {
    var post;
    try { post = buildPost(); } catch (e) { return toast(e.message, 'bad'); }
    var blocks = PB.withHeadingIds(post.blocks);
    $('#previewTitle').textContent = post.title || '(no title)';
    $('#previewMeta').textContent = PB.fmtDate(post.date) + (post.pages ? ' · ' + post.pages + ' pages' : '') +
      ' · ' + PB.readingTime(post.blocks) + ' min read';
    $('#previewBody').innerHTML = PB.renderBlocks(blocks);
    $('#preview').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closePreview() {
    $('#preview').hidden = true;
    document.body.style.overflow = '';
  }

  /* ---------------- post assembly ---------------- */
  function buildPost() {
    readMeta();
    if (!state.meta.title) throw new Error('Title podunga');
    if (!state.blocks.length) throw new Error('Content empty — PDF convert pannunga');
    return {
      slug: state.meta.slug,
      title: state.meta.title,
      date: state.meta.date,
      author: (PB.cfg.author || 'Admin'),
      summary: state.meta.summary || '',
      tags: state.meta.tags ? state.meta.tags.split(',') : [],
      pages: state.meta.numPages || 0,
      pdfSize: state.file ? state.file.size : (state.published && state.published.pdfSize) || 0,
      pdf: (state.published && state.published.pdf) || null,
      blocks: state.blocks
    };
  }

  function indexEntry(post, pdfPath) {
    return {
      slug: post.slug,
      title: post.title,
      date: post.date,
      summary: post.summary,
      tags: post.tags,
      pages: post.pages,
      pdf: pdfPath || post.pdf || null,
      pdfSize: post.pdfSize || 0,
      url: 'p/' + post.slug + '/'
    };
  }

  async function publish() {
    if (state.busy) return;
    var post;
    try { post = buildPost(); } catch (e) { return toast(e.message, 'bad'); }
    var c = ghConfig();
    if (!c.owner || !c.name || !c.token) {
      toast('Settings tab-la repo & token podunga', 'bad');
      showTab('settings');
      return;
    }

    setBusy(true);
    $('#progressWrap').hidden = false;
    try {
      var dir = c.postsDir.replace(/\/$/, '');
      var pdfPath = post.pdf;

      /* 1. PDF */
      if (state.file) {
        pdfPath = dir + '/assets/' + post.slug + '.pdf';
        step('PDF upload…');
        var existingPdf = await ghGetFile(pdfPath).catch(function () { return null; });
        await ghPutFile(pdfPath, b64FromArrayBuffer(await state.file.arrayBuffer()),
          'pdf: ' + post.slug, existingPdf ? existingPdf.sha : null);
      }
      post.pdf = pdfPath;

      /* 2. post JSON (collision check) */
      step('Post save…');
      var jsonPath = dir + '/' + post.slug + '.json';
      var existingJson = await ghGetFile(jsonPath).catch(function () { return null; });
      if (existingJson && existingJson.content) {
        var old = null;
        try { old = JSON.parse(existingJson.content); } catch (e) { }
        if (old && old.title && old.title !== post.title &&
          !confirm('"' + post.slug + '" slug-la vera post irukku ("' + old.title + '").\nOverwrite pannalaama?')) {
          step('Cancelled');
          setBusy(false);
          return;
        }
      }
      await ghPutFile(jsonPath, b64FromText(JSON.stringify(post, null, 2)),
        'post: ' + post.title, existingJson ? existingJson.sha : null);

      /* 3. static page (SEO + share) */
      step('Static page…');
      var pagePath = 'p/' + post.slug + '/index.html';
      var existingPage = await ghGetFile(pagePath).catch(function () { return null; });
      await ghPutFile(pagePath, b64FromText(PB.buildStaticPage(post)),
        'page: ' + post.slug, existingPage ? existingPage.sha : null);

      /* 4. index */
      step('Index update…');
      var idxPath = dir + '/index.json';
      var idxFile = await ghGetFile(idxPath);
      var idx = { posts: [] };
      if (idxFile && idxFile.content) { try { idx = JSON.parse(idxFile.content); } catch (e) { } }
      if (!Array.isArray(idx.posts)) idx.posts = [];
      var entry = indexEntry(post, pdfPath);
      var found = false;
      idx.posts = idx.posts.map(function (p) {
        if (p.slug === post.slug) { found = true; return entry; }
        return p;
      });
      if (!found) idx.posts.unshift(entry);
      idx.posts.sort(function (a, b) { return (b.date || '').localeCompare(a.date || ''); });
      idx.updated = new Date().toISOString();
      await ghPutFile(idxPath, b64FromText(JSON.stringify(idx, null, 2)),
        'index: ' + post.slug, idxFile ? idxFile.sha : null);

      /* 5. sitemap + feed (siteUrl irundha mattum) */
      if (c.siteUrl) {
        step('Sitemap & feed…');
        var sm = PB.buildSitemap(idx.posts), fd = PB.buildFeed(idx.posts);
        if (sm) {
          var smF = await ghGetFile('sitemap.xml').catch(function () { return null; });
          await ghPutFile('sitemap.xml', b64FromText(sm), 'sitemap', smF ? smF.sha : null);
        }
        if (fd) {
          var fdF = await ghGetFile('feed.xml').catch(function () { return null; });
          await ghPutFile('feed.xml', b64FromText(fd), 'feed', fdF ? fdF.sha : null);
        }
      }

      state.published = post;
      state.currentSlug = post.slug;
      await PB.Store.del('post:' + post.slug).catch(function () { });
      PB.setDraftIndex(PB.draftIndex().filter(function (s) { return s !== post.slug; }));
      await clearAutosave();
      state.dirty = false;

      step('Published: ' + post.slug);
      var live = c.siteUrl ? c.siteUrl.replace(/\/$/, '') + '/p/' + post.slug + '/' : null;
      toast('Publish aachu!' + (live ? ' ' + live : ' GitHub Pages 1-2 minute-la update aagum.'), 'ok');
      loadPosts();
    } catch (err) {
      console.error(err);
      toast('Publish fail: ' + err.message, 'bad');
      step('Error: ' + err.message);
    } finally {
      setBusy(false);
    }
  }

  function step(msg) { $('#progressLabel').textContent = msg; }

  async function saveLocal() {
    var post;
    try { post = buildPost(); } catch (e) { return toast(e.message, 'bad'); }
    post.local = true;
    await PB.Store.put('post:' + post.slug, post);
    if (state.file) await PB.Store.put('pdf:' + post.slug, { name: state.fileName, blob: state.file });
    var list = PB.draftIndex();
    if (list.indexOf(post.slug) < 0) list.unshift(post.slug);
    PB.setDraftIndex(list);
    state.currentSlug = post.slug;
    state.dirty = false;
    toast('Local draft save aachu — post.html?s=' + post.slug, 'ok');
    loadPosts();
  }

  async function copyJson() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(buildPost(), null, 2));
      toast('JSON copy aachu', 'ok');
    } catch (e) { toast('Copy fail: ' + e.message, 'bad'); }
  }

  function newPost() {
    if (state.dirty && state.blocks.length && !confirm('Save pannadha changes irukku. New post aarambikkalaama?')) return;
    state.file = null; state.fileName = '';
    state.blocks = []; state.currentSlug = null; state.published = null; state.stats = null;
    state.meta = { title: '', slug: '', date: new Date().toISOString().slice(0, 10), tags: '', summary: '', numPages: 0 };
    state.dirty = false;
    syncMeta(); renderBlocks(); renderStats(); clearAutosave();
    $('#fileName').textContent = 'PDF select pannunga';
    $('#convertBtn').disabled = true;
    $('#bar').style.width = '0%';
    $('#progressLabel').textContent = '';
    $('#progressWrap').hidden = true;
    showTab('new');
  }

  /* ---------------- post list ---------------- */
  async function loadPosts() {
    var host = $('#postList');
    host.innerHTML = '<p class="muted small">Load aaguthu…</p>';

    var local = [];
    var slugs = PB.draftIndex();
    for (var i = 0; i < slugs.length; i++) {
      var p = await PB.Store.get('post:' + slugs[i]).catch(function () { return null; });
      if (p) local.push(p);
    }
    var idx = await PB.loadIndex();
    var published = idx.posts || [];

    function row(post, isLocal) {
      var d = document.createElement('div');
      d.className = 'row';
      d.innerHTML = '<div><strong>' + PB.esc(post.title) + '</strong>' +
        '<div class="muted small">' + PB.fmtDate(post.date) + ' · ' + (post.pages || '?') + ' page' +
        (isLocal ? ' · <span class="badge">local draft</span>' : '') + '</div></div>';
      var acts = document.createElement('div');
      acts.className = 'row-acts';

      var view = document.createElement('a');
      view.className = 'btn ghost sm';
      view.href = isLocal ? 'post.html?s=' + encodeURIComponent(post.slug) : (post.url || 'post.html?s=' + encodeURIComponent(post.slug));
      view.textContent = 'View';
      acts.appendChild(view);

      var edit = document.createElement('button');
      edit.className = 'btn ghost sm';
      edit.dataset.always = '1';
      edit.textContent = 'Edit';
      edit.addEventListener('click', function () { editPost(post.slug, isLocal); });
      acts.appendChild(edit);

      var del = document.createElement('button');
      del.className = 'btn ghost sm danger';
      del.dataset.always = '1';
      del.textContent = 'Delete';
      del.addEventListener('click', function () { isLocal ? deleteLocal(post.slug) : deletePublished(post.slug); });
      acts.appendChild(del);

      d.appendChild(acts);
      return d;
    }

    host.innerHTML = '';
    if (local.length) {
      var h1 = document.createElement('h3'); h1.textContent = 'Local drafts'; host.appendChild(h1);
      local.forEach(function (p) { host.appendChild(row(p, true)); });
    }
    var h2 = document.createElement('h3'); h2.textContent = 'Published'; host.appendChild(h2);
    if (!published.length) {
      var e = document.createElement('p');
      e.className = 'muted small';
      e.textContent = 'Innum published post illa (illa posts/index.json padikka mudiyala).';
      host.appendChild(e);
    }
    published.forEach(function (p) { host.appendChild(row(p, false)); });
  }

  async function editPost(slug, isLocal) {
    var post = isLocal ? await PB.Store.get('post:' + slug) : await PB.loadPost(slug);
    if (!post) return toast('Post kidaikkala', 'bad');
    state.blocks = (post.blocks || []).slice();
    state.meta = {
      title: post.title || '', slug: post.slug || slug, date: post.date || '',
      tags: (post.tags || []).join(', '), summary: post.summary || '', numPages: post.pages || 0
    };
    state.currentSlug = slug;
    state.published = isLocal ? null : post;
    state.stats = null;
    state.file = null;
    if (isLocal) {
      var rec = await PB.Store.get('pdf:' + slug).catch(function () { return null; });
      if (rec && rec.blob) {
        state.file = rec.blob;
        state.fileName = rec.name || (slug + '.pdf');
        $('#fileName').textContent = state.fileName + ' (local)';
      }
    } else {
      $('#fileName').textContent = 'PDF already on GitHub — replace venumna new PDF select pannunga';
    }
    state.dirty = false;
    syncMeta(); renderBlocks(); renderStats();
    showTab('new');
    $('#editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('Edit mode: ' + slug);
  }

  async function deleteLocal(slug) {
    if (!confirm('Local draft "' + slug + '" delete pannalaama?')) return;
    await PB.Store.del('post:' + slug);
    await PB.Store.del('pdf:' + slug);
    PB.setDraftIndex(PB.draftIndex().filter(function (s) { return s !== slug; }));
    toast('Local draft deleted');
    loadPosts();
  }

  async function deletePublished(slug) {
    if (!confirm('GitHub-la irundhu "' + slug + '" delete pannalaama? (post, PDF, page, index entry)')) return;
    setBusy(true);
    try {
      var c = ghConfig();
      var dir = c.postsDir.replace(/\/$/, '');
      var jf = await ghGetFile(dir + '/' + slug + '.json');
      if (jf) await ghDeleteFile(dir + '/' + slug + '.json', 'delete post: ' + slug, jf.sha);
      var pf = await ghGetFile(dir + '/assets/' + slug + '.pdf').catch(function () { return null; });
      if (pf) await ghDeleteFile(dir + '/assets/' + slug + '.pdf', 'delete pdf: ' + slug, pf.sha);
      var pgf = await ghGetFile('p/' + slug + '/index.html').catch(function () { return null; });
      if (pgf) await ghDeleteFile('p/' + slug + '/index.html', 'delete page: ' + slug, pgf.sha);

      var idxFile = await ghGetFile(dir + '/index.json');
      if (idxFile) {
        var idx = JSON.parse(idxFile.content || '{"posts":[]}');
        idx.posts = (idx.posts || []).filter(function (p) { return p.slug !== slug; });
        idx.updated = new Date().toISOString();
        await ghPutFile(dir + '/index.json', b64FromText(JSON.stringify(idx, null, 2)), 'index: remove ' + slug, idxFile.sha);
        if (c.siteUrl) {
          var sm = PB.buildSitemap(idx.posts), fd = PB.buildFeed(idx.posts);
          var smF = await ghGetFile('sitemap.xml').catch(function () { return null; });
          if (sm) await ghPutFile('sitemap.xml', b64FromText(sm), 'sitemap', smF ? smF.sha : null);
          var fdF = await ghGetFile('feed.xml').catch(function () { return null; });
          if (fd) await ghPutFile('feed.xml', b64FromText(fd), 'feed', fdF ? fdF.sha : null);
        }
      }
      toast('Deleted: ' + slug, 'ok');
      loadPosts();
    } catch (err) {
      toast('Delete fail: ' + err.message, 'bad');
    } finally { setBusy(false); }
  }

  /* ---------------- tabs + boot ---------------- */
  function showTab(name) {
    $$('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.tab === name); });
    $$('.panel').forEach(function (p) { p.hidden = p.dataset.panel !== name; });
    if (name === 'posts') loadPosts();
  }

  function bind() {
    $('#gateForm').addEventListener('submit', gateSubmit);
    $('#logoutBtn').addEventListener('click', function () {
      localStorage.removeItem(LS_AUTH);
      location.reload();
    });
    $$('.tab').forEach(function (t) {
      t.addEventListener('click', function () { showTab(t.dataset.tab); });
    });

    var drop = $('#drop');
    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); });
    });
    drop.addEventListener('drop', function (e) {
      var f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleFile(f);
    });
    drop.addEventListener('click', function () { $('#file').click(); });
    $('#file').addEventListener('change', function (e) { handleFile(e.target.files[0]); });

    $('#convertBtn').addEventListener('click', convert);
    $('#newBtn').addEventListener('click', newPost);
    $('#publishBtn').addEventListener('click', publish);
    $('#localBtn').addEventListener('click', saveLocal);
    $('#copyBtn').addEventListener('click', copyJson);
    $('#previewBtn').addEventListener('click', openPreview);
    $('#previewClose').addEventListener('click', closePreview);
    $('#preview').addEventListener('click', function (e) { if (e.target.id === 'preview') closePreview(); });

    $$('[data-add]').forEach(function (b) {
      b.addEventListener('click', function () { addBlock(b.dataset.add); });
    });

    ['#mTitle', '#mSlug', '#mDate', '#mTags', '#mSummary'].forEach(function (sel) {
      $(sel).addEventListener('input', markDirty);
    });
    $('#mTitle').addEventListener('input', function () {
      if (!state.currentSlug) {
        state.meta.title = $('#mTitle').value;
        state.meta.slug = PB.slugify($('#mTitle').value);
        $('#mSlug').value = state.meta.slug;
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#preview').hidden) closePreview();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveLocal();
      }
    });

    window.addEventListener('beforeunload', function (e) {
      if (state.dirty && state.blocks.length) {
        saveAutosave();
        e.preventDefault();
        e.returnValue = '';
      }
    });

    /* settings */
    var c = ghConfig();
    $('#sOwner').value = c.owner; $('#sName').value = c.name;
    $('#sBranch').value = c.branch; $('#sToken').value = c.token;
    $('#sPostsDir').value = c.postsDir; $('#sSiteUrl').value = c.siteUrl;
    $('#sSave').addEventListener('click', function () {
      PB.saveSettings({
        owner: $('#sOwner').value.trim(), name: $('#sName').value.trim(),
        branch: $('#sBranch').value.trim() || 'main', token: $('#sToken').value.trim(),
        postsDir: $('#sPostsDir').value.trim() || 'posts', siteUrl: $('#sSiteUrl').value.trim()
      });
      toast('Settings save aachu (ee browser-la mattum)', 'ok');
    });
    $('#sTest').addEventListener('click', async function () {
      PB.saveSettings({
        owner: $('#sOwner').value.trim(), name: $('#sName').value.trim(),
        branch: $('#sBranch').value.trim() || 'main', token: $('#sToken').value.trim(),
        postsDir: $('#sPostsDir').value.trim() || 'posts', siteUrl: $('#sSiteUrl').value.trim()
      });
      try {
        var res = await ghFetch('?ref=' + encodeURIComponent(ghConfig().branch));
        if (!res.ok) throw new Error(ghExplain(res.status, await res.text()));
        var j = await res.json();
        toast('Connected: ' + j.full_name + ' · push ' + (j.permissions && j.permissions.push ? 'OK' : 'ILLA'), 'ok');
      } catch (e) { toast('Fail: ' + e.message, 'bad'); }
    });
    $('#sClearToken').addEventListener('click', function () {
      PB.saveSettings({ token: '' });
      $('#sToken').value = '';
      toast('Token removed from this browser', 'ok');
    });
  }

  function boot() {
    var authed = isAuthed();
    $('#gate').hidden = authed;
    $('#app').hidden = !authed;
    if (!authed) { showGate(); return; }
    if (!state.meta.date) state.meta.date = new Date().toISOString().slice(0, 10);
    syncMeta(); renderBlocks(); renderStats(); showTab('new');
    offerRestore();
  }

  document.addEventListener('DOMContentLoaded', function () {
    bind();
    boot();
    $('#buildStamp').textContent = 'v' + (PB.cfg.build ? PB.cfg.build.version : '') + ' · ' + (PB.cfg.build ? PB.cfg.build.date : '');
  });
})();
