/* PDF -> webpage blocks converter (client-side, pdf.js v3 classic build)
   v1.1 — headings, paragraphs (cross-page), lists, tables (wrapped cells),
   2-column layout, inline bold/italic, images in document order, scanned pages.
   Exposes window.PBConv = { convert, blocksToText, VERSION } */
(function () {
  'use strict';

  var VERSION = '1.1.0';
  var HEADING_RATIO = 1.14;

  /* ---------------- utils ---------------- */
  function median(nums) {
    if (!nums.length) return 0;
    var a = nums.slice().sort(function (x, y) { return x - y; });
    return a[Math.floor(a.length / 2)];
  }

  function digitsNorm(s) {
    return s.replace(/[0-9]+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function fixLigatures(s) {
    return s.replace(/\ufb00/g, 'ff').replace(/\ufb01/g, 'fi').replace(/\ufb02/g, 'fl')
      .replace(/\ufb03/g, 'ffi').replace(/\ufb04/g, 'ffl').replace(/\ufb05/g, 'st')
      .replace(/\ufb06/g, 'st').replace(/[\u00a0\u2007\u202f]/g, ' ');
  }

  function squash(s) {
    return s.toLowerCase().replace(/[^a-z0-9\u0b80-\u0bff]/g, '');
  }

  var BOLD_RE = /bold|black|heavy|semib|demi|extrab|ultrab|medium/i;
  var ITALIC_RE = /italic|oblique|kursiv/i;

  function classifyFont(name) {
    return { bold: BOLD_RE.test(name), italic: ITALIC_RE.test(name) };
  }

  /* ---------------- lines from text items ---------------- */
  function buildLines(items) {
    items.sort(function (a, b) { return (b.y - a.y) || (a.x - b.x); });

    var lines = [];
    items.forEach(function (it) {
      var cur = lines[lines.length - 1];
      var tol = cur ? Math.max(2, Math.min(cur.items[0].size, it.size) * 0.5) : 0;
      if (cur && Math.abs(cur.y - it.y) <= tol) cur.items.push(it);
      else lines.push({ y: it.y, items: [it] });
    });

    lines.forEach(function (ln) {
      ln.items.sort(function (a, b) { return a.x - b.x; });
      ln.size = median(ln.items.map(function (i) { return i.size; })) || 10;
      ln.x = ln.items[0].x;
      ln.right = Math.max.apply(null, ln.items.map(function (i) { return i.x + i.w; }));

      // split into cells on wide gaps
      var cells = [];
      var cur = null;
      ln.items.forEach(function (it) {
        if (!cur) { cur = { x: it.x, text: it.str, end: it.x + it.w, runs: [it] }; return; }
        var gap = it.x - cur.end;
        if (gap > Math.max(2.6 * ln.size, 14)) {
          cells.push(cur);
          cur = { x: it.x, text: it.str, end: it.x + it.w, runs: [it] };
        } else {
          var sep = gap > ln.size * 0.22 && !/\s$/.test(cur.text) && !/^\s/.test(it.str) ? ' ' : '';
          if (sep) cur.runs.push({ str: sep, bold: false, italic: false, x: it.x, w: 0, size: it.size });
          cur.text += sep + it.str;
          cur.end = Math.max(cur.end, it.x + it.w);
          cur.runs.push(it);
        }
      });
      if (cur) cells.push(cur);

      var rawCells = cells.filter(function (c) { return fixLigatures(c.text).trim(); });
      ln.cells = rawCells.map(function (c) {
        return {
          x: c.x,
          text: fixLigatures(c.text).replace(/\s+/g, ' ').trim(),
          runs: mergeRuns(c.runs)
        };
      });

      ln.text = ln.cells.map(function (c) { return c.text; }).join('  ').trim();
      ln.runs = [];
      rawCells.forEach(function (c, ci) {
        if (ci) ln.runs.push({ t: ' ', b: false, i: false });
        mergeRuns(c.runs).forEach(function (r) { ln.runs.push(r); });
      });
      ln.bold = ln.items.some(function (i) { return i.bold; });
      ln.italic = ln.items.every(function (i) { return i.italic; }) && ln.items.length > 0;

      var gaps = [];
      for (var i = 1; i < ln.cells.length; i++) gaps.push(ln.cells[i].x - ln.cells[i - 1].x);
      ln.maxGap = gaps.length ? Math.max.apply(null, gaps) : 0;
    });

    return lines.filter(function (l) { return l.text; });
  }

  /* contiguous runs with the same style */
  function mergeRuns(items) {
    var out = [];
    items.forEach(function (it) {
      var t = fixLigatures(it.str);
      if (!t) return;
      var last = out[out.length - 1];
      if (last && last.b === !!it.bold && last.i === !!it.italic) last.t += t;
      else out.push({ t: t, b: !!it.bold, i: !!it.italic });
    });
    // trim edges
    if (out.length) {
      out[0].t = out[0].t.replace(/^\s+/, '');
      out[out.length - 1].t = out[out.length - 1].t.replace(/\s+$/, '');
    }
    return out.filter(function (r) { return r.t; });
  }

  function runsText(runs) {
    return runs.map(function (r) { return r.t; }).join('').replace(/\s+/g, ' ').trim();
  }

  /* ---------------- two column detection ---------------- */
  /* true two-column pages: a clean vertical gutter AND both sides left-aligned */
  function detectGutter(items, pageWidth) {
    if (items.length < 8) return null;
    var best = null;
    for (var c = pageWidth * 0.35; c <= pageWidth * 0.65; c += 4) {
      var left = [], right = [], cross = 0;
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var w = it.w || it.size * it.str.length * 0.5;
        if (it.x < c - 6 && it.x + w > c + 6) cross++;
        else if (it.x + w / 2 < c) left.push(it);
        else right.push(it);
      }
      var total = items.length;
      if (left.length < 4 || right.length < 4) continue;
      if (cross / total > 0.1) continue;

      // each side must be left-aligned (table columns are not)
      function aligned(list) {
        var buckets = {};
        list.forEach(function (it) { var k = Math.round(it.x / 6) * 6; buckets[k] = (buckets[k] || 0) + 1; });
        var top = 0;
        Object.keys(buckets).forEach(function (k) { if (buckets[k] > top) top = buckets[k]; });
        return top / list.length;
      }
      var score = Math.min(aligned(left), aligned(right));
      if (score < 0.62) continue;
      if (!best || score > best.score) best = { x: c, score: score };
    }
    return best ? best.x : null;
  }

  /* ---------------- tables ---------------- */
  function clusterColumns(lines, tol) {
    var xs = [];
    lines.forEach(function (l) { l.cells.forEach(function (c) { xs.push(c.x); }); });
    xs.sort(function (a, b) { return a - b; });
    var cols = [];
    xs.forEach(function (x) {
      var last = cols[cols.length - 1];
      if (last && x - last.c <= tol) { last.sum += x; last.n++; last.c = last.sum / last.n; }
      else cols.push({ sum: x, n: 1, c: x });
    });
    return cols.map(function (c) { return c.c; });
  }

  function looksLikeTableRow(l) {
    return l.cells.length >= 2 && l.maxGap > Math.max(2.4 * l.size, 16);
  }

  function buildTable(run) {
    var colLines = run.filter(function (e) { return !e.cont; });
    var cols = clusterColumns(colLines.map(function (e) { return { cells: e.cells }; }), 22);
    if (cols.length < 2 || cols.length > 10) return null;

    function columnOf(x) {
      var best = 0, bd = Infinity;
      for (var i = 0; i < cols.length; i++) {
        var d = Math.abs(cols[i] - x);
        if (d < bd) { bd = d; best = i; }
      }
      return best;
    }

    var merged = [];
    run.forEach(function (e) {
      var prev = merged[merged.length - 1];
      if (e.cont && prev) {
        // wrapped cell text continues the row above
        var idx = columnOf(e.cells[0].x);
        prev[idx] = (prev[idx] ? prev[idx] + ' ' : '') + e.cells[0].text;
        return;
      }
      var row = new Array(cols.length).fill('');
      e.cells.forEach(function (c) {
        var i = columnOf(c.x);
        row[i] = row[i] ? row[i] + ' ' + c.text : c.text;
      });
      merged.push(row);
    });

    if (merged.length < 2) return null;
    var totalCells = merged.reduce(function (n, r) { return n + r.filter(Boolean).length; }, 0);
    if (totalCells < merged.length * 1.5) return null;

    // drop all-empty columns
    var keep = [];
    for (var c = 0; c < cols.length; c++) {
      if (merged.some(function (r) { return r[c]; })) keep.push(c);
    }
    var out = merged.map(function (r) { return keep.map(function (c) { return r[c] || ''; }); });
    if (out[0].length < 2) return null;
    return { type: 'table', rows: out };
  }

  /* ---------------- images ---------------- */
  function imgToDataURL(img, maxW, quality) {
    var w = img.width, h = img.height;
    if (!w || !h) return null;
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var cx = c.getContext('2d');
    try {
      if (img.bitmap) {
        cx.drawImage(img.bitmap, 0, 0, w, h);
      } else if (img.data) {
        var d = img.data;
        var buf = d;
        if (d.length === w * h * 3) {
          buf = new Uint8ClampedArray(w * h * 4);
          for (var i = 0, j = 0; i < d.length; i += 3, j += 4) {
            buf[j] = d[i]; buf[j + 1] = d[i + 1]; buf[j + 2] = d[i + 2]; buf[j + 3] = 255;
          }
        }
        if (buf.length !== w * h * 4) return null;
        cx.putImageData(new ImageData(new Uint8ClampedArray(buf), w, h), 0, 0);
      } else return null;
    } catch (e) { return null; }

    var scale = Math.min(1, (maxW || 1000) / w);
    if (scale < 1) {
      var c2 = document.createElement('canvas');
      c2.width = Math.round(w * scale); c2.height = Math.round(h * scale);
      var cx2 = c2.getContext('2d');
      cx2.imageSmoothingQuality = 'high';
      cx2.drawImage(c, 0, 0, c2.width, c2.height);
      c = c2;
    }
    try { return c.toDataURL('image/jpeg', quality || 0.85); } catch (e) { return null; }
  }

  async function pageImages(page, pageNo, opts) {
    var out = [];
    if (typeof document === 'undefined') return out;
    var lib = window.pdfjsLib, OPS = lib.OPS;
    var ops;
    try { ops = await page.getOperatorList(); } catch (e) { return out; }

    // walk the operator list keeping track of the CTM, so each image keeps its place
    var found = [];
    var stack = [];
    var ctm = [1, 0, 0, 1, 0, 0];
    function mul(a, b) {
      return [
        a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]
      ];
    }
    for (var i = 0; i < ops.fnArray.length; i++) {
      var fn = ops.fnArray[i], args = ops.argsArray[i];
      if (fn === OPS.save) stack.push(ctm.slice());
      else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.transform) ctm = mul(ctm, args);
      else if (fn === OPS.paintImageXObject) found.push({ kind: 'obj', name: args[0], ctm: ctm.slice() });
      else if (fn === OPS.paintInlineImageXObject) found.push({ kind: 'inline', obj: args[0], ctm: ctm.slice() });
    }
    if (!found.length) return out;

    // images decode only after the page has been painted once
    var vp = page.getViewport({ scale: 0.5 });
    var cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(vp.width));
    cv.height = Math.max(1, Math.round(vp.height));
    try { await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise; } catch (e) { }

    var pageArea = page.view[2] * page.view[3];
    for (var k = 0; k < found.length; k++) {
      var f = found[k], img = null;
      if (f.kind === 'inline') img = f.obj;
      else {
        try { img = page.objs.get(f.name); } catch (e) { img = null; }
        if (!img) { try { img = page.commonObjs.get(f.name); } catch (e2) { img = null; } }
      }
      if (!img || !img.width || !img.height) continue;
      if (img.width < 60 || img.height < 50) continue;

      var wPt = Math.abs(f.ctm[0]) + Math.abs(f.ctm[2]);
      var hPt = Math.abs(f.ctm[1]) + Math.abs(f.ctm[3]);
      var areaRatio = (wPt * hPt) / pageArea;
      if (areaRatio > 2.2) continue;                  // background fill
      if (areaRatio < 0.004) continue;                // icon / rule

      var src = imgToDataURL(img, opts.maxImageWidth || 1000, opts.quality || 0.85);
      if (!src || src.length < 2000) continue;

      out.push({
        type: 'image',
        src: src,
        caption: 'Page ' + pageNo,
        y: Math.max(f.ctm[5], f.ctm[5] + f.ctm[3]),
        w: img.width,
        h: img.height
      });
    }
    return out;
  }

  async function pageSnapshot(page, pageNo, opts) {
    var vp = page.getViewport({ scale: opts.snapshotScale || 1.6 });
    var cv = document.createElement('canvas');
    cv.width = Math.round(vp.width);
    cv.height = Math.round(vp.height);
    var cx = cv.getContext('2d');
    cx.fillStyle = '#fff';
    cx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: cx, viewport: vp }).promise;
    return {
      type: 'image',
      src: cv.toDataURL('image/jpeg', 0.82),
      caption: 'Page ' + pageNo,
      snapshot: true,
      y: 0
    };
  }

  /* ---------------- page -> blocks ---------------- */
  function isListLine(text) {
    return /^([\u2022\u25aa\u25e6\u25cf\u2023\u00b7\u2013\u2014\-*]|\d{1,2}[.)]|[a-z][.)])\s+/.test(text);
  }
  function stripListMarker(text) {
    return text.replace(/^([\u2022\u25aa\u25e6\u25cf\u2023\u00b7\u2013\u2014\-*]|\d{1,2}[.)]|[a-z][.)])\s+/, '').trim();
  }

  function levelForSize(size, headingSizes) {
    var idx = headingSizes.indexOf(Math.round(size * 2) / 2);
    if (idx <= 0) return 1;
    if (idx === 1) return 2;
    return 3;
  }

  /* ---------------- main ---------------- */
  async function convert(data, opts, onProgress) {
    opts = opts || {};
    var progress = onProgress || function () { };
    var lib = window.pdfjsLib;
    if (!lib) throw new Error('pdf.js load aagala (assets/vendor/pdf.min.js)');

    var pdf = await lib.getDocument({ data: data, isEvalSupported: false }).promise;
    var numPages = pdf.numPages;
    var maxImageWidth = opts.maxImageWidth || 1000;
    var wantImages = opts.images !== false;
    var wantSnapshots = !!opts.snapshots;
    var scannedMode = opts.scanned !== false;

    /* pass 1: text, fonts, columns */
    var pages = [];
    var repeat = Object.create(null);
    var fontClass = Object.create(null);
    var bodyHist = Object.create(null);

    for (var p = 1; p <= numPages; p++) {
      var page = await pdf.getPage(p);
      var vp = page.getViewport({ scale: 1 });
      var tc = await page.getTextContent();
      var rawItems = (tc.items || []).filter(function (i) { return i.str && i.str.trim(); });

      // font styles (works when the PDF embeds real font names)
      var names = [];
      rawItems.forEach(function (i) { if (i.fontName && names.indexOf(i.fontName) < 0) names.push(i.fontName); });
      names.forEach(function (n) {
        if (fontClass[n]) return;
        var info = { bold: false, italic: false };
        try {
          var f = page.commonObjs.get(n);
          var label = [f && f.name, f && f.fallbackName, f && f.loadedName].filter(Boolean).join(' ');
          info = classifyFont(label);
        } catch (e) { }
        fontClass[n] = info;
      });

      var items = rawItems.map(function (it) {
        var tr = it.transform || [1, 0, 0, 1, 0, 0];
        var size = Math.sqrt(tr[2] * tr[2] + tr[3] * tr[3]) || it.height || 10;
        var fc = fontClass[it.fontName] || { bold: false, italic: false };
        return {
          str: it.str, x: tr[4], y: tr[5], w: it.width || 0, size: size,
          bold: fc.bold, italic: fc.italic
        };
      });

      var chars = items.reduce(function (n, i) { return n + i.str.length; }, 0);
      items.forEach(function (i) {
        if (i.str.length < 3) return;
        var key = Math.round(i.size * 2) / 2;
        bodyHist[key] = (bodyHist[key] || 0) + i.str.length;
      });

      var gutter = detectGutter(items, vp.width);
      var lines = [];
      if (gutter) {
        var leftCol = [], rightCol = [], spanTop = [], spanMid = [];
        items.forEach(function (it) {
          var w = it.w || it.size * it.str.length * 0.5;
          if (it.x < gutter - 6 && it.x + w > gutter + 6) spanTop.push(it);   // full width line
          else if (it.x + w / 2 < gutter) leftCol.push(it);
          else rightCol.push(it);
        });
        var colTop = Math.max.apply(null, leftCol.concat(rightCol).map(function (i) { return i.y; }).concat([0]));
        spanTop = spanTop.filter(function (it) {
          if (it.y >= colTop - 2) return true;    // title / header above the columns
          spanMid.push(it);
          return false;
        });
        buildLines(spanTop).forEach(function (l) { lines.push(l); });
        buildLines(leftCol.concat(spanMid)).forEach(function (l) { lines.push(l); });
        buildLines(rightCol).forEach(function (l) { lines.push(l); });
      } else {
        buildLines(items).forEach(function (l) { lines.push(l); });
      }

      lines.forEach(function (l) {
        var nearEdge = l.y < vp.height * 0.07 || l.y > vp.height * 0.93;
        if (!nearEdge || l.text.length > 60) return;
        var key = digitsNorm(l.text);
        repeat[key] = (repeat[key] || 0) + 1;
      });

      pages.push({
        no: p, page: page, lines: lines, height: vp.height, width: vp.width,
        chars: chars, gutter: gutter, images: [], scanned: chars < 30
      });
      progress(0.04 + 0.5 * (p / numPages), 'Text padikkiren — page ' + p + '/' + numPages);
    }

    /* body size + heading sizes */
    var body = 0, bestChars = -1;
    Object.keys(bodyHist).forEach(function (k) {
      if (bodyHist[k] > bestChars) { bestChars = bodyHist[k]; body = parseFloat(k); }
    });
    body = body || 11;

    var headingSizes = [];
    pages.forEach(function (pg) {
      pg.lines.forEach(function (l) {
        if (l.size > body * HEADING_RATIO) headingSizes.push(Math.round(l.size * 2) / 2);
      });
    });
    headingSizes = headingSizes.filter(function (v, i, a) { return a.indexOf(v) === i; })
      .sort(function (a, b) { return b - a; }).slice(0, 3);

    /* pass 2: blocks */
    var blocks = [];
    var scannedPages = [];
    var carry = null;   // paragraph continued on the next page

    for (var pi = 0; pi < pages.length; pi++) {
      var pg = pages[pi];
      var need = numPages <= 2 ? numPages : Math.max(3, Math.ceil(numPages * 0.6));
      var lines = pg.lines.filter(function (l) {
        var nearEdge = l.y < pg.height * 0.07 || l.y > pg.height * 0.93;
        if (!nearEdge) return true;
        var key = digitsNorm(l.text);
        return (repeat[key] || 0) < need;
      });

      var pageBlocks = [];
      var used = new Array(lines.length).fill(false);
      var para = null;

      function flushPara() {
        if (!para) return;
        var runs = para.runs.filter(function (r) { return r.t; });
        // trim + hyphen join already handled; normalise spaces
        runs.forEach(function (r) { r.t = r.t.replace(/\s+/g, ' '); });
        if (runs.length) {
          var first = runs[0]; first.t = first.t.replace(/^\s+/, '');
          var lastR = runs[runs.length - 1]; lastR.t = lastR.t.replace(/\s+$/, '');
          runs = runs.filter(function (r) { return r.t; });
        }
        var text = runsText(runs);
        if (text) pageBlocks.push({ type: 'p', text: text, runs: runs, y: para.y });
        para = null;
      }

      for (var j = 0; j < lines.length; j++) {
        if (used[j]) continue;
        var ln = lines[j];

        if (looksLikeTableRow(ln)) {
          var run = [{ cells: ln.cells, y: ln.y, size: ln.size, cont: false }];
          var k = j + 1;
          while (k < lines.length && !used[k]) {
            var nxt = lines[k];
            var prevEntry = run[run.length - 1];
            var vgap = Math.abs(prevEntry.y - nxt.y);
            if (looksLikeTableRow(nxt) &&
              vgap < Math.max(8 * nxt.size, 80) &&
              Math.abs(nxt.cells[0].x - run[0].cells[0].x) < 24) {
              run.push({ cells: nxt.cells, y: nxt.y, size: nxt.size, cont: false });
              k++;
              continue;
            }
            // wrapped cell: one cell that lines up with a column of the table
            if (nxt.cells.length === 1 && vgap < 2.6 * nxt.size &&
              run[0].cells.some(function (c) { return Math.abs(c.x - nxt.cells[0].x) < 24; })) {
              run.push({ cells: nxt.cells, y: nxt.y, size: nxt.size, cont: true });
              k++;
              continue;
            }
            break;
          }
          var realRows = run.filter(function (e) { return !e.cont; }).length;
          if (realRows >= 2) {
            var tbl = buildTable(run);
            if (tbl) {
              flushPara();
              tbl.y = ln.y;
              pageBlocks.push(tbl);
              for (var r = j; r < k; r++) used[r] = true;
              j = k - 1;
              continue;
            }
          }
        }

        var isList = isListLine(ln.text);
        var numbered = /^\d{1,2}(\.\d+)*\.?\s+\S/.test(ln.text);
        var isHeading = ln.size > body * HEADING_RATIO ||
          (ln.bold && ln.size >= body * 0.98 && ln.text.length < 95 && !/[.,;:]$/.test(ln.text) && ln.cells.length <= 2 && !isList);

        if (isHeading) {
          flushPara();
          pageBlocks.push({
            type: 'h', level: levelForSize(ln.size, headingSizes),
            text: ln.text.replace(/\s+/g, ' ').trim(), y: ln.y
          });
          used[j] = true;
          continue;
        }

        if (isList) {
          flushPara();
          var item = stripListMarker(ln.text);
          var lastB = pageBlocks[pageBlocks.length - 1];
          if (lastB && lastB.type === 'ul') lastB.items.push(item);
          else pageBlocks.push({ type: 'ul', items: [item], y: ln.y });
          used[j] = true;
          continue;
        }

        // paragraph assembly
        var prev = lines[j - 1];
        var brk = !para;
        if (para) {
          var gap = prev ? prev.y - ln.y : 0;
          if (gap > ln.size * 1.7) brk = true;
          if (prev && Math.abs(prev.x - ln.x) > 8) brk = true;
          if (prev && /[.!?:"'\u201d]$/.test(prev.text) && prev.right < pg.width * 0.62) brk = true;
          if (numbered) brk = true;
        }
        if (brk) {
          flushPara();
          para = { runs: ln.runs.slice(), y: ln.y };
        } else {
          // hyphen at line end: join without space
          var lastRun = para.runs[para.runs.length - 1];
          if (lastRun && /[a-zA-Z]-$/.test(lastRun.t)) lastRun.t = lastRun.t.replace(/-$/, '');
          else para.runs.push({ t: ' ', b: false, i: false });
          para.runs = para.runs.concat(ln.runs);
        }
        used[j] = true;
      }
      flushPara();

      // paragraph that ran over the page break
      if (carry && pageBlocks.length) {
        var firstBlock = pageBlocks[0];
        if (firstBlock.type === 'p' && !/[.!?:"'\u201d]$/.test(carry.text) &&
          firstBlock.y > pg.height * 0.8) {
          var joined = carry.runs.concat([{ t: ' ', b: false, i: false }], firstBlock.runs);
          carry.runs = joined;
          carry.text = runsText(joined);
          pageBlocks.shift();
        }
      }
      if (pageBlocks.length) {
        var tail = pageBlocks[pageBlocks.length - 1];
        if (tail.type === 'p' && !/[.!?:"'\u201d]$/.test(tail.text) && pg.chars > 400) {
          pageBlocks.pop();
          if (carry) blocks.push(carry);
          carry = tail;
        } else if (carry) {
          blocks.push(carry);
          carry = null;
        }
      }

      /* images + scanned pages */
      var imgs = [];
      if (wantImages || scannedMode) {
        imgs = await pageImages(pg.page, pg.no, { maxImageWidth: maxImageWidth, quality: opts.quality });
      }
      if (pg.scanned && scannedMode) {
        scannedPages.push(pg.no);
        try {
          var snap = await pageSnapshot(pg.page, pg.no, opts);
          pageBlocks = [{ type: 'p', text: '(Scanned page ' + pg.no + ' — image-a kondu vandhirukkom)', y: pg.height, muted: true }, snap];
        } catch (e) { }
      } else {
        if (imgs.length) pageBlocks = pageBlocks.concat(imgs);
        if (wantSnapshots) {
          try { pageBlocks.push(await pageSnapshot(pg.page, pg.no, opts)); } catch (e) { }
        }
      }

      // keep document order: text and images sorted by vertical position
      pageBlocks.sort(function (a, b) {
        var ay = (a.y === undefined) ? -Infinity : a.y;
        var by = (b.y === undefined) ? -Infinity : b.y;
        return by - ay;
      });
      pageBlocks.forEach(function (b) { delete b.y; blocks.push(b); });

      progress(0.55 + 0.42 * ((pi + 1) / pages.length), 'Page ' + pg.no + ' ready');
    }
    if (carry) blocks.push(carry);

    /* clean up */
    var clean = [];
    blocks.forEach(function (b) {
      if (b.type === 'p' && !b.text.trim()) return;
      if (b.type === 'ul' && !b.items.length) return;
      var prevB = clean[clean.length - 1];
      if (prevB && b.type === 'table' && prevB.type === 'table' &&
        JSON.stringify(prevB.rows) === JSON.stringify(b.rows)) return;
      if (prevB && b.type === 'image' && prevB.type === 'image' && prevB.src === b.src) return;
      clean.push(b);
    });

    /* title + summary */
    var title = '';
    var metaInfo = null;
    try {
      var md = await pdf.getMetadata();
      metaInfo = md && md.info ? md.info : null;
    } catch (e) { }
    var metaTitle = metaInfo && metaInfo.Title ? String(metaInfo.Title).trim() : '';
    if (metaTitle && metaTitle.length > 3 && !/^(untitled|document\d*|microsoft word.*|slide\s*\d+)$/i.test(metaTitle)) {
      title = metaTitle;
    } else {
      var heads = clean.filter(function (b) { return b.type === 'h'; });
      var numbered = function (t) { return /^\d+(\.\d+)*[.)]?\s/.test(t) || /^(chapter|section)\s+\d+/i.test(t); };
      var good = heads.filter(function (h) {
        return !numbered(h.text) && h.text.length >= 4 && h.text.length <= 130;
      });
      if (good.length) title = good[0].text;
      else if (heads.length && !numbered(heads[0].text)) title = heads[0].text;
    }

    var firstP = clean.find(function (b) { return b.type === 'p' && !b.muted && b.text.length > 40; });
    var summary = firstP ? firstP.text.slice(0, 200) : '';

    if (title && clean[0] && clean[0].type === 'h' && squash(clean[0].text) === squash(title) &&
      clean.filter(function (b) { return b.type === 'h' && squash(b.text) === squash(title); }).length === 1) {
      clean.shift();
    }

    var stats = {
      pages: numPages,
      scanned: scannedPages,
      headings: clean.filter(function (b) { return b.type === 'h'; }).length,
      paragraphs: clean.filter(function (b) { return b.type === 'p'; }).length,
      lists: clean.filter(function (b) { return b.type === 'ul'; }).length,
      tables: clean.filter(function (b) { return b.type === 'table'; }).length,
      images: clean.filter(function (b) { return b.type === 'image'; }).length,
      twoColumn: pages.filter(function (p) { return !!p.gutter; }).length
    };

    progress(1, 'Mudindhadhu — ' + numPages + ' page');
    try { pdf.destroy(); } catch (e) { }

    return { title: title, summary: summary, blocks: clean, numPages: numPages, stats: stats };
  }

  function blocksToText(blocks) {
    return blocks.map(function (b) {
      if (b.type === 'table') return b.rows.map(function (r) { return r.join(' | '); }).join('\n');
      if (b.type === 'ul') return b.items.map(function (i) { return '- ' + i; }).join('\n');
      if (b.type === 'image') return '[image] ' + (b.caption || '');
      return b.text || '';
    }).join('\n\n');
  }

  window.PBConv = { convert: convert, blocksToText: blocksToText, VERSION: VERSION };
})();
