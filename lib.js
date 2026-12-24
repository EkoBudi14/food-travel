// Fungsi murni (ngga nyentuh layar/jaringan): dipakai app.js, dites di tests/lib.test.js.
// Di browser jadi window.MDLib, di Node lewat require('./lib.js').
(function (root) {
'use strict';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const normText = s => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// Catatan yang isinya cuma ngulang kategori (misal "Bakmi" di kategori Bakmi/Mie) ngga usah ditampilin
const sameAsCat = (note, cat) => {
  const n = normText(note), c = normText(cat);
  return !n || (!!c && (c.includes(n) || n.includes(c)));
};

function distKm(a, b) {
  const R = 6371, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmt = km => km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(1) + ' km';

// Jam buka: '' (ngga tahu) | '24j' | 'HH:MM-HH:MM' (boleh lewat tengah malam, misal 17:00-02:00)
const fmtT = t => t.replace(':', '.');
function openState(p, now = new Date()) {
  const h = p.hours || '';
  if (h === '24j') return { open: true, short: 'Buka 24 jam', range: 'Buka 24 jam' };
  const m = h.match(/^(\d\d):(\d\d)-(\d\d):(\d\d)$/);
  if (!m) return null;
  const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4], cur = now.getHours() * 60 + now.getMinutes();
  const range = `${fmtT(h.slice(0, 5))}–${fmtT(h.slice(6))}`;
  if (a === b) return { open: true, short: 'Buka 24 jam', range: 'Buka 24 jam' };
  const open = a < b ? cur >= a && cur < b : cur >= a || cur < b;
  return { open, range, short: open ? `Buka · tutup ${fmtT(h.slice(6))}` : `Tutup · buka ${fmtT(h.slice(0, 5))}` };
}

// Kemungkinan dobel: nama saling memuat + jarak < 300 m. Yang paling dekat menang.
function findDup(places, name, at, exceptId) {
  const n = normText(name);
  if (!at || n.length < 3) return null;
  let best = null;
  for (const p of places) {
    if (p.id === exceptId) continue;
    const pn = normText(p.name);
    if (!pn || !(pn.includes(n) || n.includes(pn))) continue;
    const d = distKm(at, p);
    if (d < .3 && (!best || d < best.d)) best = { p, d };
  }
  return best;
}

// ===== Link Google Maps =====
// Kategori app dari jenis tempat di Google ("Kedai Kopi", "Restoran Bakso", "Toko Kue") atau dari nama.
// Urutan penting: "Mie Ayam" = Bakmi/Mie, "Sate Ayam" = Sate, "Bakso Ikan" = Bakso.
const CAT_RULES = [
  ['Bakso', /\bbakso\b|meatball/],
  ['Sate', /\bsate\b|satay/],
  ['Bakmi/Mie', /\bbakmi\b|\bmie?\b|ramen|noodle|\budon\b|\bsoba\b|kwetiau|kwetiaw/],
  ['Seafood', /seafood|makanan laut|\bikan\b|\bfish\b|kepiting|\budang\b/],
  ['Ayam', /\bayam\b|chicken|\bwings?\b/],
  ['Dessert', /toko roti|toko kue|\bkue\b|dessert|es krim|ice cream|gelato|donat|donut|bakery|pastry|patiseri|martabak manis/],
  ['Kopi', /\bkopi\b|\bkafe\b|\bcafe\b|coffee|kedai teh|tea house|espresso/],
  ['Nasi', /\bnasi\b|padang|warteg|\bgudeg\b/]
];
function catFromType(...texts) {
  for (const t of texts) {
    const n = normText(t);
    if (n) for (const [cat, re] of CAT_RULES) if (re.test(n)) return cat;
  }
  return '';
}

// Alamat dari Google Maps dirapiin: buang RT/RW, "Kec.", "Kota", nama provinsi panjang.
// "Jl. A No.2, RT.3/RW.3, Pd. Labu, Kec. Cilandak, Kota Jakarta Selatan, Daerah Khusus Ibukota Jakarta 12450"
//  -> "Jl. A No.2, Pd. Labu, Cilandak, Jakarta Selatan, DKI Jakarta 12450"
const tidyAddr = a => (a || '').split(',').map(s => s.trim())
  .filter(s => s && !/^RT\.?\s*\d+\s*\/\s*RW\.?\s*\d+$/i.test(s))
  .map(s => s.replace(/^Kec(amatan|\.)\s*/i, '').replace(/^Kota\s+(?=(Jakarta|Bogor|Depok|Tangerang|Bekasi)\b)/i, '')
    .replace(/^Daerah Khusus Ibukota Jakarta\b/i, 'DKI Jakarta').replace(/^Kabupaten\s+/i, 'Kab. '))
  .join(', ');

// Hasil reverse geocode (Geoapify / Photon) -> alamat pendek gaya Google: "Jl. X No.1, Menteng, Jakarta Pusat 10310".
// Nomor rumah cuma dipakai kalau titiknya dekat (<= 40 m): lebih jauh = nomor itu punya gedung lain.
// Nama POI ngga dipakai: itu tempat terdekat, belum tentu tempat yang dipin.
function addrFromGeo(g) {
  if (!g) return '';
  const clean = s => (s || '').trim();
  let street = clean(g.street).replace(/^Jalan\s+/i, 'Jl. ');
  if (street && clean(g.housenumber) && !(g.distance > 40)) street += ` No.${clean(g.housenumber)}`;
  const city = clean(g.city) || clean(g.county);
  const area = [g.suburb, g.district].map(clean).find(s => s && !/^R[TW]\b/i.test(s) && s !== city) || '';
  const out = [];
  for (const s of [street, area, city]) if (s && !out.some(o => o.toLowerCase() === s.toLowerCase())) out.push(s);
  if (!out.length) return '';
  if (/^\d{5}$/.test(clean(g.postcode))) out[out.length - 1] += ` ${clean(g.postcode)}`;
  return tidyAddr(out.join(', '));
}

// Nama tempat sama? Satu nama awalan nama lain ("KFC" = "KFC Fatmawati"), atau merek (kata penting
// pertama) sama dan kata pentingnya mirip >= 50%. Kata umum (warung, kopi, cafe, ...) ngga dihitung.
// "Foresthree Coffee & Kitchen Cilandak" = "Foresthree Cilandak", tapi != "Foresthree Kemang Pratama"
// dan != "Kemang Pratama" (nama daerah doang bukan merek).
const GENERIC = new Set('warung rumah makan rm resto restoran restaurant cafe kafe coffee kopi kedai depot the dan and jl jalan cabang branch'.split(' '));
function sameName(a, b) {
  const x = normText(a), y = normText(b);
  if (x.length < 3 || y.length < 3) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (` ${long} `.startsWith(` ${short} `)) return true;
  const words = t => t.split(' ').filter(w => !GENERIC.has(w));
  const wa = words(x), wb = words(y);
  if (!wa.length || !wb.length || wa[0] !== wb[0]) return false;
  const ta = new Set(wa), tb = new Set(wb);
  let both = 0;
  for (const w of ta) if (tb.has(w)) both++;
  return both / (ta.size + tb.size - both) >= .5;
}

const GMAPS_RE = /https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs|(?:www\.|maps\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)\S*/i;

function parseGmaps(u) {
  let url;
  try { url = new URL(u); } catch { return {}; }
  const out = {};
  // Nama dari /maps/place/Nama+Tempat/ atau /maps/search/Nama/
  const pm = url.pathname.match(/\/maps\/(?:place|search)\/([^/]+)/);
  if (pm) {
    let raw = pm[1].replace(/\+/g, ' ');
    try { raw = decodeURIComponent(raw); } catch {}
    const [name, ...addr] = raw.split(',').map(s => s.trim());
    if (!/^-?\d+\.\d+$/.test(name)) {
      out.name = name;
      if (addr.length) out.addr = addr.join(', ');
    }
  }
  // Titik: !3d..!4d.. = titik tempatnya persis; @lat,lng = tengah peta (cadangan)
  const exact = [...u.matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)].pop();
  let ll = exact ? exact.slice(1) : null;
  if (!ll) for (const k of ['q', 'query', 'll', 'destination', 'center']) {
    const m = (url.searchParams.get(k) || '').match(/^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/);
    if (m) { ll = m.slice(1); break; }
  }
  if (!ll) { const at = u.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/); if (at) ll = at.slice(1); }
  if (ll && Math.abs(+ll[0]) <= 90 && Math.abs(+ll[1]) <= 180) { out.lat = +ll[0]; out.lng = +ll[1]; }
  if (!out.name) {
    const q = url.searchParams.get('q') || url.searchParams.get('query') || '';
    if (q && !/^\s*-?\d+\.\d+\s*,/.test(q)) out.name = q.split(',')[0].trim();
  }
  return out;
}

