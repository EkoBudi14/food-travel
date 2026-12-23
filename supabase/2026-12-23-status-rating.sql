-- Status "Mau coba / Udah pernah", rating 1-5, dan harga 1-3 per tempat.
-- Jalankan sekali di Supabase: Dashboard -> SQL Editor -> New query -> Run.
alter table public.places
  add column if not exists status text check (status in ('want', 'been')),
  add column if not exists rating smallint check (rating between 1 and 5),
  add column if not exists price smallint check (price between 1 and 3);

-- Biar API langsung kenal kolom baru
notify pgrst, 'reload schema';
