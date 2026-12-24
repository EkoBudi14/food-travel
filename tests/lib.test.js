// Tes fungsi murni di lib.js. Jalankan: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../lib.js');

test('esc: amankan HTML', () => {
  assert.equal(L.esc(`<b a="1">'&`), '&lt;b a=&quot;1&quot;&gt;&#39;&amp;');
  assert.equal(L.esc(null), '');
});

test('normText: huruf kecil, tanpa aksen & tanda baca', () => {
  assert.equal(L.normText('Café  Bakmi-GM!'), 'cafe bakmi gm');
  assert.equal(L.normText(''), '');
});

test('sameAsCat: catatan yang cuma ngulang kategori', () => {
  assert.equal(L.sameAsCat('Bakmi', 'Bakmi/Mie'), true);
  assert.equal(L.sameAsCat('', 'Sate'), true);
  assert.equal(L.sameAsCat('Pangsit goreng enak', 'Bakmi/Mie'), false);
});

test('distKm & fmt', () => {
  const monas = { lat: -6.1754, lng: 106.8272 }, gi = { lat: -6.1950, lng: 106.8230 };
  const d = L.distKm(monas, gi);
  assert.ok(d > 2.1 && d < 2.3, String(d));
  assert.equal(L.fmt(0.25), '250 m');
  assert.equal(L.fmt(2.345), '2.3 km');
});

test('openState: jam biasa, lewat tengah malam, 24 jam, kosong', () => {
  const at = (h, m) => new Date(2026, 11, 24, h, m);
  assert.equal(L.openState({ hours: '10:00-22:00' }, at(12, 0)).open, true);
  assert.equal(L.openState({ hours: '10:00-22:00' }, at(22, 0)).open, false);
  assert.equal(L.openState({ hours: '10:00-22:00' }, at(9, 59)).short, 'Tutup · buka 10.00');
  assert.equal(L.openState({ hours: '17:00-02:00' }, at(1, 30)).open, true);
  assert.equal(L.openState({ hours: '17:00-02:00' }, at(3, 0)).open, false);
  assert.equal(L.openState({ hours: '24j' }).open, true);
  assert.equal(L.openState({ hours: '' }), null);
  assert.equal(L.openState({}), null);
});

test('findDup: nama mirip & dekat = dobel, jauh/beda nama = bukan', () => {
  const places = [
    { id: 'a', name: 'Bakmi GM', lat: -6.155034, lng: 106.817724 },
    { id: 'b', name: 'Sate Khas Senayan', lat: -6.19, lng: 106.82 }
  ];
  const near = { lat: -6.1551, lng: 106.8178 };
  assert.equal(L.findDup(places, 'bakmi gm gajah mada', near).p.id, 'a');
  assert.equal(L.findDup(places, 'Bakmi GM', { lat: -6.30, lng: 106.80 }), null); // jauh
  assert.equal(L.findDup(places, 'Warteg Bahari', near), null); // beda nama
  assert.equal(L.findDup(places, 'Bakmi GM', near, 'a'), null); // lagi edit dirinya sendiri
  assert.equal(L.findDup(places, 'ba', near), null); // terlalu pendek
});

test('GMAPS_RE: kenal link Google Maps, tolak yang lain', () => {
  assert.ok(L.GMAPS_RE.test('https://maps.app.goo.gl/AbC123'));
  assert.ok(L.GMAPS_RE.test('cek ini https://www.google.com/maps/place/Monas/@-6.17,106.82,17z'));
  assert.ok(L.GMAPS_RE.test('https://maps.google.co.id/?q=-6.2,106.8'));
  assert.ok(!L.GMAPS_RE.test('https://example.com/maps/place/x'));
});

test('parseGmaps: titik persis !3d!4d menang atas @tengah-peta', () => {
  const u = 'https://www.google.com/maps/place/Bakmi+GM,+Jl.+Gajah+Mada+92/@-6.16,106.81,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d-6.155034!4d106.817724';
  assert.deepEqual(L.parseGmaps(u), { name: 'Bakmi GM', addr: 'Jl. Gajah Mada 92', lat: -6.155034, lng: 106.817724 });
});

