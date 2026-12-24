{
const { esc, normText, sameAsCat, distKm, fmt, fmtT, openState, GMAPS_RE, parseGmaps, shareName, tidyAddr, addrFromGeo, sameName, catFromType, changedKeys,
  TAGS, tagLabel, localDate, fmtDate, daysAgo, agoText, toggleVisit } = MDLib;
const KEY = 'makan-dekat-v1';
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const JKT = [-6.2, 106.83];
const RADII = [[1, '1 km'], [3, '3 km'], [5, '5 km'], [10, '10 km'], [0, 'Semua']];
const CATS = ['Bakmi/Mie', 'Nasi', 'Sate', 'Bakso', 'Ayam', 'Seafood', 'Kopi', 'Dessert', 'Lainnya'];
const $ = id => document.getElementById(id);
const initial = s => esc((s || '?').trim().charAt(0).toUpperCase());
// Ikon kategori di avatar & pin. Kategori buatan sendiri = huruf depan nama.
const CAT_ICON = { 'Bakmi/Mie': '🍜', 'Nasi': '🍚', 'Sate': '🍢', 'Bakso': '🥣', 'Ayam': '🍗', 'Seafood': '🦐', 'Kopi': '☕', 'Dessert': '🍰', 'Lainnya': '🍽️' };
const mark = p => CAT_ICON[p.cat] || initial(p.name);
const avHtml = p => CAT_ICON[p.cat] ? `<div class="av e" aria-hidden="true">${CAT_ICON[p.cat]}</div>` : `<div class="av" aria-hidden="true">${initial(p.name)}</div>`;
const PRICES = ['', 'Murah', 'Sedang', 'Mahal'];


let places = [];
try { places = JSON.parse(localStorage.getItem(KEY)) || []; } catch { places = []; }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(places)); } catch {} };

let radius = 5, catFilter = '', statFilter = '', sortBy = 'dist', openOnly = false, tagFilter = '', query = '';
try {
  radius = +(localStorage.getItem(KEY + ':r') ?? 5);
  catFilter = localStorage.getItem(KEY + ':c') || '';
  statFilter = localStorage.getItem(KEY + ':s') || '';
  sortBy = localStorage.getItem(KEY + ':o') || 'dist';
  openOnly = localStorage.getItem(KEY + ':b') === '1';
  tagFilter = localStorage.getItem(KEY + ':t') || '';
} catch {}
let follow = true;

let me = null, acc = 0, manualLoc = false;
// GPS kirim posisi tiap detik: daftar cuma digambar ulang kalau geser > 15 m atau tiap 15 detik
let lastRenderPos = null, lastRenderT = 0;
// Peta OpenStreetMap: datanya paling baru (perubahan di OSM muncul dalam hitungan menit).
// Aturan pakai OSM buat app kecil: wajib atribusi + tile di-cache (sw.js nyimpen 800 tile terakhir).
// Kalau penggunanya sudah ribuan, pindah ke penyedia tile berbayar/akun (Stadia, MapTiler).
// Mode gelap: tile yang sama dibalik warnanya pakai CSS.
// Tile yang gagal (sinyal putus, server sibuk) dicoba lagi sekali, biar ngga ada kotak abu-abu yang nyangkut.
const tiles = () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, keepBuffer: 4, updateWhenZooming: false,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
}).on('tileerror', e => {
  const img = e.tile;
  if (img.dataset.retry) return;
  img.dataset.retry = '1';
  setTimeout(() => { img.src = img.src.split('#')[0] + '#r'; }, 1500);
});
const tileLayers = [];
// m = isi pin (ikon kategori atau huruf, sudah aman dari HTML)
const pinIcon = (m, hot, want, sel) => L.divIcon({ className: '', html: `<div class="pin${hot ? ' hot' : want ? ' want' : ''}${sel ? ' sel' : ''}"><b>${m}</b></div>`, iconSize: [34, 34], iconAnchor: [17, 41], popupAnchor: [0, -38] });

// zoomSnap 0 = pinch zoom halus tanpa loncat ke level bulat
const map = L.map('map', { zoomControl: false, zoomSnap: 0, zoomDelta: .5, wheelPxPerZoomLevel: 90, inertiaDeceleration: 2200, easeLinearity: .15 }).setView(JKT, 12);
tileLayers.push(tiles().addTo(map));
const placeLayer = L.layerGroup().addTo(map);
const markers = new Map();
let meMarker = null, meCircle = null, centered = false;


// Kategori = bawaan + buatan sendiri. Yang buatan diambil dari data tempat,
// jadi ikut sinkron ke semua HP lewat kolom `cat`, tanpa ubah database.
const sameCat = (a, b) => a.toLowerCase() === b.toLowerCase();
function allCats(extra = []) {
  const custom = [];
  [...places.map(p => p.cat), ...extra].forEach(c => {
    c = (c || '').trim();
    if (c && !CATS.some(x => sameCat(x, c)) && !custom.some(x => sameCat(x, c))) custom.push(c);
  });
  custom.sort((a, b) => a.localeCompare(b, 'id'));
  // "Lainnya" tetap paling belakang
  return [...CATS.slice(0, -1), ...custom, CATS[CATS.length - 1]];
}

// ===== Filter: satu baris di sheet + panel Filter =====
const STATS = [['', 'Semua'], ['want', 'Mau coba'], ['been', 'Udah pernah'], ['top', '★ 4+']];
const SORTS = [['dist', 'Terdekat'], ['rating', 'Rating tertinggi'], ['price', 'Termurah']];
const statOk = p => !statFilter
  || (statFilter === 'top' ? (p.rating || 0) >= 4 : p.status === statFilter);
const usedCats = () => allCats().filter(c => places.some(p => p.cat === c));
const radiusTxt = r => r ? `≤ ${r} km` : 'Semua jarak';

function saveFilters() {
  try {
    localStorage.setItem(KEY + ':r', radius);
    localStorage.setItem(KEY + ':c', catFilter);
    localStorage.setItem(KEY + ':s', statFilter);
    localStorage.setItem(KEY + ':o', sortBy);
    localStorage.setItem(KEY + ':b', openOnly ? '1' : '');
    localStorage.setItem(KEY + ':t', tagFilter);
  } catch {}
}

// Tempat yang lolos filter, sudah diurutkan
function filteredRows() {
  if (catFilter && !usedCats().includes(catFilter)) catFilter = '';
  const qq = normText(query);
  let rows = places
    .filter(statOk)
    .filter(p => !catFilter || p.cat === catFilter)
    .filter(p => !openOnly || openState(p)?.open)
    .filter(p => !tagFilter || (p.tags || []).includes(tagFilter))
    .filter(p => !qq || normText([p.name, p.note, p.addr, p.cat, p.added_by, ...(p.tags || []).map(tagLabel)].join(' ')).includes(qq))
    .map(p => ({ ...p, d: me ? distKm(me, p) : null }));
  if (me && radius) rows = rows.filter(p => p.d <= radius);
  const byDist = (a, b) => (a.d ?? 0) - (b.d ?? 0);
  if (sortBy === 'rating') rows.sort((a, b) => (b.rating || 0) - (a.rating || 0) || byDist(a, b));
  else if (sortBy === 'price') rows.sort((a, b) => (a.price || 9) - (b.price || 9) || byDist(a, b));
  else if (me) rows.sort(byDist);
  return rows;
}

// Baris filter: [Filter n] [≤ 5 km] lalu filter aktif yang bisa dihapus (×)
function drawFbar() {
  const active = [];
  if (statFilter) active.push(['s', STATS.find(x => x[0] === statFilter)[1]]);
  if (openOnly) active.push(['b', 'Lagi buka']);
  if (tagFilter) active.push(['t', tagLabel(tagFilter)]);
  if (catFilter) active.push(['c', catFilter]);
  if (sortBy !== 'dist') active.push(['o', SORTS.find(x => x[0] === sortBy)[1]]);
  $('fbar').innerHTML =
    `<button class="chip fbtn${active.length ? ' on' : ''}" data-open aria-label="Buka filter">${ICON_FILTER}Filter${active.length ? `<i>${active.length}</i>` : ''}</button>`
    + `<button class="chip" data-open>${radiusTxt(radius)} <span aria-hidden="true">▾</span></button>`
    + active.map(([k, t]) => `<button class="chip on" data-clear="${k}" aria-label="Hapus filter ${esc(t)}">${esc(t)}<span class="x" aria-hidden="true">×</span></button>`).join('');
}
$('fbar').addEventListener('click', e => {
  if (e.target.closest('[data-open]')) { openFilters(); return; }
  const b = e.target.closest('[data-clear]');
  if (!b) return;
  if (b.dataset.clear === 's') statFilter = '';
  if (b.dataset.clear === 'b') openOnly = false;
  if (b.dataset.clear === 't') tagFilter = '';
  if (b.dataset.clear === 'c') catFilter = '';
  if (b.dataset.clear === 'o') sortBy = 'dist';
  saveFilters(); render();
});

// Panel Filter: pilihan langsung berlaku, tombol bawah kasih tahu jumlah hasil
const fdlg = $('fdlg');
function drawFilterPanel() {
  const sec = (title, k, opts, cur) => `<div class="f">${title}<div class="opts">${
    opts.map(([v, t]) => `<button type="button" class="opt" data-k="${k}" data-v="${esc(v)}" aria-pressed="${String(v) === String(cur)}">${esc(t)}</button>`).join('')
  }</div></div>`;
  const cats = usedCats();
  $('fBody').innerHTML =
    sec('Urutkan', 'o', SORTS, sortBy)
    + sec('Status', 's', STATS, statFilter)
    + sec('Jam buka', 'b', [['', 'Semua'], ['1', 'Lagi buka']], openOnly ? '1' : '')
    + sec('Cocok buat', 't', [['', 'Semua'], ...TAGS], tagFilter)
    + sec('Jarak', 'r', RADII.map(([v, t]) => [v, v ? '≤ ' + t : 'Semua jarak']), radius)
    + (cats.length ? sec('Kategori', 'c', [['', 'Semua'], ...cats.map(c => [c, c])], catFilter) : '')
    + (!me ? '<p class="fnote">Nyalakan lokasi biar bisa urut & saring berdasarkan jarak.</p>' : '');
  const n = filteredRows().length;
  $('fDone').textContent = n ? `Lihat ${n} tempat` : 'Ngga ada yang cocok';
}
function openFilters() { drawFilterPanel(); fdlg.showModal(); }
$('fBody').addEventListener('click', e => {
  const b = e.target.closest('[data-k]');
  if (!b) return;
  const v = b.dataset.v;
  if (b.dataset.k === 'o') sortBy = v;
  if (b.dataset.k === 's') statFilter = v;
  if (b.dataset.k === 'b') openOnly = v === '1';
  if (b.dataset.k === 't') tagFilter = v;
  if (b.dataset.k === 'r') radius = +v;
  if (b.dataset.k === 'c') catFilter = v;
  saveFilters(); drawFilterPanel(); render();
});
$('fReset').addEventListener('click', () => {
  statFilter = ''; catFilter = ''; radius = 5; sortBy = 'dist'; openOnly = false; tagFilter = '';
  saveFilters(); drawFilterPanel(); render();
});
$('fDone').addEventListener('click', () => fdlg.close());
$('fX').addEventListener('click', () => fdlg.close());
fdlg.addEventListener('click', e => { if (e.target === fdlg) fdlg.close(); }); // ketuk di luar panel

// Baris kecil di bawah nama: Mau coba / ★4 · Buka · Murah · Kategori
const metaHtml = p => {
  const bits = [], o = openState(p);
  if (p.status === 'want') bits.push('<span class="badge">Mau coba</span>');
  else if (p.rating) bits.push(`<span class="rate">★ ${p.rating}</span>`);
  else if (p.status === 'been') bits.push('<span>Udah pernah</span>');
  if (o) bits.push(o.open ? '<span class="open">Buka</span>' : '<span class="shut">Tutup</span>');
  if (p.price) bits.push(`<span>${PRICES[p.price]}</span>`);
  if (p.cat) bits.push(`<span class="cat">${esc(p.cat)}</span>`);
  return bits.length ? `<div class="meta">${bits.join('')}</div>` : '';
};

$('q').addEventListener('input', e => { query = e.target.value.trim(); render(); });
$('q').addEventListener('focus', () => setSnap(FULL));

const ICON_FILTER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 6h16M7 12h10M10 18h4"/></svg>';
const ICON_ROUTE ='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M3 11l18-8-8 18-2-8z"/></svg>';
const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
const ICON_SHARE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 3v12M7 8l5-5 5 5M5 14v6h14v-6"/></svg>';
const ICON_DEL ='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>';

