"""
Bikin data/jkt/ dari Overture Maps (gratis, rilis baru tiap bulan).

Pakai:
    pip install duckdb
    python scripts/build_places.py              # rilis Overture terbaru
    python scripts/build_places.py --release 2026-12-16.0
    python scripts/build_places.py --force      # bikin ulang walau rilisnya sama
    python scripts/build_places.py --from-json data/places-jkt.json   # pecah file lama (tanpa DuckDB)

Otomatis: dicek tiap minggu lewat .github/workflows/update-places.yml, dipakai begitu ada rilis baru.

Isi: tempat makan & minum di kotak Jabodetabek (sama dengan AREA di app.js),
dipecah jadi GRID kotak biar HP cuma unduh wilayah sekitarnya:
    data/jkt/index.json   {v, area, grid, cats, tiles: {"i-j": jumlah}}
    data/jkt/i-j.json     {p: [[nama, lat, lng, alamat, kategori], ...]}
i = kolom dari barat (lng), j = baris dari selatan (lat).
Data © Overture Maps Foundation (CDLA-Permissive 2.0 / ODbL untuk bagian dari OpenStreetMap).
"""
import argparse
import json
import re
from pathlib import Path

# [minLng, minLat, maxLng, maxLat]: Jabodetabek. Samakan dengan AREA di app.js
AREA = [106.35, -6.80, 107.30, -5.90]
GRID = [16, 15]  # kolom x baris; satu kotak kira-kira 6.6 x 6.7 km
MIN_CONFIDENCE = 0.4
ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / 'data' / 'jkt'
INDEX = OUT_DIR / 'index.json'
LEGACY = ROOT / 'data' / 'places-jkt.json'  # format lama (satu file 5 MB), dihapus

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


def guess_cat(name, tax):
    n = name.lower()
    for pat, cat in NAME_RULES:
        if re.search(pat, n):
            return CATS.index(cat)
    if tax in TAX_RULES:
        return CATS.index(TAX_RULES[tax])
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

    # Sudah pakai rilis ini? Ngga usah ubah apa-apa (biar ngga ada commit kosong)
    if INDEX.exists() and not args.force:
        try:
            if json.loads(INDEX.read_text(encoding='utf-8')).get('v') == rel:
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

    write_tiles(rel, out)

if __name__ == '__main__':
    main()
