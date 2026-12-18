-- Excipure supplier platform: file storage
--
-- One private bucket for every uploaded file. Paths:
--   suppliers/<supplier_id>/...   licences, SOPs, signatures, product documents
--   buyers/<buyer_id>/...         manufacturing licence, specifications, POs
--
-- Suppliers and buyers can upload to and read only their own folder.
-- Buyers never read supplier files directly: a download function checks the
-- product_documents policies, logs the download in document_downloads, and
-- returns a link that expires after a few minutes.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'documents',
  'documents',
  false,
  10485760,  -- 10 MB
  array['application/pdf', 'image/png', 'image/jpeg']
)
on conflict (id) do nothing;

create function public.owns_storage_folder(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case (storage.foldername(p_name))[1]
    when 'suppliers' then (storage.foldername(p_name))[2] = public.my_supplier_id()::text
    when 'buyers' then (storage.foldername(p_name))[2] = public.my_buyer_id()::text
    else false
  end;
$$;

create policy "Upload to own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'documents' and public.owns_storage_folder(name));

create policy "Read own folder or all as admin" on storage.objects
  for select to authenticated
  using (bucket_id = 'documents' and (public.owns_storage_folder(name) or public.is_admin()));

-- No update policy: a new version is uploaded to a new path, so a verified
-- file can never be overwritten. Files are kept as an audit trail; only
-- Excipure deletes them.
create policy "Admin deletes files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'documents' and public.is_admin());
