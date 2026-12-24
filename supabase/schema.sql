-- Skema lengkap database Makan Dekat (Supabase / Postgres).
-- Buat project Supabase BARU dari nol: jalankan file ini sekali (SQL Editor -> Run),
-- lalu 2026-12-24b-keamanan-tag-kunjungan.sql, lalu isi supabaseUrl & supabaseKey di config.js.
-- Project yang sudah jalan cukup jalankan file bertanggal di folder ini (urut tanggal).
--
-- Tanpa login: siapa pun yang buka app boleh baca, tambah, ubah, hapus tempat.
-- Pengamannya: batas isi kolom, rem spam, dan riwayat perubahan 90 hari (places_history)
-- yang cuma bisa dilihat dari dashboard.

create table if not exists public.places (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  note text default '',
  addr text default '',
  cat text default '',
  lat double precision not null,
  lng double precision not null,
  status text check (status in ('want', 'been')),
  rating smallint check (rating between 1 and 5),
  price smallint check (price between 1 and 3),
  hours text check (hours ~ '^(24j|[0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9])$'),
  added_by text check (char_length(added_by) <= 40),
  tags text[] check (cardinality(tags) <= 6 and tags <@ array['halal', 'nongkrong', 'parkir', 'delivery', 'keluarga', 'wifi']::text[]),
  visits date[] check (cardinality(visits) <= 400),
  user_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz default now(),
  constraint places_name_len check (char_length(name) between 1 and 80),
  constraint places_addr_len check (char_length(coalesce(addr, '')) <= 200),
  constraint places_note_len check (char_length(coalesce(note, '')) <= 500),
  constraint places_cat_len check (char_length(coalesce(cat, '')) <= 30),
  constraint places_in_indonesia check (lat between -11.5 and 6.5 and lng between 94 and 142)
);
create index if not exists places_created on public.places (created_at);

-- Akses publik lewat key publik (anon)
alter table public.places enable row level security;
drop policy if exists "publik baca" on public.places;
create policy "publik baca" on public.places for select to anon, authenticated using (true);
drop policy if exists "publik tambah" on public.places;
create policy "publik tambah" on public.places for insert to anon, authenticated with check (true);
drop policy if exists "publik ubah" on public.places;
create policy "publik ubah" on public.places for update to anon, authenticated using (true) with check (true);
drop policy if exists "publik hapus" on public.places;
create policy "publik hapus" on public.places for delete to anon, authenticated using (true);
grant select, insert, update, delete on public.places to anon, authenticated;

-- Sinkron langsung antar-HP
do $$
begin
  alter publication supabase_realtime add table public.places;
exception when duplicate_object or undefined_object then null;
end $$;

-- Lanjut jalankan juga 2026-12-24b-keamanan-tag-kunjungan.sql:
-- rem spam, riwayat perubahan (tong sampah), dan catatan error.
notify pgrst, 'reload schema';
