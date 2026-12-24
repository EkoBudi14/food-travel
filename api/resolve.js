// Vercel Function: buka link pendek Google Maps (maps.app.goo.gl) jadi link panjang + titik koordinat.
// Browser ngga bisa ikutin redirect link pendek sendiri (diblokir CORS), jadi lewat sini.
// Pakai: GET /api/resolve?u=https://maps.app.goo.gl/xxxx  ->  { url, lat?, lng? }
// Cuma mau buka domain Google, biar ngga bisa dipakai buat buka situs lain.

const OK_HOST = h => h === 'maps.app.goo.gl' || h === 'goo.gl' || h === 'g.co' || /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h);
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const HAS_POINT = /!3d-?\d|@-?\d+\.\d+,-?\d+\.\d+|[?&](q|ll|query)=-?\d+\.\d+,/;

function send(res, code, body) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', code === 200 ? 'public, s-maxage=86400, max-age=3600' : 'no-store');
  res.end(JSON.stringify(body));
}

module.exports = async (req, res) => {
  let url;
  try { url = new URL(new URL(req.url, 'http://x').searchParams.get('u') || ''); } catch { return send(res, 400, { error: 'link ngga valid' }); }
  if (url.protocol !== 'https:' || !OK_HOST(url.hostname)) return send(res, 400, { error: 'bukan link Google Maps' });
  if (HAS_POINT.test(url.href)) return send(res, 200, { url: url.href });

  try {
    for (let hop = 0; hop < 6; hop++) {
      const r = await fetch(url, { redirect: 'manual', headers: { 'user-agent': UA, 'accept-language': 'id,en;q=0.8' } });
      const loc = r.headers.get('location');
      if (r.status >= 300 && r.status < 400 && loc) {
        let next = new URL(loc, url);
        // Halaman persetujuan cookie: link tujuannya ada di ?continue=
        if (next.hostname === 'consent.google.com' && next.searchParams.get('continue')) next = new URL(next.searchParams.get('continue'));
        url = next;
        if (url.protocol !== 'https:' || !OK_HOST(url.hostname) || HAS_POINT.test(url.href)) break;
        continue;
      }
      // Halaman akhir tanpa titik di link-nya (misal ?cid=…): cari di isi halaman
      if (r.ok && !HAS_POINT.test(url.href)) {
        const html = (await r.text()).slice(0, 3e6);
        const m = html.match(/center=(-?\d+\.\d+)(?:%2C|,)(-?\d+\.\d+)/) || html.match(/@(-?\d+\.\d{4,}),(-?\d+\.\d{4,})/);
        if (m) return send(res, 200, { url: url.href, lat: +m[1], lng: +m[2] });
      }
      break;
    }
    return send(res, 200, { url: url.href });
  } catch (err) {
    return send(res, 502, { error: 'gagal buka link' });
  }
};