test('parseGmaps: @lat,lng, ?q=lat,lng, ?query=nama', () => {
  assert.deepEqual(L.parseGmaps('https://www.google.com/maps/@-6.2,106.8,15z'), { lat: -6.2, lng: 106.8 });
  assert.deepEqual(L.parseGmaps('https://maps.google.com/?q=-6.21,106.84'), { lat: -6.21, lng: 106.84 });
  assert.deepEqual(L.parseGmaps('https://www.google.com/maps/search/?api=1&query=Sate+Senayan,+Jakarta'), { name: 'Sate Senayan' });
  assert.deepEqual(L.parseGmaps('bukan link'), {});
});

test('parseGmaps: nama dengan karakter persen rusak ngga bikin error', () => {
  assert.equal(L.parseGmaps('https://www.google.com/maps/place/Diskon+50%25/@-6.2,106.8,15z').name, 'Diskon 50%');
});

test('shareName: ambil nama dari teks bagikan Google Maps', () => {
  const link = 'https://maps.app.goo.gl/AbC123';
  assert.equal(L.shareName(`Bakmi GM - Gajah Mada\n${link}`, link), 'Bakmi GM - Gajah Mada');
  assert.equal(L.shareName(link, link), '');
});

test('changedKeys: cuma kolom yang beneran berubah', () => {
  const a = { name: 'A', rating: 4, tags: ['halal'], hours: '' };
  assert.deepEqual(L.changedKeys(a, { ...a }, Object.keys(a)), []);
  assert.deepEqual(L.changedKeys(a, { ...a, rating: 5, tags: ['halal', 'wifi'] }, Object.keys(a)), ['rating', 'tags']);
  assert.deepEqual(L.changedKeys({ x: null }, { x: undefined }, ['x']), []);
});

test('tanggal & kunjungan', () => {
  const now = new Date(2026, 11, 24, 23, 30);
  assert.equal(L.localDate(now), '2026-12-24');
  assert.equal(L.fmtDate('2026-12-24'), '24 Des 2026');
  assert.equal(L.daysAgo('2026-12-23', now), 1);
  assert.equal(L.daysAgo('2026-12-24T01:00:00', now), 0);
  assert.equal(L.agoText(0), 'hari ini');
  assert.equal(L.agoText(1), 'kemarin');
  assert.equal(L.agoText(10), '1 minggu lalu');
  assert.equal(L.agoText(95), '3 bulan lalu');
  assert.deepEqual(L.toggleVisit(['2026-12-20'], '2026-12-24'), ['2026-12-20', '2026-12-24']);
  assert.deepEqual(L.toggleVisit(['2026-12-20', '2026-12-24'], '2026-12-24'), ['2026-12-20']);
  assert.deepEqual(L.toggleVisit(null, '2026-12-24'), ['2026-12-24']);
  assert.equal(L.tagLabel('halal'), 'Halal');
});

test('parseGmaps: link baru dari app HP (ngga ada titik, cuma nama + alamat)', () => {
  const u = 'https://www.google.com/maps/place/Foresthree+Coffee+%26+Kitchen+Cilandak,+Jl.+Damai+Musyawarah+No.2,+RT.3%2FRW.3,+Pd.+Labu,+Kec.+Cilandak,+Kota+Jakarta+Selatan,+Daerah+Khusus+Ibukota+Jakarta+12450/data=!4m2!3m1!1s0x2e69efa807b2e753:0x3d4756667ae806a1!18m1!1e1?entry=gps&g_st=ac';
  const r = L.parseGmaps(u);
  assert.equal(r.name, 'Foresthree Coffee & Kitchen Cilandak');
  assert.equal(r.lat, undefined);
  assert.equal(L.tidyAddr(r.addr), 'Jl. Damai Musyawarah No.2, Pd. Labu, Cilandak, Jakarta Selatan, DKI Jakarta 12450');
});