function render() {
  lastRenderPos = me; lastRenderT = Date.now();
  const rows = filteredRows();
  drawFbar();

  placeLayer.clearLayers(); markers.clear();
  // Tempat yang lagi dibuka detailnya tetap tampil di peta walau kena filter
  const pins = detailId && !rows.some(p => p.id === detailId)
    ? [...rows, ...places.filter(p => p.id === detailId).map(p => ({ ...p, d: me ? distKm(me, p) : null }))]
    : rows;
  pins.forEach((p, i) => {
    const sel = p.id === detailId;
    const m = L.marker([p.lat, p.lng], { icon: pinIcon(mark(p), me && i === 0, p.status === 'want', sel), zIndexOffset: sel ? 900 : 0, title: p.name })
      .on('click', () => openDetail(p.id))
      .addTo(placeLayer);
    markers.set(p.id, m);
  });

  $('count').textContent = me
    ? `${rows.length} tempat${radius ? ' dalam ' + radius + ' km' : ''}`
    : `${places.length} tempat tersimpan`;

  // 3 baris: nama, info singkat, lalu catatan (atau alamat kalau catatannya cuma ngulang kategori)
  $('list').innerHTML = (rows.length ? rows.map(p => {
    const sub = sameAsCat(p.note, p.cat) ? p.addr : p.note;
    return `
    <li class="item" role="button" tabindex="0" data-id="${esc(p.id)}">
      ${avHtml(p)}
      <div class="txt">
        <b>${esc(p.name)}</b>
        ${metaHtml(p)}
        ${sub ? `<small>${esc(sub)}</small>` : ''}
      </div>
      ${p.d != null ? `<span class="dist">${fmt(p.d)}</span>` : ''}
    </li>`;
  }).join('')
    : `<li class="empty">${places.length
        ? `<b>Ngga ada yang cocok</b>${query ? 'Coba kata lain, atau ubah filter.' : 'Coba perbesar jarak atau ubah filter.'}`
        : `<b>Belum ada tempat</b>Tekan Tambah, atau simpan dari tempat di sekitarmu.`}</li>`)
    + nearHtml(rows);
  if (detailId) drawDetail();
  if (focusId) tryFocus();
}

$('list').addEventListener('click', e => {
  const li = e.target.closest('[data-id]');
  if (li) { openDetail(li.dataset.id); return; }
  const n = e.target.closest('[data-near]');
  if (n && nearList[+n.dataset.near]) openForm(null, nearList[+n.dataset.near]);
});

// ===== Sekitar kamu =====
// Daftar masih sepi? Tampilkan tempat makan terdekat dari data Overture yang belum disimpan.
const SEPI = 5, NEAR_MAX = 6;
let nearList = [];
function nearHtml(rows) {
  nearList = [];
  if (!me || query || rows.length >= SEPI) return '';
  const km = radius || 3;
  loadNear(me, km).then(n => { if (n) render(); }); // n = ada wilayah baru diunduh
  const dLat = km / 111, cand = [];
  for (const o of ovt) {
    if (Math.abs(o.lat - me.lat) > dLat || Math.abs(o.lng - me.lng) > dLat) continue;
    if (catFilter && o.cat !== catFilter) continue;
    const d = distKm(me, o);
    if (d <= km) cand.push([d, o]);
  }
  cand.sort((a, b) => a[0] - b[0]);
  // Lewati yang sudah ada di daftar (nama mirip, jarak < 150 m)
  const saved = places.map(p => [normText(p.name), p]);
  for (const [d, o] of cand) {
    const n = o.n.trim();
    if (saved.some(([sn, p]) => (sn.includes(n) || n.includes(sn)) && distKm(p, o) < .15)) continue;
    nearList.push({ ...o, d });
    if (nearList.length >= NEAR_MAX) break;
  }
  if (!nearList.length) return '';
  return `<li class="nhead"><b>Sekitar kamu</b><small>Belum kamu simpan · ketuk buat simpan</small></li>`
    + nearList.map((o, i) => `
    <li class="item nitem" role="button" tabindex="0" data-near="${i}" aria-label="Simpan ${esc(o.name)}, ${fmt(o.d)}">
      ${avHtml(o)}
      <div class="txt">
        <b>${esc(o.name)}</b>
        ${o.addr ? `<small>${esc(o.addr)}</small>` : ''}
      </div>
      <span class="dist">${fmt(o.d)}</span>
      <span class="nadd" aria-hidden="true">+</span>
    </li>`).join('')
    + '<li class="by">Data © Overture Maps, Foursquare</li>';
}

// ===== Halaman detail tempat (di dalam sheet) =====
let detailId = null, detailKey = '', randomPick = false;
const ICON_DICE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="4" y="4" width="16" height="16" rx="4"/><circle cx="9" cy="9" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="15" cy="15" r="1.4" fill="currentColor" stroke="none"/></svg>';
// Rute pakai titik koordinat, bukan nama: tujuannya pasti tempat yang sama persis
const routeUrl = p => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`;
const wazeUrl = p => `https://waze.com/ul?ll=${p.lat},${p.lng}&navigate=yes`;
const appleUrl = p => `https://maps.apple.com/?daddr=${p.lat},${p.lng}&q=${encodeURIComponent(p.name)}`;
const ICON_BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M15 5l-7 7 7 7"/></svg>';

function openDetail(id, random = false) {
  const p = places.find(x => x.id === id);
  if (!p) return;
  const wasOpen = !!detailId;
  detailId = id; detailKey = ''; randomPick = random;
  sheet.classList.add('det');
  $('detail').hidden = false;
  render();
  $('detail').scrollTop = 0;
  if (!wasOpen || snap === PEEK) setSnap(MID);
  // Geser peta biar pin ada di tengah area peta yang kelihatan (di atas sheet)
  setFollow(false);
  const z = Math.max(map.getZoom(), 16);
  const vis = mobile.matches ? sheet.offsetHeight - yFor(MID) : 0;
  const pt = map.project([p.lat, p.lng], z).add([0, vis / 2]);
  map.flyTo(map.unproject(pt, z), z, { duration: .6 });
}

function closeDetail() {
  detailId = null; detailKey = ''; randomPick = false;
  sheet.classList.remove('det');
  $('detail').hidden = true;
  render();
  setSnap(snap === PEEK ? MID : snap);
}

function drawDetail() {
  const p = places.find(x => x.id === detailId);
  if (!p) { closeDetail(); return; }
  const d = me ? distKm(me, p) : null, o = openState(p);
  // GPS update tiap detik: gambar ulang cuma kalau ada yang berubah
  const key = JSON.stringify([p, d != null ? fmt(d) : '', randomPick, o, localDate()]);
  if (key === detailKey) return;
  detailKey = key;
  const stars = [1, 2, 3, 4, 5].map(v =>
    `<button type="button" class="star${v <= (p.rating || 0) ? ' on' : ''}" data-star="${v}" aria-label="${v} bintang">★</button>`).join('');
  $('detail').innerHTML = `
    <div class="dhd" id="dHead">
      <button type="button" class="ib back" data-act="back" aria-label="Kembali ke daftar">${ICON_BACK}</button>
      ${avHtml(p)}
      <div class="dtt">
        <h2>${esc(p.name)}</h2>
        ${metaHtml(p)}
      </div>
    </div>
    <div class="dbody">
      ${randomPick ? `<div class="dpick"><span>Pilihan acak buat kamu</span><button type="button" class="btn" data-act="reroll">${ICON_DICE}Acak lagi</button></div>` : ''}
      ${d != null || o ? `<p class="ddist">${d != null ? `<b>${fmt(d)}</b> dari posisimu` : ''}${d != null && o ? ' · ' : ''}${o ? `<span class="${o.open ? 'open' : 'shut'}">${o.short}</span>` : ''}</p>` : ''}
      <a class="btn pri big" href="${routeUrl(p)}" target="_blank" rel="noopener">${ICON_ROUTE}Rute ke sini</a>
      <div class="routes" aria-label="Buka di app lain">
        <a href="${wazeUrl(p)}" target="_blank" rel="noopener">Waze</a>
        ${isIOS ? `<a href="${appleUrl(p)}" target="_blank" rel="noopener">Apple Maps</a>` : ''}
        <button type="button" data-act="copy">Salin alamat buat Gojek/Grab</button>
      </div>
      <div class="dacts">
        <button type="button" class="btn" data-act="share">${ICON_SHARE}Bagikan</button>
        <button type="button" class="btn" data-act="edit">${ICON_EDIT}Edit</button>
      </div>
      <section>
        <h4>Status</h4>
        <div class="opts">
          <button type="button" class="opt" data-st="want" aria-pressed="${p.status === 'want'}">Mau coba</button>
          <button type="button" class="opt" data-st="been" aria-pressed="${p.status === 'been'}">Udah pernah</button>
        </div>
        <div class="drate">
          <div class="stars" role="group" aria-label="Kasih rating">${stars}</div>
          <small>${p.rating ? 'Ketuk bintang yang sama buat hapus' : 'Ketuk bintang buat kasih rating'}</small>
        </div>
      </section>
      ${visitHtml(p)}
      ${p.tags?.length ? `<section><h4>Cocok buat</h4><div class="tags">${p.tags.map(t => `<span>${esc(tagLabel(t))}</span>`).join('')}</div></section>` : ''}
      ${p.note ? `<section><h4>Catatan</h4><p>${esc(p.note)}</p></section>` : ''}
      ${o ? `<section><h4>Jam buka</h4><p>${o.range}</p></section>` : ''}
      ${p.addr ? `<section><h4>Alamat</h4><p>${esc(p.addr)}</p></section>` : ''}
      ${p.added_by ? `<section><h4>Direkomen oleh</h4><p>${esc(p.added_by)}</p></section>` : ''}
      ${freshHtml(p)}
    </div>`;
}

// Riwayat ke sini: berapa kali + kapan terakhir. Satu ketukan = catat hari ini.
function visitHtml(p) {
  const v = p.visits || [], today = localDate(), done = v.includes(today);
  const last = v.length ? v[v.length - 1] : '';
  const info = v.length
    ? `${v.length}x ke sini · terakhir ${agoText(daysAgo(last))}`
    : 'Belum ada catatan kunjungan.';
  const dates = v.slice(-6).reverse().map(fmtDate).join(' · ');
  return `<section class="visits"><h4>Riwayat ke sini</h4>
    <p>${info}</p>
    ${dates ? `<small>${dates}${v.length > 6 ? ' · …' : ''}</small>` : ''}
    <button type="button" class="btn${done ? ' done' : ''}" data-act="visit" aria-pressed="${done}">${done ? '✓ Hari ini udah dicatat · batal' : 'Gua ke sini hari ini'}</button>
  </section>`;
}

// Info udah lama ngga diperbarui: minta konfirmasi biar data tetap terbaru
const STALE_DAYS = 90;
function freshHtml(p) {
  if (!p.updated_at) return '';
  const days = daysAgo(p.updated_at);
  const txt = `Info diperbarui ${agoText(days)}`;
  if (days < STALE_DAYS) return `<p class="fresh">${txt}</p>`;
  return `<div class="stale"><p><b>${txt}.</b> Masih buka & infonya masih bener?</p>
    <div class="dacts"><button type="button" class="btn" data-act="fresh">Masih bener</button><button type="button" class="btn" data-act="edit">${ICON_EDIT}Ada yang berubah</button></div></div>`;
}

// ===== Bingung makan apa? =====
// Ambil dari tempat yang lolos filter. "Mau coba" 3x lebih mungkin, rating 4+ 2x.
// Yang lagi tutup dilewati (kalau masih ada pilihan lain). Yang barusan keluar ngga langsung keluar lagi.
let lastPick = null, rolling = false;
function pickRandom() {
  const all = filteredRows();
  const notShut = all.filter(p => openState(p)?.open !== false);
  const rows = notShut.length ? notShut : all;
  if (!rows.length) return null;
  const pool = rows.length > 1 ? rows.filter(p => p.id !== lastPick) : rows;
  const w = p => p.status === 'want' ? 3 : (p.rating || 0) >= 4 ? 2 : 1;
  let r = Math.random() * pool.reduce((sum, p) => sum + w(p), 0);
  return pool.find(p => (r -= w(p)) < 0) || pool[pool.length - 1];
}
async function roll() {
  if (rolling) return;
  const pick = pickRandom();
  if (!pick) {
    toast(places.length ? 'Ngga ada tempat yang cocok sama filter. Ubah filter dulu.' : 'Belum ada tempat. Tambah dulu ya.');
    return;
  }
  lastPick = pick.id;
  const rows = filteredRows(), box = $('roll'), btn = $('btnRoll');
  // Animasi: nama-nama diacak makin lama makin pelan, berhenti di pilihan
  if (rows.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    rolling = true; btn.classList.add('spin');
    box.classList.add('show');
    const delays = [45, 50, 55, 65, 75, 90, 110, 135, 165, 200];
    let i = Math.floor(Math.random() * rows.length);
    for (const ms of delays) {
      i = (i + 1 + Math.floor(Math.random() * (rows.length - 1))) % rows.length;
      box.innerHTML = `<small>Bingung makan apa?</small><b>${esc(rows[i].name)}</b>`;
      await new Promise(r => setTimeout(r, ms));
    }
    box.innerHTML = `<small>Makan di sini aja!</small><b>${esc(pick.name)}</b>`;
    await new Promise(r => setTimeout(r, 650));
    box.classList.remove('show');
    btn.classList.remove('spin'); rolling = false;
  }
  openDetail(pick.id, true);
}
$('btnRoll').addEventListener('click', roll);

// Ubah satu tempat langsung dari detail (status/rating), simpan + sinkron
function patchPlace(id, patch) {
  let found = false;
  places = places.map(x => x.id === id ? (found = true, { ...x, ...patch, updated_at: new Date().toISOString() }) : x);
  if (!found) return;
  save(); render();
  queue(id, { keys: Object.keys(patch) });
}

