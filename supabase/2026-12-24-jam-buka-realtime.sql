-- Jam buka + "direkomen oleh", dan sinkron langsung antar-HP (Realtime).
-- Jalankan sekali di Supabase: Dashboard -> SQL Editor -> New query -> Run.
-- Belum dijalankan? App tetap jalan: jam buka & perekomen disimpan di HP dulu,
-- dan sinkron lewat cek berkala tiap 20 detik.

-- hours: '24j' atau 'HH:MM-HH:MM' (boleh lewat tengah malam, misal 17:00-02:00)
alter table public.places
  add column if not exists hours text check (hours ~ '^(24j|[0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9])$'),
  add column if not exists added_by text check (char_length(added_by) <= 40);

-- Kirim perubahan tabel places ke semua HP yang lagi buka app
do $$
begin
  alter publication supabase_realtime add table public.places;
exception when duplicate_object or undefined_object then null;
end $$;

-- Biar API langsung kenal kolom baru
notify pgrst, 'reload schema';
