"""
Bikin data/jkt/ dari Overture Maps + Foursquare OS Places (dua-duanya gratis, rilis baru tiap bulan).

Pakai:
    pip install duckdb
    python scripts/build_places.py              # rilis terbaru
    python scripts/build_places.py --release 2026-12-16.0   # rilis Overture tertentu
    python scripts/build_places.py --force      # bikin ulang walau rilisnya sama
    python scripts/build_places.py --from-json data/places-jkt.json   # pecah file lama (tanpa DuckDB)

Foursquare butuh token dari https://places.foursquare.com/ (OS Places -> Access Data), umurnya maks 1 bulan.
Taruh di env FSQ_TOKEN (GitHub: secret FSQ_TOKEN) atau di file .env: FSQ_TOKEN=...
Tanpa token, atau tokennya mati: pakai salinan terakhir di scripts/fsq-jabo.json.gz, jadi tetap jalan.

Otomatis: dicek tiap minggu lewat .github/workflows/update-places.yml, dipakai begitu ada rilis baru.

Isi: tempat makan & minum di kotak Jabodetabek (sama dengan AREA di app.js),
dipecah jadi GRID kotak biar HP cuma unduh wilayah sekitarnya:
    data/jkt/index.json   {v, area, grid, cats, tiles: {"i-j": jumlah}}
    data/jkt/i-j.json     {p: [[nama, lat, lng, alamat, kategori], ...]}
i = kolom dari barat (lng), j = baris dari selatan (lat).
Dasarnya Overture. Dari Foursquare: tempat yang belum ada di Overture (dan masih dicek Foursquare
dalam 3 tahun terakhir), plus buang tempat Overture yang baru-baru ini ditandai tutup di Foursquare.
Data © Overture Maps Foundation (CDLA-Permissive 2.0 / ODbL untuk bagian dari OpenStreetMap)
dan © Foursquare Labs (FSQ OS Places, Apache 2.0, lihat licenses/foursquare-os-places.txt).
"""
import argparse
import base64
import gzip
import json
import math
import os
import re
import time
from datetime import date, timedelta
from pathlib import Path

# [minLng, minLat, maxLng, maxLat]: Jabodetabek. Samakan dengan AREA di app.js
AREA = [106.35, -6.80, 107.30, -5.90]
GRID = [16, 15]  # kolom x baris; satu kotak kira-kira 6.6 x 6.7 km
MIN_CONFIDENCE = 0.4
ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / 'data' / 'jkt'
INDEX = OUT_DIR / 'index.json'
LEGACY = ROOT / 'data' / 'places-jkt.json'  # format lama (satu file 5 MB), dihapus

# Foursquare OS Places (katalog Iceberg di Places Portal)
FSQ_ENDPOINT = 'https://catalog.h3-hub.foursquare.com/iceberg'
FSQ_TABLE = 'fsq.datasets.places_os'
FSQ_SNAPSHOT = ROOT / 'scripts' / 'fsq-jabo.json.gz'  # salinan terakhir, dipakai kalau token mati
FSQ_MAX_AGE_DAYS = 3 * 365  # terakhir dicek Foursquare lebih lama dari ini = dianggap basi
FSQ_SKIP = {'Karaoke Bar', 'Hookah Bar', 'Strip Club', 'Winery', 'Vineyard', 'Distillery', 'Meadery'}
FSQ_BAD_FLAGS = {'closed', 'doesnt_exist', 'delete', 'duplicate', 'inappropriate', 'privatevenue'}

# Kategori app (urutannya harus sama dengan CATS di app.js)
CATS = ['Bakmi/Mie', 'Nasi', 'Sate', 'Bakso', 'Ayam', 'Seafood', 'Kopi', 'Dessert', 'Lainnya']