$('detail').addEventListener('click', e => {
  const p = places.find(x => x.id === detailId);
  if (!p) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'back') { closeDetail(); return; }
  if (act === 'reroll') { roll(); return; }
  if (act === 'share') { sharePlace(p); return; }
  if (act === 'edit') { openForm(p); return; }
  if (act === 'visit') {
    const visits = toggleVisit(p.visits, localDate());
    const added = visits.length > (p.visits || []).length;
    // Ke sini = pasti udah pernah
    patchPlace(p.id, added && p.status !== 'been' ? { visits, status: 'been' } : { visits });
    if (added) toast(`Dicatat: ke ${p.name} hari ini.`);
    return;
  }
  if (act === 'fresh') { patchPlace(p.id, { updated_at: new Date().toISOString() }); toast('Makasih! Info ditandai masih bener.'); return; }
  if (act === 'copy') { copyAddr(p); return; }
  const st = e.target.closest('[data-st]')?.dataset.st;
  if (st) {
    const status = p.status === st ? '' : st;
    patchPlace(p.id, { status, rating: status === 'want' ? 0 : p.rating || 0 });
    return;
  }
  const star = +(e.target.closest('[data-star]')?.dataset.star || 0);
  if (star) {
    const rating = p.rating === star ? 0 : star;
    // Kasih bintang = pasti udah pernah
    patchPlace(p.id, { rating, status: rating ? 'been' : p.status });
    if (rating) toast(`★ ${rating} buat ${p.name}`);
  }
});

addEventListener('keydown', e => {
  if (e.key === 'Escape' && detailId && !document.querySelector('dialog[open]')) closeDetail();
});
// Gojek/Grab ngga punya link rute resmi: salin nama + alamat, tinggal tempel di sana
async function copyAddr(p) {
  const text = p.addr && normText(p.addr).startsWith(normText(p.name)) ? p.addr
    : [p.name, p.addr].filter(Boolean).join(', ');
  try { await navigator.clipboard.writeText(text); toast('Alamat disalin. Tempel di Gojek / Grab.'); }
  catch { prompt('Salin alamat ini:', text); }
}

// Share: link ke app (?p=id) yang langsung buka tempatnya
async function sharePlace(p) {
  if (!p) return;
  const url = `${location.origin}${location.pathname}?p=${encodeURIComponent(p.id)}`;
  const text = p.note ? `${p.name} · ${p.note}` : p.name;
  if (navigator.share) {
    try { await navigator.share({ title: p.name, text, url }); } catch {}
    return;
  }
  try { await navigator.clipboard.writeText(`${text}\n${url}`); toast('Link disalin.'); }
  catch { prompt('Salin link ini:', url); }
}

let focusId = new URLSearchParams(location.search).get('p');

function tryFocus() {
  const p = places.find(x => x.id === focusId);
  if (!p) return;
  focusId = null;
  history.replaceState(null, '', location.pathname);
  // Buka semua filter biar tempatnya kelihatan
  query = ''; $('q').value = ''; catFilter = ''; statFilter = ''; tagFilter = ''; openOnly = false;
  if (me && radius && distKm(me, p) > radius) radius = 0;
  saveFilters(); // biar filter yang dibuka ngga balik lagi pas app dibuka ulang
  centered = true;
  openDetail(p.id);
}

function focusMissing() {
  if (!focusId) return;
  focusId = null;
  history.replaceState(null, '', location.pathname);
  toast('Tempat dari link ngga ketemu. Mungkin sudah dihapus.');
}

$('list').addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"]')) { e.preventDefault(); e.target.click(); }
});

// Bottom sheet ala Google Maps: tarik naik-turun, lepas -> meluncur ke titik terdekat
const sheet = $('sheet'), list = $('list'), btnLoc = $('btnLocate'), fabs = [btnLoc, $('btnRoll')];
const mobile = matchMedia('(max-width:899px)');
const PEEK = 0, MID = 1, FULL = 2;
let snap = MID, sheetY = 0, drag = null, dragged = false;

// Tinggi bagian sheet yang kelihatan di tiap titik
function snapVis() {
  const H = sheet.offsetHeight;
  // Posisi terkecil: sampai kotak cari (daftar) atau sampai judul tempat (detail)
  const head = detailId ? $('dHead') : $('q').parentElement;
  const peek = head ? head.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top + 6 : 120;
  return [Math.min(peek, H), Math.min(Math.max(innerHeight * .46, peek + 80), H), H];
}
const yFor = i => sheet.offsetHeight - snapVis()[i];

function placeSheet(y) {
  sheetY = y;
  const H = sheet.offsetHeight, vis = H - y, mid = snapVis()[MID];
  sheet.style.transform = `translateY(${y}px)`;
  // Tombol di atas peta ikut naik, hilang kalau sheet ditarik penuh
  fabs.forEach(b => {
    b.style.transform = `translateY(${-Math.min(vis, mid)}px)`;
    b.style.opacity = vis > mid + 40 ? 0 : 1;
    b.style.pointerEvents = vis > mid + 40 ? 'none' : '';
  });
}

function setSnap(i) {
  snap = i;
  if (!mobile.matches) return;
  placeSheet(yFor(i));
  // Daftar selalu bisa di-scroll (wheel/trackpad); balik ke atas kalau sheet dikecilkan
  if (i === PEEK) list.scrollTop = $('detail').scrollTop = 0;
}

function dragStart(x, y, target) {
  if (!mobile.matches) return;
  // sc = bagian yang bisa di-scroll (daftar, atau isi detail)
  const sc = detailId ? $('detail') : list;
  const fromList = !!target.closest('#list') || (!!target.closest('#detail') && !target.closest('.dhd'));
  drag = { x, y, y0: sheetY, sc, st0: sc.scrollTop, mode: null, fromList, noDrag: !!target.closest('.chips, .opts, input'), hist: [[performance.now(), y]] };
}

function dragMove(x, y, e) {
  if (!drag) return;
  const dx = x - drag.x, dy = y - drag.y;
  if (!drag.mode) {
    if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
    // Geser horizontal (chips): biarkan browser
    if (drag.noDrag && Math.abs(dx) > Math.abs(dy)) { drag = null; return; }
    // Dari daftar: tarik turun saat daftar belum di atas, atau tarik naik saat sheet sudah penuh = scroll biasa
    if (drag.fromList && (dy > 0 ? drag.sc.scrollTop > 0 : snap === FULL)) { drag = null; return; }
    drag.mode = 'sheet';
    document.body.classList.add('dragging');
  }
  if (e.cancelable) e.preventDefault();
  const top = yFor(FULL), bot = yFor(PEEK);
  let ny = drag.y0 + dy;
  if (ny < top && drag.fromList) {
    // Sheet sudah penuh tapi jari masih naik: lanjut scroll daftar, satu gerakan
    drag.sc.scrollTop = drag.st0 + (top - ny);
    ny = top;
  }
  // Efek karet kalau lewat batas
  if (ny < top) ny = top - (top - ny) * .25;
  if (ny > bot) ny = bot + (ny - bot) * .25;
  placeSheet(ny);
  drag.hist.push([performance.now(), y]);
  if (drag.hist.length > 5) drag.hist.shift();
}

function dragEnd() {
  if (!drag) return;
  const d = drag; drag = null;
  if (d.mode !== 'sheet') return;
  document.body.classList.remove('dragging');
  dragged = true; setTimeout(() => { dragged = false; }, 300);
  const [t0, y0] = d.hist[0], [t1, y1] = d.hist[d.hist.length - 1];
  const v = t1 > t0 ? (y1 - y0) / (t1 - t0) : 0; // px/ms, + = ke bawah
  const ys = [PEEK, MID, FULL].map(yFor);
  let best;
  if (Math.abs(v) > .4) {
    // Lempar cepat: pindah satu titik searah lemparan
    // ys: PEEK paling bawah (y besar), FULL paling atas (y kecil)
    best = v > 0
      ? ([FULL, MID, PEEK].find(i => ys[i] > sheetY + 1) ?? PEEK)
      : ([PEEK, MID, FULL].find(i => ys[i] < sheetY - 1) ?? FULL);
  } else {
    const target = sheetY + v * 180;
    best = ys.reduce((b, y, i) => Math.abs(y - target) < Math.abs(ys[b] - target) ? i : b, 0);
  }
  setSnap(best);
}

sheet.addEventListener('touchstart', e => dragStart(e.touches[0].clientX, e.touches[0].clientY, e.target), { passive: true });
sheet.addEventListener('touchmove', e => dragMove(e.touches[0].clientX, e.touches[0].clientY, e), { passive: false });
sheet.addEventListener('touchend', dragEnd);
sheet.addEventListener('touchcancel', dragEnd);
// Mouse (web di layar sempit)
sheet.addEventListener('mousedown', e => { if (e.button === 0 && !e.target.closest('input')) dragStart(e.clientX, e.clientY, e.target); });
addEventListener('mousemove', e => { if (drag) dragMove(e.clientX, e.clientY, e); });
addEventListener('mouseup', dragEnd);
// Habis narik jangan dianggap klik
sheet.addEventListener('click', e => { if (dragged) { e.stopPropagation(); e.preventDefault(); } }, true);

$('handle').addEventListener('click', () => setSnap(snap === FULL ? MID : FULL));

function layoutSheet() {
  if (mobile.matches) setSnap(snap);
  else {
    sheet.style.transform = list.style.overflowY = '';
    fabs.forEach(b => { b.style.transform = b.style.opacity = b.style.pointerEvents = ''; });
  }
}
mobile.addEventListener('change', layoutSheet);
addEventListener('resize', () => { document.body.classList.add('dragging'); layoutSheet(); requestAnimationFrame(() => document.body.classList.remove('dragging')); });

function setFollow(on) {
  follow = on;
  $('btnLocate').classList.toggle('on', on);
  $('btnLocate').setAttribute('aria-pressed', on);
}
$('btnLocate').addEventListener('click', () => {
  setFollow(true);
  if (me) map.flyTo(me, Math.max(map.getZoom(), 16), { duration: .6 });
});
map.on('dragstart', () => setFollow(false));
// Zoom jauh = pin jadi titik kecil (ringan & ngga numpuk)
const farZoom = () => $('map').classList.toggle('far', map.getZoom() < 13);
map.on('zoomend', farZoom); farZoom();

function setStatus(text, ok, warn) {
  $('status').textContent = text;
  $('status').classList.toggle('ok', !!ok);
  $('status').classList.toggle('warn', !!warn);
}

// ===== Lokasi =====
const GEO = { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 };
const ME_KEY = KEY + ':me'; // lokasi yang dipilih manual di peta
let watchId = null, lastFixT = 0;

function locMsg(err) {
  if (!window.isSecureContext) return 'Lokasi butuh HTTPS. Buka lewat link Vercel.';
  if (err.code === 1) return 'Izin lokasi ditolak. Izinkan di pengaturan situs browser.';
  if (err.code === 2) return 'Posisi ngga ketemu. Nyalain GPS/Location HP.';
  return 'Lokasi kelamaan. Coba lagi.';
}

// Label akurasi yang gampang dimengerti (bukan cuma "±25 m")
function showAcc() {
  if (manualLoc) return setStatus('Lokasi manual · ubah', true);
  if (acc <= 35) return setStatus('Lokasi akurat', true);
  if (acc <= 150) return setStatus(`Lokasi ±${Math.round(acc)} m`, true);
  setStatus('Lokasi kurang akurat', false, true);
}

function placeMe() {
  if (!meMarker) {
    meCircle = L.circle(me, { radius: acc, color: '#1a73e8', weight: 1, fillOpacity: .08, interactive: false }).addTo(map);
    meMarker = L.marker(me, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 1000, keyboard: false }).addTo(map);
  } else {
    meMarker.setLatLng(me); meCircle.setLatLng(me).setRadius(acc);
  }
  meMarker.getElement()?.firstChild?.classList.toggle('manual', manualLoc);
}

function onPos(pos) {
  const a = pos.coords.accuracy, now = Date.now();
  // Posisi yang jauh lebih kasar dari sebelumnya (misal dari BTS, bukan GPS) diabaikan
  // sebentar, biar titikmu ngga loncat-loncat
  if (me && !manualLoc && a > 50 && a > acc * 2 && now - lastFixT < 30000) return;
  me = { lat: pos.coords.latitude, lng: pos.coords.longitude };
  acc = a; lastFixT = now;
  if (manualLoc) { manualLoc = false; try { localStorage.removeItem(ME_KEY); } catch {} }
  showAcc();
  placeMe();
  if (!centered) { centered = true; fitNearest(); }
  else if (follow) map.panTo(me, { animate: true, duration: .5 });
  if (!lastRenderPos || distKm(lastRenderPos, me) > .015 || now - lastRenderT > 15000) render();
}