test('tidyAddr: alamat biasa ngga diubah', () => {
  assert.equal(L.tidyAddr('Jl. Gajah Mada 92, Jakarta Pusat'), 'Jl. Gajah Mada 92, Jakarta Pusat');
  assert.equal(L.tidyAddr(''), '');
  assert.equal(L.tidyAddr(undefined), '');
});

test('addrFromGeo: hasil Geoapify jadi alamat pendek', () => {
  assert.equal(L.addrFromGeo({ name: 'Monumen Nasional', street: 'Jalan Denpasar II', housenumber: '46', suburb: 'Setiabudi',
    city: 'Jakarta Selatan', county: 'Jakarta Selatan', postcode: '12950', distance: 13 }), 'Jl. Denpasar II No.46, Setiabudi, Jakarta Selatan 12950');
  // POI terdekat 72 m: nomornya punya gedung lain, nama POI ngga dipakai
  assert.equal(L.addrFromGeo({ name: 'Hotel Indonesia Kempinski', street: 'Jalan Mohammad Husni Thamrin', housenumber: '1',
    suburb: 'Menteng', city: 'Jakarta Pusat', postcode: '10310', distance: 72 }), 'Jl. Mohammad Husni Thamrin, Menteng, Jakarta Pusat 10310');
  assert.equal(L.addrFromGeo({ street: 'Jalan Citra Niaga Raya', suburb: 'Kemang Pratama', city: 'Bekasi', county: 'Kota Bekasi' }),
    'Jl. Citra Niaga Raya, Kemang Pratama, Bekasi');
});

test('addrFromGeo: hasil Photon (RW dibuang), kosong = string kosong', () => {
  assert.equal(L.addrFromGeo({ street: 'Jalan Damai Musyawarah', locality: 'RW 03', district: 'Cilandak', city: 'Jakarta', postcode: '12450' }),
    'Jl. Damai Musyawarah, Cilandak, Jakarta 12450');
  assert.equal(L.addrFromGeo({ suburb: 'RW 05', city: 'Jakarta' }), 'Jakarta');
  assert.equal(L.addrFromGeo({}), '');
  assert.equal(L.addrFromGeo(null), '');
});

test('sameName: cabang sama vs cabang lain', () => {
  assert.equal(L.sameName('Foresthree Coffee & Kitchen Cilandak', 'Foresthree Cilandak'), true);
  assert.equal(L.sameName('Foresthree Coffee & Kitchen Cilandak', 'Foresthree Coffee Kemang Pratama'), false);
  assert.equal(L.sameName('KFC', 'KFC Fatmawati'), true);
  assert.equal(L.sameName('Bakmi GM', 'Bakmi Naga'), false);
  assert.equal(L.sameName('Kopi', 'Kopi Kenangan'), true);
  assert.equal(L.sameName('ab', 'ab'), false);
  assert.equal(L.sameName('Kemang Pratama', 'Foresthree Coffee Kemang Pratama'), false);
  assert.equal(L.sameName('Sate Khas Senayan', 'Sate Khas Senayan Kebon Sirih'), true);
  assert.equal(L.sameName('Bakmi GM Pasar Baru', 'Bakmi GM'), true);
});

test('catFromType: jenis tempat Google & nama', () => {
  assert.equal(L.catFromType('Kedai Kopi'), 'Kopi');
  assert.equal(L.catFromType('Restoran Makanan Laut'), 'Seafood');
  assert.equal(L.catFromType('Toko Kue'), 'Dessert');
  assert.equal(L.catFromType('Restoran Ayam Goreng'), 'Ayam');
  assert.equal(L.catFromType('Restoran Padang'), 'Nasi');
  assert.equal(L.catFromType('Coffee shop'), 'Kopi');
  assert.equal(L.catFromType('Restoran Indonesia'), '');
  assert.equal(L.catFromType('', 'Mie Ayam Pak Kumis'), 'Bakmi/Mie');
  assert.equal(L.catFromType('', 'Sate Ayam Madura'), 'Sate');
  assert.equal(L.catFromType('Restoran Jepang', 'Foresthree Coffee & Kitchen Cilandak'), 'Kopi');
  assert.equal(L.catFromType('', 'Kemiri Resto'), '');
});
