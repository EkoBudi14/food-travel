// Vercel Function: buka link pendek Google Maps (maps.app.goo.gl) jadi link panjang + titik koordinat.
// Browser ngga bisa ikutin redirect link pendek sendiri (diblokir CORS), jadi lewat sini.
// Pakai: GET /api/resolve?u=https://maps.app.goo.gl/xxxx  ->  { url, name?, addr?, type? }
// Cuma mau buka domain Google, biar ngga bisa dipakai buat buka situs lain.
//
// Catatan: link yang dibagikan dari app Google Maps di HP sekarang sering ngga bawa titik sama sekali,
// cuma nama + alamat (/maps/place/Nama,+Alamat/data=...) atau ?cid=. Titiknya juga ngga ada di halaman
// Google (dimuat lewat JavaScript). Angka koordinat yang ada di halaman itu tengah peta bawaan
// (misal Monas), BUKAN tempatnya, jadi jangan diambil. Titik dicari app dari alamatnya.

const OK_HOST = h => h === 'maps.app.goo.gl' || h === 'goo.gl' || h === 'g.co' || /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h);
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
// UA pembuat pratinjau link: Google ngasih og:title "Nama · Alamat" (dipakai buat link ?cid= dll)
const PREVIEW_UA = 'WhatsApp/2.24.1 A';
const HAS_POINT = /!3d-?\d|@-?\d+\.\d+,-?\d+\.\d+|[?&](q|ll|query)=-?\d+\.\d+,/;
const HAS_NAME = /\/maps\/(place|search)\/[^/]/;
const BUDGET = 8000; // ms total, biar HP ngga nunggu kelamaan

function send(res, code, body) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', code === 200 ? 'public, s-maxage=86400, max-age=3600' : 'no-store');
  res.end(JSON.stringify(body));
}

const unent = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// Ikutin redirect satu-satu (cuma ke domain Google). Hasil: { url, res } halaman terakhir.
async function follow(start, ua, deadline, stopAtPoint) {
  let url = start;
  for (let hop = 0; hop < 6; hop++) {
    const r = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.max(500, deadline - Date.now())),
      headers: { 'user-agent': ua, 'accept-language': 'id,en;q=0.8' }
    });
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) {
      r.body?.cancel().catch(() => {});
      let next = new URL(loc, url);
      // Halaman persetujuan cookie: link tujuannya ada di ?continue=
      if (next.hostname === 'consent.google.com' && next.searchParams.get('continue')) next = new URL(next.searchParams.get('continue'));
      if (next.protocol !== 'https:' || !OK_HOST(next.hostname)) return { url, res: null };
      url = next;
      if (stopAtPoint && HAS_POINT.test(url.href)) return { url, res: null };
      continue;
    }
    return { url, res: r };
  }
  return { url, res: null };
}

module.exports = async (req, res) => {
  let url;
  try { url = new URL(new URL(req.url, 'http://x').searchParams.get('u') || ''); } catch { return send(res, 400, { error: 'link ngga valid' }); }
  if (url.protocol !== 'https:' || !OK_HOST(url.hostname)) return send(res, 400, { error: 'bukan link Google Maps' });

  const deadline = Date.now() + BUDGET;
  const out = { url: url.href };
  if (!HAS_POINT.test(url.href)) {
    try {
      const hit = await follow(url, UA, deadline, true);
      hit.res?.body?.cancel().catch(() => {});
      url = hit.url;
      out.url = url.href;
    } catch {
      return send(res, 502, { error: 'gagal buka link' });
    }
  }

  // Pratinjau link (kayak di WhatsApp): og:title "Nama · Alamat", og:description "★★★★★ · Kedai Kopi".
  // Nama/alamat dipakai kalau link-nya ngga bawa nama (misal ?cid=); jenis tempat buat nebak kategori.
  try {
    // Link /maps/place/... dibuang parameter tambahannya (utm, g_ep, ...): pakai itu Google ngga ngasih jenis tempat
    const pv = HAS_NAME.test(url.pathname) ? new URL(url.origin + url.pathname) : url;
    const { res: r } = await follow(pv, PREVIEW_UA, deadline, false);
    if (r?.ok) {
      const html = (await r.text()).slice(0, 1e6);
      const meta = k => {
        const m = html.match(new RegExp(`<meta content="([^"]{1,400})" property="og:${k}"`)) || html.match(new RegExp(`property="og:${k}" content="([^"]{1,400})"`));
        return m ? unent(m[1]).trim() : '';
      };
      const [name, ...addr] = meta('title').split(' · ');
      if (name && name !== 'Google Maps' && !HAS_NAME.test(url.pathname)) {
        out.name = name.trim();
        if (addr.length) out.addr = addr.join(', ').trim();
      }
      const type = meta('description').split(' · ').map(t => t.trim()).find(t => t && !/[★☆]/.test(t));
      if (type && type.length <= 60 && !/google maps/i.test(type)) out.type = type;
    }
  } catch {} // pratinjau cuma bonus; link-nya tetap dikirim
  return send(res, 200, out);
};