// Pertama dapat lokasi: zoom biar kamu + 5 tempat terdekat kelihatan di atas sheet
function fitNearest() {
  const near = places.map(p => [distKm(me, p), p])
    .filter(([d]) => !radius || d <= radius)
    .sort((a, b) => a[0] - b[0]).slice(0, 5);
  if (!near.length) { map.setView(me, 15); return; }
  const bottom = mobile.matches ? sheet.offsetHeight - yFor(snap) : 0;
  map.fitBounds(L.latLngBounds([me, ...near.map(([, p]) => [p.lat, p.lng])]),
    // Atas: bar judul + tinggi pin. Bawah: sheet + tombol di atas peta.
    { paddingTopLeft: [40, 120], paddingBottomRight: [70, bottom + 80], maxZoom: 16, animate: false });
  setFollow(false); // biar ngga langsung ditarik balik ke posisimu
}

function startWatch() {
  if (!('geolocation' in navigator)) { setStatus('Lokasi tidak didukung · ketuk'); return; }
  if (!window.isSecureContext) { setStatus('Butuh HTTPS'); return; }
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  if (!manualLoc) setStatus('Cari lokasi…');
  watchId = navigator.geolocation.watchPosition(onPos, err => {
    if (manualLoc) return;
    setStatus(err.code === 1 ? 'Lokasi diblokir · ketuk' : 'Lokasi gagal · ketuk');
    if (err.code === 1) openLocDlg(true);
    render();
  }, GEO);
}
function stopWatch() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

function locateOnce() {
  return new Promise((ok, fail) => {
    if (!('geolocation' in navigator) || !window.isSecureContext) return fail({ code: 0 });
    navigator.geolocation.getCurrentPosition(p => { onPos(p); ok(me); }, fail, GEO);
  });
}

// Lokasi manual: buat yang izin lokasinya ditolak / GPS-nya ngaco
function useManual(ll, store) {
  stopWatch();
  manualLoc = true; acc = 0;
  me = { lat: +(+ll.lat).toFixed(6), lng: +(+ll.lng).toFixed(6) };
  if (store) try { localStorage.setItem(ME_KEY, JSON.stringify(me)); } catch {}
  showAcc(); placeMe();
  if (!centered) { centered = true; fitNearest(); }
  render();
}
function startPickMe() {
  $('ldlg').close();
  if (detailId) closeDetail();
  document.body.classList.add('pickme');
  $('mpick').hidden = $('cross').hidden = false;
  setFollow(false);
  if (mobile.matches) setSnap(PEEK);
  if (!me) map.setView(JKT, 15);
}
function endPickMe() {
  document.body.classList.remove('pickme');
  $('mpick').hidden = $('cross').hidden = true;
  setSnap(MID);
}
$('mpOk').addEventListener('click', () => { useManual(map.getCenter(), true); endPickMe(); toast('Lokasi dipasang. Ketuk label di atas buat ganti.'); });
$('mpCancel').addEventListener('click', endPickMe);

// Jelasin dulu kenapa butuh lokasi, baru browser yang nanya izin
function openLocDlg(denied) {
  if ($('ldlg').open || document.body.classList.contains('pickme')) return;
  $('ldlgDenied').hidden = !denied;
  $('ldlgAllow').textContent = denied ? 'Coba lagi' : 'Izinkan lokasi';
  $('ldlg').showModal();
}
$('ldlgAllow').addEventListener('click', () => { $('ldlg').close(); startWatch(); });
$('ldlgPick').addEventListener('click', startPickMe);
$('ldlg').addEventListener('click', e => {
  if (e.target === $('ldlg') || e.target.closest('[data-close]')) $('ldlg').close();
});

$('status').addEventListener('click', () => {
  if (!me || manualLoc) { openLocDlg(false); return; }
  toast(acc <= 150 ? `Akurasi lokasi ±${Math.round(acc)} m.`
    : `Lokasi kurang akurat (±${acc >= 1000 ? (acc / 1000).toFixed(1) + ' km' : Math.round(acc) + ' m'}). Nyalakan GPS / "Lokasi akurat" di HP, atau pindah ke tempat terbuka.`);
});

async function initLocation() {
  let saved = null, perm = null;
  try { saved = JSON.parse(localStorage.getItem(ME_KEY)); } catch {}
  try { perm = await navigator.permissions.query({ name: 'geolocation' }); } catch {}
  // Izin dinyalakan belakangan dari pengaturan browser: langsung pakai GPS
  if (perm) perm.onchange = () => { if (perm.state === 'granted') startWatch(); };
  if (!perm || perm.state === 'granted') { startWatch(); return; }
  if (saved?.lat) useManual(saved, false);
  else if (perm.state === 'denied') { setStatus('Lokasi diblokir · ketuk'); openLocDlg(true); }
  else { setStatus('Nyalakan lokasi · ketuk'); openLocDlg(false); }
}
initLocation();

// Form tambah
const dlg = $('dlg');
let pickMap = null, pickMarker = null, picked = null;
let revTag = 0, revCtrl = null, revTimer = null; // cari alamat titik pin (lihat movePick)
const stopRev = () => { ++revTag; clearTimeout(revTimer); revCtrl?.abort(); };

// Isi pin di peta form: ikon kategori yang dipilih, atau huruf depan nama
const formMark = () => mark({ name: $('fName').value || '+', cat: formCat() });
const refreshPin = () => { if (pickMarker) pickMarker.setIcon(pinIcon(formMark())); };

function setPick(latlng) {
  stopRev(); // titik baru: alamat titik lama jangan nimpa
  picked = { lat: +(+latlng.lat).toFixed(6), lng: +(+latlng.lng).toFixed(6) };
  if (!pickMarker) {
    pickMarker = L.marker(picked, { draggable: true, icon: pinIcon(formMark()) }).addTo(pickMap);
    pickMarker.on('dragend', () => movePick(pickMarker.getLatLng()));
  } else pickMarker.setLatLng(picked);
  pickMap.flyTo(picked, Math.max(pickMap.getZoom(), 17), { duration: .4 });
  $('coord').textContent = `Titik: ${picked.lat}, ${picked.lng} · geser pin kalau kurang pas`;
  drawDup();
}

// ===== Cek dobel =====
// Nama mirip + jaraknya < 300 m dari tempat yang sudah disimpan = kemungkinan dobel.
// Simpan pertama kali ditahan dulu; tekan "Tetap simpan" kalau memang beda tempat.
let dupAck = null;
const findDup = () => MDLib.findDup(places, $('fName').value, picked, editingId);
function drawDup() {
  const dup = findDup();
  $('dup').hidden = !dup;
  if (!dup) { dupAck = null; $('btnSave').textContent = 'Simpan'; return null; }
  $('dup').innerHTML = `<span><b>${esc(dup.p.name)}</b> udah ada di daftar, ${fmt(dup.d)} dari titik ini.</span>`
    + `<button type="button" class="btn" data-dup="${esc(dup.p.id)}">Lihat</button>`;
  $('btnSave').textContent = dupAck === dup.p.id ? 'Tetap simpan' : 'Simpan';
  return dup;
}
$('dup').addEventListener('click', e => {
  const b = e.target.closest('[data-dup]');
  if (!b) return;
  dlg.close();
  openDetail(b.dataset.dup);
});

let editingId = null;

// Status / rating / harga / jam buka di form. Tap pilihan yang sama lagi = batal.
let fStatus = '', fRating = 0, fPrice = 0, f24 = false, fTags = [];
const formHours = () => f24 ? '24j'
  : ($('fOpen').value && $('fClose').value ? `${$('fOpen').value}-${$('fClose').value}` : '');
function drawFormMeta() {
  document.querySelectorAll('#fStatus .opt').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === fStatus));
  document.querySelectorAll('#fPrice .opt').forEach(b => b.setAttribute('aria-pressed', +b.dataset.v === fPrice));
  $('rateRow').hidden = fStatus !== 'been';
  $('fRating').innerHTML = [1, 2, 3, 4, 5].map(v =>
    `<button type="button" class="star${v <= fRating ? ' on' : ''}" data-v="${v}" aria-label="${v} bintang" aria-pressed="${v === fRating}">★</button>`).join('');
  $('f24').setAttribute('aria-pressed', f24);
  $('fTags').innerHTML = TAGS.map(([k, t]) => `<button type="button" class="opt" data-v="${k}" aria-pressed="${fTags.includes(k)}">${t}</button>`).join('');
  $('fOpen').disabled = $('fClose').disabled = f24;
  // Ringkasan di judul bagian yang dilipat
  const o = openState({ hours: formHours() });
  const sum = [
    fStatus === 'want' ? 'Mau coba' : fRating ? `★ ${fRating}` : fStatus === 'been' ? 'Udah pernah' : '',
    PRICES[fPrice],
    o ? o.range : '',
    fTags.length ? fTags.map(tagLabel).join(', ') : '',
    $('fBy').value.trim() ? 'oleh ' + $('fBy').value.trim() : ''
  ].filter(Boolean).join(' · ');
  $('fMoreSum').textContent = sum || 'Opsional';
}
$('fStatus').addEventListener('click', e => {
  const b = e.target.closest('[data-v]'); if (!b) return;
  fStatus = fStatus === b.dataset.v ? '' : b.dataset.v;
  drawFormMeta();
});
$('fRating').addEventListener('click', e => {
  const b = e.target.closest('[data-v]'); if (!b) return;
  fRating = fRating === +b.dataset.v ? 0 : +b.dataset.v;
  drawFormMeta();
});
$('fPrice').addEventListener('click', e => {
  const b = e.target.closest('[data-v]'); if (!b) return;
  fPrice = fPrice === +b.dataset.v ? 0 : +b.dataset.v;
  drawFormMeta();
});
$('f24').addEventListener('click', () => { f24 = !f24; drawFormMeta(); });
$('fTags').addEventListener('click', e => {
  const b = e.target.closest('[data-v]'); if (!b) return;
  const k = b.dataset.v;
  fTags = fTags.includes(k) ? fTags.filter(x => x !== k) : TAGS.map(t => t[0]).filter(x => x === k || fTags.includes(x));
  drawFormMeta();
});
['fOpen', 'fClose', 'fBy'].forEach(id => $(id).addEventListener('input', drawFormMeta));

// Kategori di form: bawaan + buatan sendiri + yang baru diketik di form ini
let formExtra = [];
function drawFormCats(sel) {
  $('fCats').innerHTML = allCats(formExtra).map(c =>
    `<label><input type="radio" name="cat" value="${esc(c)}"${c === sel ? ' checked' : ''}><span>${esc(c)}</span></label>`
  ).join('') + '<button type="button" class="newcat" id="btnNewCat">+ Baru</button>';
  refreshPin();
}
const formCat = () => (document.querySelector('#fCats input:checked') || {}).value || '';

function showNewCat(on) {
  $('newCatRow').hidden = !on;
  $('fNewCat').value = '';
  if (on) $('fNewCat').focus();
}

function addNewCat() {
  const name = $('fNewCat').value.trim().replace(/\s+/g, ' ');
  if (!name) { $('fNewCat').focus(); return; }
  // Kalau sudah ada (beda huruf besar-kecil doang), pakai yang lama
  const existing = allCats(formExtra).find(c => sameCat(c, name));
  if (!existing) formExtra.push(name);
  drawFormCats(existing || name);
  showNewCat(false);
}

$('fCats').addEventListener('click', e => { if (e.target.closest('#btnNewCat')) showNewCat(true); });
$('fCats').addEventListener('change', refreshPin);
$('btnNewCatOk').addEventListener('click', addNewCat);
$('fNewCat').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); addNewCat(); }
  else if (e.key === 'Escape') { e.preventDefault(); showNewCat(false); }
});

// Nama perekomen diingat di HP ini, jadi ngga usah ngetik ulang
const BY_KEY = KEY + ':by';
const myName = () => { try { return localStorage.getItem(BY_KEY) || ''; } catch { return ''; } };

// p = tempat yang diedit. pre = isian awal tempat baru (dari "Sekitar kamu").
function openForm(p, pre) {
  ++importTag; setBusy(''); stopRev(); // link / alamat yang masih dicari dari form sebelumnya ngga boleh ngisi form ini
  $('form').reset(); picked = null; suggs = []; drawSugg();
  editingId = p ? p.id : null;
  dupAck = null; $('dup').hidden = true; $('btnSave').textContent = 'Simpan';
  $('dlgTitle').textContent = p ? 'Edit tempat' : 'Tambah tempat';
  $('coord').textContent = 'Cari, ketuk peta, atau geser pin buat titik pas.';
  const src = p || pre;
  if (src) {
    $('fName').value = src.name;
    $('fNote').value = src.note || '';
    $('fAddr').value = src.addr || '';
  }
  $('fBy').value = p ? p.added_by || '' : myName();
  fStatus = p?.status || ''; fRating = p?.rating || 0; fPrice = p?.price || 0; fTags = [...(p?.tags || [])];
  const h = p?.hours || '';
  f24 = h === '24j';
  $('fOpen').value = h.length === 11 ? h.slice(0, 5) : '';
  $('fClose').value = h.length === 11 ? h.slice(6) : '';
  drawFormMeta();
  // Buka bagian opsional kalau sudah ada isinya
  $('fMore').open = !!(p && (p.status || p.price || p.hours || p.tags?.length));
  $('btnDel').hidden = !p;
  if (p) $('btnDel').innerHTML = `${ICON_DEL}Hapus tempat ini`;
  formExtra = [];
  drawFormCats(src ? src.cat : '');
  showNewCat(false);
  dlg.showModal();
  checkUpdate(); // tab lama? kasih tau sebelum mulai ngisi
  const center = src ? [src.lat, src.lng] : (me || JKT), z = src || me ? 17 : 12;
  loadNear(Array.isArray(center) ? { lat: center[0], lng: center[1] } : center, 3);
  if (!pickMap) {
    pickMap = L.map('pickMap', { zoomControl: false }).setView(center, z);
    tileLayers.push(tiles().addTo(pickMap));
    pickMap.on('click', e => movePick(e.latlng));
    // Peta digeser ke daerah lain: siapkan data tempat di sana buat saran
    pickMap.on('moveend', () => loadNear(pickMap.getCenter(), 2));
  } else {
    if (pickMarker) { pickMarker.remove(); pickMarker = null; }
    pickMap.setView(center, z);
  }
  setTimeout(() => {
    pickMap.invalidateSize();
    if (src) setPick({ lat: src.lat, lng: src.lng });
  }, 60);
}
$('btnAdd').addEventListener('click', () => openForm());

