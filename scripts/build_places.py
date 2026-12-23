"""
Bikin data/places-jkt.json dari Overture Maps (gratis, update tiap bulan).

Pakai:
    pip install duckdb
    python scripts/build_places.py              # rilis Overture terbaru
    python scripts/build_places.py --release 2026-12-16.0
    python scripts/build_places.py --force      # bikin ulang walau rilisnya sama

Otomatis tiap bulan lewat .github/workflows/update-places.yml.

Isi file: tempat makan & minum di kotak DKI Jakarta (sama dengan AREA di index.html).
Data © Overture Maps Foundation (CDLA-Permissive 2.0 / ODbL untuk bagian dari OpenStreetMap).
"""
import argparse
import json
import re
from pathlib import Path

import duckdb

# [minLng, minLat, maxLng, maxLat]: samakan dengan AREA di index.html
AREA = [106.66, -6.38, 107.0, -6.07]
MIN_CONFIDENCE = 0.4
OUT = Path(__file__).resolve().parent.parent / 'data' / 'places-jkt.json'

# Kategori app (urutannya harus sama dengan CATS di index.html)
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
    a = re.sub(r',?\s*Daerah Khusus Ibukota( Jakarta)?\b', '', a)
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--release', help='misal 2026-12-16.0 (default: terbaru)')
    ap.add_argument('--force', action='store_true', help='tetap bikin ulang walau rilisnya sama')
    args = ap.parse_args()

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
    if OUT.exists() and not args.force:
        try:
            if json.loads(OUT.read_text(encoding='utf-8')).get('v') == rel:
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

    OUT.parent.mkdir(exist_ok=True)
    data = {'v': rel, 'area': AREA, 'cats': CATS, 'p': out}
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f'Tulis {len(out)} tempat ke {OUT} ({OUT.stat().st_size / 1e6:.1f} MB)')

    # Naikkan versi cache PWA, biar HP yang sudah install ikut dapat data baru
    sw = OUT.parent.parent / 'sw.js'
    src = sw.read_text(encoding='utf-8')
    m = re.search(r"makan-dekat-v(\d+)", src)
    if m:
        new = f'makan-dekat-v{int(m.group(1)) + 1}'
        sw.write_text(src.replace(m.group(0), new, 1), encoding='utf-8')
        print('Versi cache PWA:', new)


if __name__ == '__main__':
    main()
