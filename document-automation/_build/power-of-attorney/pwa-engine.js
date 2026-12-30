/* หนังสือมอบอำนาจให้ฟ้องคดี — the fill engine.
   One file, run as it is by the page (inlined by assemble.py) and by the MCP
   server (copied to mcp-server/src/pwa-engine.cjs by `npm run sync-templates`),
   so a document made in either place is the same document.

   Three forms (S.form):
     "th"     the firm's current Thai form (September 2026) — the default
     "thEn"   the same, Thai and English paragraph by paragraph
     "legacy" the 2024 form (eight clauses, courts and a defined term)
   D = the build's data: { frags, alt, geom, tpl } for "legacy" (build_pwa.py,
   measure.py) and D.forms.th / D.forms.thEn the same for the current forms
   (build_new.py, measure_new.py).
   S = the page's state (blankState). fromInput() maps the MCP's English keys.

   Filling never builds formatting of its own. Each value is typed into the
   run that held the old value: the run keeps its <w:rPr>, and only <w:cs/> is
   set per stretch of text the way Word sets it when you type — on Thai, off on
   Latin letters and digits, spaces and punctuation staying with their
   neighbours. Paragraphs and table rows are the precedents' own, copied whole.

   The firm's own wording can be changed part by part when a lawyer asks for it
   (S.edits, the MCP's wordingEdits): see "Changing the form's own wording". */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PWAEngine = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
                  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
  const THD = '๐๑๒๓๔๕๖๗๘๙';

  /* The fixed words the tool writes when it composes a value itself. They are
     the precedents' own wording (the company and individual files), with one
     spelling fixed in the forum sentence: "องค์กรณ์" → "องค์กร". */
  const W_ = {
    incorporation: 'นิติบุคคลจัดตั้งขึ้นถูกต้องตามกฎหมายแห่งราชอาณาจักรไทย',
    authority: 'กรรมการผู้มีอำนาจลงลายมือชื่อและประทับตราสำคัญกระทำการแทนได้',
    regNo: 'ทะเบียนนิติบุคคลเลขที่',
    office: 'สำนักงานแห่งใหญ่ตั้งอยู่ ณ',
    domicile: 'ภูมิลำเนาอยู่ ณ',
    idCard: 'บัตรประจำตัวประชาชนเลขที่',
    passport: 'หนังสือเดินทางเลขที่',
    dirId: 'ผู้ถือบัตรประจำตัวประชาชนเลขที่',
    forumTail: 'ศาลสถิตยุติธรรมที่มีเขตอำนาจ องค์กร หน่วยงานของรัฐ และ/หรือ พนักงานเจ้าหน้าที่ตลอดจนบุคคลที่เกี่ยวข้องอื่นใด',
    because: 'อันเนื่องมาจาก',
    grantorLabel: 'ผู้มอบอำนาจ',
    attorneyLabel: 'ผู้รับมอบอำนาจ',
    witnessLabel: 'พยาน'
  };

  /* The words the tool writes itself in the current forms ("th", "thEn"): the
     precedents' own, for a company; for a person, the 2024 form's Thai and the
     Thai–English form's own English terms. The place is the firm's office, which
     both precedents print after "ทำที่". */
  const W2 = {
    entity: 'นิติบุคคลประเภทบริษัทจำกัด จดทะเบียนขึ้นตามกฎหมายแห่งราชอาณาจักรไทย',
    entityPublic: 'นิติบุคคลประเภทบริษัทมหาชนจำกัด จดทะเบียนขึ้นตามกฎหมายแห่งราชอาณาจักรไทย',
    entityEn: 'a limited company incorporated under the laws of the Kingdom of Thailand',
    entityPublicEn: 'a public limited company incorporated under the laws of the Kingdom of Thailand',
    office: 'สำนักงานใหญ่ตั้งอยู่',
    officeEn: 'with its head office at',
    self: 'ข้าพเจ้า',
    idCardEn: 'Thai Identification No.', passportEn: 'Passport No.',
    holderEn: 'holder of', residingEn: 'residing at',
    action: 'ฟ้องร้องดำเนินคดีทั้งทางแพ่งและอาญากับ',
    actionEn: 'to institute and conduct both civil and criminal proceedings against',
    place: '89 อาคารเอไอเอ แคปปิตอล เซ็นเตอร์ ชั้น 15 ห้องเลขที่ 1507 ถนนรัชดาภิเษก \nแขวงดินแดง เขตดินแดง กรุงเทพมหานคร',
    placeEn: 'No. 89 AIA Capital Center Building, \n15th Floor, Room No. 1507, Ratchadaphisek Rd., \nDin Daeng, Din Daeng, Bangkok',
    grantorLabelEn: 'Principal', attorneyLabelEn: 'Attorney-in-Fact', witnessLabelEn: 'Witness'
  };
  const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
                     'October', 'November', 'December'];
  const PLACEHOLDER = '(*)';

  /* The six powers of the current forms, as printed (summaries for the page and reports). */
  const CLAUSES_NEW = [
    'ยื่นคำฟ้อง คำร้อง คำคู่ความ แต่งตั้งทนายความ ดำเนินกระบวนพิจารณา จำหน่ายสิทธิ จนถึงชั้นบังคับคดี …',
    'ทำ ลงนาม และรับรองคำแปลภาษาไทย รับรองสำเนา ส่งมอบเอกสาร …',
    'เข้าร่วมการเจรจา ไกล่เกลี่ย ประนีประนอมยอมความ …',
    'ให้การ เป็นพยาน ร้องเรียน ต่อหน่วยงานรัฐ อัยการ พนักงานสอบสวน พนักงานปกครอง และขอคัดเอกสารทางทะเบียน …',
    'กระทำการในเรื่องใดๆ ทั้งหมดที่จำเป็นหรือเหมาะสม …',
    'แต่งตั้งผู้รับมอบอำนาจช่วง …'
  ];

  /* The clauses printed on every document, in order; text as in the template
     (the tool never edits them). Used for the page's list and for reports. */
  const CLAUSES = [
    'ยื่นฟ้องและดำเนินคดีแพ่งและอาญากับคู่กรณีต่อศาล …',
    'เข้าร่วมและดำเนินกระบวนพิจารณาคดีของศาล …',
    'แต่งตั้งทนายความ (มาตรา 62) …',
    'ทำ ลงนาม และรับรองคำแปลภาษาไทย …',
    'เข้าร่วมการเจรจา ไกล่เกลี่ย ประนีประนอมยอมความ …',
    'ให้การ เป็นพยาน ให้ถ้อยคำ … ที่เกี่ยวกับ(เหตุ) …',
    'กระทำการในเรื่องใดๆ ทั้งหมดที่จำเป็นหรือเหมาะสม …',
    'แต่งตั้งผู้รับมอบอำนาจช่วง …'
  ];

  const BLANK_NAME = '______________________________';

  const FORMS = {
    th: { name: 'แบบปัจจุบัน — ภาษาไทย', clauses: CLAUSES_NEW, bilingual: false },
    thEn: { name: 'แบบปัจจุบัน — ไทย/อังกฤษ', clauses: CLAUSES_NEW, bilingual: true },
    legacy: { name: 'แบบเดิม (2567)', clauses: CLAUSES, bilingual: false }
  };
  const isNew = S => S.form !== 'legacy';
  /* "th-en", "bilingual", "2024" … → the form's key. */
  function formKey(f) {
    const k = String(f == null ? '' : f).trim();
    if (FORMS[k]) return k;
    if (/en|eng|bi|อังกฤษ/i.test(k)) return 'thEn';
    if (/legacy|old|2024|2567|เดิม/i.test(k)) return 'legacy';
    return 'th';
  }

  /* ── Text helpers ───────────────────────────────────────────── */
  const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  /* Free text keeps the drafter's own line breaks (a Thai justified line is often
     mended with one) and the space before them; only doubled spaces and the
     spaces at either end go. */
  const normText = s => String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[ \u00A0\t]+/g, ' ').replace(/^ +| +$/g, '');
  /* The space before a value is the precedent's own run and stays; the one
     after is typed with the value — except after a line break, where the
     drafter wanted the line to end. */
  const sp = v => v && v[v.length - 1] !== '\n' ? v + ' ' : v;
  const toArab = s => String(s || '').replace(/[๐-๙]/g, c => String(THD.indexOf(c)));
  const digits = s => toArab(s).replace(/\D/g, '');
  const isPlaceholder = v => /^\(\*.*\)$/.test(String(v == null ? '' : v).trim());

  function fmtId(s) {
    const d = digits(s);
    if (d.length !== 13) return norm(s);
    return [d[0], d.slice(1, 5), d.slice(5, 10), d.slice(10, 12), d[12]].join(' ');
  }
  function idValid(s) {
    const d = digits(s);
    if (d.length !== 13) return false;
    let t = 0; for (let i = 0; i < 12; i++) t += (+d[i]) * (13 - i);
    return (11 - t % 11) % 10 === +d[12];
  }
  function thaiDate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return '';
    const [y, m, d] = iso.split('-').map(Number);
    return d + ' ' + MONTHS[m - 1] + ' ' + (y + 543);
  }
  function englishDate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return '';
    const [y, m, d] = iso.split('-').map(Number);
    return d + ' ' + MONTHS_EN[m - 1] + ' ' + y;
  }
  const withNo = a => (a = norm(a)) && !/^เลขที่/.test(a) ? 'เลขที่ ' + a : a;
  const withNoEn = a => (a = norm(a)) && /^\d/.test(a) ? 'No. ' + a : a;
  const need = v => v ? v : PLACEHOLDER;
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const put = (xml, mark, s) => xml.split(mark).join(s);

  /* ── Typing into a run ──────────────────────────────────────── */
  const isThai = c => c >= '฀' && c <= '๿';
  const isLatin = c => /[A-Za-z0-9À-ɏ]/.test(c);

  /* Stretches of one script. Spaces and punctuation belong to the stretch they
     sit in (leading ones to the first script after them), as Word does. A
     stretch with no Thai or Latin at all keeps the run exactly as it was. */
  function scriptChunks(text) {
    const out = [];
    let cur = null;
    for (const ch of text) {
      const k = isThai(ch) ? 'T' : isLatin(ch) ? 'L' : null;
      if (!cur) { cur = { k, s: ch }; out.push(cur); continue; }
      if (k === null || k === cur.k) { cur.s += ch; continue; }
      if (cur.k === null) { cur.k = k; cur.s += ch; continue; }
      cur = { k, s: ch }; out.push(cur);
    }
    return out;
  }

  const RPR_AFTER_CS = /<w:(?:em|lang|eastAsianLayout|specVanish|oMath)\b/;
  const RPR_AFTER_HL = /<w:(?:u|effect|bdr|shd|fitText|vertAlign|rtl|cs|em|lang|eastAsianLayout|specVanish|oMath)\b/;
  function insertAt(inner, re, el) {
    const i = inner.search(re);
    return i < 0 ? inner + el : inner.slice(0, i) + el + inner.slice(i);
  }
  function adjustRpr(rpr, script, highlight) {
    if (script === null && !highlight) return rpr;
    let inner = rpr ? rpr.replace(/^<w:rPr>/, '').replace(/<\/w:rPr>$/, '') : '';
    if (script !== null) {
      inner = inner.replace(/<w:cs(?: w:val="[^"]*")?\/>/g, '');
      if (script === 'T') inner = insertAt(inner, RPR_AFTER_CS, '<w:cs/>');
    }
    if (highlight && !/<w:highlight\b/.test(inner)) inner = insertAt(inner, RPR_AFTER_HL, '<w:highlight w:val="yellow"/>');
    return inner ? '<w:rPr>' + inner + '</w:rPr>' : '';
  }
  function content(s) {
    let out = '', buf = '';
    const flush = () => { if (buf) { out += '<w:t xml:space="preserve">' + esc(buf) + '</w:t>'; buf = ''; } };
    for (const ch of s) {
      if (ch === '\n') { flush(); out += '<w:br/>'; }
      else if (ch === '\t') { flush(); out += '<w:tab/>'; }
      else buf += ch;
    }
    flush();
    return out;
  }
  function typeRuns(open, rpr, text, highlight) {
    return scriptChunks(text).map(c => open + adjustRpr(rpr, c.k, highlight) + content(c.s) + '</w:r>').join('');
  }

  /* Replace the run holding ⟦id⟧ with the value typed into it. A value is a
     string, or a list of { text, alt } where alt picks the other run properties
     the build kept for this marker (the grantor's name in bold). An empty
     value removes the run. "(*…)" marks a deliberate blank: highlighted. */
  let MARK = false;       // preview only: typed runs carry data-v="1" so the page can show them
  function fill(xml, id, value, altRpr) {
    const mark = '⟦' + id + '⟧';
    let i;
    while ((i = xml.indexOf(mark)) !== -1) {
      const s = Math.max(xml.lastIndexOf('<w:r>', i), xml.lastIndexOf('<w:r ', i));
      const e = xml.indexOf('</w:r>', i) + 6;
      const run = xml.slice(s, e);
      const open = MARK ? '<w:r data-v="1">' : run.slice(0, run.indexOf('>') + 1);
      const m = run.match(/<w:rPr>[\s\S]*?<\/w:rPr>/);
      const rpr = m ? m[0] : '';
      const segs = Array.isArray(value) ? value : [{ text: value }];
      const out = segs.map(g => {
        const t = String(g.text == null ? '' : g.text);
        return typeRuns(open, g.alt ? altRpr : rpr, t, isPlaceholder(g.ph != null ? g.ph : t));
      }).join('');
      xml = xml.slice(0, s) + out + xml.slice(e);
    }
    return xml;
  }

  /* ── Changing the form's own wording ────────────────────────── */
  /* Every paragraph the form prints is a part with a name: title, grantor,
     intro, scope, clause1…, closing (and titleEn … closingEn in the
     Thai–English form), plus tableHead, nextPage and signatures, which are
     several paragraphs. S.edits is a list, applied in order to the paragraph as
     it is about to be printed — the case's own values already typed in:
       { part, find, replace, all }  only the words that differ are retyped, in
                                     the run that held them;
       { part, text }                the whole paragraph, typed into its own
                                     run, defined terms (“…”) in the form's bold;
       { part, remove }              the paragraph left out (powers renumber).
     An edit that cannot be carried out is never skipped in silence: it is
     reported (report.editErrors) and the MCP refuses to make the document. */
  const PART_TH = { title: 'หัวเรื่อง', tableHead: 'หัวตารางผู้รับมอบอำนาจ', grantor: 'ย่อหน้าผู้มอบอำนาจ', intro: 'ย่อหน้าบรรยายการมอบอำนาจ',
    scope: 'ข้อความนำก่อนข้ออำนาจ', closing: 'ข้อความปิดท้าย', nextPage: 'ข้อความ “ลงนามในหน้าถัดไป”', signatures: 'ตารางลงนาม' };
  const partLabel = k => {
    const en = /En$/.test(k), b = k.replace(/En$/, ''), c = b.match(/^(clause|added)(\d+)$/);
    return (c ? (c[1] === 'clause' ? 'ข้ออำนาจของแบบ ข้อ ' : 'ข้อที่เพิ่ม ') + c[2] : PART_TH[b] || b) + (en ? ' (EN)' : '');
  };
  const SEVERAL = /^(tableHead|nextPage|signatures)$/;          // several paragraphs: find/replace only, every occurrence
  const REMOVABLE = /^(clause\d+|added\d+|scope|closing)(En)?$/;
  /* Printed from the input itself: changed there, not here. */
  const BY_INPUT = { place: 'place', placeEn: 'placeEn', date: 'date', dateEn: 'date', attorneys: 'attorneys', stamp: 'stampDuty.amountOverride' };
  /* "Clause 2", "ข้อ 2", "2", "clause2 (EN)" … → "clause2" / "clause2En"; "all" → "*". */
  function partKey(p) {
    let k = String(p == null ? '' : p).trim();
    if (k === '*' || /^(all|everywhere|ทั้งฉบับ)$/i.test(k)) return '*';
    k = toArab(k);
    const en = /(?:En|[\s(_.-]en(?:glish)?\)?)$/.test(k) || /\(EN\)$|\den$/i.test(k);
    k = k.replace(/(?:En|[\s(_.-]*\(?(?:en|EN|english|English)\)?)$/, '').trim();
    const c = k.match(/^(?:clause|power|ข้อ|ข้ออำนาจ)?[\s_.-]*(\d+)$/i), a = k.match(/^(?:added|extra)[\s_.-]*(\d+)$/i);
    if (c) k = 'clause' + c[1];
    else if (a) k = 'added' + a[1];
    else k = Object.keys(PART_TH).concat(Object.keys(BY_INPUT)).filter(x => x.toLowerCase() === k.toLowerCase())[0] || k;
    return k + (en ? 'En' : '');
  }

  function paraRuns(p) {
    const out = [], re = /<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g;
    let m, pos = 0;
    while ((m = re.exec(p))) {
      const x = m[0], open = x.slice(0, x.indexOf('>') + 1);
      const rpr = (x.slice(open.length).match(/^<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0];
      let text = '', opaque = false;
      x.slice(open.length + rpr.length, -6).replace(/<w:t(?:\s[^>]*)?\/>|<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>|<[^>]+>/g, (tag, t) => {
        if (/^<w:t[\s>/]/.test(tag)) text += (t || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
        else if (tag === '<w:tab/>') text += '\t';
        else if (tag === '<w:br/>') text += '\n';
        else if (!/^<\//.test(tag)) opaque = true;                // a page break: stays where it is
        return '';
      });
      if (opaque) text = '';
      out.push({ s: m.index, e: m.index + x.length, xml: x, open, rpr, text, opaque, a: pos, b: pos + text.length });
      pos += text.length;
    }
    return out;
  }
  const paraText = p => paraRuns(p).map(r => r.text).join('');
  const PARA = /<w:p[ >][\s\S]*?<\/w:p>/g;
  const isBold = rpr => /<w:b\/>/.test(rpr);
  const setBold = (rpr, on) => {
    const x = rpr.replace(/<w:bCs?\/>/g, '');
    if (!on) return x;
    return /<w:rFonts\b[^>]*\/>/.test(x) ? x.replace(/<w:rFonts\b[^>]*\/>/, m => m + '<w:b/><w:bCs/>') : x.replace('<w:rPr>', '<w:rPr><w:b/><w:bCs/>');
  };
  /* New words in the firm's typography: a term being defined — (“…”) or
     (the “…”) — is bold, its quotation marks plain. */
  function typeEdited(open, rpr, text, key) {
    const o = MARK ? '<w:r data-e="' + key + '">' : open;
    if (isBold(rpr)) return typeRuns(o, rpr, text);
    return text.split(/(\((?:the )?[“"][^”"]+[”"])/).map(s => {
      const m = s.match(/^(\((?:the )?[“"])([^”"]+)([”"])$/);
      return !s ? '' : !m ? typeRuns(o, rpr, s) : typeRuns(o, rpr, m[1]) + typeRuns(o, setBold(rpr, true), m[2]) + typeRuns(o, rpr, m[3]);
    }).join('');
  }
  /* hunks: [{ s, e, text }] in the paragraph's own offsets, in order, apart. */
  function retype(p, hunks, key) {
    const rs = paraRuns(p), typed = rs.filter(r => r.text);
    const over = (r, h) => Math.min(r.b, h.e) - Math.max(r.a, h.s);
    hunks.forEach(h => {                  // the run that held most of the old words; for an insertion, the one before it
      h.run = h.s < h.e ? typed.reduce((m, r) => over(r, h) > over(m, h) ? r : m, typed[0])
        : typed.filter(r => h.s > r.a && h.s <= r.b)[0] || typed[0];
    });
    let out = '', last = 0;
    rs.forEach(r => {
      out += p.slice(last, r.s); last = r.e;
      const mine = hunks.filter(h => h.run === r || over(r, h) > 0);
      if (!r.text || !mine.length) { out += r.xml; return; }
      let c = r.a, x = '';
      const keep = to => { if (to > c) x += r.open + r.rpr + content(r.text.slice(c - r.a, to - r.a)) + '</w:r>'; };
      mine.forEach(h => {
        keep(Math.max(c, Math.min(h.s, r.b)));
        if (h.run === r && h.text) x += typeEdited(r.open, r.rpr, h.text, key);
        c = Math.max(c, Math.min(h.e, r.b));
      });
      keep(r.b);
      out += x;
    });
    return out + p.slice(last);
  }
  /* What a lawyer or a model types is not always letter for letter what Word
     holds: a line break the drafter put in, doubled spaces, straight quotes,
     a decomposed สระอำ. Those match; anything else must be exact. */
  function finder(find) {
    const f = String(find == null ? '' : find).replace(/\u0E4D\u0E32/g, '\u0E33').replace(/^\s+|\s+$/g, m => m ? ' ' : '');
    if (!f.trim()) return null;
    const one = ch => /[“”"]/.test(ch) ? '[“”"]' : /[‘’']/.test(ch) ? "[‘’']" : ch.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
    return new RegExp(f.split(/(\s+)/).filter(Boolean).map(t => /^\s/.test(t) ? '\\s+' : Array.from(t).map(one).join('\\n?')).join(''), 'g');
  }
  const PREFIX = /^\t*(?:\d+\.)?\t*/;                            // the tab, the number: the form's, never edited
  const shown = t => t.replace(PREFIX, '').replace(/\n/g, ' ').replace(/ {2,}/g, ' ').trim();

  /* One edit on one part's xml → { xml, n } (n = places changed) or { error }. */
  function editOnce(key, xml, x) {
    if (x.text != null) {
      const rs = paraRuns(xml), from = rs.map(r => r.text).join(''), lead = from.match(PREFIX)[0].length;
      const to = normText(x.text).replace(/^\s+/, '').replace(/^(clause|added)/.test(key) ? /^\(?\d+[.)]\s+/ : /^$/, '').replace(/\s+$/, '');
      const body = rs.filter(r => r.text && r.b > lead);
      if (!body.length) return { error: 'this part has no text of its own' };
      /* the look most of the paragraph has */
      const look = {};
      body.forEach(r => { const k = r.rpr.replace(/<w:cs\/>| w:hint="[^"]*"/g, ''); (look[k] = look[k] || { n: 0, r }).n += r.text.length; });
      const base = Object.keys(look).map(k => look[k]).sort((a, b) => b.n - a.n)[0].r;
      const first = body[0];
      let out = '', last = 0;
      rs.forEach(r => {
        out += xml.slice(last, r.s); last = r.e;
        if (r === first && r.a < lead) out += r.open + r.rpr + content(r.text.slice(0, lead - r.a)) + '</w:r>';
        if (r === first) out += typeEdited(base.open, base.rpr, to, key);
        else if (body.indexOf(r) < 0) out += r.xml;
      });
      return { xml: out + xml.slice(last), n: 1 };
    }
    const re = finder(x.find);
    if (!re) return { error: '"find" is empty' };
    const to = String(x.replace == null ? '' : x.replace).replace(/\r\n?/g, '\n').replace(/\u0E4D\u0E32/g, '\u0E33');
    let n = 0;
    const paras = xml.match(PARA) || [], hits = paras.map(p => {
      const t = paraText(p), hs = [];
      re.lastIndex = 0;
      for (let m; (m = re.exec(t));) {
        /* keep what old and new share at either end: only the words that differ are retyped */
        const old = m[0]; let k = 0, z = 0;
        while (k < old.length && k < to.length && old[k] === to[k]) k++;
        while (z < old.length - k && z < to.length - k && old[old.length - 1 - z] === to[to.length - 1 - z]) z++;
        n++;
        if (k < old.length - z || k < to.length - z) hs.push({ s: m.index + k, e: m.index + old.length - z, text: to.slice(k, to.length - z) });
      }
      return hs;
    });
    if (!n) return { n: 0 };
    if (n > 1 && !x.all && !SEVERAL.test(key)) return { error: '"find" is there ' + n + ' times — quote more of the sentence, or send "all": true to change every one' };
    let i = -1;
    return { xml: xml.replace(PARA, p => { i++; return hits[i].length ? retype(p, hits[i], key) : p; }), n };
  }

  /* Collects the parts of one document as it is built, and edits them. */
  function wording(S) {
    const list = (S.edits || []).map(x => Object.assign({}, x, { key: partKey(x.part) })), parts = [], errors = [];
    const hits = list.map(() => 0), known = {};
    const gone = key => list.some((x, i) => x.remove && x.key === key.replace(/En$/, '') && REMOVABLE.test(key) && (hits[i]++, true));
    return {
      /* xml of one part → its xml to print; '' when it is left out */
      part(key, xml) {
        known[key] = 1;
        const before = SEVERAL.test(key) ? severalText(xml) : shown(paraText(xml));
        if (gone(key)) { parts.push({ part: key, label: partLabel(key), text: '', before, edited: true, removed: true }); return ''; }
        let failed = false;
        list.forEach((x, i) => {
          if (x.remove || x.key !== key && x.key !== '*') return;
          if (x.key === '*' && x.text != null) return;
          if (x.text != null && SEVERAL.test(key)) { hits[i]++; failed = true; errors.push(where(i, x) + 'this part is several paragraphs — send find and replace, not text'); return; }
          const r = editOnce(key, xml, x.key === '*' ? Object.assign({}, x, { all: true }) : x);
          if (r.error) { hits[i]++; errors.push(where(i, x) + r.error + '. The part now reads: "' + shown(paraText(xml)) + '"'); return; }
          if (r.n) { hits[i] += r.n; xml = r.xml; }
        });
        const text = SEVERAL.test(key) ? severalText(xml) : shown(paraText(xml));
        parts.push(Object.assign({ part: key, label: partLabel(key), text }, text !== before ? { before, edited: true } : { edited: false }));
        return xml;
      },
      done() {
        list.forEach((x, i) => {
          if (hits[i]) return;
          const at = parts.filter(p => p.part === x.key)[0];
          if (x.key === '*') errors.push(where(i, x) + (x.text != null || x.remove ? 'the whole document takes find and replace only' : '"find" is not in the document'));
          else if (BY_INPUT[x.key]) errors.push(where(i, x) + 'change it with the input key ' + BY_INPUT[x.key]);
          else if (!known[x.key]) errors.push(where(i, x) + 'the form "' + S.form + '" prints no such part. Its parts: ' + Object.keys(known).join(', '));
          else if (x.remove) errors.push(where(i, x) + (/En$/.test(x.key) ? 'remove the Thai part — its English goes with it' : 'this part cannot be left out'));
          else errors.push(where(i, x) + '"find" is not there. The part now reads: "' + (at ? at.text : '') + '"');
        });
        return { parts, errors, edited: parts.filter(p => p.edited) };
      }
    };
    function where(i, x) { return 'wordingEdits[' + i + '] (' + (x.part == null ? 'no part' : x.part) + (x.find ? ', find "' + x.find + '"' : '') + '): '; }
  }
  const severalText = xml => (xml.match(PARA) || []).map(p => paraText(p).replace(/[\t\n]+/g, ' ').trim()).filter(Boolean).join(' | ');

  /* What a change of wording can upset, for the lawyer. */
  function wordingWarnings(S, w) {
    const out = [], by = {};
    w.parts.forEach(p => { by[p.part] = p; });
    if (!w.edited.length) return out;
    if (S.form === 'thEn') w.parts.forEach(p => {
      const q = by[p.part + 'En'];
      if (q && !p.removed && !!p.edited !== !!q.edited) out.push('Only the ' + (p.edited ? 'Thai' : 'English') + ' of "' + p.part + '" was changed — check that the two languages still say the same.');
    });
    const all = w.parts.map(p => p.text).join('\n'), was = w.parts.map(p => p.before != null ? p.before : p.text).join('\n');
    (was.match(/[“][^”]+[”]/g) || []).forEach(t => {
      const term = t.slice(1, -1);
      if (all.indexOf(t) < 0 && all.indexOf(term) >= 0) out.push('The definition ' + t + ' is gone but the document still uses the term — define it or change the other places.');
    });
    return out;
  }
  const mayActAlone = w => { const p = w.parts.filter(x => x.part === 'intro')[0]; return !p || !p.edited || /แยกกัน|คนใดคนหนึ่ง|ต่างคนต่าง/.test(p.text); };

  /* ── State ──────────────────────────────────────────────────── */
  /* English fields (…En) are used by the Thai–English form only; a null "auto"
     field (place, sigNewPage, entity …) takes the form's own default. */
  const blankPerson = () => ({ name: '', idType: 'id', idNo: '', address: '', detail: null, nameEn: '', addressEn: '', detailEn: null });
  const blankDirector = () => ({ name: '', idNo: '', nameEn: '' });
  const blankAttorney = () => ({ name: '', idNo: '', nameEn: '' });
  function blankState() {
    return {
      kind: 'litigation',
      form: 'th',
      matter: '',
      place: null, placeEn: null, dateIso: '', dateText: null, dateTextEn: null,
      grantor: {
        type: 'company',
        company: { name: '', incorporation: W_.incorporation, regNo: '', address: '',
                   directors: [blankDirector()], directorIds: false, authority: W_.authority, detail: null,
                   nameEn: '', addressEn: '', entity: null, entityEn: null, detailEn: null },
        persons: [blankPerson()],
        capacity: '', capacityEn: ''
      },
      attorneys: [blankAttorney()],
      facts: { counterparty: '', forums: [''], bodies: [], cause: '', term: '', claim: null, court: null,
               counterpartyEn: '', causeEn: '', action: null, actionEn: null },
      extraClauses: [],
      witnesses: ['', ''], witnessesEn: [],
      sigNewPage: null,
      stamp: { principals: null, amount: null, basis: 'each' },
      edits: []                    // changes to the form's own wording, see above
    };
  }
  function adoptState(st) {
    st = st || {};
    const b = blankState();
    const g = st.grantor || {};
    /* A state saved before the current forms existed has no form: it opens in the
       current Thai form, its blank "ทำที่" becoming the form's default place. */
    if (st.form == null && st.place === '') st = Object.assign({}, st, { place: null });
    const out = Object.assign(b, st);
    out.form = FORMS[st.form] ? st.form : 'th';
    out.grantor = Object.assign(blankState().grantor, g);
    out.grantor.company = Object.assign(blankState().grantor.company, g.company || {});
    out.grantor.company.directors = (out.grantor.company.directors && out.grantor.company.directors.length
      ? out.grantor.company.directors : [blankDirector()]).map(d => Object.assign(blankDirector(), d));
    out.grantor.persons = (g.persons && g.persons.length ? g.persons : [blankPerson()]).map(p => Object.assign(blankPerson(), p));
    if (out.grantor.type !== 'individual') out.grantor.type = 'company';
    out.attorneys = (st.attorneys && st.attorneys.length ? st.attorneys : [blankAttorney()]).map(a => Object.assign(blankAttorney(), a));
    out.facts = Object.assign(blankState().facts, st.facts || {});
    if (!Array.isArray(out.facts.forums) || !out.facts.forums.length) out.facts.forums = [''];
    if (!Array.isArray(out.facts.bodies)) out.facts.bodies = [];
    out.extraClauses = (st.extraClauses || []).map(c => ({ after: clampAfter(c.after, out.form), text: c.text || '', textEn: c.textEn || '' }));
    out.witnesses = Array.isArray(st.witnesses) ? st.witnesses.map(w => w || '') : ['', ''];
    out.witnessesEn = Array.isArray(st.witnessesEn) ? st.witnessesEn.map(w => w || '') : [];
    out.stamp = Object.assign(blankState().stamp, st.stamp || {});
    if (!DUTY_BASIS[out.stamp.basis]) out.stamp.basis = 'each';
    out.sigNewPage = st.sigNewPage == null ? null : st.sigNewPage !== false;
    out.edits = (Array.isArray(st.edits) ? st.edits : []).filter(x => x && typeof x === 'object');
    return out;
  }
  const clampAfter = (n, form) => Math.max(0, Math.min(FORMS[form || 'legacy'].clauses.length, parseInt(n, 10) || 0));
  /* Signatures on a new page: the 2024 form and the Thai–English form do it
     (their precedents carry the note); the Thai form signs straight on. */
  const sigNewPage = S => S.sigNewPage != null ? !!S.sigNewPage : S.form !== 'th';

  /* The MCP's English keys → state. Absent means "compose it"; "" means blank. */
  function fromInput(a) {
    a = a || {};
    const S = blankState();
    const g = a.grantor || {};
    S.form = formKey(a.form);
    S.matter = a.matter || '';
    /* "ทำที่": absent → the form's default (the 2024 form: blank); "" → blank. */
    S.place = a.place != null ? String(a.place) : S.form === 'legacy' ? '' : null;
    if (a.placeEn != null) S.placeEn = String(a.placeEn);
    S.dateIso = a.date || '';
    if (a.dateText != null) S.dateText = a.dateText;
    S.grantor.type = g.type === 'individual' ? 'individual' : 'company';
    if (g.company) {
      const c = g.company, T = S.grantor.company;
      T.name = c.name || '';
      if (c.incorporation != null) T.incorporation = c.incorporation;
      T.regNo = c.registrationNumber || '';
      T.address = c.headOfficeAddress || '';
      if (c.directors && c.directors.length) T.directors = c.directors.map(d => ({ name: d.name || '', idNo: d.idNumber || '' }));
      T.directorIds = !!(c.directors || []).some(d => d.idNumber);
      if (c.authorityWording != null) T.authority = c.authorityWording;
      if (c.descriptionOverride != null) T.detail = c.descriptionOverride;
      T.nameEn = c.nameEn || '';
      T.addressEn = c.headOfficeAddressEn || '';
      if (c.entityWording != null) T.entity = c.entityWording;
      if (c.entityWordingEn != null) T.entityEn = c.entityWordingEn;
      if (c.descriptionOverrideEn != null) T.detailEn = c.descriptionOverrideEn;
      if (c.directors && c.directors.length) c.directors.forEach((d, i) => { T.directors[i].nameEn = d.nameEn || ''; });
    }
    if (g.persons && g.persons.length) {
      S.grantor.persons = g.persons.map(p => ({ name: p.name || '', idType: /pass/i.test(p.idType || '') ? 'passport' : 'id',
        idNo: p.idNumber || '', address: p.address || '', detail: p.descriptionOverride != null ? p.descriptionOverride : null,
        nameEn: p.nameEn || '', addressEn: p.addressEn || '', detailEn: p.descriptionOverrideEn != null ? p.descriptionOverrideEn : null }));
    }
    S.grantor.capacity = g.capacity || '';
    S.grantor.capacityEn = g.capacityEn || '';
    if (a.attorneys && a.attorneys.length) S.attorneys = a.attorneys.map(x => ({ name: x.name || '', idNo: x.idNumber || '', nameEn: x.nameEn || '' }));
    const f = a.matterFacts || {};
    S.facts.counterparty = f.counterparty || '';
    S.facts.counterpartyEn = f.counterpartyEn || '';
    S.facts.causeEn = f.causeEn || '';
    if (f.actionOverride != null) S.facts.action = f.actionOverride;
    if (f.actionOverrideEn != null) S.facts.actionEn = f.actionOverrideEn;
    S.facts.forums = f.courts && f.courts.length ? f.courts.slice() : [''];
    S.facts.bodies = f.otherBodies ? f.otherBodies.slice() : [];
    S.facts.cause = f.cause || '';
    S.facts.term = f.definedTerm || '';
    if (f.narrativeOverride != null) S.facts.claim = f.narrativeOverride;
    if (f.clause1CourtsOverride != null) S.facts.court = f.clause1CourtsOverride;
    S.extraClauses = (a.extraClauses || []).map(c => ({ after: clampAfter(c.afterClause, S.form), text: c.text || '', textEn: c.textEn || '' }));
    if (Array.isArray(a.witnesses)) {
      S.witnesses = a.witnesses.map(w => (w && typeof w === 'object' ? w.name : w) || '');
      S.witnessesEn = a.witnesses.map(w => (w && typeof w === 'object' ? w.nameEn : '') || '');
    }
    /* What the 2024 form reads and the current forms do not: told, not silently dropped. */
    const notes = [];
    if (S.form !== 'legacy') {
      const used = ['courts', 'otherBodies', 'definedTerm', 'narrativeOverride', 'clause1CourtsOverride']
        .filter(k => f[k] != null && !(Array.isArray(f[k]) && !f[k].filter(Boolean).length) && String(f[k]).trim() !== '');
      if (used.length) notes.push('matterFacts.' + used.join(', matterFacts.') + ' — used only by form "legacy" (2024); the current form reads "ต่อศาลยุติธรรมที่มีเขตอำนาจ" and calls the cause (“ข้อพิพาท”). Not printed.');
      if (g.company && (g.company.registrationNumber || g.company.authorityWording || g.company.incorporation))
        notes.push('grantor.company.registrationNumber / authorityWording / incorporation — the current form does not print them (it names the company, its kind and its head office). Not printed.');
    }
    S.inputNotes = notes;
    if (a.signaturesOnNextPage != null) S.sigNewPage = !!a.signaturesOnNextPage;
    if (a.stampDuty) {
      if (a.stampDuty.principals != null) S.stamp.principals = a.stampDuty.principals;
      if (a.stampDuty.amountOverride != null) S.stamp.amount = a.stampDuty.amountOverride;
      if (a.stampDuty.basis != null) S.stamp.basis = a.stampDuty.basis;
    }
    S.edits = (a.wordingEdits || []).map(x => ({ part: x.part, find: x.find, replace: x.replace, text: x.text, all: !!x.all, remove: !!x.remove || x.text === '' }));
    return adoptState(S);
  }

  /* ── What the document says, worked out from the state ──────── */
  function companyDetail(c) {
    if (c.detail != null) return normText(c.detail);
    const dirs = c.directors.filter(d => norm(d.name));
    const who = dirs.map(d => norm(d.name) + (c.directorIds && norm(d.idNo) ? ' ' + W_.dirId + ' ' + fmtId(d.idNo) : '')).join(' และ');
    return [
      norm(c.incorporation),
      norm(c.regNo) && W_.regNo + ' ' + norm(c.regNo),
      norm(c.address) && W_.office + ' ' + withNo(c.address),
      who && 'โดย' + who + (norm(c.authority) ? ' ' + norm(c.authority) : '')
    ].filter(Boolean).join(' ');
  }
  function personDetail(p) {
    if (p.detail != null) return normText(p.detail);
    return [
      norm(p.idNo) && (p.idType === 'passport' ? W_.passport : W_.idCard) + ' ' + fmtId(p.idNo),
      norm(p.address) && W_.domicile + ' ' + withNo(p.address)
    ].filter(Boolean).join(' ');
  }
  function claimAuto(f) {
    const where = f.forums.concat(f.bodies).map(norm).filter(Boolean);
    return 'ต่อ' + (where.length ? where.join(' ') + ' หรือ' : '') + W_.forumTail + ' ' + W_.because + normText(f.cause);
  }
  const courtAuto = f => f.forums.map(norm).filter(Boolean).join(' ').replace(/^ศาล\s*/, '');

  /* Schedule item 7, for each principal by itself:
       (ก) to act once                                    10 baht
       (ข) one attorney, or several who must act together 30 baht
       (ค) several who may each act alone                 30 baht per attorney
     Several principals in one instrument who do not hold the right together are
     charged one by one (the note to item 7, s.108). A company is one principal
     however many directors sign; individuals are counted one by one; a person who
     signs for himself and also for someone else (a child, an estate) makes that
     other a principal too. The lawyer can set the number (S.stamp.principals). */
  const DUTY_BASIS = { each: '7(ค)', joint: '7(ข)', once: '7(ก)' };
  function principalsOf(S) {
    const g = S.grantor;
    if (g.type !== 'individual') return { names: [norm(g.company.name) || 'ผู้มอบอำนาจ'], represented: 0 };
    const names = g.persons.map(p => norm(p.name)).filter(Boolean);
    if (!names.length) names.push('ผู้มอบอำนาจ');
    const cap = norm(g.capacity);
    let represented = 0;
    if (/ส่วนตัว/.test(cap) && /ผู้แทนโดยชอบธรรม|ผู้ใช้อำนาจปกครอง|ผู้ปกครอง|ผู้อนุบาล|ผู้พิทักษ์|ผู้จัดการมรดก|ผู้จัดการทรัพย์สิน|แทน/.test(cap)) {
      represented = Math.max(1, (cap.match(/เด็กชาย|เด็กหญิง/g) || []).length);
      for (let i = 0; i < represented; i++) names.push('ผู้ที่ถูกกระทำการแทน' + (represented > 1 ? ' ' + (i + 1) : '') + ' (ตามฐานะที่ระบุ)');
    }
    return { names, represented };
  }
  function stampDuty(S) {
    const n = Math.max(1, S.attorneys.length), who = principalsOf(S);
    const autoP = who.names.length;
    const own = S.stamp.principals != null && S.stamp.principals !== '';
    const principals = own ? Math.max(1, parseInt(S.stamp.principals, 10) || 1) : autoP;
    const basis = DUTY_BASIS[S.stamp.basis] ? S.stamp.basis : 'each';
    const each = basis === 'once' ? 10 : basis === 'joint' ? 30 : 30 * n;
    const auto = each * principals;
    const amt = S.stamp.amount != null && String(S.stamp.amount).trim() !== '' ? String(S.stamp.amount).trim() : null;
    return {
      item: basis === 'each' && n === 1 ? '7(ข)' : DUTY_BASIS[basis], basis,
      attorneys: n, principals, principalsAuto: !own, represented: own ? 0 : who.represented,
      perPerson: basis === 'once' ? 10 : 30, perPrincipal: each, auto,
      /* per principal, when the count is the tool's own */
      lines: own ? [] : who.names.map(x => ({ principal: x, baht: each })),
      formula: (basis === 'once' ? 'กระทำการครั้งเดียว 10 บาท' : basis === 'joint' && n > 1 ? 'ผู้รับมอบอำนาจ ' + n + ' คนต้องกระทำการร่วมกัน 30 บาท' : '30 บาท × ผู้รับมอบอำนาจ ' + n + ' คน') +
        ' × ผู้มอบอำนาจ ' + principals + ' ราย = ' + auto + ' บาท',
      amount: amt != null ? amt : String(auto), overridden: amt != null
    };
  }
  function dutyWarnings(S, d, w) {
    const out = [], many = d.attorneys > 1;
    if (d.represented) out.push('Stamp duty counts ' + d.principals + ' principals: the grantor signs personally and also for someone else, who is a principal too. If the lawyer finds they hold one joint right, send stampDuty.principals.');
    if (many && d.basis === 'each' && !mayActAlone(w)) out.push('The grant no longer lets the attorneys act separately, but the duty is still counted per attorney (item 7(ค)). If they must act together, send stampDuty.basis "joint" (30 baht per principal).');
    if (many && d.basis === 'joint' && mayActAlone(w)) out.push('Stamp duty was set to "joint" (item 7(ข)) but the document still lets the attorneys act separately — that is item 7(ค), ' + (30 * d.attorneys * d.principals) + ' baht. An under-stamped power cannot be used in evidence (s.118).');
    if (d.basis === 'once') out.push('Stamp duty was set to "once" (item 7(ก), 10 baht): right only if the power is for a single act. Conducting a case is more than one act.');
    if (d.overridden && /^\d+$/.test(toArab(d.amount)) && +toArab(d.amount) < d.auto) out.push('The printed duty (' + d.amount + ' baht) is less than the computed ' + d.auto + ' baht — an under-stamped power cannot be used in evidence (s.118).');
    return out;
  }

  function derive(S) {
    if (isNew(S)) return deriveNew(S);
    const g = S.grantor, f = S.facts, V = {};
    V.place = normText(S.place);
    V.date = S.dateText != null ? norm(S.dateText) : thaiDate(S.dateIso);
    if (g.type === 'company') {
      const c = g.company;
      const d = companyDetail(c);
      /* The company precedent types the space after the name in bold. */
      V.grantorSegs = [{ text: norm(c.name) && d ? norm(c.name) + ' ' : norm(c.name), alt: true }, { text: d }];
      V.companyName = norm(c.name);
      V.grantorSigners = c.directors.map(d => norm(d.name));
    } else {
      const ps = g.persons;
      V.grantorSegs = [];
      ps.forEach((p, i) => {
        V.grantorSegs.push({ text: norm(p.name), alt: true });
        const d = personDetail(p);
        V.grantorSegs.push({ text: (d ? ' ' + d : '') + (i < ps.length - 1 ? ' และ' : '') });
      });
      V.tail = sp(normText(g.capacity));
      V.grantorSigners = ps.map(p => norm(p.name));
    }
    V.attorneys = S.attorneys.map(a => ({ name: norm(a.name), id: fmtId(a.idNo) }));
    V.counterparty = norm(f.counterparty);
    V.claim = f.claim != null ? normText(f.claim) : claimAuto(f);
    V.court = f.court != null ? norm(f.court).replace(/^ศาล\s*/, '') : courtAuto(f);
    V.term = norm(f.term);
    V.stamp = stampDuty(S);
    return V;
  }

  /* ── The signature table ────────────────────────────────────── */
  /* Rows of two, one signer per half; an odd one out gets the full width,
     centred — how every precedent lays it out. A lone grantor sits alone at
     the top (a company's name above its director). Two blank lines before the
     first attorneys' row, one after every row, as in the precedents. */
  function sigRows(F, S, V) {
    const s = F.sig, rows = [];
    const cell = (full, ps) => '<w:tc>' + (full ? F.tcFull : F.tcHalf) + ps.join('') + '</w:tc>';
    const row = cells => F.tr + cells.join('') + '</w:tr>';
    const nm = (p, n) => fill(p, 'name', n || BLANK_NAME);
    const lab = (p, l) => put(p, '⟦label⟧', l);                 // a fixed word, in the run that held it
    const rep = (p, k) => Array.from({ length: k }, () => p);
    function block(names, label, firstLead) {
      for (let i = 0; i < names.length; i += 2) {
        const lead = i === 0 ? firstLead : 0;
        if (i + 1 < names.length) {
          rows.push(row([0, 1].map(j => cell(false,
            rep(s['H.blank'], lead).concat([lab(s['H.sig'], label), nm(s['H.name'], names[i + j]), s['H.trail']])))));
        } else {
          rows.push(row([cell(true,
            rep(s['F.trail'], lead).concat([lab(s['F.sig'], label), nm(s['F.name'], names[i]), s['F.trail']]))]));
        }
      }
    }
    const signers = V.grantorSigners.length ? V.grantorSigners : [''];
    if (S.grantor.type === 'company') {
      const co = fill(s['GC.company'], 'company', V.companyName);
      if (signers.length === 1) rows.push(row([cell(true, [co, s['GC.blank'], s['GC.blank'], s['GC.sig'], nm(s['GC.name'], signers[0])])]));
      else { rows.push(row([cell(true, [co])])); block(signers, W_.grantorLabel, 2); }
    } else if (signers.length === 1) {
      rows.push(row([cell(true, [s['GI.blank'], s['GI.sig'], nm(s['GI.name'], signers[0])])]));
    } else block(signers, W_.grantorLabel, 1);
    /* Blank lines above the attorneys: one after a company's block (it already
       has two above its director), two after individuals — each as its precedent. */
    block(V.attorneys.map(a => a.name), W_.attorneyLabel, S.grantor.type === 'company' && signers.length === 1 ? 1 : 2);
    const w = S.witnesses;
    for (let i = 0; i < w.length; i += 2) {
      if (i + 1 < w.length) rows.push(row([0, 1].map(j => cell(false, [s['W.sig'], nm(s['W.name'], norm(w[i + j])), s['W.trail']]))));
      else rows.push(row([cell(true, [lab(s['F.sig'], W_.witnessLabel), nm(s['F.name'], norm(w[i])), s['F.trail']])]));
    }
    return rows.join('');
  }

  /* ── The current forms ("th", "thEn") ─────────────────────────── */
  const isPublic = c => /\(มหาชน\)|มหาชน\s*จำกัด|public\s+(company|co\.)|\bPCL\b|\bPLC\b/i.test(c.name + ' ' + c.nameEn);
  const entityAuto = c => isPublic(c) ? W2.entityPublic : W2.entity;
  const entityEnAuto = c => isPublic(c) ? W2.entityPublicEn : W2.entityEn;
  /* "บริษัท … จำกัด นิติบุคคลประเภทบริษัทจำกัด จดทะเบียนขึ้นตามกฎหมายแห่งราชอาณาจักรไทย
     สำนักงานใหญ่ตั้งอยู่ เลขที่ …" — the words after the name. */
  function companyDetailNew(c) {
    if (c.detail != null) return normText(c.detail);
    return [norm(c.entity != null ? c.entity : entityAuto(c)), norm(c.address) && W2.office + ' ' + withNo(c.address)].filter(Boolean).join(' ');
  }
  function companyDetailNewEn(c) {
    if (c.detailEn != null) return normText(c.detailEn);
    return [norm(c.entityEn != null ? c.entityEn : entityEnAuto(c)), norm(c.addressEn) && W2.officeEn + ' ' + withNoEn(c.addressEn)].filter(Boolean).join(', ');
  }
  function personDetailEn(p) {
    if (p.detailEn != null) return normText(p.detailEn);
    return [
      norm(p.idNo) && W2.holderEn + ' ' + (p.idType === 'passport' ? W2.passportEn : W2.idCardEn) + ' ' + fmtId(p.idNo),
      norm(p.addressEn) && W2.residingEn + ' ' + withNoEn(p.addressEn)
    ].filter(Boolean).join(', ');
  }
  const samePlace = (a, b) => norm(a) === norm(b);
  function deriveNew(S) {
    const g = S.grantor, f = S.facts, V = { form: S.form };
    V.place = S.place != null ? normText(S.place) : W2.place;
    V.placeDefault = samePlace(V.place, W2.place);
    V.placeEn = S.placeEn != null ? normText(S.placeEn) : W2.placeEn;
    V.placeEnDefault = samePlace(V.placeEn, W2.placeEn);
    V.date = S.dateText != null ? norm(S.dateText) : thaiDate(S.dateIso);
    V.dateEn = S.dateTextEn != null ? norm(S.dateTextEn) : englishDate(S.dateIso);
    if (g.type === 'company') {
      const c = g.company;
      const d = companyDetailNew(c), de = companyDetailNewEn(c);
      V.grantor = need(norm(c.name)) + (d ? ' ' + d : '');
      V.grantorEn = need(norm(c.nameEn)) + (de ? ', ' + de : '');
      V.companyName = norm(c.name); V.companyNameEn = norm(c.nameEn);
      V.grantorSigners = c.directors.map(x => norm(x.name));
      V.grantorSignersEn = c.directors.map(x => norm(x.nameEn));
    } else {
      const ps = g.persons;
      V.grantor = W2.self + ' ' + ps.map(p => { const d = personDetail(p); return need(norm(p.name)) + (d ? ' ' + d : ''); }).join(' และ') +
        (norm(g.capacity) ? ' ' + normText(g.capacity) : '');
      V.grantorEn = ps.map(p => { const d = personDetailEn(p); return need(norm(p.nameEn)) + (d ? ', ' + d : ''); }).join(' and ') +
        (norm(g.capacityEn) ? ', ' + normText(g.capacityEn) : '');
      V.grantorSigners = ps.map(p => norm(p.name));
      V.grantorSignersEn = ps.map(p => norm(p.nameEn));
    }
    V.attorneys = S.attorneys.map(a => ({ name: norm(a.name), nameEn: norm(a.nameEn), id: fmtId(a.idNo) }));
    V.counterparty = (f.action != null ? norm(f.action) : W2.action) + need(norm(f.counterparty));
    V.counterpartyEn = (f.actionEn != null ? norm(f.actionEn) : W2.actionEn) + ' ' + need(norm(f.counterpartyEn));
    V.cause = need(normText(f.cause));
    V.causeEn = need(normText(f.causeEn));
    V.stamp = stampDuty(S);
    return V;
  }

  /* The signature table of the current forms, from the precedents' own rows:
     the company's name across the table; a lone signer across the full width
     (the Thai–English precedent's row for its director), others in pairs; an
     empty line above every row but the grantors' first, as in both precedents. */
  function sigRowsNew(F, S, V, bi) {
    const s = F.sig, rows = [];
    const cell = (full, ps) => '<w:tc>' + (full ? F.tcFull : F.tcHalf) + ps.join('') + '</w:tc>';
    const row = cells => F.tr + cells.join('') + '</w:tr>';
    const nm = (p, id, n) => fill(p, id, '(' + (n || BLANK_NAME) + ')');
    const lab = (p, id, l) => put(p, '⟦' + id + '⟧', l);
    /* the witnesses' English line keeps "→Witness" in one run: the tab stays, the word changes */
    const labTab = (p, id, l) => put(p, '<w:t xml:space="preserve">⟦' + id + '⟧</w:t>', '<w:tab/><w:t xml:space="preserve">' + esc(l) + '</w:t>');
    /* one signer: kind H (attorneys), W (witnesses, grantors in pairs) or G1 (full width) */
    function lines(kind, label, labelEn, name, nameEn, lead) {
      const out = [];
      if (lead) out.push(s[(kind === 'G1' ? 'H' : kind) + '.blank']);
      if (kind === 'H') {
        out.push(s['H.sig']); if (bi) out.push(s['H.sigEn']);
      } else if (kind === 'W') {
        out.push(lab(s['W.sig'], 'label', label)); if (bi) out.push(labTab(s['W.sigEn'], 'labelEn', labelEn));
      } else {
        out.push(lab(s['G1.sig'], 'label', label)); if (bi) out.push(lab(s['G1.sigEn'], 'labelEn', labelEn));
      }
      /* a full-width line is centred, so where its middle falls depends on the label */
      const ind = kind === 'G1' ? { [W_.grantorLabel]: 'G1', [W_.attorneyLabel]: 'G1a', [W_.witnessLabel]: 'G1w' }[label] : kind;
      const re = p => p.replace(/⟦IND:\w+⟧/, '⟦IND:' + ind + '⟧');
      out.push(re(nm(s[kind + '.name'], 'name', name)));
      if (bi) out.push(re(nm(s[kind + '.nameEn'], 'nameEn', nameEn)));
      return out;
    }
    function block(kind, names, namesEn, label, labelEn, firstLead) {
      for (let i = 0; i < names.length; i += 2) {
        const lead = i === 0 ? firstLead : true;
        if (i + 1 < names.length) rows.push(row([0, 1].map(j => cell(false, lines(kind, label, labelEn, names[i + j], namesEn[i + j], lead)))));
        else rows.push(row([cell(true, lines('G1', label, labelEn, names[i], namesEn[i], lead))]));
      }
    }
    const signers = V.grantorSigners.length ? V.grantorSigners : [''];
    if (S.grantor.type === 'company') {
      const co = [fill(s['CO.company'], 'company', need(V.companyName))];
      if (bi) co.push(fill(s['CO.companyEn'], 'companyEn', need(V.companyNameEn)));
      rows.push(row([cell(true, co.concat([s['CO.trail']]))]));
    }
    block('W', signers, V.grantorSignersEn, W_.grantorLabel, W2.grantorLabelEn, false);
    block('H', V.attorneys.map(a => a.name), V.attorneys.map(a => a.nameEn), W_.attorneyLabel, W2.attorneyLabelEn, true);
    block('W', S.witnesses.map(norm), S.witnesses.map((w, i) => norm(S.witnessesEn[i])), W_.witnessLabel, W2.witnessLabelEn, true);
    return rows.join('');
  }

  function buildNew(D, S) {
    const P = D.forms && D.forms[S.form];
    if (!P) throw new Error('this build has no "' + S.form + '" form');
    const F = P.frags, G = P.geom || {}, bi = S.form === 'thEn';
    const V = deriveNew(S);
    const parts = [], w = wording(S);
    const add = (key, p) => parts.push(w.part(key, p));
    const both = (key, p, q) => { add(key, p); if (bi) add(key + 'En', q()); };
    both('title', F.title, () => F.titleEn);
    parts.push(V.placeDefault ? F.placeDefault : fill(F.place, 'place', V.place));
    if (bi) parts.push(V.placeEnDefault ? F.placeEnDefault : fill(F.placeEn, 'placeEn', V.placeEn));
    parts.push(fill(F.date, 'date', V.date)); if (bi) parts.push(fill(F.dateEn, 'dateEn', V.dateEn));
    both('grantor', fill(F.grantor, 'grantor', V.grantor), () => fill(F.grantorEn, 'grantorEn', V.grantorEn));
    parts.push(put(w.part('tableHead', F.attTable), '⟦ROWS⟧', V.attorneys.map((a, i) => {
      let r = put(F.attRow, '⟦no⟧', (i + 1) + '.');
      r = fill(r, 'name', need(a.name));
      if (bi) r = fill(r, 'nameEn', need(a.nameEn));
      return fill(r, 'id', need(a.id));
    }).join('')));
    both('intro', fill(fill(F.intro, 'counterparty', V.counterparty), 'cause', V.cause),
      () => fill(fill(F.introEn, 'counterpartyEn', V.counterpartyEn), 'causeEn', V.causeEn));
    both('scope', F.scope, () => F.scopeEn);
    /* a power left out takes no number */
    let n = 0, x = 0;
    const power = (key, p, q) => {
      const t = w.part(key, put(p, '⟦no⟧', (n + 1) + '.'));
      if (t) { n++; parts.push(t); }
      if (bi) add(key + 'En', q());
    };
    const extra = k => S.extraClauses.filter(c => c.after === k && norm(c.text)).forEach(c => power('added' + (++x),
      fill(F.extraClause, 'TEXT', normText(c.text)), () => fill(F.extraClauseEn, 'TEXT', need(normText(c.textEn)))));
    extra(0);
    F.clauses.forEach((p, k) => { power('clause' + (k + 1), p, () => F.clausesEn[k]); extra(k + 1); });
    both('closing', F.closing, () => F.closingEn);
    if (sigNewPage(S)) add('nextPage', F['sigLead.nextPage']); else parts.push(F['sigLead.samePage']);
    add('signatures', put(F.sigTable, '⟦ROWS⟧', sigRowsNew(F, S, V, bi)));
    parts.push(fill(F.stamp, 'stamp', V.stamp.amount));
    return finish(S, V, F.head + parts.join('') + F.tail, G, w);
  }
  function finish(S, V, xml, G, w) {
    xml = xml.replace(/⟦IND:(\w+)⟧/g, (m, k) => String(G[k] != null ? G[k] : 0));
    const done = w.done(), rep = report(S, V);
    rep.warnings = rep.warnings.concat(wordingWarnings(S, done), dutyWarnings(S, V.stamp, done));
    rep.editErrors = done.errors;
    /* a rewritten paragraph no longer prints the counterparty and the cause: they are not missing */
    ['intro', 'introEn'].forEach(k => {
      if (!S.edits.some(x => partKey(x.part) === k && x.text)) return;
      rep.blank = rep.blank.filter(b => !(/^(คู่กรณี|เหตุ|ชื่อเรียกเหตุ)/.test(b) && /\(EN\)$/.test(b) === (k === 'introEn')));
    });
    return { xml, state: S, derived: V, report: rep, parts: done.parts, leftover: xml.match(/⟦[^⟧]*⟧/g) || [] };
  }

  /* ── The document ───────────────────────────────────────────── */
  function build(D, input, opts) {
    MARK = !!(opts && opts.mark);
    try { const S = adoptState(input); return isNew(S) ? buildNew(D, S) : buildDoc(D, S); } finally { MARK = false; }
  }
  function buildDoc(D, input) {
    const S = adoptState(input);
    const F = D.frags, A = D.alt || {}, G = D.geom || {};
    const V = derive(S);
    const parts = [], w = wording(S);
    const add = (key, p) => parts.push(w.part(key, p));
    add('title', F.title);
    parts.push(fill(F.place, 'place', V.place));
    parts.push(fill(F.date, 'date', V.date));
    add('grantor', S.grantor.type === 'company' ? fill(F['grantor.company'], 'grantor', V.grantorSegs, A['grantor.company'])
      : fill(fill(F['grantor.individual'], 'tail', V.tail), 'grantor', V.grantorSegs, A['grantor.individual']));
    parts.push(put(w.part('tableHead', F.attTable), '⟦ROWS⟧', V.attorneys.map((a, i) =>
      fill(fill(put(F.attRow, '⟦no⟧', (i + 1) + '.'), 'name', a.name), 'id', a.id)).join('')));
    add('intro', fill(fill(fill(F.intro, 'counterparty', V.counterparty),
      'claim', sp(V.claim)), 'termDef', '“' + V.term + '”'));
    add('scope', F.scope);
    let x = 0;
    const extra = k => S.extraClauses.filter(c => c.after === k && norm(c.text)).forEach(c => add('added' + (++x), fill(F.extraClause, 'text', normText(c.text))));
    extra(0);
    F.clauses.forEach((p, k) => {
      if (k === 0) p = fill(fill(p, 'court', V.court ? V.court + ' ' : ''), 'term', V.term);
      else p = fill(p, 'term', V.term);
      add('clause' + (k + 1), p); extra(k + 1);
    });
    add('closing', F.closing);
    if (sigNewPage(S)) add('nextPage', F['sigLead.nextPage']); else parts.push(F['sigLead.samePage']);
    add('signatures', put(F.sigTable, '⟦ROWS⟧', sigRows(F, S, V)));
    parts.push(fill(F.stamp, 'stamp', V.stamp.amount));
    return finish(S, V, F.head + parts.join('') + F.tail, G, w);
  }

  /* ── What the lawyer should be told ─────────────────────────── */
  function report(S, V) {
    if (isNew(S)) return reportNew(S, V);
    const blank = [], warn = [];
    const g = S.grantor;
    if (!V.place) blank.push('ทำที่');
    if (!V.date) blank.push('วันที่');
    if (g.type === 'company') {
      if (!V.companyName) blank.push('ชื่อบริษัทผู้มอบอำนาจ');
      if (!norm(g.company.regNo) && g.company.detail == null) blank.push('ทะเบียนนิติบุคคลเลขที่');
      if (!norm(g.company.address) && g.company.detail == null) blank.push('สำนักงานแห่งใหญ่');
      if (!V.grantorSigners.some(Boolean)) blank.push('กรรมการผู้ลงนาม');
    } else {
      g.persons.forEach((p, i) => {
        const n = ' ' + (i + 1);
        if (!norm(p.name)) blank.push('ชื่อผู้มอบอำนาจ' + n);
        if (p.detail == null && !norm(p.idNo)) blank.push('เลขบัตร/หนังสือเดินทางผู้มอบอำนาจ' + n);
        if (p.detail == null && !norm(p.address)) blank.push('ภูมิลำเนาผู้มอบอำนาจ' + n);
      });
    }
    S.attorneys.forEach((a, i) => { if (!norm(a.name)) blank.push('ชื่อผู้รับมอบอำนาจ ' + (i + 1)); });
    if (!V.counterparty) blank.push('คู่กรณี');
    if (S.facts.claim == null && !norm(S.facts.cause)) blank.push('เหตุที่ฟ้อง (อันเนื่องมาจาก…)');
    if (!V.term) blank.push('ชื่อเรียกเหตุ (“…”)');
    if (!V.court) blank.push('ศาลในข้อ 1');
    const badIds = [];
    S.attorneys.forEach(a => { if (digits(a.idNo).length === 13 && !idValid(a.idNo)) badIds.push(norm(a.name) || a.idNo); });
    if (g.type === 'individual') g.persons.forEach(p => { if (p.idType === 'id' && digits(p.idNo).length === 13 && !idValid(p.idNo)) badIds.push(norm(p.name) || p.idNo); });
    if (g.type === 'company' && g.company.directorIds) g.company.directors.forEach(d => { if (digits(d.idNo).length === 13 && !idValid(d.idNo)) badIds.push(norm(d.name) || d.idNo); });
    S.attorneys.forEach(a => { const d = digits(a.idNo); if (d && d.length !== 13) warn.push('เลขประจำตัวของ ' + (norm(a.name) || 'ผู้รับมอบอำนาจ') + ' ไม่ครบ 13 หลัก'); });
    const empties = S.extraClauses.filter(c => !norm(c.text)).length;
    if (empties) warn.push(empties + ' added clause(s) are empty and were left out');
    return { blank, invalidIds: badIds, warnings: warn };
  }

  function reportNew(S, V) {
    const blank = [], warn = (S.inputNotes || []).slice();
    const g = S.grantor, f = S.facts, bi = S.form === 'thEn';
    const en = (v, label) => { if (bi && !norm(v)) blank.push(label + ' (EN)'); };
    if (!V.place) blank.push('ทำที่');
    if (!V.date) blank.push('วันที่');
    if (bi && V.date && !V.dateEn) blank.push('วันที่ (EN)');
    if (bi && V.place && !V.placeEn) blank.push('ทำที่ (EN)');
    if (g.type === 'company') {
      const c = g.company;
      if (!norm(c.name)) blank.push('ชื่อบริษัทผู้มอบอำนาจ');
      en(c.nameEn, 'ชื่อบริษัทผู้มอบอำนาจ');
      if (c.detail == null && !norm(c.address)) blank.push('สำนักงานใหญ่');
      if (bi && c.detailEn == null) en(c.addressEn, 'สำนักงานใหญ่');
      if (!V.grantorSigners.some(Boolean)) blank.push('กรรมการผู้ลงนาม');
      else if (bi) c.directors.forEach((d, i) => { if (norm(d.name)) en(d.nameEn, 'ชื่อกรรมการ ' + (i + 1)); });
    } else {
      g.persons.forEach((p, i) => {
        const n = ' ' + (i + 1);
        if (!norm(p.name)) blank.push('ชื่อผู้มอบอำนาจ' + n);
        en(p.nameEn, 'ชื่อผู้มอบอำนาจ' + n);
        if (p.detail == null && !norm(p.idNo)) blank.push('เลขบัตร/หนังสือเดินทางผู้มอบอำนาจ' + n);
        if (p.detail == null && !norm(p.address)) blank.push('ภูมิลำเนาผู้มอบอำนาจ' + n);
        if (bi && p.detailEn == null) en(p.addressEn, 'ภูมิลำเนาผู้มอบอำนาจ' + n);
      });
      if (norm(g.capacity)) en(g.capacityEn, 'ในฐานะ');
    }
    S.attorneys.forEach((a, i) => {
      if (!norm(a.name)) blank.push('ชื่อผู้รับมอบอำนาจ ' + (i + 1));
      en(a.nameEn, 'ชื่อผู้รับมอบอำนาจ ' + (i + 1));
      if (!norm(a.idNo)) blank.push('เลขบัตรผู้รับมอบอำนาจ ' + (i + 1));
    });
    if (!norm(f.counterparty)) blank.push('คู่กรณี');
    en(f.counterpartyEn, 'คู่กรณี');
    if (!norm(f.cause)) blank.push('เหตุ (อันเนื่องมาจาก…)');
    en(f.causeEn, 'เหตุ (อันเนื่องมาจาก…)');
    S.extraClauses.forEach((c, i) => { if (norm(c.text)) en(c.textEn, 'ข้อที่เพิ่ม ' + (i + 1)); });
    S.witnesses.forEach((w, i) => { if (norm(w)) en(S.witnessesEn[i], 'พยาน ' + (i + 1)); });
    const badIds = [];
    S.attorneys.forEach(a => { if (digits(a.idNo).length === 13 && !idValid(a.idNo)) badIds.push(norm(a.name) || a.idNo); });
    if (g.type === 'individual') g.persons.forEach(p => { if (p.idType === 'id' && digits(p.idNo).length === 13 && !idValid(p.idNo)) badIds.push(norm(p.name) || p.idNo); });
    S.attorneys.forEach(a => { const d = digits(a.idNo); if (d && d.length !== 13 && !isPlaceholder(a.idNo)) warn.push('เลขประจำตัวของ ' + (norm(a.name) || 'ผู้รับมอบอำนาจ') + ' ไม่ครบ 13 หลัก'); });
    const empties = S.extraClauses.filter(c => !norm(c.text)).length;
    if (empties) warn.push(empties + ' added clause(s) are empty and were left out');
    return { blank, invalidIds: badIds, warnings: warn };
  }

  /* ── File name: "<matter> - หนังสือมอบอำนาจฟ้องคดี <YYYYMMDD>.docx" ── */
  function fileName(S) {
    S = adoptState(S);
    const m = norm(S.matter);
    const d = /^\d{4}-\d{2}-\d{2}$/.test(S.dateIso || '') ? S.dateIso.replace(/-/g, '') : '';
    /* a document whose title was changed is named by it */
    const t = S.edits.filter(x => partKey(x.part) === 'title' && x.text).map(x => norm(x.text)).pop();
    return (m ? m + ' - ' : '') + (t || (S.form === 'thEn' ? 'POA' : 'หนังสือมอบอำนาจฟ้องคดี')) + (d ? ' ' + d : '') + '.docx';
  }
  const safeName = s => String(s).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();

  return {
    build, fill, typeRuns, scriptChunks, adjustRpr,
    blankState, adoptState, fromInput, derive, stampDuty, report,
    fileName: S => safeName(fileName(S)),
    fmtId, idValid, thaiDate, englishDate, companyDetail, personDetail, claimAuto, courtAuto,
    partKey, partLabel, DUTY_BASIS,
    companyDetailNew, companyDetailNewEn, personDetailEn, entityAuto, entityEnAuto, sigNewPage, formKey,
    CLAUSES, CLAUSES_NEW, FORMS, WORDS: W_, WORDS_NEW: W2, BLANK_NAME, PLACEHOLDER
  };
}));
