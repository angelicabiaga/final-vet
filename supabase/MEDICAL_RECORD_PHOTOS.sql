-- PawCruz: optional clinical photos on medical records (e.g. a skin
-- condition before and after treatment).
--
-- Only storage is needed: the list of photos on each record is saved inside
-- the existing medical_records.template_data JSON column
-- (template_data.photos), so no table or column changes and no existing
-- row is touched.
--
-- The bucket is PRIVATE: photos are never served from a public URL. The app
-- only shows them through short-lived signed links, generated when a vet or
-- staff member opens the record.
--
-- Like every other PawCruz table, the app signs users in with its own
-- session, not Supabase Auth, so the policy below grants the anon role
-- access to this one bucket; the app's screens decide who can open it.
--
-- Run once in the Supabase SQL editor. Safe to run again.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('medical-record-photos', 'medical-record-photos', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "medical_record_photos_storage_all" on storage.objects;
create policy "medical_record_photos_storage_all"
  on storage.objects
  for all
  to anon, authenticated
  using (bucket_id = 'medical-record-photos')
  with check (bucket_id = 'medical-record-photos');