# Tebak kategori app: dari nama dulu, lalu dari kategori Overture
NAME_RULES = [
    (r'\b(bakmi|bakmie|mie|mi ayam|mi|ramen|udon|kwetiau|kwetiaw|noodle)\b', 'Bakmi/Mie'),
    (r'\bsate\b', 'Sate'),
    (r'\bbakso\b', 'Bakso'),
    (r'\b(ayam|chicken|cfc|kfc)\b', 'Ayam'),
    (r'\b(seafood|ikan|kepiting|cumi|udang|crab|lobster|kerang)\b', 'Seafood'),
    (r'\b(kopi|coffee|kofi)\b', 'Kopi'),
    (r'\bnasi\b', 'Nasi'),
    (r'\b(martabak|es krim|ice cream|gelato|donut|cake|kue|bakery|roti|dessert)\b', 'Dessert'),
]
TAX_RULES = {
    'ramen_restaurant': 'Bakmi/Mie', 'noodles_restaurant': 'Bakmi/Mie',
    'chicken_restaurant': 'Ayam', 'chicken_wings_restaurant': 'Ayam',
    'seafood_restaurant': 'Seafood',
    'coffee_shop': 'Kopi', 'cafe': 'Kopi',
    'bakery': 'Dessert', 'dessert_shop': 'Dessert', 'ice_cream_shop': 'Dessert',
    'donut_shop': 'Dessert', 'cupcake_shop': 'Dessert', 'patisserie_cake_shop': 'Dessert',
}
SKIP_TAX = {'internet_cafe'}
# Kategori Foursquare -> app, dicocokkan ke ujung label ("... > Noodle Restaurant")
FSQ_RULES = [
    ('Indonesian Meatball', 'Bakso'), ('Satay', 'Sate'),
    ('Noodle', 'Bakmi/Mie'), ('Ramen', 'Bakmi/Mie'), ('Udon', 'Bakmi/Mie'), ('Soba', 'Bakmi/Mie'),
    ('Chicken', 'Ayam'), ('Wings Joint', 'Ayam'),
    ('Seafood', 'Seafood'), ('Fish and Chips', 'Seafood'),
    ('Coffee', 'Kopi'), ('Café', 'Kopi'), ('Tea Room', 'Kopi'),
    ('Bakery', 'Dessert'), ('Dessert', 'Dessert'), ('Ice Cream', 'Dessert'), ('Gelato', 'Dessert'),
    ('Donut', 'Dessert'), ('Cupcake', 'Dessert'), ('Pastry', 'Dessert'), ('Frozen Yogurt', 'Dessert'),
    ('Creperie', 'Dessert'), ('Waffle', 'Dessert'), ('Pie Shop', 'Dessert'),
]


def cat_from_name(name):
    n = name.lower()
    for pat, cat in NAME_RULES:
        if re.search(pat, n):
            return CATS.index(cat)
    return -1


def guess_cat(name, tax):
    c = cat_from_name(name)
    if c < 0 and tax in TAX_RULES:
        c = CATS.index(TAX_RULES[tax])
    return c


def fsq_cat(name, labels):
    c = cat_from_name(name)
    if c >= 0:
        return c
    for lab in labels or []:
        leaf = lab.rsplit(' > ', 1)[-1]
        for word, cat in FSQ_RULES:
            if word in leaf:
                return CATS.index(cat)
    return -1


def clean_addr(addr, loc):
    a = addr or ''
    a = re.sub(r'\bRT\.?\s*\d+\s*/\s*RW\.?\s*\d+,?\s*', '', a, flags=re.I)
    a = re.sub(r',?\s*Daerah Khusus (Ibukota|Jakarta)( Jakarta)?\b', '', a)
    a = re.sub(r',?\s*\b(Jawa Barat|West Java|Banten|DKI Jakarta)\b', '', a)
    a = re.sub(r',?\s*Indonesia\b', '', a)
    a = re.sub(r'\s*\b\d{5}\b', '', a)
    a = re.sub(r'\s*,\s*', ', ', a).strip(' ,')
    if loc and loc.lower() not in a.lower():
        a = f'{a}, {loc}' if a else loc
    if len(a) > 80:
        a = a[:80].rsplit(' ', 1)[0].rstrip(' ,') + '…'
    return a


def norm(s):
    return re.sub(r'[^a-z0-9]+', ' ', s.lower()).strip()


# Kata umum yang ngga membedakan satu tempat dengan lainnya
GENERIC = {'warung', 'rumah', 'makan', 'rm', 'resto', 'restoran', 'restaurant', 'cafe', 'kafe',
           'coffee', 'kopi', 'kedai', 'depot', 'the', 'dan', 'and', 'jl', 'jalan', 'cabang', 'branch'}


def similar(a, b, strict=False):
    """Nama a & b kemungkinan tempat yang sama? ("KFC" ~ "KFC Margonda", "Sate Padang" ~ "Sate Padang Ajo")
    strict: cuma nama sama persis, atau nama yang satu ada utuh di nama yang lain."""
    na, nb = norm(a), norm(b)
    if na == nb:
        return True
    if min(len(na), len(nb)) >= 4 and (f' {na} ' in f' {nb} ' or f' {nb} ' in f' {na} '):
        return True
    if strict:
        return False
    ta = {t for t in na.split() if t not in GENERIC and len(t) > 1}
    tb = {t for t in nb.split() if t not in GENERIC and len(t) > 1}
    return bool(ta and tb) and len(ta & tb) / len(ta | tb) >= 0.5


