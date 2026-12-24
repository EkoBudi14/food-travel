-- Keamanan data + tag + riwayat kunjungan + catatan error dari HP.
-- Jalankan sekali di Supabase: Dashboard -> SQL Editor -> New query -> Run.
-- Aman dijalankan ulang. Belum dijalankan? App tetap jalan: tag & kunjungan disimpan di HP dulu.

-- ===== 1. Batas isi kolom (anti spam / data aneh) =====
-- NOT VALID = cuma data baru yang dicek, data lama ngga diganggu.
alter table public.places
  drop constraint if exists places_name_len,
  add constraint places_name_len check (char_length(name) between 1 and 80) not valid,
  drop constraint if exists places_addr_len,
  add constraint places_addr_len check (char_length(coalesce(addr, '')) <= 200) not valid,
  drop constraint if exists places_note_len,
  add constraint places_note_len check (char_length(coalesce(note, '')) <= 500) not valid,
  drop constraint if exists places_cat_len,
  add constraint places_cat_len check (char_length(coalesce(cat, '')) <= 30) not valid,
  drop constraint if exists places_in_indonesia,
  add constraint places_in_indonesia check (lat between -11.5 and 6.5 and lng between 94 and 142) not valid;

-- ===== 2. Tag & riwayat kunjungan =====
alter table public.places
  add column if not exists tags text[]
    check (cardinality(tags) <= 6 and tags <@ array['halal', 'nongkrong', 'parkir', 'delivery', 'keluarga', 'wifi']::text[]),
  add column if not exists visits date[]
    check (cardinality(visits) <= 400);

-- ===== 3. Rem tempat baru kebanyakan (spam massal) =====
create or replace function public.places_rate_limit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Upsert tempat yang sudah ada (edit / restore backup) ngga dihitung
  if exists (select 1 from public.places where id = new.id) then return new; end if;
  if (select count(*) from public.places where created_at > now() - interval '10 minutes') >= 60 then
    raise exception 'Kebanyakan tempat baru dalam 10 menit. Coba lagi nanti.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.places) >= 5000 then
    raise exception 'Batas jumlah tempat (5000) tercapai.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists places_rate_limit on public.places;
create trigger places_rate_limit before insert on public.places
  for each row execute function public.places_rate_limit();

-- ===== 4. Riwayat perubahan (tong sampah) =====
-- Tiap edit & hapus, versi lamanya disimpan 90 hari. Cuma bisa dilihat dari dashboard,
-- app & orang luar ngga bisa baca/ubah.
-- Balikin tempat yang kehapus/kerusak (ganti ID-nya):
--   select at, action, old from places_history where place_id = 'ID' order by at desc;
--   insert into places select * from jsonb_populate_record(null::places,
--     (select old from places_history where place_id = 'ID' order by at desc limit 1))
--   on conflict (id) do update set name = excluded.name, note = excluded.note, addr = excluded.addr,
--     cat = excluded.cat, lat = excluded.lat, lng = excluded.lng;
create table if not exists public.places_history (
  id bigint generated always as identity primary key,
  place_id uuid not null,
  action text not null,
  old jsonb not null,
  at timestamptz not null default now()
);
create index if not exists places_history_place on public.places_history (place_id, at desc);
alter table public.places_history enable row level security;
revoke all on public.places_history from anon, authenticated;

create or replace function public.places_keep_history() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.places_history (place_id, action, old) values (old.id, lower(tg_op), to_jsonb(old));
  if random() < 0.01 then delete from public.places_history where at < now() - interval '90 days'; end if;
  return null;
end $$;
drop trigger if exists places_keep_history on public.places;
create trigger places_keep_history after update or delete on public.places
  for each row execute function public.places_keep_history();

-- ===== 5. Catatan error dari HP pengguna =====
-- Lihat di Dashboard -> Table Editor -> client_errors. Disimpan 30 hari.
create table if not exists public.client_errors (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  msg text not null check (char_length(msg) <= 500),
  src text check (char_length(src) <= 300),
  stack text check (char_length(stack) <= 2000),
  ua text check (char_length(ua) <= 300),
  ver text check (char_length(ver) <= 40)
);
alter table public.client_errors enable row level security;
drop policy if exists "HP boleh kirim error" on public.client_errors;
create policy "HP boleh kirim error" on public.client_errors for insert to anon, authenticated with check (true);
grant insert on public.client_errors to anon, authenticated;

create or replace function public.client_errors_limit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.client_errors where at > now() - interval '1 minute') >= 30 then return null; end if;
  if random() < 0.02 then delete from public.client_errors where at < now() - interval '30 days'; end if;
  return new;
end $$;
drop trigger if exists client_errors_limit on public.client_errors;
create trigger client_errors_limit before insert on public.client_errors
  for each row execute function public.client_errors_limit();

-- Biar API langsung kenal kolom & tabel baru
notify pgrst, 'reload schema';
