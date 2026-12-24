"""
Backup tabel `places` di Supabase ke backup/places.json (dan balikin lagi kalau perlu).

Pakai:
    python scripts/backup_places.py                         # backup
    python scripts/backup_places.py --restore               # balikin dari backup/places.json
    python scripts/backup_places.py --restore file.json     # balikin dari file lain

Otomatis 2x seminggu lewat .github/workflows/backup.yml (sekalian bikin project
Supabase tetap aktif, biar ngga di-pause karena sepi).
Restore = upsert: tempat yang kehapus muncul lagi, yang masih ada ditimpa isi backup.
URL & key diambil dari config.js (key publik yang sama dengan yang dipakai app).
Cuma pakai library bawaan Python.
"""
import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'backup' / 'places.json'
PAGE = 1000


def config():
    src = (ROOT / 'config.js').read_text(encoding='utf-8')
    url = re.search(r"supabaseUrl:\s*'([^']+)'", src).group(1).rstrip('/')
    key = re.search(r"supabaseKey:\s*'([^']+)'", src).group(1)
    return url, key


def call(method, url, key, body=None, extra=None):
    headers = {'apikey': key, 'accept': 'application/json', **(extra or {})}
    data = None
    if body is not None:
        data = json.dumps(body).encode('utf-8')
        headers['content-type'] = 'application/json'
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=60) as r:
        raw = r.read()
        return json.loads(raw) if raw else None


def backup():
    base, key = config()
    rows = []
    while True:
        page = call('GET', f'{base}/rest/v1/places?select=*&order=created_at.asc,id.asc&limit={PAGE}&offset={len(rows)}', key)
        rows += page
        if len(page) < PAGE:
            break
    OUT.parent.mkdir(exist_ok=True)
    # Satu tempat per baris: diff di git gampang dibaca
    lines = [json.dumps(r, ensure_ascii=False, sort_keys=True) for r in rows]
    OUT.write_bytes(('[\n' + ',\n'.join(lines) + '\n]\n').encode('utf-8'))
    print(f'Backup {len(rows)} tempat ke {OUT}')


def restore(path):
    base, key = config()
    rows = json.loads(Path(path).read_text(encoding='utf-8'))
    for i in range(0, len(rows), 200):
        call('POST', f'{base}/rest/v1/places', key, rows[i:i + 200],
             {'prefer': 'resolution=merge-duplicates,return=minimal'})
    print(f'Balikin {len(rows)} tempat dari {path}')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--restore', nargs='?', const=str(OUT), help='file backup (default backup/places.json)')
    args = ap.parse_args()
    try:
        restore(args.restore) if args.restore else backup()
    except urllib.error.HTTPError as e:
        sys.exit(f'Gagal: HTTP {e.code} {e.read().decode("utf-8", "replace")[:300]}')