// Teks bagikan dari app Google Maps biasanya: "Nama tempat\nhttps://maps.app.goo.gl/…"
function shareName(text, link) {
  return text.replace(link, '').split('\n').map(s => s.trim().replace(/[\s:,–-]+$/, '')).find(Boolean) || '';
}

// Edit tempat: kirim cuma kolom yang beneran berubah, biar ngga nimpa isian orang lain
function changedKeys(before, after, keys) {
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return keys.filter(k => !same(before[k], after[k]));
}

// ===== Tag & tanggal kunjungan =====
const TAGS = [['halal', 'Halal'], ['nongkrong', 'Enak nongkrong'], ['parkir', 'Parkir gampang'], ['delivery', 'Bisa delivery'], ['keluarga', 'Ramah keluarga'], ['wifi', 'Ada WiFi']];
const tagLabel = k => (TAGS.find(t => t[0] === k) || [k, k])[1];

const pad = n => String(n).padStart(2, '0');
// Tanggal lokal HP (bukan UTC), format YYYY-MM-DD
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const fmtDate = s => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return `${d} ${BULAN[m - 1]} ${y}`; };
function daysAgo(s, now = new Date()) {
  const t = s.length > 10 ? new Date(s) : null;
  const [y, m, d] = t ? [t.getFullYear(), t.getMonth() + 1, t.getDate()] : s.split('-').map(Number);
  return Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(y, m - 1, d)) / 864e5);
}
function agoText(days) {
  if (days <= 0) return 'hari ini';
  if (days === 1) return 'kemarin';
  if (days < 7) return `${days} hari lalu`;
  if (days < 30) return `${Math.floor(days / 7)} minggu lalu`;
  if (days < 365) return `${Math.floor(days / 30)} bulan lalu`;
  return `${Math.floor(days / 365)} tahun lalu`;
}
// Catat / batal kunjungan di satu tanggal. Hasil urut lama -> baru, tanpa dobel, maks 400.
function toggleVisit(visits, day) {
  const set = new Set(visits || []);
  if (set.has(day)) set.delete(day); else set.add(day);
  return [...set].sort().slice(-400);
}

const lib = { esc, normText, sameAsCat, distKm, fmt, fmtT, openState, findDup, GMAPS_RE, parseGmaps, shareName, tidyAddr, addrFromGeo, sameName, catFromType, changedKeys,
  TAGS, tagLabel, localDate, fmtDate, daysAgo, agoText, toggleVisit };
if (typeof module === 'object' && module.exports) module.exports = lib;
else root.MDLib = lib;
})(this);
