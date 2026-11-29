/* Markdown -> PDF (runs in the browser). Latin text is real selectable text (pdf-lib fonts);
   lines in other scripts (Malayalam, Hindi, Arabic...) are drawn crisply with the device's own fonts. */
(function () {
  const TN = window.TN;
  const LATIN = /^[\x20-\x7E -ÿ•–—‘’“”…€]*$/;
  const clean = s => String(s == null ? '' : s).replace(/​|﻿/g, '').replace(/[‐‑‒]/g, '-').replace(/→/g, '->').replace(/←/g, '<-').replace(/[✓✔]/g, 'v').replace(/ /g, ' ');
  const inline = t => clean(t).replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)').replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/(\*|_)(.*?)\1/g, '$2').replace(/`([^`]+)`/g, '$1').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  async function mdToPdf(md, title) {
    const PL = await TN.libs.pdfLib(), marked = await TN.libs.marked(), doc = await PL.PDFDocument.create();
    const F = { r: await doc.embedFont(PL.StandardFonts.Helvetica), b: await doc.embedFont(PL.StandardFonts.HelveticaBold), m: await doc.embedFont(PL.StandardFonts.Courier) };
    const W = 595.28, H = 841.89, M = 56, CW = W - 2 * M, ACC = PL.rgb(0.357, 0.239, 0.961), INK = PL.rgb(0.1, 0.12, 0.16), MUT = PL.rgb(0.4, 0.43, 0.5);
    let page, y, pageNo = 0; const pages = [];
    const newPage = () => { page = doc.addPage([W, H]); pages.push(page); pageNo++; y = H - M; };
    const need = h => { if (y - h < M + 8) newPage(); };
    const cv = document.createElement('canvas'), cx = cv.getContext('2d');
    const css = (size, bold, mono) => (bold ? '700 ' : '400 ') + size + 'px ' + (mono ? 'ui-monospace, Menlo, Consolas, monospace' : '"Noto Sans", "Noto Sans Malayalam", "Noto Sans Devanagari", "Noto Sans Arabic", system-ui, -apple-system, "Segoe UI", sans-serif');
    const measure = (s, size, bold, mono, latin) => { if (latin) return (mono ? F.m : bold ? F.b : F.r).widthOfTextAtSize(s, size); cx.font = css(size, bold, mono); return cx.measureText(s).width; };
    const wrap = (text, size, bold, mono, width) => {
      const out = []; for (const para of String(text).split('\n')) {
        const words = para.split(/(\s+)/).filter(w => w !== ''); let line = '';
        for (const w of words) { const t = line + w, lat = LATIN.test(t); if (line && measure(t.trimEnd(), size, bold, mono, lat) > width) { out.push(line.trimEnd()); line = /^\s+$/.test(w) ? '' : w; } else line = t; }
        out.push(line.trimEnd());
      } return out;
    };
    async function drawLine(s, x, size, bold, color, mono) {
      if (!s) return; const lat = LATIN.test(s);
      if (lat) { page.drawText(s, { x, y: y - size, size, font: mono ? F.m : bold ? F.b : F.r, color }); return; }
      const sc = 3, w = Math.ceil(measure(s, size, bold, mono, false) + 4), hh = Math.ceil(size * 1.5), c = document.createElement('canvas'); c.width = w * sc; c.height = hh * sc; const g = c.getContext('2d'); g.scale(sc, sc); g.font = css(size, bold, mono); g.textBaseline = 'alphabetic'; g.fillStyle = '#' + [color.red, color.green, color.blue].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join(''); g.fillText(s, 0, size * 1.05);
      const png = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer()); const im = await doc.embedPng(png); page.drawImage(im, { x, y: y - size * 1.2, width: w, height: hh });
    }
    async function block(text, o) {
      o = Object.assign({ size: 11, bold: false, color: INK, indent: 0, mono: false, lead: 1.45, before: 0, after: 6, bullet: null }, o); const width = CW - o.indent, lines = wrap(text, o.size, o.bold, o.mono, width - (o.bullet ? 14 : 0)), lh = o.size * o.lead;
      need(o.before + lh * Math.min(lines.length, 2)); y -= o.before;
      for (let i = 0; i < lines.length; i++) { if (y - lh < M) newPage(); if (i === 0 && o.bullet) await drawLine(o.bullet, M + o.indent, o.size, o.bold, o.color, false); await drawLine(lines[i], M + o.indent + (o.bullet ? 14 : 0), o.size, o.bold, o.color, o.mono); y -= lh; }
      y -= o.after;
    }
    async function walk(tokens, indent, ordered, startN) {
      let n = startN || 1;
      for (const t of tokens) {
        switch (t.type) {
          case 'heading': { const sz = [0, 20, 16, 13.5, 12, 11, 11][t.depth] || 11; await block(inline(t.text), { size: sz, bold: true, color: t.depth <= 2 ? ACC : INK, before: t.depth === 1 ? 6 : 10, after: 5, lead: 1.3, indent }); if (t.depth <= 2) { page.drawLine({ start: { x: M, y: y + 2 }, end: { x: W - M, y: y + 2 }, thickness: 0.6, color: PL.rgb(0.86, 0.87, 0.92) }); y -= 4; } break; }
          case 'paragraph': case 'text': await block(inline(t.text), { indent }); break;
          case 'list': { let k = t.start === '' || t.start == null ? 1 : +t.start; for (const it of t.items) { const parts = (it.tokens || []).filter(q => q.type !== 'list'), txt = parts.map(q => inline(q.text || q.raw || '')).join(' ').trim(); await block(txt, { indent, bullet: t.ordered ? (k++) + '.' : '•', after: 3 }); for (const sub of (it.tokens || []).filter(q => q.type === 'list')) await walk([sub], indent + 16); } y -= 4; break; }
          case 'code': { const lines = String(t.text).split('\n'); need(14 * Math.min(lines.length, 3)); const top = y; const startPage = pageNo; y -= 4; for (const ln of lines) { if (y - 12 < M) newPage(); page.drawRectangle({ x: M, y: y - 12, width: CW, height: 13, color: PL.rgb(0.95, 0.95, 0.97) }); await drawLine(clean(ln).slice(0, 110), M + 6, 9, false, INK, true); y -= 12.5; } y -= 8; void top; void startPage; break; }
          case 'blockquote': await walk(t.tokens || [], indent + 14); break;
          case 'hr': need(14); y -= 6; page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: PL.rgb(0.8, 0.82, 0.88) }); y -= 10; break;
          case 'table': { const cols = t.header.length, cw = CW / cols; const row = async (cells, bold) => { const ls = cells.map(c => wrap(inline(c.text != null ? c.text : c), 9.5, bold, false, cw - 8)), n2 = Math.max(...ls.map(a => a.length)), rh = n2 * 13 + 6; need(rh); if (bold) page.drawRectangle({ x: M, y: y - rh + 2, width: CW, height: rh, color: PL.rgb(0.93, 0.92, 0.99) }); for (let c = 0; c < cols; c++) for (let i = 0; i < ls[c].length; i++) { const sv = y; y = sv - 3 - i * 13; await drawLine(ls[c][i], M + c * cw + 4, 9.5, bold, INK, false); y = sv; } page.drawLine({ start: { x: M, y: y - rh + 2 }, end: { x: W - M, y: y - rh + 2 }, thickness: 0.4, color: PL.rgb(0.82, 0.84, 0.9) }); y -= rh; }; await row(t.header, true); for (const r of t.rows) await row(r, false); y -= 8; break; }
          case 'space': break;
          default: if (t.raw && t.raw.trim()) await block(inline(t.text || t.raw), { indent });
        }
      }
    }
    newPage();
    if (title) { await block(clean(title), { size: 22, bold: true, color: ACC, after: 4, lead: 1.25 }); await block('Made with Pexulon AI · ' + new Date().toLocaleDateString(), { size: 9, color: MUT, after: 10 }); }
    await walk(marked.lexer(String(md || '')), 0);
    pages.forEach((p, i) => p.drawText('Pexulon AI  ·  ' + (i + 1) + ' / ' + pages.length, { x: W / 2 - 40, y: 26, size: 8, font: F.r, color: MUT }));
    doc.setTitle(title || 'Pexulon AI'); doc.setCreator('Pexulon AI');
    return await doc.save();
  }
  TN.mdToPdf = mdToPdf;
  function printFallback(md, title) { // last resort: the browser's own "Save as PDF" print dialog
    return TN.libs.marked().then(m => { const w = window.open('', '_blank'); if (!w) throw new Error('Pop-up blocked'); w.document.write('<!doctype html><meta charset="utf-8"><title>' + (title || 'Pexulon AI') + '</title><style>body{font:14px/1.55 system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 16px}h1,h2{color:#5b3df5}pre{background:#f3f3f8;padding:10px;overflow:auto}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px}</style>' + m.parse(String(md || ''), { gfm: true, breaks: true })); w.document.close(); setTimeout(() => w.print(), 400); });
  }
  TN.downloadPdf = async function (md, name, title) {
    TN.ui.toast('Creating the PDF…');
    try { const bytes = await mdToPdf(md, title || ''); const blob = new Blob([bytes], { type: 'application/pdf' }); TN.ui.download(blob, (name || 'pexulon-result') + '.pdf', 'application/pdf'); TN.ui.toast('PDF ready'); }
    catch (e) { console.error(e); try { await printFallback(md, title); TN.ui.toast('Choose “Save as PDF” in the print window'); } catch (e2) { TN.ui.toast('Could not create the PDF: ' + (e && e.message || e2 && e2.message || 'unknown error')); } }
  };
})();