const close = () => dlg.close();
$('btnCancel').addEventListener('click', close);
$('btnX').addEventListener('click', close);

// Hapus dari form Edit (bisa dibatalkan lewat toast)
$('btnDel').addEventListener('click', () => {
  const p = places.find(x => x.id === editingId);
  close();
  if (!p) return;
  if (detailId === p.id) closeDetail();
  delPlace(p);
});

$('btnHere').addEventListener('click', async () => {
  if (me) { movePick(me); return; }
  $('coord').textContent = 'Ambil lokasi…';
  try { movePick(await locateOnce()); startWatch(); }
  catch (err) { $('coord').textContent = locMsg(err); }
});

$('fName').addEventListener('input', () => { refreshPin(); drawDup(); });

// Google Places (kalau ada API key), fallback ke Photon / Nominatim
const GEOKEY = (window.APP_CONFIG || {}).geoapifyKey || '';
const GKEY = GEOKEY ? '' : ((window.APP_CONFIG || {}).googleMapsKey || '');
let gPlaces = null, gToken = null;

if (GKEY) {
  (g=>{var h,a,k,p="The Google Maps JavaScript API",c="google",l="importLibrary",q="__ib__",m=document,b=window;b=b[c]||(b[c]={});var d=b.maps||(b.maps={}),r=new Set,e=new URLSearchParams,u=()=>h||(h=new Promise(async(f,n)=>{await (a=m.createElement("script"));e.set("libraries",[...r]+"");for(k in g)e.set(k.replace(/[A-Z]/g,t=>"_"+t[0].toLowerCase()),g[k]);e.set("callback",c+".maps."+q);a.src=`https://maps.${c}apis.com/maps/api/js?`+e;d[q]=f;a.onerror=()=>h=n(Error(p+" could not load."));a.nonce=m.querySelector("script[nonce]")?.nonce||"";m.head.append(a)}));d[l]?console.warn(p+" only loads once. Ignoring:",g):d[l]=(f,...n)=>r.add(f)&&u().then(()=>d[l](f,...n))})({ key: GKEY, v: 'weekly', language: 'id', region: 'ID' });
  google.maps.importLibrary('places')
    .then(lib => { gPlaces = lib; gToken = new lib.AutocompleteSessionToken(); })
    .catch(err => console.warn('Google Places gagal dimuat', err));
}

const biasCenter = () => {
  const c = me || (pickMap && pickMap.getCenter()) || { lat: JKT[0], lng: JKT[1] };
  return { lat: +c.lat, lng: +c.lng };
};

async function googleSuggest(q) {
  const { suggestions } = await gPlaces.AutocompleteSuggestion.fetchAutocompleteSuggestions({
    input: q,
    sessionToken: gToken,
    includedRegionCodes: ['id'],
    language: 'id',
    locationRestriction: { west: AREA[0], south: AREA[1], east: AREA[2], north: AREA[3] }
  });
  return suggestions.filter(s => s.placePrediction).map(s => {
    const p = s.placePrediction;
    return { name: p.mainText?.text || p.text.text, sub: p.secondaryText?.text || '', isPoi: true, pred: p };
  });
}

async function googleText(q) {
  const { places } = await gPlaces.Place.searchByText({
    textQuery: q,
    fields: ['displayName', 'formattedAddress', 'location'],
    locationRestriction: { west: AREA[0], south: AREA[1], east: AREA[2], north: AREA[3] },
    region: 'id',
    language: 'id',
    maxResultCount: 6
  });
  return places.map(pl => ({ name: pl.displayName, sub: pl.formattedAddress || '', isPoi: true, lat: pl.location.lat(), lng: pl.location.lng() }));
}

// Fokus Jabodetabek: semua pencarian dibatasi ke kotak ini [minLng, minLat, maxLng, maxLat]
const AREA = [106.35, -6.80, 107.30, -5.90]; // Jabodetabek, sama dengan scripts/build_places.py

async function geoapify(path, q, signal, limit = 6) {
  const c = biasCenter();
  const r = await fetch(`https://api.geoapify.com/v1/geocode/${path}?text=${encodeURIComponent(q)}&filter=rect:${AREA.join(',')}&bias=proximity:${c.lng},${c.lat}&lang=id&limit=${limit}&format=json&apiKey=${GEOKEY}`, { signal });
  if (!r.ok) throw new Error('Geoapify HTTP ' + r.status);
  const { results = [] } = await r.json();
  return results.map(h => ({
    name: h.name || h.address_line1 || h.formatted,
    sub: h.name ? (h.formatted || '').replace(h.name + ', ', '') : (h.address_line2 || ''),
    isPoi: !!h.name && h.result_type === 'amenity',
    lat: h.lat,
    lng: h.lon
  }));
}

// Nama cabang (misal "cfc metro") sering ngga ada di data peta, cuma "CFC".
// Kalau kosong, buang kata dari belakang, lalu taruh di atas hasil yang alamatnya cocok sama kata yang dibuang.
async function geoapifyLoose(path, q, signal) {
  const words = q.trim().split(/\s+/);
  for (let n = words.length; n >= 1; n--) {
    const head = words.slice(0, n).join(' ');
    const rest = words.slice(n).map(w => w.toLowerCase());
    const res = await geoapify(path, head, signal, rest.length ? 12 : 6);
    if (!res.length) continue;
    if (rest.length) {
      res.forEach(s => { s.hit = rest.some(w => `${s.name} ${s.sub}`.toLowerCase().includes(w)); });
      res.loose = head;
    }
    return res;
  }
  return [];
}
const looseMsg = (q, res) => res.loose ? `"${q}" ngga ada persis. Ini hasil "${res.loose}" di sekitar sini.` : null;