class Near:
    """Cari baris [nama, lat, lng, ...] di sekitar satu titik dengan cepat (kotak ~220 m)."""
    CELL = 0.002

    def __init__(self, rows=()):
        self.rows, self.cells = [], {}
        for r in rows:
            self.add(r)

    def add(self, r):
        self.cells.setdefault((int(r[1] // self.CELL), int(r[2] // self.CELL)), []).append(len(self.rows))
        self.rows.append(r)

    def around(self, lat, lng, meters):
        ci, cj = int(lat // self.CELL), int(lng // self.CELL)
        kx = 111320 * math.cos(math.radians(lat))
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for k in self.cells.get((ci + di, cj + dj), ()):
                    r = self.rows[k]
                    if math.hypot((r[1] - lat) * 110540, (r[2] - lng) * kx) <= meters:
                        yield k


def tile_of(lat, lng):
    x0, y0, x1, y1 = AREA
    nx, ny = GRID
    i = min(nx - 1, max(0, int((lng - x0) / (x1 - x0) * nx)))
    j = min(ny - 1, max(0, int((lat - y0) / (y1 - y0) * ny)))
    return f'{i}-{j}'


def dump(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')


def write_tiles(rel, out):
    """Tulis data/jkt/ dari daftar [nama, lat, lng, alamat, kategori]."""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    tiles = {}
    for row in out:
        tiles.setdefault(tile_of(row[1], row[2]), []).append(row)
    for old in OUT_DIR.glob('*.json'):
        old.unlink()
    for key, rows in sorted(tiles.items()):
        dump(OUT_DIR / f'{key}.json', {'p': rows})
    dump(INDEX, {'v': rel, 'area': AREA, 'grid': GRID, 'cats': CATS,
                 'tiles': {k: len(v) for k, v in sorted(tiles.items())}})
    if LEGACY.exists():
        LEGACY.unlink()
    size = sum(f.stat().st_size for f in OUT_DIR.glob('*.json'))
    biggest = max(f.stat().st_size for f in OUT_DIR.glob('*.json'))
    print(f'Tulis {len(out)} tempat ke {len(tiles)} wilayah di {OUT_DIR} '
          f'({size / 1e6:.1f} MB total, terbesar {biggest / 1e3:.0f} KB)')

    # Naikkan versi cache PWA, biar HP yang sudah install ikut dapat data baru
    sw = ROOT / 'sw.js'
    src = sw.read_text(encoding='utf-8')
    m = re.search(r"makan-dekat-v(\d+)", src)
    if m:
        new = f'makan-dekat-v{int(m.group(1)) + 1}'
        sw.write_bytes(src.replace(m.group(0), new, 1).encode('utf-8'))
        print('Versi cache PWA:', new)


def warn(msg):
    # ::warning:: muncul sebagai peringatan kuning di halaman GitHub Actions
    print(f'::warning::{msg}' if os.environ.get('GITHUB_ACTIONS') else f'PERINGATAN: {msg}')


def fsq_token():
    tok = os.environ.get('FSQ_TOKEN', '').strip()
    env = ROOT / '.env'
    if not tok and env.exists():
        for line in env.read_text(encoding='utf-8').splitlines():
            k, _, v = line.partition('=')
            if k.strip() == 'FSQ_TOKEN':
                tok = v.strip().strip('\'"')
    return tok


def token_days_left(tok):
    """Sisa umur token dalam hari (dibaca dari isi tokennya). None kalau ngga kebaca."""
    try:
        part = tok.split('.')[1]
        exp = json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))['exp']
        return (exp - time.time()) / 86400
    except (IndexError, KeyError, ValueError, TypeError):
        return None


def load_fsq():
    if not FSQ_SNAPSHOT.exists():
        return None
    with gzip.open(FSQ_SNAPSHOT, 'rt', encoding='utf-8') as f:
        return json.load(f)


def save_fsq(snap):
    raw = json.dumps(snap, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    with open(FSQ_SNAPSHOT, 'wb') as f, gzip.GzipFile(fileobj=f, mode='wb', mtime=0) as gz:
        gz.write(raw)  # mtime=0: isi sama -> file sama, jadi ngga ada commit kosong
    print(f'Simpan salinan Foursquare ({len(snap["open"])} buka, {len(snap["closed"])} tutup) '
          f'ke {FSQ_SNAPSHOT.name}, {FSQ_SNAPSHOT.stat().st_size / 1e6:.1f} MB')


def fetch_fsq(stored_v):
    """Tarik tempat makan Jabodetabek dari Foursquare OS Places.
    Balikin {v, open, closed}, atau None kalau ngga ada token, gagal, atau rilisnya masih sama."""
    tok = fsq_token()
    if not tok:
        print('FSQ_TOKEN ngga ada: pakai data Foursquare tersimpan.')
        return None
    left = token_days_left(tok)
    if left is not None and left <= 0:
        warn('Token Foursquare sudah kedaluwarsa. Bikin baru di places.foursquare.com '
             '(OS Places > Access Data), lalu ganti secret FSQ_TOKEN. Sementara pakai data tersimpan.')
        return None
    if left is not None and left < 8:
        warn(f'Token Foursquare habis {max(1, round(left))} hari lagi. Siapkan token baru '
             'di places.foursquare.com, lalu ganti secret FSQ_TOKEN.')
    if not re.fullmatch(r'[A-Za-z0-9._-]+', tok):
        warn('FSQ_TOKEN isinya aneh (harus token dari Places Portal), dilewati.')
        return None

    import duckdb
    con = duckdb.connect()  # koneksi sendiri, biar setelan S3 Overture ngga tercampur
    x0, y0, x1, y1 = AREA
    try:
        con.sql('INSTALL httpfs; LOAD httpfs; INSTALL iceberg; LOAD iceberg;')
        con.sql(f"CREATE SECRET fsq (TYPE ICEBERG, TOKEN '{tok}')")
        for attempt in range(3):  # internet kadang gagal cari alamat servernya, coba lagi
            try:
                con.sql(f"ATTACH 'places' AS fsq (TYPE ICEBERG, SECRET fsq, ENDPOINT '{FSQ_ENDPOINT}')")
                break
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(10)
        ts = con.sql(f"SELECT max(timestamp_ms) FROM iceberg_snapshots('{FSQ_TABLE}')").fetchall()[0][0]
        v = ts.strftime('%Y-%m-%d')
        print('Rilis Foursquare:', v)
        if v == stored_v:
            print('Salinan Foursquare sudah rilis terbaru.')
            return None
        rows = con.sql(f"""
            SELECT name, latitude, longitude, address, locality, date_refreshed, date_closed,
                   fsq_category_labels, unresolved_flags
            FROM {FSQ_TABLE}
            WHERE latitude BETWEEN {y0} AND {y1} AND longitude BETWEEN {x0} AND {x1}
              AND fsq_category_labels[1] LIKE 'Dining and Drinking%'
              AND name IS NOT NULL
        """).fetchall()
    except Exception as e:
        warn(f'Gagal ambil data Foursquare ({type(e).__name__}: {str(e).replace(tok, "***")[:300]}). '
             'Pakai data tersimpan.')
        return None
    print('Baris mentah Foursquare:', len(rows))

    cutoff = (date.today() - timedelta(days=FSQ_MAX_AGE_DAYS)).isoformat()
    open_, closed = [], []
    for name, lat, lng, addr, loc, refreshed, shut, labels, flags in rows:
        name = ' '.join(name.split())
        leaf = (labels or [''])[0].rsplit(' > ', 1)[-1]
        if not name or lat is None or lng is None or leaf in FSQ_SKIP:
            continue
        lat, lng = round(lat, 5), round(lng, 5)
        if shut:
            if shut >= cutoff:  # cuma yang tutupnya baru-baru ini, yang lama mungkin sudah buka lagi
                closed.append([name, lat, lng, shut])
            continue
        if (refreshed or '') < cutoff or FSQ_BAD_FLAGS & set(flags or ()):
            continue
        open_.append([name, lat, lng, clean_addr(addr, loc), fsq_cat(name, labels), refreshed])
    return {'v': v, 'open': open_, 'closed': closed}


def merge_fsq(out, snap):
    """Gabung Foursquare ke daftar Overture (out). Balikin daftar baru."""
    cutoff = (date.today() - timedelta(days=FSQ_MAX_AGE_DAYS)).isoformat()
    fresh = [r for r in snap['open'] if r[5] >= cutoff]  # salinan lama: yang sudah basi ikut dibuang
    ovt, fsq = Near(out), Near(fresh)

    # 1. Tempat Overture yang baru ditutup di Foursquare dibuang,
    #    kecuali Foursquare juga punya yang masih buka dengan nama mirip di situ (pindah / buka lagi).
    #    Di sini namanya harus benar-benar sama (strict), biar ngga salah buang tempat yang masih buka.
    drop = set()
    for name, lat, lng, shut in snap['closed']:
        if shut < cutoff or any(similar(name, fresh[k][0]) for k in fsq.around(lat, lng, 100)):
            continue
        drop.update(k for k in ovt.around(lat, lng, 60) if similar(name, out[k][0], strict=True))

    # 2. Tempat Foursquare yang belum ada di Overture (ngga ada nama mirip dalam 120 m) ditambah.
    #    Yang sudah ada: alamat/kategori Overture yang kosong dilengkapi.
    added = Near()
    filled = 0
    for name, lat, lng, addr, cat, _ in fresh:
        same = [k for k in ovt.around(lat, lng, 120) if similar(name, out[k][0])]
        if same:
            r = out[same[0]]
            if (not r[3] and addr) or (r[4] < 0 <= cat):
                filled += 1
            r[3] = r[3] or addr
            r[4] = cat if r[4] < 0 else r[4]
            continue
        if any(similar(name, added.rows[k][0]) for k in added.around(lat, lng, 120)):
            continue  # dobel sesama Foursquare
        added.add([name, lat, lng, addr, cat])
    print(f'Foursquare: +{len(added.rows)} tempat baru, {len(drop)} tempat tutup dibuang, '
          f'{filled} alamat/kategori dilengkapi')
    return [r for k, r in enumerate(out) if k not in drop] + added.rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--release', help='misal 2026-12-16.0 (default: terbaru)')
    ap.add_argument('--force', action='store_true', help='tetap bikin ulang walau rilisnya sama')
    ap.add_argument('--from-json', type=Path, help='pecah file format lama, tanpa unduh Overture')
    args = ap.parse_args()

    if args.from_json:
        d = json.loads(args.from_json.read_text(encoding='utf-8'))
        write_tiles(d['v'], d['p'])
        return

    stored = load_fsq()
    fresh = fetch_fsq(stored and stored['v'])
    snap = fresh or stored

    import duckdb
    con = duckdb.connect()
    con.sql("INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2';")
    rel = args.release
    if not rel:
        rels = con.sql("SELECT DISTINCT regexp_extract(file, 'release/([^/]+)/', 1) r "
                       "FROM glob('s3://overturemaps-us-west-2/release/*/theme=places/type=place/part-00000*') "
                       "ORDER BY r DESC").fetchall()
        rel = rels[0][0]
    print('Rilis Overture:', rel)
    ver = f"{rel}+fsq-{snap['v']}" if snap else rel

    # Sudah pakai rilis ini? Ngga usah ubah apa-apa (biar ngga ada commit kosong)
    if INDEX.exists() and not args.force:
        try:
            if json.loads(INDEX.read_text(encoding='utf-8')).get('v') == ver:
                print('Data sudah rilis terbaru, ngga ada yang diubah.')
                return
        except ValueError:
            pass

    x0, y0, x1, y1 = AREA
    rows = con.sql(f"""
        SELECT names.primary AS name, taxonomy.primary AS tax, confidence AS c,
               addresses[1].freeform AS addr, addresses[1].locality AS loc,
               (bbox.ymin + bbox.ymax) / 2 AS lat, (bbox.xmin + bbox.xmax) / 2 AS lng
        FROM read_parquet('s3://overturemaps-us-west-2/release/{rel}/theme=places/type=place/*', hive_partitioning=1)
        WHERE bbox.xmin BETWEEN {x0} AND {x1} AND bbox.ymin BETWEEN {y0} AND {y1}
          AND taxonomy.hierarchy[1] = 'food_and_drink'
          AND confidence >= {MIN_CONFIDENCE}
          -- Yang ditandai tutup (sementara/permanen) dibuang. Kosong = belum ada info, tetap dipakai.
          AND coalesce(operating_status, 'open') = 'open'
          AND names.primary IS NOT NULL
        ORDER BY confidence DESC
    """).fetchall()
    print('Baris mentah:', len(rows))

    # Gabung yang dobel: nama sama dalam ±100 m, ambil yang paling yakin (sudah urut confidence)
    seen, out = set(), []
    for name, tax, c, addr, loc, lat, lng in rows:
        if tax in SKIP_TAX:
            continue
        name = ' '.join(name.split())
        key = (norm(name), round(lat, 3), round(lng, 3))
        if key in seen:
            continue
        seen.add(key)
        out.append([name, round(lat, 5), round(lng, 5), clean_addr(addr, loc), guess_cat(name, tax)])

    if snap:
        out = merge_fsq(out, snap)
    write_tiles(ver, out)
    if fresh:
        save_fsq(fresh)

if __name__ == '__main__':
    main()
