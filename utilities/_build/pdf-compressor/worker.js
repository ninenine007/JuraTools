// Runs off the page, after engine.js. One message in = one page image; one message out = its replacement.
(function () {
  'use strict';
  var E = self.PdfCompressor, BAND = 1024;

  async function load(src, W, H) {
    var r = E.createResizer(src.w, src.h, src.n, W, H);
    if (src.raw) { r.push(src.raw, src.h, src.n); return r.done(); }
    var bmp = await createImageBitmap(src.jpeg);
    if (bmp.width !== src.w || bmp.height !== src.h) throw new Error('size');
    var cv = new OffscreenCanvas(src.w, Math.min(BAND, src.h)), g = cv.getContext('2d', { willReadFrequently: true });
    for (var y = 0; y < src.h; y += BAND) {
      var n = Math.min(BAND, src.h - y);
      g.drawImage(bmp, 0, -y); r.push(g.getImageData(0, 0, src.w, n).data, n, 4);
    }
    bmp.close();
    return r.done();
  }
  async function jpeg(img, q) {
    var cv = new OffscreenCanvas(img.w, img.h), g = cv.getContext('2d'), px = g.createImageData(img.w, img.h), d = px.data, s = img.data;
    for (var i = 0, j = 0; i < d.length; i += 4, j += img.n) { d[i] = s[j]; d[i + 1] = s[img.n === 3 ? j + 1 : j]; d[i + 2] = s[img.n === 3 ? j + 2 : j]; d[i + 3] = 255; }
    g.putImageData(px, 0, 0);
    return cv.convertToBlob({ type: 'image/jpeg', quality: q });
  }
  function shrink(img, dpi, to) { var k = Math.min(1, to / dpi); return E.resize(img, Math.max(1, Math.round(img.w * k)), Math.max(1, Math.round(img.h * k))); }

  self.onmessage = async function (e) {
    var m = e.data, o = m.opt;
    try {
      var top = m.mode === 'keep' ? 100 : Math.max(o.bw, o.photo), k = Math.min(1, top / m.dpi), dpi = m.dpi * k;
      var img = await load(m.src, Math.max(1, Math.round(m.src.w * k)), Math.max(1, Math.round(m.src.h * k)));
      var kind = m.mode === 'auto' ? E.classify(img, dpi) : '', out = { id: m.id, type: 'keep', kind: kind }, seen = img;
      // o.keep: which pages the automatic setting leaves in colour
      if (m.mode === 'bw' || (m.mode === 'auto' && (kind === 'text' || o.keep === 'none' || (o.keep === 'pictures' && kind !== 'tone')))) {
        var s = shrink(img, dpi, o.bw), b = E.blackAndWhite(s, Math.min(dpi, o.bw), o.dark);
        Object.assign(out, { type: 'g4', w: b.w, h: b.h, bytes: b.bytes, specks: b.specks }); seen = E.fromRows(b.rows, b.w);
      } else if (m.mode !== 'keep') {
        var c = shrink(img, dpi, o.photo), f = await jpeg(c, .75);
        Object.assign(out, { type: 'jpeg', w: c.w, h: c.h, n: c.n, bytes: new Uint8Array(await f.arrayBuffer()) }); seen = c;
      }
      if (m.mode !== 'bw' && out.bytes && out.bytes.length >= m.size) { out = { id: m.id, type: 'keep', kind: kind, small: true }; seen = img; }
      var t = Math.min(1, 260 / Math.max(seen.w, seen.h));
      out.thumb = await jpeg(E.resize(seen, Math.max(1, Math.round(seen.w * t)), Math.max(1, Math.round(seen.h * t))), .8);
      self.postMessage(out, out.bytes ? [out.bytes.buffer] : []);
    } catch (err) { self.postMessage({ id: m.id, type: 'keep', kind: 'failed', error: String(err && err.message || err) }); }
  };
})();