// Alamat (dari link Google Maps yang ngga bawa titik) -> titik kira-kira. Geoapify dulu, cadangan Photon.
// Hasil { lat, lng, exact } atau null. exact = ketemu gedung/jalannya; kalau ngga, cuma kelurahan/kode pos.
const AT_EXACT = new Set(['building', 'amenity', 'street', 'house']);
const AT_AREA = new Set(['suburb', 'postcode', 'district', 'locality']);
async function geocodeAddr(addr) {
  // "Jl." ditulis "Jalan" (Geoapify/Photon jauh lebih kenal). Coba alamat lengkap, lalu "Jalan X, Kota".
  const jalan = t => t.replace(/\bJln?\.?(?=\s|[A-Z])\s*/g, 'Jalan ');
  const full = jalan(tidyAddr(addr)), pc = (addr.match(/\b\d{5}\b/) || [])[0];
  const street = full.split(',')[0].replace(/\s+No\.?\s*\d.*$/i, '').trim();
  const city = (addr.match(/\b(Jakarta (?:Selatan|Utara|Barat|Timur|Pusat)|Tangerang Selatan|Tangerang|Bogor|Depok|Bekasi)\b/i) || [])[0];
  const qs = [full, ...(city && /^Jalan /.test(street) ? [`${street}, ${city}`] : [])];
  const signal = AbortSignal.timeout?.(10000);
  const pick = hits => {
    const one = set => hits.find(h => set.has(h.type) && pc && h.pc === pc) || hits.find(h => set.has(h.type));
    const h = one(AT_EXACT) || one(AT_AREA);
    return h ? { lat: h.lat, lng: h.lng, exact: AT_EXACT.has(h.type) } : null;
  };
  let area = null;
  for (const q of qs) {
    let hits = [];
    if (GEOKEY) try {
      const r = await fetch(`https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(q)}&filter=countrycode:id&lang=id&limit=5&format=json&apiKey=${GEOKEY}`, { signal });
      if (r.ok) hits = ((await r.json()).results || []).map(h => ({ lat: h.lat, lng: h.lon, type: h.result_type, pc: h.postcode }));
    } catch {}
    let got = pick(hits);
    if (!got?.exact) try {
      const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5&bbox=94,-11.5,142,6.5`, { signal });
      if (r.ok) got = pick(((await r.json()).features || []).map(f => ({ lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], type: f.properties.type, pc: f.properties.postcode }))) || got;
    } catch {}
    if (got?.exact) return got;
    area = area || got;
  }
  return area;
}

// Kebalikannya: titik -> alamat pendek ("Jl. X No.1, Menteng, Jakarta Pusat 10310"). Geoapify dulu, cadangan Photon.
async function reverseAddr(at, signal) {
  if (GEOKEY) try {
    const r = await fetch(`https://api.geoapify.com/v1/geocode/reverse?lat=${at.lat}&lon=${at.lng}&lang=id&limit=1&format=json&apiKey=${GEOKEY}`, { signal });
    const a = r.ok ? addrFromGeo((await r.json()).results?.[0]) : '';
    if (a) return a;
  } catch (err) { if (err.name === 'AbortError') throw err; }
  const r = await fetch(`https://photon.komoot.io/reverse?lat=${at.lat}&lon=${at.lng}&limit=1`, { signal });
  if (!r.ok) return '';
  const f = ((await r.json()).features || [])[0];
  if (!f) return '';
  const p = f.properties, [lng, lat] = f.geometry.coordinates;
  return addrFromGeo({ ...p, street: p.street || (p.type === 'street' ? p.name : ''), distance: distKm(at, { lat, lng }) * 1000 });
}

// Pin digeser / peta diketuk / "Pakai lokasi saya": titik pindah, alamat di kotak cari ikut titik baru.
// (Titik dari hasil cari atau link Google Maps lewat setPick langsung: alamatnya udah dari sana.)
function movePick(latlng) {
  setPick(latlng);
  const tag = revTag, at = picked, base = `Titik: ${at.lat}, ${at.lng}`, box = $('fAddr'), was = box.value;
  if (!navigator.onLine) return;
  $('coord').textContent = `${base} · nyari alamatnya…`;
  revTimer = setTimeout(async () => {
    const c = revCtrl = new AbortController();
    const stop = setTimeout(() => c.abort(), 8000);
    let addr = '';
    try { addr = await reverseAddr(at, c.signal); } catch {}
    clearTimeout(stop);
    if (tag !== revTag) return;            // pin udah pindah lagi
    if (box.value !== was || !addr) {      // lagi diketik ulang / ngga ketemu: kotak cari dibiarin
      $('coord').textContent = `${base} · geser pin kalau kurang pas`;
      return;
    }
    clearTimeout(timer); ctrl?.abort(); suggs = []; drawSugg(); // saran dari ketikan lama ditutup
    box.value = addr;
    box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash');
    $('coord').textContent = `${base} · alamat ikut titik pin`;
  }, 300);
}

// Data tempat makan Jabodetabek dari Overture Maps + Foursquare: file statis, dicari langsung di HP.
// Dipecah per wilayah (kotak-kotak, lihat data/jkt/index.json). Yang diunduh cuma wilayah sekitar;
// semua wilayah baru diunduh kalau tekan tombol Cari. Bikin ulang pakai scripts/build_places.py.
const ovt = [];               // tempat dari wilayah yang sudah diunduh
const ovtTiles = new Map();   // 'i-j' -> Promise (true = baru diunduh)
const ovtFail = new Map();    // 'i-j' -> waktu gagal (jangan dicoba tiap detik)
let ovtIdx = null;

function ovtIndex() {
  if (!ovtIdx) {
    ovtIdx = fetch('data/jkt/index.json')
      .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
      .catch(err => { console.warn('Data Overture gagal dimuat', err); setTimeout(() => { ovtIdx = null; }, 30000); return null; });
  }
  return ovtIdx;
}

function loadTile(idx, key) {
  if (!ovtTiles.has(key)) {
    if (Date.now() - (ovtFail.get(key) || 0) < 30000) return Promise.resolve(false);
    ovtTiles.set(key, fetch(`data/jkt/${key}.json?v=${encodeURIComponent(idx.v)}`)
      .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
      .then(d => {
        for (const [name, lat, lng, addr, cat] of d.p)
          ovt.push({ name, lat, lng, addr, cat: cat >= 0 ? idx.cats[cat] : '', n: ' ' + normText(name), a: normText(addr) });
        return true;
      })
      .catch(err => { console.warn('Data wilayah gagal dimuat', key, err); ovtTiles.delete(key); ovtFail.set(key, Date.now()); return false; }));
    return ovtTiles.get(key);
  }
  return ovtTiles.get(key).then(() => false);
}

// Unduh wilayah dalam radius km dari titik c. Hasil: berapa wilayah yang baru diunduh.
async function loadNear(c, km = 2) {
  const idx = await ovtIndex();
  if (!idx || !c) return 0;
  const [x0, y0, x1, y1] = idx.area, [nx, ny] = idx.grid;
  const lat = +c.lat, lng = +c.lng, dLat = km / 111, dLng = km / (111 * Math.cos(lat * Math.PI / 180));
  if (lng + dLng < x0 || lng - dLng > x1 || lat + dLat < y0 || lat - dLat > y1) return 0; // di luar Jabodetabek
  const ix = v => Math.max(0, Math.min(nx - 1, Math.floor((v - x0) / (x1 - x0) * nx)));
  const iy = v => Math.max(0, Math.min(ny - 1, Math.floor((v - y0) / (y1 - y0) * ny)));
  const keys = [];
  for (let i = ix(lng - dLng); i <= ix(lng + dLng); i++)
    for (let j = iy(lat - dLat); j <= iy(lat + dLat); j++)
      if (idx.tiles[`${i}-${j}`]) keys.push(`${i}-${j}`);
  const got = await Promise.all(keys.map(k => loadTile(idx, k)));
  return got.filter(Boolean).length;
}

// Pencarian yang ngga ketemu di sekitar: perluas ke radius 25 km (bukan semua Jabodetabek, biar ngga berat)
const WIDE_KM = 25;
const loadWide = () => loadNear(pickMap ? pickMap.getCenter() : me || biasCenter(), WIDE_KM);

// Tiap kata harus ada di nama atau alamat, minimal satu di nama.
// Kosong? Buang kata dari belakang (misal "cfc metro" -> "cfc"), tandai .loose
function ovtSearch(q, limit = 8) {
  const all = normText(q).split(' ').filter(Boolean);
  if (!ovt.length || !all.length) return [];
  const c = me || biasCenter();
  for (let k = all.length; k >= 1; k--) {
    const toks = all.slice(0, k);
    const hits = [];
    for (const p of ovt) {
      let inName = 0, ok = true;
      for (const t of toks) {
        if (p.n.includes(' ' + t)) inName++;       // awal kata di nama
        else if (!p.a.includes(t) && !p.n.includes(t)) { ok = false; break; }
      }
      if (ok && inName) hits.push({ p, full: inName === toks.length, d: distKm(c, p) });
    }
    if (!hits.length) continue;
    hits.sort((x, y) => (y.full - x.full) || (x.d - y.d));
    const res = hits.slice(0, limit).map(({ p, full }) => ({ name: p.name, sub: p.addr, isPoi: true, lat: p.lat, lng: p.lng, cat: p.cat, hit: full, src: 'ovt' }));
    if (k < all.length) res.loose = toks.join(' ');
    return res;
  }
  return [];
}

let suggs = [], active = -1, timer = null, ctrl = null;

const label = p => [p.street && (p.street + (p.housenumber ? ' ' + p.housenumber : '')), p.district || p.locality, p.city || p.county, p.state].filter(Boolean).join(', ');

// Jarak saran dari posisi saya (kalau titiknya sudah ada)
const suggKm = s => me && s.lat != null ? distKm(me, { lat: +s.lat, lng: +s.lng }) : null;

function drawSugg() {
  // Urutkan dari yang terdekat; saran tanpa titik taruh di belakang (sort stabil, jadi aman diulang)
  // Yang cocok kata kuncinya dulu, baru yang terdekat
  suggs.sort((a, b) => (b.hit ? 1 : 0) - (a.hit ? 1 : 0) || (suggKm(a) ?? Infinity) - (suggKm(b) ?? Infinity));
  $('sugg').innerHTML = suggs.map((s, i) => {
    const km = suggKm(s);
    return `
    <li data-i="${i}" class="${i === active ? 'on' : ''}">
      <span>${esc(s.name)}</span>${km != null ? `<span class="km">${fmt(km)}</span>` : ''}<small>${esc(s.sub)}</small>
    </li>`;
  }).join('') + (!suggs.length ? ''
    : suggs[0].src === 'ovt' ? '<li class="by">Data © Overture Maps, Foursquare</li>'
    : gPlaces ? '<li class="by">Hasil dari Google</li>'
    : GEOKEY ? '<li class="by">Powered by Geoapify</li>' : '');
}

async function choose(i) {
  const s = suggs[i];
  if (!s) return;
  suggs = []; active = -1; drawSugg();
  // Tempat (POI): nama masuk ke Nama tempat, kotak ini cukup alamatnya. Jalan/daerah: nama = alamat.
  $('fAddr').value = s.isPoi ? s.sub || s.name : s.sub ? `${s.name}, ${s.sub}` : s.name;
  if (!$('fName').value.trim() && s.isPoi) $('fName').value = s.name;
  // Kategori ditebak dari data Overture, kalau belum dipilih
  if (s.cat && !formCat()) drawFormCats(s.cat);
  if (s.pred) {
    $('coord').textContent = 'Ambil titik…';
    try {
      const place = s.pred.toPlace();
      await place.fetchFields({ fields: ['location', 'formattedAddress'] });
      s.lat = place.location.lat();
      s.lng = place.location.lng();
      if (place.formattedAddress) $('fAddr').value = place.formattedAddress;
      gToken = new gPlaces.AutocompleteSessionToken();
    } catch (err) {
      console.warn(err);
      $('coord').textContent = 'Gagal ambil titik. Ketuk peta aja.';
      return;
    }
  }
  setPick({ lat: s.lat, lng: s.lng });
  refreshPin();
}

function showSugg(q, res, quiet) {
  ctrl?.abort();
  suggs = res; active = -1; drawSugg();
  if (!quiet) $('coord').textContent = looseMsg(q, res) || 'Pilih yang pas, atau ketuk peta.';
  return suggs.length;
}

// 1. Overture lokal (wilayah yang sudah diunduh)  2. online (Geoapify dst.)
// 3. kalau online cuma hasil mirip, pakai hasil mirip Overture
async function search(q, quiet) {
  loadNear(biasCenter(), 3); // belum siap: jangan ditunggu, pakai online dulu
  const local = ovtSearch(q);
  if (local.length && !local.loose) return showSugg(q, local, quiet);
  const n = await searchOnline(q, quiet);
  if ($('fAddr').value.trim() !== q && !quiet) return 0;
  if ((!n || suggs.loose) && local.length) return showSugg(q, local, quiet);
  return n;
}

async function searchOnline(q, quiet) {
  if (GEOKEY) {
    ctrl?.abort();
    ctrl = new AbortController();
    try {
      const res = await geoapifyLoose('autocomplete', q, ctrl.signal);
      if ($('fAddr').value.trim() !== q && !quiet) return 0;
      suggs = res; active = -1; drawSugg();
      if (!quiet) {
        if (!suggs.length) $('coord').textContent = 'Ngga ketemu di sekitar. Tekan tombol Cari.';
        else $('coord').textContent = looseMsg(q, res) || (picked ? $('coord').textContent : 'Pilih yang pas, atau ketuk peta.');
      }
      return suggs.length;
    } catch (err) {
      if (err.name === 'AbortError') return 0;
      console.warn(err);
      if (!quiet) $('coord').textContent = 'Geoapify error. Cek API key.';
      return 0;
    }
  }
  if (gPlaces) {
    try {
      const res = await googleSuggest(q);
      if ($('fAddr').value.trim() !== q && !quiet) return 0;
      suggs = res; active = -1; drawSugg();
      if (!suggs.length && !quiet) $('coord').textContent = 'Ngga ketemu. Tekan tombol Cari.';
      return suggs.length;
    } catch (err) {
      console.warn(err);
      if (!quiet) $('coord').textContent = 'Google Places error. Cek API key.';
      return 0;
    }
  }
  ctrl?.abort();
  ctrl = new AbortController();
  const c = me || (pickMap && pickMap.getCenter());
  const bias = c ? `&lat=${c.lat.toFixed(5)}&lon=${c.lng.toFixed(5)}` : '';
  try {
    const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6${bias}&bbox=${AREA.join(',')}`, { signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const { features = [] } = await r.json();
    suggs = features.filter(f => !f.properties.countrycode || f.properties.countrycode === 'ID').map(f => {
      const p = f.properties;
      return {
        name: p.name || label(p),
        sub: p.name ? label(p) : '',
        isPoi: !!p.name && p.osm_key !== 'place' && p.osm_key !== 'highway',
        lat: f.geometry.coordinates[1],
        lng: f.geometry.coordinates[0]
      };
    });
    active = -1; drawSugg();
    if (!suggs.length && !quiet) $('coord').textContent = 'Ngga ketemu. Tekan tombol Cari buat cari lebih luas.';
    return suggs.length;
  } catch (err) {
    if (err.name !== 'AbortError' && !quiet) $('coord').textContent = 'Saran belum muncul. Tekan tombol Cari.';
    return 0;
  }
}

// Cadangan: Nominatim (cuma dipakai pas tombol Cari, bukan per ketikan)
async function searchNominatim(q) {
  const box = `&viewbox=${AREA[0]},${AREA[3]},${AREA[2]},${AREA[1]}&bounded=1`;
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=id&accept-language=id&q=${encodeURIComponent(q)}${box}`);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const data = await r.json();
  suggs = data.map(h => {
    const [name, ...rest] = h.display_name.split(', ');
    return { name: h.name || name, sub: rest.slice(0, 4).join(', '), isPoi: !!h.name && h.category !== 'highway' && h.category !== 'place', lat: +h.lat, lng: +h.lon };
  });
  active = -1; drawSugg();
  return suggs.length;
}

// ===== Impor dari link Google Maps =====
// Link panjang (google.com/maps/place/...) dibaca langsung di HP.
// Link pendek (maps.app.goo.gl, yang biasa dibagikan app Google Maps) dibuka dulu lewat
// api/resolve.js di Vercel, karena browser ngga bisa ikutin redirect-nya (CORS).

let importTag = 0, busyTag = 0;

// Loading: spinner di tombol cari + lapisan di peta + langkah yang lagi jalan. msg kosong = selesai.
function setBusy(msg, tag = 0) {
  const on = !!msg, b = $('btnSearch');
  busyTag = on ? tag : 0;
  b.classList.toggle('busy', on);
  b.disabled = on;
  b.setAttribute('aria-busy', on);
  $('mapLoad').hidden = !on;
  if (on) $('mapLoadTx').textContent = $('coord').textContent = msg;
}

async function importLink(text) {
  const tag = importTag + 1; // importLinkRun naikin importTag jadi segini kalau teksnya link
  try { return await importLinkRun(text); }
  finally { if (busyTag === tag) setBusy(''); } // yang lebih baru jangan ikut dimatiin
}

async function importLinkRun(text) {
  const m = text.match(GMAPS_RE);
  if (!m) return false;
  const link = m[0], tag = ++importTag;
  clearTimeout(timer); ctrl?.abort();
  suggs = []; drawSugg();
  // Teks bagikan dari app Google Maps biasanya: "Nama tempat\nhttps://maps.app.goo.gl/…"
  const textName = shareName(text, link);
  setBusy('Baca link Google Maps…', tag);
  let info = parseGmaps(link), failed = false, gType = '';
  // Server: buka link pendek + jenis tempat dari Google ("Kedai Kopi") buat kategori.
  // Link yang udah ada titiknya ngga perlu nunggu lama kalau server lambat.
  try {
    const r = await fetch('api/resolve?u=' + encodeURIComponent(link), { signal: AbortSignal.timeout?.(info.lat == null ? 12000 : 4000) });
    const d = r.ok ? await r.json() : {};
    failed = !r.ok;
    gType = d.type || '';
    if (info.lat == null) info = { ...info, ...parseGmaps(d.url || '') };
    if (!info.name && d.name) { info.name = d.name; info.addr = d.addr; } // link ?cid= dll: dari pratinjau link
  } catch { failed = true; }
  if (tag !== importTag) return true;
  const name = info.name || textName;
  // Link dari app Google Maps di HP sering ngga bawa titik, cuma nama + alamat: titiknya dicari dari alamat
  let at = info.lat != null ? { lat: info.lat, lng: info.lng } : null, how = 'link';
  if (!at && info.addr) {
    setBusy('Link ini ngga bawa titik. Nyari titik dari alamatnya…', tag);
    const g = await geocodeAddr(info.addr);
    if (tag !== importTag) return true;
    if (g) { at = { lat: g.lat, lng: g.lng }; how = g.exact ? 'addr' : 'area'; }
  }
  if (!at) {
    setBusy('');
    if (name) { $('fAddr').value = name; searchNow(); }
    else $('coord').textContent = failed
      ? 'Gagal buka link (sinyal atau Google lagi lambat). Tekan cari lagi, atau ketik nama tempatnya.'
      : 'Link-nya ngga kebaca. Ketik nama tempatnya aja.';
    return true;
  }
  if (!$('fName').value.trim() && name) $('fName').value = name;
  // Cocokkan sama data tempat (Overture + Foursquare) di sekitar titik: titik, alamat & kategorinya lebih pas.
  // Dari alamat: cari sampai 2 km, utamakan yang jalannya sama (biar ngga ketuker cabang lain).
  const R = how === 'link' ? .2 : 2;
  setBusy('Nyocokin sama data tempat…', tag);
  await loadNear(at, R);
  if (tag !== importTag) return true;
  const street = normText((tidyAddr(info.addr).split(',')[0] || '').replace(/\b(jl|jln|jalan|no|gg|gang)\b\.?/gi, ' ').replace(/\d+\w*/g, ' '));
  const dLat = R / 111, dLng = R / 111 / Math.cos(at.lat * Math.PI / 180);
  const o = name ? ovt
    .filter(o => Math.abs(o.lat - at.lat) < dLat && Math.abs(o.lng - at.lng) < dLng && sameName(o.name, name))
    .map(o => ({ o, d: distKm(o, at), st: street.length > 3 && o.a.includes(street) }))
    .filter(c => c.d < R && (how === 'link' || c.st || c.d < 1))
    .sort((a, b) => (b.st - a.st) || (a.d - b.d))[0]?.o : null;
  if (o && how !== 'link') { at = { lat: o.lat, lng: o.lng }; how = 'data'; }
  $('fAddr').value = tidyAddr(info.addr) || o?.addr || '';
  // Kategori: jenis tempat dari Google dulu, lalu data tempat, lalu tebakan dari nama
  const cat = catFromType(gType) || o?.cat || catFromType(name);
  if (cat && !formCat()) drawFormCats(cat);
  setPick(at);
  $('coord').textContent = {
    link: 'Titik diambil dari link Google Maps. Geser pin kalau kurang pas.',
    data: 'Titik dari data tempat yang nama & alamatnya cocok. Cek lagi, geser pin kalau kurang pas.',
    addr: 'Link ini ngga bawa titik, jadi pin ditaruh di jalannya (dari alamat). Geser pin ke tempat persisnya ya.',
    area: 'Link ini ngga bawa titik, pin cuma di sekitar daerahnya. Geser pin ke tempat persisnya ya.'
  }[how];
  return true;
}

async function searchNow() {
  const q = $('fAddr').value.trim();
  if (!q) return;
  if (GMAPS_RE.test(q)) { $('fAddr').blur(); importLink(q); return; }
  if (busyTag) { ++importTag; setBusy(''); } // cari yang lain: batalin baca link
  clearTimeout(timer);
  ctrl?.abort();
  $('fAddr').blur();
  let n = 0;
  // Wilayah sekitar dulu; ngga ketemu persis = unduh wilayah sampai 25 km (sekali, lalu disimpan HP)
  let local = ovtSearch(q, 12);
  if (!local.length || local.loose) {
    $('coord').textContent = `Mencari sampai ${WIDE_KM} km…`;
    await loadWide();
    if ($('fAddr').value.trim() !== q) return;
    local = ovtSearch(q, 12);
  } else $('coord').textContent = 'Mencari…';
  if (local.length && !local.loose) { suggs = local; active = -1; n = local.length; }
  if (!n && GEOKEY) {
    try { suggs = await geoapifyLoose('search', q); active = -1; n = suggs.length; }
    catch (err) { console.warn(err); }
  }
  if (!n && gPlaces) {
    try { suggs = await googleText(q); active = -1; n = suggs.length; }
    catch (err) { console.warn(err); }
  }
  if (!n) n = await search(q, true);
  if (!n) {
    try { n = await searchNominatim(q); }
    catch { n = 0; }
  }
  if ((!n || suggs.loose) && local.length) { suggs = local; active = -1; n = local.length; }
  if (n === 1) choose(0);
  else if (n) {
    drawSugg();
    $('fAddr').focus();
    $('coord').textContent = looseMsg(q, suggs) || 'Pilih yang pas. Kalau ngga ada, ketuk peta atau geser pin.';
  }
  else $('coord').textContent = navigator.onLine
    ? 'Ngga ketemu. Coba kata lain (misal "GM Cikini Raya") atau ketuk peta.'
    : 'Lagi offline. Ketuk peta aja.';
}
$('btnSearch').addEventListener('click', searchNow);

$('fAddr').addEventListener('input', e => {
  clearTimeout(timer);
  const q = e.target.value.trim();
  // Tempel link Google Maps: langsung dibaca (tunggu sebentar, siapa tahu masih ngetik)
  if (GMAPS_RE.test(q)) { suggs = []; drawSugg(); timer = setTimeout(() => importLink(q), 250); return; }
  if (busyTag) { ++importTag; setBusy(''); } // ganti ngetik yang lain: batalin baca link
  if (q.length < 3) { suggs = []; drawSugg(); return; }
  timer = setTimeout(() => search(q), 350);
});

$('fAddr').addEventListener('keydown', e => {
  if (!suggs.length) {
    if (e.key === 'Enter') { e.preventDefault(); searchNow(); }
    return;
  }
  if (e.key === 'ArrowDown') { active = (active + 1) % suggs.length; drawSugg(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { active = (active - 1 + suggs.length) % suggs.length; drawSugg(); e.preventDefault(); }
  else if (e.key === 'Enter') { choose(active < 0 ? 0 : active); e.preventDefault(); }
  else if (e.key === 'Escape') { suggs = []; drawSugg(); }
});

// Pilih pakai click (bukan pointerdown), biar daftar bisa di-scroll pakai jari
$('sugg').addEventListener('mousedown', e => e.preventDefault()); // mouse: jangan blur input
$('sugg').addEventListener('click', e => {
  const li = e.target.closest('li[data-i]');
  if (li) choose(+li.dataset.i);
});

// Daftar tetap ada walau keyboard ditutup; hilang kalau ketuk di luar kotak cari
dlg.addEventListener('pointerdown', e => {
  if (suggs.length && !e.target.closest('.ac')) { suggs = []; drawSugg(); }
});

$('form').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('fName').value.trim();
  if (!picked) { $('coord').textContent = 'Pilih titik lokasinya dulu.'; return; }
  if (!name) { $('fName').focus(); return; }
  // Sama dengan aturan di server (supabase/): di luar ini ditolak, tempatnya bisa hilang pas sinkron
  if (picked.lat < -11.5 || picked.lat > 6.5 || picked.lng < 94 || picked.lng > 142) {
    $('coord').textContent = 'Titiknya di luar Indonesia. Geser pin ke lokasi tempatnya.';
    return;
  }
  // Kemungkinan dobel: tahan sekali, tunjukin peringatannya
  const dup = drawDup();
  if (dup && dupAck !== dup.p.id) {
    dupAck = dup.p.id;
    $('btnSave').textContent = 'Tetap simpan';
    const w = $('dup');
    w.scrollIntoView({ block: 'center', behavior: 'smooth' });
    w.classList.remove('shake'); void w.offsetWidth; w.classList.add('shake');
    return;
  }
  // Kategori baru sudah diketik tapi lupa tekan Tambah: pakai aja
  if (!$('newCatRow').hidden && $('fNewCat').value.trim()) addNewCat();
  const addr = $('fAddr').value.trim();
  const data = {
    name: name.slice(0, 80).trim(),
    note: $('fNote').value.trim().slice(0, 500).trim(),
    addr: GMAPS_RE.test(addr) ? '' : addr.slice(0, 200), // link yang gagal dibaca bukan alamat
    cat: formCat().slice(0, 30),
    status: fStatus,
    rating: fStatus === 'been' ? fRating : 0,
    price: fPrice,
    hours: formHours(),
    tags: fTags,
    added_by: $('fBy').value.trim().slice(0, 40),
    ...picked
  };
  if (data.added_by && !editingId) try { localStorage.setItem(BY_KEY, data.added_by); } catch {}
  let saved, before = null;
  const updated_at = new Date().toISOString();
  if (editingId) places = places.map(x => x.id === editingId ? (before = x, saved = { ...x, ...data, updated_at }) : x);
  // Baru, atau yang diedit keburu dihapus di HP lain: simpan sebagai tempat (lagi)
  if (!saved) places.push(saved = { id: editingId || newId(), visits: [], ...data, updated_at });
  save(); render(); close();
  if (!before) return queue(saved.id, { all: true });
  // Edit: kirim cuma kolom yang beneran diubah, biar isian HP lain di kolom lain ngga ketimpa
  // Simpan tanpa ubah apa-apa = konfirmasi infonya masih bener (cuma waktu diperbarui yang dikirim)
  const keys = changedKeys(before, saved, Object.keys(data));
  queue(saved.id, { keys: keys.length ? keys : ['updated_at'] });
});

// Sinkron Supabase (publik, tanpa login)
const CFG = window.APP_CONFIG || {};
const sb = CFG.supabaseUrl && CFG.supabaseKey && window.supabase
  ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: false } })
  : null;

// ===== Catatan error =====
// Error di HP pengguna dikirim ke tabel client_errors (lihat di dashboard Supabase).
// Maksimal 5 per buka app, pesan yang sama cuma sekali. Tabel belum ada = diam aja.
const APP_VER = '2026-12-24';
const LOCAL = /^(localhost|127\.|\[::1\]|.*\.localhost$|.*\.test$)/.test(location.hostname);
const sentErr = new Set();
let errOff = false;
function reportError(msg, src, stack) {
  if (!sb || LOCAL || errOff || sentErr.size >= 5 || !msg) return;
  msg = String(msg).slice(0, 500);
  if (sentErr.has(msg)) return;
  sentErr.add(msg);
  sb.from('client_errors').insert({
    msg, src: src ? String(src).slice(0, 300) : null, stack: stack ? String(stack).slice(0, 2000) : null,
    ua: navigator.userAgent.slice(0, 300), ver: APP_VER
  }).then(r => { if (r.error) errOff = true; }, () => {});
}
addEventListener('error', e => reportError(e.message, e.filename && `${e.filename}:${e.lineno}:${e.colno}`, e.error?.stack));
addEventListener('unhandledrejection', e => reportError(e.reason?.message || e.reason, 'promise', e.reason?.stack));

// ===== Statistik pengunjung =====
// Vercel Web Analytics: tanpa cookie, ngga nyimpan data pribadi.
// Nyalakan sekali di dashboard Vercel -> project -> Analytics -> Enable.
if (!LOCAL) {
  const s = document.createElement('script');
  s.defer = true; s.src = '/_vercel/insights/script.js';
  document.head.append(s);
}
let toastT = null;

// Dialog modal (form tambah dll.) ada di "top layer": toast di body ketutup & ngga bisa diklik.
// Jadi toast ikut pindah ke dialog yang terakhir dibuka, balik ke body kalau semua dialog ditutup.
const openDlgs = [];
function placeToast() {
  const t = $('toast'), host = openDlgs[openDlgs.length - 1] || document.body;
  if (t.parentNode !== host) host.append(t);
}
new MutationObserver(recs => {
  for (const { target: d } of recs) {
    if (d.tagName !== 'DIALOG') continue; // <details open> juga lewat sini
    const i = openDlgs.indexOf(d);
    if (i >= 0) openDlgs.splice(i, 1);
    if (d.open) openDlgs.push(d);
  }
  placeToast();
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });

function toast(msg, action) {
  const t = $('toast');
  placeToast();
  t.textContent = msg;
  t.classList.toggle('act', !!action);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.onclick = () => { t.classList.remove('show', 'act'); action.fn(); };
    t.append(b);
  }
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = action?.stay ? 0 : setTimeout(() => t.classList.remove('show', 'act'), action ? UNDO_MS : 2600);
}

// Hapus dengan undo: hapus di HP dulu, masuk antrean kirim setelah UNDO_MS
const UNDO_MS = 5000;
const pendingDel = new Map();

function delPlace(p) {
  if (!p) return;
  const idx = places.findIndex(x => x.id === p.id);
  places = places.filter(x => x.id !== p.id);
  save(); render();
  pendingDel.set(p.id, { p, idx, t: setTimeout(() => commitDel(p.id), UNDO_MS) });
  toast(`"${p.name}" dihapus.`, { label: 'Batal', fn: () => undoDel(p.id) });
}

function undoDel(id) {
  const d = pendingDel.get(id);
  if (!d) return;
  clearTimeout(d.t);
  pendingDel.delete(id);
  places.splice(Math.min(d.idx, places.length), 0, d.p);
  save(); render();
}

function commitDel(id) {
  const d = pendingDel.get(id);
  if (!d) return;
  clearTimeout(d.t);
  pendingDel.delete(id);
  queue(id, { del: true });
}

// Tab ditutup / pindah app: hapus yang masih nunggu langsung masuk antrean
addEventListener('pagehide', () => [...pendingDel.keys()].forEach(commitDel));

function newId() {
  return crypto.randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
}
const isUuid = id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

// Kolom tambahan, sesuai file SQL di folder supabase/ (urut tanggal).
// Server belum punya kolomnya? App tetap jalan, nilainya disimpan di HP dulu.
const BASE_COLS = ['id', 'name', 'note', 'addr', 'cat', 'lat', 'lng'];
const TIERS = [['status', 'rating', 'price'], ['hours', 'added_by'], ['tags', 'visits']];
const TIER_COLS = TIERS.flat();
const DEF = { name: '', note: '', addr: '', cat: '', status: '', rating: 0, price: 0, hours: '', added_by: '', tags: [], visits: [] };
const isEmpty = v => !v || (Array.isArray(v) && !v.length);
let level = TIERS.length; // berapa kelompok kolom tambahan yang sudah ada di server
const serverCols = () => [...BASE_COLS, ...TIERS.slice(0, level).flat()];
const isMissingCol = err => err && (err.code === '42703' || err.code === 'PGRST204');
function dropLevel() {
  level--;
  console.warn(`Kolom ${TIERS[level].join('/')} belum ada di Supabase. Disimpan di HP dulu.`);
}

const fromRow = r => {
  const p = { id: r.id, lat: r.lat, lng: r.lng, updated_at: r.updated_at || '' };
  for (const k in DEF) { const v = r[k] ?? DEF[k]; p[k] = Array.isArray(v) ? [...v] : v; }
  return p;
};
// Cuma kolom yang ada di server. Kolom tambahan yang kosong dikirim null (aturan cek di SQL).
function toRow(p, keys = serverCols()) {
  const cols = serverCols(), r = { updated_at: new Date().toISOString() };
  for (const k of keys) if (cols.includes(k)) r[k] = TIER_COLS.includes(k) ? (isEmpty(p[k]) ? null : p[k]) : (p[k] ?? '');
  return r;
}

// ===== Antrean kirim =====
// Tiap perubahan masuk antrean dulu (tersimpan di HP), baru dikirim.
// Offline / server error = tetap di antrean, dikirim ulang nanti.
// Pas tarik data server, isi antrean ditimpakan di atasnya, jadi perubahan di HP ngga ilang.
// Isi: id -> { all } semua kolom | { keys } cuma kolom yang berubah | { del } hapus. n = nomor versi.
const OUTBOX = KEY + ':out';
let outbox = {};
try { outbox = JSON.parse(localStorage.getItem(OUTBOX)) || {}; } catch { outbox = {}; }
const saveOutbox = () => { try { localStorage.setItem(OUTBOX, JSON.stringify(outbox)); } catch {} };

function queue(id, ch) {
  const o = outbox[id] || {};
  const n = (o.n || 0) + 1;
  outbox[id] = ch.del ? { del: true, n }
    : { all: !!(o.all || ch.all), keys: [...new Set([...(o.keys || []), ...(ch.keys || [])])], n };
  saveOutbox();
  flush();
}

// Kirim satu isi antrean: 'ok' | 'retry' (offline / server lagi error) | 'drop' (ditolak server)
async function send(id, o) {
  for (;;) {
    let res;
    if (o.del) res = await sb.from('places').delete().eq('id', id);
    else {
      const p = places.find(x => x.id === id);
      if (!p) return 'ok'; // sudah dihapus di HP
      if (o.all) res = await sb.from('places').upsert(toRow(p));
      else {
        // Cuma kolom yang berubah, biar ngga numpuk perubahan dari HP lain di kolom lain
        const row = toRow(p, o.keys);
        if (Object.keys(row).length < 2 && !o.keys.includes('updated_at')) return 'ok'; // kolomnya belum ada di server
        res = await sb.from('places').update(row).eq('id', id);
      }
    }
    if (!res.error) return 'ok';
    if (level > 0 && isMissingCol(res.error)) { dropLevel(); continue; }
    console.warn(res.error);
    return !res.status || res.status >= 500 || res.status === 408 || res.status === 429 ? 'retry' : 'drop';
  }
}

let flushing = false, flushAgain = false, warnedSync = false;
async function flush() {
  if (!sb) return;
  if (flushing) { flushAgain = true; return; }
  flushing = true;
  let dropped = false;
  try {
    do {
      flushAgain = false;
      for (const id of Object.keys(outbox)) {
        const o = outbox[id];
        const r = await send(id, o);
        if (r === 'retry') { syncLater(); return; }
        if (r === 'drop') {
          const name = places.find(x => x.id === id)?.name;
          toast(`Server nolak perubahan${name ? ` "${name}"` : ''}. Dibalikin ke data server.`);
          dropped = true;
        }
        if (outbox[id]?.n === o.n) { delete outbox[id]; saveOutbox(); }
      }
    } while (flushAgain);
    warnedSync = false;
  } finally {
    flushing = false;
    if (dropped && !pulling) setTimeout(pull, 300);
  }
}

function syncLater() {
  if (warnedSync) return;
  warnedSync = true;
  toast(navigator.onLine ? 'Gagal sinkron. Tersimpan di HP, nanti dikirim ulang.' : 'Lagi offline. Tersimpan di HP, dikirim pas online.');
}

// ===== Tarik data server =====
let pulling = false, pullLater = false, lastPull = 0;
async function pull() {
  if (!sb || pulling) return;
  if (dlg.open) { pullLater = true; return; } // jangan ganggu yang lagi isi form
  pulling = true; lastPull = Date.now();
  try {
    await flush();
    let res;
    for (;;) {
      res = await fetchAll();
      if (res.error && level > 0 && isMissingCol(res.error)) { dropLevel(); continue; }
      break;
    }
    if (res.error) { console.warn(res.error); return; } // offline: tetap pakai data di HP
    const mine = new Map(places.map(p => [p.id, p]));
    const later = []; // dikirim setelah daftar diganti
    let remote = res.data.map(fromRow).filter(r => !pendingDel.has(r.id) && !outbox[r.id]?.del);
    // Kolom yang belum ada di server: pertahankan nilai di HP
    const localOnly = TIERS.slice(level).flat();
    if (localOnly.length) remote.forEach(r => { const l = mine.get(r.id); if (l) localOnly.forEach(k => { r[k] = l[k] ?? DEF[k]; }); });
    syncNewCols(remote, mine, later);
    // Antrean yang belum terkirim menang atas data server
    for (const [id, o] of Object.entries(outbox)) {
      const l = mine.get(id);
      if (o.del || !l) continue;
      const i = remote.findIndex(r => r.id === id);
      if (i >= 0) remote[i] = o.all ? { ...l } : { ...remote[i], ...Object.fromEntries(o.keys.map(k => [k, l[k]])) };
      else if (o.all) remote.push({ ...l }); // belum sampai server
      // cuma ubah kolom tapi di server sudah ngga ada = dihapus di HP lain
    }
    migrateOnce(remote, later);
    if (JSON.stringify(remote) !== JSON.stringify(places)) {
      places = remote;
      save(); render();
    }
    later.forEach(([id, ch]) => queue(id, ch));
    focusMissing();
  } finally {
    pulling = false;
  }
}

// Supabase cuma kasih maks 1000 baris sekali minta: ambil per halaman sampai habis
const PAGE = 1000;
async function fetchAll() {
  const cols = [...serverCols(), 'updated_at'].join(','), rows = [];
  for (;;) {
    const res = await sb.from('places').select(cols, { count: 'exact' })
      .order('created_at').order('id').range(rows.length, rows.length + PAGE - 1);
    if (res.error) return res;
    rows.push(...res.data);
    const total = res.count ?? (res.data.length < PAGE ? rows.length : Infinity);
    if (!res.data.length || rows.length >= total) return { data: rows, error: null };
  }
}

// Kolom baru saja ada di server: kirim sekali nilai yang selama ini cuma di HP
function syncNewCols(remote, mine, later) {
  TIERS.slice(0, level).forEach((cols, t) => {
    const flag = KEY + ':extsync' + (t ? t + 1 : '');
    try { if (localStorage.getItem(flag) === '1') return; } catch { return; }
    remote.forEach(r => {
      const l = mine.get(r.id);
      if (l && cols.every(k => isEmpty(r[k])) && cols.some(k => !isEmpty(l[k]))) {
        cols.forEach(k => { r[k] = l[k]; });
        later.push([r.id, { keys: cols }]);
      }
    });
    try { localStorage.setItem(flag, '1'); } catch {}
  });
}

// Pertama kali sinkron di HP ini: upload tempat yang cuma ada di HP
function migrateOnce(remote, later) {
  try { if (localStorage.getItem(KEY + ':migrated') === '1') return; } catch { return; }
  const ids = new Set(remote.map(p => p.id));
  const local = places.filter(p => !ids.has(p.id) && !outbox[p.id]).map(p => isUuid(p.id) ? p : { ...p, id: newId() });
  if (local.length) {
    remote.push(...local);
    local.forEach(p => later.push([p.id, { all: true }]));
    toast(`${local.length} tempat dari device ini di-upload.`);
  }
  try { localStorage.setItem(KEY + ':migrated', '1'); } catch {}
}

if (sb) {
  // Sinkron langsung: ada perubahan di tabel (dari HP mana pun) -> tarik data.
  // Butuh SQL supabase/2026-12-24-jam-buka-realtime.sql. Belum dijalankan = ngga ada event,
  // tetap jalan lewat cek berkala tiap 20 detik.
  let rtLive = false, rtT = null;
  sb.channel('places-live')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'places' }, () => {
      rtLive = true;
      clearTimeout(rtT); rtT = setTimeout(pull, 400);
    })
    .subscribe();
  pull();
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pull(); });
  addEventListener('online', () => pull());
  dlg.addEventListener('close', () => { if (pullLater) { pullLater = false; pull(); } });
  // Realtime sudah terbukti jalan = cukup cek tiap 2 menit buat jaga-jaga
  setInterval(() => {
    if (document.visibilityState === 'visible' && Date.now() - lastPull >= (rtLive ? 120000 : 19000)) pull();
  }, 20000);
}

// PWA
// Android/Chrome: pakai prompt install bawaan. iPhone/iPad: ngga ada, jadi tampilkan petunjuk.
let installEvt = null;
const installed = () => navigator.standalone || matchMedia('(display-mode: standalone)').matches;
if (isIOS && !installed()) $('btnInstall').style.display = 'inline-flex';
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); installEvt = e;
  $('btnInstall').style.display = 'inline-flex';
});
$('btnInstall').addEventListener('click', async () => {
  if (installEvt) {
    installEvt.prompt();
    await installEvt.userChoice;
    installEvt = null; $('btnInstall').style.display = 'none';
  } else if (isIOS) $('idlg').showModal();
});
addEventListener('appinstalled', () => { $('btnInstall').style.display = 'none'; });
$('idlg').addEventListener('click', e => {
  if (e.target === $('idlg') || e.target.closest('[data-close]')) $('idlg').close();
});
if ('serviceWorker' in navigator) {
  // update(): cek versi service worker baru tiap buka (Safari iPhone kadang telat ngecek sendiri)
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {}));
  // Service worker baru ambil alih (habis update): muat ulang tile peta yang tadi gagal,
  // biar ngga perlu tutup-buka app dulu
  navigator.serviceWorker.addEventListener('controllerchange', () => tileLayers.forEach(l => l.redraw()));
}

// ===== Versi baru =====
// Tab yang dibiarin kebuka tetap jalan pakai kode lama walau app udah di-update (misal fix baru
// udah live tapi tab-nya belum dimuat ulang). Cek sidik file kode (ETag) tiap balik ke tab,
// tiap fokus, dan tiap 15 menit; kalau beda dari pas dibuka, tawarin muat ulang.
const CODE_FILES = ['app.js', 'lib.js', 'app.css'];
let codeTag = null, codeAt = 0;
async function checkUpdate(force) {
  if (!navigator.onLine || (!force && Date.now() - codeAt < 60000)) return;
  codeAt = Date.now();
  try {
    const tags = await Promise.all(CODE_FILES.map(f => fetch(f, { method: 'HEAD', cache: 'no-store' })
      .then(r => r.ok ? r.headers.get('etag') || r.headers.get('last-modified') || '' : '')));
    const v = tags.join('|');
    if (!tags.every(Boolean)) return;
    if (codeTag === null) { codeTag = v; return; }
    if (v !== codeTag) { // muncul lagi tiap cek, kalau toast-nya ketiban pesan lain
      toast('Ada versi baru app.', { label: 'Muat ulang', stay: true, fn: () => location.reload() });
    }
  } catch {}
}
addEventListener('load', () => checkUpdate(true));
addEventListener('focus', () => checkUpdate());
addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkUpdate(); });
setInterval(() => { if (document.visibilityState === 'visible') checkUpdate(true); }, 15 * 60000);

addEventListener('resize', () => map.invalidateSize());
// Status Buka/Tutup berubah seiring jam
setInterval(() => { if (document.visibilityState === 'visible') render(); }, 60000);
document.body.classList.add('dragging'); // posisi awal tanpa animasi
layoutSheet();
requestAnimationFrame(() => document.body.classList.remove('dragging'));
render();
if (!sb) focusMissing();

// ===== Dibuka dari luar =====
// ?add=1 / ?acak=1 = shortcut ikon app (tekan lama ikon di HP).
// ?text=…&url=… = tempat dibagikan dari app lain (misal Google Maps -> Bagikan -> Makan Dekat).
{
  const sp = new URLSearchParams(location.search);
  const shared = [sp.get('title'), sp.get('text'), sp.get('url')].filter(Boolean).join('\n').trim();
  if (shared || sp.has('add') || sp.has('acak')) history.replaceState(null, '', location.pathname);
  if (shared) {
    openForm();
    const link = GMAPS_RE.test(shared);
    $('fAddr').value = link ? shared : shared.split('\n')[0];
    setTimeout(() => link ? importLink(shared) : searchNow(), 300);
  } else if (sp.has('add')) openForm();
  else if (sp.has('acak')) setTimeout(roll, 600);
}
}
