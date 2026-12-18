-- Excipure supplier platform: core schema
-- Source: "Excipure Platform Fields" draft v0.1 (24 Oct 2026), sections 1-12.
--
-- Business decisions enforced here (agreed 24 Oct 2026):
--   1. Supplier names are visible to verified buyers only. The public catalog
--      (public_catalog view) shows product, grade and city/state, never the name.
--   2. Only manufacturers and authorised importers can register as suppliers.
--   3. Verified badge minimum: GST, manufacturing licence (wholesale drug licence
--      for importers), signed quality questionnaire; per product COA,
--      specification and SDS (plus TSE/BSE for animal-source materials).
--   4. Buyers need a verified manufacturing licence to see supplier documents.
--   5. Default commission for suppliers who invoice directly: 3%.
--
-- Visibility rule of thumb: columns buyers must never see (PAN, bank details,
-- prices, commission) live in separate tables, because row level security
-- works per row, not per column.


-- =========================================================================
-- Types
-- =========================================================================

create type public.user_role as enum ('supplier', 'buyer', 'admin');

create type public.review_status as enum (
  'draft', 'submitted', 'under_review', 'verified',
  'changes_requested', 'rejected', 'suspended'
);

create type public.constitution as enum (
  'pvt_ltd', 'public_ltd', 'llp', 'partnership', 'proprietorship'
);

create type public.business_type as enum (
  'manufacturer', 'importer', 'distributor', 'repacker'
);

create type public.site_type as enum ('manufacturing', 'warehouse', 'both');

create type public.storage_condition as enum (
  'cold_2_8c', 'cool_8_15c', 'controlled_15_25c', 'ambient_above_25c', 'other'
);

create type public.licence_type as enum (
  'drug_manufacturing',   -- Form 25 / 28
  'wholesale_drug',       -- Form 20B / 21B
  'who_gmp_copp',
  'schedule_m',
  'excipact_ipec',
  'iso_9001',
  'iso_22000_fssc',
  'fssai',
  'halal',
  'kosher',
  'other'
);

create type public.pharma_grade as enum (
  'ip', 'bp', 'usp_nf', 'ph_eur', 'jp', 'food_fcc', 'cosmetic'
);

create type public.material_type as enum (
  'api', 'excipient', 'colour', 'flavour', 'solvent', 'vitamin', 'other'
);

create type public.material_source as enum (
  'plant', 'animal', 'mineral', 'synthetic', 'fermentation'
);

create type public.document_type as enum (
  'coa',
  'specification',
  'sds',
  'tds',
  'method_of_analysis',
  'stability_summary',
  'residual_solvents',     -- ICH Q3C
  'elemental_impurities',  -- ICH Q3D
  'nitrosamine_risk',
  'tse_bse',
  'allergen',
  'gmo',
  'halal_kosher',
  'dmf_cep',
  'process_flow',
  'label_sample'
);

create type public.document_visibility as enum (
  'public', 'verified_buyers', 'after_order', 'internal'
);

create type public.invoicing_route as enum ('via_excipure', 'direct_commission');

create type public.listing_status as enum ('draft', 'submitted', 'live', 'paused');

create type public.buyer_type as enum (
  'formulation', 'api', 'nutraceutical', 'cosmetic', 'food', 'trader', 'research'
);

create type public.enquiry_status as enum (
  'new', 'quoting', 'quoted', 'accepted', 'ordered', 'closed'
);

create type public.order_status as enum ('confirmed', 'dispatched', 'delivered', 'cancelled');

create type public.verification_entity as enum (
  'supplier', 'licence', 'questionnaire', 'document', 'listing', 'buyer'
);

create type public.verification_method as enum (
  'gst_portal', 'mca_portal', 'state_fda_cdsco', 'call_issuing_office',
  'site_audit', 'document_review'
);

create type public.verification_result as enum ('verified', 'changes_requested', 'rejected');


-- =========================================================================
-- Shared trigger: updated_at
-- =========================================================================

create function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;


-- =========================================================================
-- 1. Accounts (one profile per login)
-- =========================================================================

create table public.profiles (
  id                 uuid primary key references auth.users (id) on delete cascade,
  role               public.user_role not null,
  full_name          text not null,
  designation        text,
  phone              text,
  phone_verified_at  timestamptz,
  supplier_id        uuid,
  buyer_id           uuid,
  terms_version      text,
  terms_accepted_at  timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (supplier_id is null or buyer_id is null)
);


-- =========================================================================
-- 2. Supplier company
-- =========================================================================

create table public.suppliers (
  id                  uuid primary key default gen_random_uuid(),
  legal_name          text not null,
  trade_name          text,
  constitution        public.constitution not null,
  business_types      public.business_type[] not null,
  gstin               text not null unique
                      check (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  registered_address  text not null,
  city                text not null,
  state               text not null,
  pincode             text not null check (pincode ~ '^[1-9][0-9]{5}$'),
  year_established    int check (year_established between 1800 and 2100),
  employee_count      int not null check (employee_count >= 0),       -- QA007 Q7
  website             text,
  org_chart_path      text,                                            -- QA007 Q5
  qa_head_name        text not null,
  qa_head_email       text not null,
  qa_head_phone       text not null,
  status              public.review_status not null default 'draft',
  review_note         text,
  verified_at         timestamptz,
  created_by          uuid not null default auth.uid() references auth.users (id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  -- Decision 2
  constraint suppliers_manufacturer_or_importer
    check (business_types && array['manufacturer', 'importer']::public.business_type[])
);

-- Never shown to buyers.
create table public.supplier_private (
  supplier_id          uuid primary key references public.suppliers (id) on delete cascade,
  pan                  text check (pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  cin_llpin            text,
  sales_contact_name   text,
  sales_contact_email  text,
  sales_contact_phone  text,
  updated_at           timestamptz not null default now()
);

-- Section 7: between Excipure and the supplier only.
create table public.supplier_commercial (
  supplier_id                 uuid primary key references public.suppliers (id) on delete cascade,
  agreement_path              text,
  agreement_signed_on         date,
  invoicing_route             public.invoicing_route not null default 'via_excipure',
  authorisation_letter_path   text,
  authorisation_territory     text,
  authorisation_valid_until   date,
  commission_rate             numeric(5, 2) not null default 3.00   -- Decision 5
                              check (commission_rate between 0 and 20),
  payment_terms               text,
  bank_account_name           text,
  bank_account_number         text,
  bank_ifsc                   text check (bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  cancelled_cheque_path       text,
  updated_at                  timestamptz not null default now()
);


-- =========================================================================
-- 3. Sites
-- =========================================================================

create table public.supplier_sites (
  id                      uuid primary key default gen_random_uuid(),
  supplier_id             uuid not null references public.suppliers (id) on delete cascade,
  name                    text not null,                               -- QA007 Q6
  site_type               public.site_type not null,
  address                 text not null,                               -- QA007 Q1
  city                    text not null,
  state                   text not null,
  pincode                 text not null check (pincode ~ '^[1-9][0-9]{5}$'),
  storage_condition       public.storage_condition not null,           -- QA007 Q9
  storage_condition_note  text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (id, supplier_id)
);


-- =========================================================================
-- 4. Licences and certificates
-- =========================================================================

create table public.licences (
  id                  uuid primary key default gen_random_uuid(),
  supplier_id         uuid not null references public.suppliers (id) on delete cascade,
  site_id             uuid not null,
  licence_type        public.licence_type not null,                    -- QA007 Q4
  licence_type_note   text,
  number              text not null,                                   -- QA007 Q4
  issuing_authority   text not null,
  issue_date          date not null,
  valid_until         date,
  file_path           text not null,
  status              public.review_status not null default 'submitted',
  review_note         text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  foreign key (site_id, supplier_id) references public.supplier_sites (id, supplier_id),
  check (valid_until is null or valid_until > issue_date),
  check (licence_type <> 'other' or licence_type_note is not null)
);


-- =========================================================================
-- 5 + 6. Quality questionnaire and signed declaration
-- A signed questionnaire is never edited: new answers mean a new row, and the
-- previous one stays as history (is_current = false).
-- =========================================================================

create table public.quality_questionnaires (
  id                         uuid primary key default gen_random_uuid(),
  supplier_id                uuid not null references public.suppliers (id) on delete cascade,
  temp_rh_monitored          boolean not null,   -- Q10
  temp_rh_sop_path           text,
  excursion_procedure        boolean not null,   -- Q11
  excursion_sop_path         text,
  stored_on_pallets          boolean not null,   -- Q12
  storage_method_note        text,
  pest_control               boolean not null,   -- Q13
  pest_control_path          text,
  mixup_prevention           boolean not null,   -- Q14
  mixup_sop_path             text,
  complaint_procedure        boolean not null,   -- Q15
  complaint_sop_path         text,
  status_identification      text not null,      -- Q16
  rejected_area              boolean not null,   -- Q17
  repackaging                boolean not null,   -- Q8
  repackaging_details        text,
  notifies_changes           boolean not null,
  recall_procedure           boolean not null,
  recall_sop_path            text,
  last_inspection_authority  text,
  last_inspection_date       date,
  open_to_audits             boolean not null,
  signatory_name             text not null,
  signatory_designation      text not null,
  signature_path             text not null,
  seal_path                  text,
  declaration_accepted       boolean not null check (declaration_accepted),
  signed_at                  timestamptz not null default now(),
  generated_pdf_path         text,
  is_current                 boolean not null default true,
  status                     public.review_status not null default 'submitted',
  review_note                text,
  created_at                 timestamptz not null default now(),
  check (stored_on_pallets or storage_method_note is not null),
  check (not repackaging or repackaging_details is not null)
);

create unique index quality_questionnaires_one_current
  on public.quality_questionnaires (supplier_id) where is_current;


-- =========================================================================
-- 8. Product catalog and supplier listings
-- =========================================================================

-- Master list. Suppliers pick from it; only Excipure adds to it.
create table public.products (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null unique,
  category           text not null
                     check (category in ('Excipients', 'Colours', 'Solvents', 'Vitamins', 'Specialty')),
  sub_category       text,
  material_type      public.material_type not null,                  -- QA007 Q2
  cas_number         text,
  molecular_formula  text,
  molecular_weight   text,
  description        text,
  image_path         text,
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table public.product_requests (
  id           uuid primary key default gen_random_uuid(),
  supplier_id  uuid not null references public.suppliers (id) on delete cascade,
  name         text not null,
  notes        text,
  product_id   uuid references public.products (id),   -- set when Excipure adds it
  created_at   timestamptz not null default now()
);

create table public.supplier_products (
  id                    uuid primary key default gen_random_uuid(),
  supplier_id           uuid not null references public.suppliers (id) on delete cascade,
  product_id            uuid not null references public.products (id),
  grades                public.pharma_grade[] not null check (cardinality(grades) > 0),
  made_at_own_site      boolean not null,
  site_id               uuid,
  manufacturer_name     text,                                           -- QA007 Q3
  manufacturer_address  text,
  source                public.material_source not null,
  shelf_life_months     int not null check (shelf_life_months > 0),     -- QA007 Q2
  storage_condition     public.storage_condition not null,              -- QA007 Q2
  packaging             text not null,
  moq_quantity          numeric(12, 3) not null check (moq_quantity > 0),
  moq_unit              text not null check (moq_unit in ('g', 'kg', 'L', 'MT')),
  lead_time_days        int not null check (lead_time_days >= 0),
  country_of_origin     text not null default 'India',
  samples_available     boolean not null default false,
  sample_size           text,
  listing_status        public.listing_status not null default 'draft',
  review_note           text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (supplier_id, product_id),
  unique (id, supplier_id),
  foreign key (site_id, supplier_id) references public.supplier_sites (id, supplier_id),
  -- Importers (or any maker not at their own site) must name the real manufacturer.
  check (
    (made_at_own_site and site_id is not null)
    or (not made_at_own_site and manufacturer_name is not null and manufacturer_address is not null)
  )
);

-- Never shown to buyers. Excipure quotes from these.
create table public.supplier_product_pricing (
  supplier_product_id    uuid primary key references public.supplier_products (id) on delete cascade,
  price_min              numeric(12, 2) not null check (price_min > 0),
  price_max              numeric(12, 2) not null,
  price_unit             text not null check (price_unit in ('kg', 'L')),
  price_valid_until      date not null,
  monthly_capacity       numeric(12, 3),
  monthly_capacity_unit  text check (monthly_capacity_unit in ('kg', 'L', 'MT')),
  updated_at             timestamptz not null default now(),
  check (price_max >= price_min)
);


-- =========================================================================
-- 9. Product documents
-- Replacing a document inserts a new row with replaces_document_id; the old
-- row is kept with is_current = false as an audit trail.
-- =========================================================================

create table public.product_documents (
  id                    uuid primary key default gen_random_uuid(),
  supplier_product_id   uuid not null references public.supplier_products (id) on delete cascade,
  doc_type              public.document_type not null,
  visibility            public.document_visibility not null,   -- filled by trigger
  file_path             text not null,
  revision              text,
  issue_date            date,
  valid_until           date,
  batch_number          text,
  manufactured_on       date,
  expires_on            date,
  replaces_document_id  uuid references public.product_documents (id),
  uploaded_by           uuid default auth.uid() references auth.users (id),
  is_current            boolean not null default true,
  status                public.review_status not null default 'submitted',
  review_note           text,
  created_at            timestamptz not null default now(),
  check (doc_type <> 'coa' or (batch_number is not null and manufactured_on is not null))
);


-- =========================================================================
-- 10. Buyer company
-- =========================================================================

create table public.buyers (
  id                          uuid primary key default gen_random_uuid(),
  legal_name                  text not null,
  gstin                       text not null unique
                              check (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  company_type                public.buyer_type not null,
  mfg_licence_number          text,
  mfg_licence_path            text,
  billing_address             text not null,
  city                        text not null,
  state                       text not null,
  pincode                     text not null check (pincode ~ '^[1-9][0-9]{5}$'),
  confidentiality_accepted_at timestamptz not null,
  status                      public.review_status not null default 'submitted',
  review_note                 text,
  verified_at                 timestamptz,
  created_by                  uuid not null default auth.uid() references auth.users (id),
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  -- Decision 4: no licence, no verification, no documents.
  constraint buyers_verified_needs_licence
    check (status <> 'verified' or (mfg_licence_number is not null and mfg_licence_path is not null))
);

create table public.buyer_addresses (
  id          uuid primary key default gen_random_uuid(),
  buyer_id    uuid not null references public.buyers (id) on delete cascade,
  label       text not null,
  address     text not null,
  city        text not null,
  state       text not null,
  pincode     text not null check (pincode ~ '^[1-9][0-9]{5}$'),
  created_at  timestamptz not null default now(),
  unique (id, buyer_id)
);

create table public.buyer_interests (
  buyer_id    uuid not null references public.buyers (id) on delete cascade,
  product_id  uuid not null references public.products (id) on delete cascade,
  primary key (buyer_id, product_id)
);

alter table public.profiles
  add foreign key (supplier_id) references public.suppliers (id) on delete set null,
  add foreign key (buyer_id) references public.buyers (id) on delete set null;


-- =========================================================================
-- 11. Quote requests
-- =========================================================================

create table public.enquiries (
  id                   uuid primary key default gen_random_uuid(),
  buyer_id             uuid not null references public.buyers (id) on delete cascade,
  created_by           uuid not null default auth.uid() references auth.users (id),
  delivery_address_id  uuid not null,
  required_by          date,
  specification_path   text,
  documents_needed     public.document_type[] not null default '{}',
  sample_needed        boolean not null default false,
  sample_quantity      text,
  target_price         numeric(12, 2),
  payment_terms        text check (payment_terms in ('advance', '15_days', '30_days', '45_days')),
  notes                text,
  status               public.enquiry_status not null default 'new',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  foreign key (delivery_address_id, buyer_id) references public.buyer_addresses (id, buyer_id)
);

create table public.enquiry_items (
  id                            uuid primary key default gen_random_uuid(),
  enquiry_id                    uuid not null references public.enquiries (id) on delete cascade,
  product_id                    uuid not null references public.products (id),
  grade                         public.pharma_grade not null,
  quantity                      numeric(12, 3) not null check (quantity > 0),
  unit                          text not null check (unit in ('kg', 'L', 'MT')),
  assigned_supplier_product_id  uuid references public.supplier_products (id)   -- set by Excipure
);


-- =========================================================================
-- Orders
-- Buyer and supplier details are copied onto the order when it is created,
-- so the supplier sees them without access to the buyer's account.
-- Each side sees only its own price: buyers see sale prices, suppliers see
-- purchase prices, and only Excipure sees both.
-- =========================================================================

create table public.orders (
  id                   uuid primary key default gen_random_uuid(),
  enquiry_id           uuid references public.enquiries (id),
  buyer_id             uuid not null references public.buyers (id),
  supplier_id          uuid not null references public.suppliers (id),
  delivery_address_id  uuid not null,
  invoicing_route      public.invoicing_route not null,
  commission_rate      numeric(5, 2),
  buyer_legal_name     text not null,
  buyer_gstin          text not null,
  delivery_address     text not null,
  supplier_legal_name  text not null,
  buyer_po_number      text,
  buyer_po_path        text,
  status               public.order_status not null default 'confirmed',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  foreign key (delivery_address_id, buyer_id) references public.buyer_addresses (id, buyer_id),
  check (invoicing_route <> 'direct_commission' or commission_rate is not null)
);

create table public.order_items (
  id                   uuid primary key default gen_random_uuid(),
  order_id             uuid not null references public.orders (id) on delete cascade,
  supplier_product_id  uuid not null references public.supplier_products (id),
  grade                public.pharma_grade not null,
  quantity             numeric(12, 3) not null check (quantity > 0),
  unit                 text not null check (unit in ('kg', 'L', 'MT'))
);

-- Price per unit the buyer pays (Excipure's invoice, or the supplier's for direct orders).
create table public.order_item_prices (
  order_item_id  uuid primary key references public.order_items (id) on delete cascade,
  sale_price     numeric(12, 2) not null check (sale_price > 0)
);

-- Price per unit Excipure pays the supplier (via_excipure orders only).
create table public.order_item_costs (
  order_item_id   uuid primary key references public.order_items (id) on delete cascade,
  purchase_price  numeric(12, 2) not null check (purchase_price > 0)
);


-- =========================================================================
-- 12. Verification log and document downloads
-- =========================================================================

create table public.verifications (
  id                uuid primary key default gen_random_uuid(),
  entity            public.verification_entity not null,
  entity_id         uuid not null,
  method            public.verification_method not null,
  result            public.verification_result not null,
  checked_by        uuid not null default auth.uid() references auth.users (id),
  checked_at        timestamptz not null default now(),
  notes_to_party    text,
  internal_notes    text,
  next_review_date  date,
  check (result = 'verified' or notes_to_party is not null)
);

-- Written by the download function with the service role, so leaks can be traced.
create table public.document_downloads (
  id             bigint generated always as identity primary key,
  document_id    uuid not null references public.product_documents (id) on delete cascade,
  user_id        uuid not null references auth.users (id),
  buyer_id       uuid references public.buyers (id),
  downloaded_at  timestamptz not null default now()
);


-- =========================================================================
-- Indexes on foreign keys used by policies and lookups
-- =========================================================================

create index on public.profiles (supplier_id);
create index on public.profiles (buyer_id);
create index on public.supplier_sites (supplier_id);
create index on public.licences (supplier_id);
create index on public.licences (valid_until) where status = 'verified';
create index on public.supplier_products (supplier_id);
create index on public.supplier_products (product_id);
create index on public.product_documents (supplier_product_id);
create index on public.product_documents (valid_until) where status = 'verified' and is_current;
create index on public.buyer_addresses (buyer_id);
create index on public.enquiries (buyer_id);
create index on public.enquiry_items (enquiry_id);
create index on public.orders (buyer_id);
create index on public.orders (supplier_id);
create index on public.order_items (order_id);
create index on public.order_items (supplier_product_id);
create index on public.verifications (entity, entity_id);
create index on public.document_downloads (document_id);


-- =========================================================================
-- Helper functions for policies
-- security definer so policies can look up profiles without recursion.
-- =========================================================================

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles where id = (select auth.uid()) and role = 'admin'
  );
$$;

create function public.my_supplier_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select supplier_id from public.profiles where id = (select auth.uid());
$$;

create function public.my_buyer_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select buyer_id from public.profiles where id = (select auth.uid());
$$;

-- Decision 4: verified status already requires a licence (buyers_verified_needs_licence).
create function public.is_verified_buyer() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.profiles p
    join public.buyers b on b.id = p.buyer_id
    where p.id = (select auth.uid()) and b.status = 'verified'
  );
$$;

-- True for writes made by the system (migrations, scheduled jobs, service role).
create function public.is_system() returns boolean
language sql stable as $$
  select (select auth.uid()) is null;
$$;

create function public.is_live_listing(p_listing uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.supplier_products sp
    join public.suppliers s on s.id = sp.supplier_id
    where sp.id = p_listing and sp.listing_status = 'live' and s.status = 'verified'
  );
$$;

create function public.owns_listing(p_listing uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.supplier_products
    where id = p_listing and supplier_id = public.my_supplier_id()
  );
$$;

create function public.buyer_has_order_for(p_listing uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.supplier_product_id = p_listing
      and o.buyer_id = public.my_buyer_id()
      and o.status <> 'cancelled'
  );
$$;

create function public.can_see_order(p_order uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.orders o
    where o.id = p_order
      and (o.buyer_id = public.my_buyer_id() or o.supplier_id = public.my_supplier_id())
  );
$$;


-- =========================================================================
-- Verified badge rules (decision 3)
-- =========================================================================

create function public.supplier_meets_badge_minimum(p_supplier uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select
    exists (
      select 1
      from public.suppliers s
      left join public.supplier_private sp on sp.supplier_id = s.id
      where s.id = p_supplier
        and s.org_chart_path is not null
        and (s.constitution not in ('pvt_ltd', 'public_ltd', 'llp') or sp.cin_llpin is not null)
    )
    -- Manufacturers need a drug manufacturing licence; importers a wholesale drug licence.
    and exists (
      select 1
      from public.licences l
      join public.suppliers s on s.id = l.supplier_id
      where l.supplier_id = p_supplier
        and l.status = 'verified'
        and (l.valid_until is null or l.valid_until >= current_date)
        and l.licence_type = case
              when 'manufacturer' = any (s.business_types) then 'drug_manufacturing'::public.licence_type
              else 'wholesale_drug'::public.licence_type
            end
    )
    and exists (
      select 1 from public.quality_questionnaires q
      where q.supplier_id = p_supplier and q.is_current and q.status = 'verified'
    );
$$;

create function public.listing_meets_minimum(p_listing uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  with docs as (
    select distinct d.doc_type
    from public.product_documents d
    where d.supplier_product_id = p_listing
      and d.is_current
      and d.status = 'verified'
      and (d.valid_until is null or d.valid_until >= current_date)
  )
  select
    (select count(*) from docs where doc_type in ('coa', 'specification', 'sds')) = 3
    and exists (
      select 1 from public.supplier_products sp
      where sp.id = p_listing
        and (sp.source <> 'animal' or exists (select 1 from docs where doc_type = 'tse_bse'))
    );
$$;


-- =========================================================================
-- Triggers
-- =========================================================================

-- New login -> profile. Role comes from sign-up metadata; admin is never self-assigned.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_role text := new.raw_user_meta_data ->> 'role';
begin
  if v_role is null or v_role not in ('supplier', 'buyer') then
    raise exception 'Sign-up must specify role "supplier" or "buyer"';
  end if;
  insert into public.profiles (id, role, full_name, designation, phone)
  values (
    new.id,
    v_role::public.user_role,
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    new.raw_user_meta_data ->> 'designation',
    new.raw_user_meta_data ->> 'phone'
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Users cannot change their own role or attach themselves to another company.
create function public.protect_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.is_system() or public.is_admin() then
    return new;
  end if;
  if new.role is distinct from old.role then
    raise exception 'Only Excipure can change a role';
  end if;
  if new.supplier_id is distinct from old.supplier_id and not (
    old.supplier_id is null
    and exists (select 1 from public.suppliers where id = new.supplier_id and created_by = auth.uid())
  ) then
    raise exception 'You can only link the supplier company you registered';
  end if;
  if new.buyer_id is distinct from old.buyer_id and not (
    old.buyer_id is null
    and exists (select 1 from public.buyers where id = new.buyer_id and created_by = auth.uid())
  ) then
    raise exception 'You can only link the buyer company you registered';
  end if;
  return new;
end;
$$;

create trigger protect_profile before update on public.profiles
  for each row execute function public.protect_profile();

-- Registering a company links it to the person who registered it.
create function public.link_company_to_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'suppliers' then
    update public.profiles set supplier_id = new.id where id = new.created_by and supplier_id is null;
  else
    update public.profiles set buyer_id = new.id where id = new.created_by and buyer_id is null;
  end if;
  return new;
end;
$$;

create trigger link_profile after insert on public.suppliers
  for each row execute function public.link_company_to_profile();
create trigger link_profile after insert on public.buyers
  for each row execute function public.link_company_to_profile();

-- Suppliers and buyers can only set draft/submitted. Any real change to a
-- record that was already reviewed sends it back to "submitted".
create function public.guard_review_status() returns trigger
language plpgsql as $$
begin
  if public.is_system() or public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status not in ('draft', 'submitted') then
      raise exception 'Only Excipure can set status to %', new.status;
    end if;
    return new;
  end if;
  if new.status is distinct from old.status and new.status not in ('draft', 'submitted') then
    raise exception 'Only Excipure can set status to %', new.status;
  end if;
  if old.status not in ('draft', 'submitted')
     and (to_jsonb(new) - '{status,updated_at,is_current,review_note}'::text[])
         is distinct from (to_jsonb(old) - '{status,updated_at,is_current,review_note}'::text[]) then
    new.status := 'submitted';
  end if;
  return new;
end;
$$;

create trigger guard_status before insert or update on public.suppliers
  for each row execute function public.guard_review_status();
create trigger guard_status before insert or update on public.licences
  for each row execute function public.guard_review_status();
create trigger guard_status before insert or update on public.quality_questionnaires
  for each row execute function public.guard_review_status();
create trigger guard_status before insert or update on public.product_documents
  for each row execute function public.guard_review_status();
create trigger guard_status before insert or update on public.buyers
  for each row execute function public.guard_review_status();

-- Suppliers can draft, submit or pause a listing; only Excipure publishes it.
-- Editing a live listing sends it back for review.
create function public.guard_listing_status() returns trigger
language plpgsql as $$
begin
  if public.is_system() or public.is_admin() then
    return new;
  end if;
  if new.listing_status = 'live' and (tg_op = 'INSERT' or old.listing_status <> 'live') then
    raise exception 'Only Excipure can publish a listing';
  end if;
  if tg_op = 'UPDATE' and old.listing_status = 'live' and new.listing_status = 'live'
     and (to_jsonb(new) - '{updated_at,review_note}'::text[])
         is distinct from (to_jsonb(old) - '{updated_at,review_note}'::text[]) then
    new.listing_status := 'submitted';
  end if;
  return new;
end;
$$;

create trigger guard_listing_status before insert or update on public.supplier_products
  for each row execute function public.guard_listing_status();

-- Decision 3 at the moment of verifying a supplier.
create function public.enforce_supplier_badge() returns trigger
language plpgsql as $$
begin
  if new.status = 'verified' and old.status is distinct from 'verified' then
    if not public.supplier_meets_badge_minimum(new.id) then
      raise exception 'Supplier % does not meet the Verified badge minimum', new.legal_name;
    end if;
    new.verified_at := now();
  end if;
  return new;
end;
$$;

-- Trigger names set the order (alphabetical): guard_status runs before
-- verify_badge, so a supplier gets "Only Excipure..." rather than a
-- minimum-documents message.
create trigger verify_badge before update on public.suppliers
  for each row execute function public.enforce_supplier_badge();

-- Decision 3 at the moment a listing goes live.
create function public.enforce_listing_minimum() returns trigger
language plpgsql as $$
begin
  if new.listing_status = 'live' and (tg_op = 'INSERT' or old.listing_status is distinct from 'live') then
    if not exists (select 1 from public.suppliers where id = new.supplier_id and status = 'verified') then
      raise exception 'The supplier must be verified before a listing goes live';
    end if;
    if not public.listing_meets_minimum(new.id) then
      raise exception 'A live listing needs verified COA, specification and SDS (and TSE/BSE for animal-source materials)';
    end if;
  end if;
  return new;
end;
$$;

create trigger verify_minimum before insert or update on public.supplier_products
  for each row execute function public.enforce_listing_minimum();

-- Document visibility comes from its type; only Excipure can override it.
create function public.default_document_visibility(p_type public.document_type)
returns public.document_visibility
language sql immutable as $$
  select case p_type
    when 'tds' then 'public'
    when 'method_of_analysis' then 'after_order'
    when 'stability_summary' then 'after_order'
    when 'dmf_cep' then 'after_order'
    when 'process_flow' then 'after_order'
    else 'verified_buyers'
  end::public.document_visibility;
$$;

create function public.set_document_visibility() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.visibility is null or not (public.is_system() or public.is_admin()) then
      new.visibility := public.default_document_visibility(new.doc_type);
    end if;
  elsif not (public.is_system() or public.is_admin()) then
    new.visibility := old.visibility;
  end if;
  return new;
end;
$$;

create trigger default_visibility before insert or update on public.product_documents
  for each row execute function public.set_document_visibility();

-- A replacement document retires the one it replaces.
create function public.supersede_document() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.replaces_document_id is not null then
    update public.product_documents
    set is_current = false
    where id = new.replaces_document_id and supplier_product_id = new.supplier_product_id;
    if not found then
      raise exception 'The replaced document must belong to the same product listing';
    end if;
  end if;
  return new;
end;
$$;

create trigger supersede after insert on public.product_documents
  for each row execute function public.supersede_document();

-- A new signed questionnaire retires the previous one.
create function public.retire_previous_questionnaire() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.quality_questionnaires
  set is_current = false
  where supplier_id = new.supplier_id and is_current;
  return new;
end;
$$;

create trigger retire_previous before insert on public.quality_questionnaires
  for each row when (new.is_current)
  execute function public.retire_previous_questionnaire();

-- Decision 5: suppliers cannot set their own commission.
create function public.protect_commission() returns trigger
language plpgsql as $$
begin
  if public.is_system() or public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.commission_rate := 3.00;
  else
    new.commission_rate := old.commission_rate;
  end if;
  return new;
end;
$$;

create trigger protect_commission before insert or update on public.supplier_commercial
  for each row execute function public.protect_commission();

-- Copy buyer, delivery and supplier details onto the order, and take the
-- invoicing route and commission from the supplier's terms.
create function public.fill_order_snapshot() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select b.legal_name, b.gstin into new.buyer_legal_name, new.buyer_gstin
  from public.buyers b where b.id = new.buyer_id;

  select concat_ws(', ', a.address, a.city, a.state, a.pincode) into new.delivery_address
  from public.buyer_addresses a where a.id = new.delivery_address_id;

  select s.legal_name into new.supplier_legal_name
  from public.suppliers s where s.id = new.supplier_id;

  if new.invoicing_route is null or new.commission_rate is null then
    select coalesce(new.invoicing_route, c.invoicing_route, 'via_excipure'),
           coalesce(new.commission_rate, c.commission_rate, 3.00)
    into new.invoicing_route, new.commission_rate
    from (select 1) one
    left join public.supplier_commercial c on c.supplier_id = new.supplier_id;
  end if;
  return new;
end;
$$;

create trigger fill_snapshot before insert on public.orders
  for each row execute function public.fill_order_snapshot();

-- Order lines must use the order's supplier.
create function public.check_order_item_supplier() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1
    from public.orders o
    join public.supplier_products sp on sp.supplier_id = o.supplier_id
    where o.id = new.order_id and sp.id = new.supplier_product_id
  ) then
    raise exception 'Order lines must use products from the order''s supplier';
  end if;
  return new;
end;
$$;

create trigger check_supplier before insert or update on public.order_items
  for each row execute function public.check_order_item_supplier();

-- Recording a verification updates the record it is about.
create function public.apply_verification() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_status public.review_status := new.result::text::public.review_status;
begin
  case new.entity
    when 'supplier' then
      update public.suppliers set status = v_status, review_note = new.notes_to_party
      where id = new.entity_id;
    when 'licence' then
      update public.licences set status = v_status, review_note = new.notes_to_party
      where id = new.entity_id;
    when 'questionnaire' then
      update public.quality_questionnaires set status = v_status, review_note = new.notes_to_party
      where id = new.entity_id;
    when 'document' then
      update public.product_documents set status = v_status, review_note = new.notes_to_party
      where id = new.entity_id;
    when 'buyer' then
      update public.buyers
      set status = v_status,
          review_note = new.notes_to_party,
          verified_at = case when v_status = 'verified' then now() else verified_at end
      where id = new.entity_id;
    when 'listing' then
      update public.supplier_products
      set listing_status = case when new.result = 'verified' then 'live' else 'draft' end::public.listing_status,
          review_note = new.notes_to_party
      where id = new.entity_id;
  end case;
  if not found then
    raise exception 'No % found with id %', new.entity, new.entity_id;
  end if;
  return new;
end;
$$;

create trigger apply_result after insert on public.verifications
  for each row execute function public.apply_verification();

-- updated_at on every table that has it
create trigger set_updated_at before update on public.profiles for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.suppliers for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.supplier_private for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.supplier_commercial for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.supplier_sites for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.licences for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.products for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.supplier_products for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.supplier_product_pricing for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.buyers for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.enquiries for each row execute function public.set_updated_at();
create trigger set_updated_at before update on public.orders for each row execute function public.set_updated_at();


-- =========================================================================
-- Expiry: run daily (Supabase dashboard -> Integrations -> Cron):
--   select public.suspend_expired_records();
-- =========================================================================

create function public.suspend_expired_records() returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.licences
  set status = 'suspended', review_note = 'Expired on ' || valid_until
  where status = 'verified' and valid_until < current_date;

  update public.product_documents
  set status = 'suspended', review_note = 'Expired on ' || valid_until
  where status = 'verified' and is_current and valid_until < current_date;

  update public.supplier_products sp
  set listing_status = 'paused', review_note = 'Paused: a required licence or document expired'
  where listing_status = 'live'
    and not (public.supplier_meets_badge_minimum(sp.supplier_id) and public.listing_meets_minimum(sp.id));

  update public.suppliers s
  set status = 'suspended', review_note = 'Suspended: a required licence or questionnaire is no longer valid'
  where status = 'verified' and not public.supplier_meets_badge_minimum(s.id);
end;
$$;

-- =========================================================================
-- Views
-- =========================================================================

-- Decision 1: the public catalog never shows the supplier's name.
-- Runs with the owner's rights on purpose (it bypasses row level security)
-- and exposes only the columns listed here.
create view public.public_catalog as
select
  sp.id                                    as listing_id,
  p.id                                     as product_id,
  p.name                                   as product_name,
  p.category,
  p.sub_category,
  p.material_type,
  p.cas_number,
  p.molecular_formula,
  p.image_path,
  sp.grades,
  coalesce(site.city, s.city)              as supplier_city,
  coalesce(site.state, s.state)            as supplier_state,
  sp.packaging,
  sp.moq_quantity,
  sp.moq_unit,
  sp.shelf_life_months,
  sp.storage_condition,
  sp.country_of_origin,
  sp.samples_available,
  date_trunc('month', s.verified_at)::date as verified_since
from public.supplier_products sp
join public.products p on p.id = sp.product_id
join public.suppliers s on s.id = sp.supplier_id
left join public.supplier_sites site on site.id = sp.site_id
where sp.listing_status = 'live'
  and s.status = 'verified'
  and p.is_active;

-- Reminders 60 days ahead. Suppliers see their own, Excipure sees all.
create view public.expiring_items with (security_invoker = true) as
select
  'licence'::text                  as kind,
  l.id,
  l.supplier_id,
  l.licence_type::text             as label,
  l.valid_until,
  l.valid_until - current_date     as days_left
from public.licences l
where l.status = 'verified'
  and l.valid_until is not null
  and l.valid_until <= current_date + 60
union all
select
  'document',
  d.id,
  sp.supplier_id,
  d.doc_type::text,
  d.valid_until,
  d.valid_until - current_date
from public.product_documents d
join public.supplier_products sp on sp.id = d.supplier_product_id
where d.status = 'verified'
  and d.is_current
  and d.valid_until is not null
  and d.valid_until <= current_date + 60;

-- Excipure's earnings per order. Admin only.
create function public.order_earnings(p_from date, p_to date)
returns table (
  order_id         uuid,
  ordered_at       timestamptz,
  supplier         text,
  buyer            text,
  invoicing_route  public.invoicing_route,
  sale_value       numeric,
  purchase_value   numeric,
  earning          numeric
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Only Excipure can view earnings';
  end if;
  return query
  select
    o.id,
    o.created_at,
    o.supplier_legal_name,
    o.buyer_legal_name,
    o.invoicing_route,
    sum(oi.quantity * pr.sale_price),
    sum(oi.quantity * c.purchase_price),
    case o.invoicing_route
      when 'via_excipure' then sum(oi.quantity * (pr.sale_price - c.purchase_price))
      else round(sum(oi.quantity * pr.sale_price) * o.commission_rate / 100, 2)
    end
  from public.orders o
  join public.order_items oi on oi.order_id = o.id
  left join public.order_item_prices pr on pr.order_item_id = oi.id
  left join public.order_item_costs c on c.order_item_id = oi.id
  where o.status <> 'cancelled'
    and o.created_at >= p_from
    and o.created_at < p_to + 1
  group by o.id
  order by o.created_at;
end;
$$;


-- =========================================================================
-- Row level security
-- =========================================================================

alter table public.profiles                 enable row level security;
alter table public.suppliers                enable row level security;
alter table public.supplier_private         enable row level security;
alter table public.supplier_commercial      enable row level security;
alter table public.supplier_sites           enable row level security;
alter table public.licences                 enable row level security;
alter table public.quality_questionnaires   enable row level security;
alter table public.products                 enable row level security;
alter table public.product_requests         enable row level security;
alter table public.supplier_products        enable row level security;
alter table public.supplier_product_pricing enable row level security;
alter table public.product_documents        enable row level security;
alter table public.buyers                   enable row level security;
alter table public.buyer_addresses          enable row level security;
alter table public.buyer_interests          enable row level security;
alter table public.enquiries                enable row level security;
alter table public.enquiry_items            enable row level security;
alter table public.orders                   enable row level security;
alter table public.order_items              enable row level security;
alter table public.order_item_prices        enable row level security;
alter table public.order_item_costs         enable row level security;
alter table public.verifications            enable row level security;
alter table public.document_downloads       enable row level security;

-- Profiles
create policy "Own profile or admin" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or public.is_admin());
create policy "Update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()) or public.is_admin());

-- Suppliers (decision 1: verified buyers see verified suppliers by name)
create policy "Register a supplier company" on public.suppliers
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and exists (
      select 1 from public.profiles
      where id = (select auth.uid()) and role = 'supplier' and supplier_id is null
    )
  );
create policy "See own, verified, or all as admin" on public.suppliers
  for select to authenticated
  using (
    id = public.my_supplier_id()
    or created_by = (select auth.uid())
    or public.is_admin()
    or (status = 'verified' and public.is_verified_buyer())
  );
create policy "Edit own supplier company" on public.suppliers
  for update to authenticated
  using (id = public.my_supplier_id() or public.is_admin())
  with check (id = public.my_supplier_id() or public.is_admin());
create policy "Admin deletes suppliers" on public.suppliers
  for delete to authenticated
  using (public.is_admin());

-- Supplier-only tables: own rows and admin
create policy "Own private details" on public.supplier_private
  for all to authenticated
  using (supplier_id = public.my_supplier_id() or public.is_admin())
  with check (supplier_id = public.my_supplier_id() or public.is_admin());
create policy "Own commercial terms" on public.supplier_commercial
  for all to authenticated
  using (supplier_id = public.my_supplier_id() or public.is_admin())
  with check (supplier_id = public.my_supplier_id() or public.is_admin());
create policy "Own product requests" on public.product_requests
  for all to authenticated
  using (supplier_id = public.my_supplier_id() or public.is_admin())
  with check (supplier_id = public.my_supplier_id() or public.is_admin());
create policy "Own pricing" on public.supplier_product_pricing
  for all to authenticated
  using (public.owns_listing(supplier_product_id) or public.is_admin())
  with check (public.owns_listing(supplier_product_id) or public.is_admin());

-- Sites
create policy "Manage own sites" on public.supplier_sites
  for all to authenticated
  using (supplier_id = public.my_supplier_id() or public.is_admin())
  with check (supplier_id = public.my_supplier_id() or public.is_admin());
create policy "Verified buyers see sites of verified suppliers" on public.supplier_sites
  for select to authenticated
  using (
    public.is_verified_buyer()
    and exists (select 1 from public.suppliers s where s.id = supplier_id and s.status = 'verified')
  );

-- Licences
create policy "Manage own licences" on public.licences
  for all to authenticated
  using (supplier_id = public.my_supplier_id() or public.is_admin())
  with check (supplier_id = public.my_supplier_id() or public.is_admin());
create policy "Verified buyers see verified licences" on public.licences
  for select to authenticated
  using (
    public.is_verified_buyer()
    and status = 'verified'
    and exists (select 1 from public.suppliers s where s.id = supplier_id and s.status = 'verified')
  );

-- Quality questionnaires: suppliers add new versions but never edit a signed one
create policy "Submit own questionnaire" on public.quality_questionnaires
  for insert to authenticated
  with check (supplier_id = public.my_supplier_id() or public.is_admin());
create policy "See own questionnaires" on public.quality_questionnaires
  for select to authenticated
  using (supplier_id = public.my_supplier_id() or public.is_admin());
create policy "Admin reviews questionnaires" on public.quality_questionnaires
  for update to authenticated
  using (public.is_admin());
create policy "Verified buyers see current verified questionnaires" on public.quality_questionnaires
  for select to authenticated
  using (
    public.is_verified_buyer()
    and is_current
    and status = 'verified'
    and exists (select 1 from public.suppliers s where s.id = supplier_id and s.status = 'verified')
  );

-- Product catalog: readable by everyone, edited by Excipure
create policy "Anyone reads active products" on public.products
  for select to anon, authenticated
  using (is_active or public.is_admin());
create policy "Admin manages products" on public.products
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Listings
create policy "Manage own listings" on public.supplier_products
  for all to authenticated
  using (supplier_id = public.my_supplier_id() or public.is_admin())
  with check (supplier_id = public.my_supplier_id() or public.is_admin());
create policy "Verified buyers see live listings" on public.supplier_products
  for select to authenticated
  using (public.is_verified_buyer() and public.is_live_listing(id));

-- Documents
create policy "Manage own documents" on public.product_documents
  for all to authenticated
  using (public.owns_listing(supplier_product_id) or public.is_admin())
  with check (public.owns_listing(supplier_product_id) or public.is_admin());
create policy "Anyone sees public documents" on public.product_documents
  for select to anon, authenticated
  using (
    visibility = 'public' and status = 'verified' and is_current
    and public.is_live_listing(supplier_product_id)
  );
create policy "Verified buyers see buyer documents" on public.product_documents
  for select to authenticated
  using (
    visibility = 'verified_buyers' and status = 'verified' and is_current
    and public.is_verified_buyer()
    and public.is_live_listing(supplier_product_id)
  );
create policy "Buyers see after-order documents for their orders" on public.product_documents
  for select to authenticated
  using (
    visibility = 'after_order' and status = 'verified' and is_current
    and public.is_verified_buyer()
    and public.buyer_has_order_for(supplier_product_id)
  );

-- Buyers
create policy "Register a buyer company" on public.buyers
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and exists (
      select 1 from public.profiles
      where id = (select auth.uid()) and role = 'buyer' and buyer_id is null
    )
  );
create policy "See own buyer company" on public.buyers
  for select to authenticated
  using (id = public.my_buyer_id() or created_by = (select auth.uid()) or public.is_admin());
create policy "Edit own buyer company" on public.buyers
  for update to authenticated
  using (id = public.my_buyer_id() or public.is_admin())
  with check (id = public.my_buyer_id() or public.is_admin());

create policy "Own addresses" on public.buyer_addresses
  for all to authenticated
  using (buyer_id = public.my_buyer_id() or public.is_admin())
  with check (buyer_id = public.my_buyer_id() or public.is_admin());
create policy "Own interests" on public.buyer_interests
  for all to authenticated
  using (buyer_id = public.my_buyer_id() or public.is_admin())
  with check (buyer_id = public.my_buyer_id() or public.is_admin());

-- Enquiries: buyers create and read their own; Excipure manages them
create policy "Create own enquiries" on public.enquiries
  for insert to authenticated
  with check (buyer_id = public.my_buyer_id() and status = 'new');
create policy "See own enquiries" on public.enquiries
  for select to authenticated
  using (buyer_id = public.my_buyer_id() or public.is_admin());
create policy "Admin manages enquiries" on public.enquiries
  for update to authenticated
  using (public.is_admin());

create policy "Add items to own new enquiries" on public.enquiry_items
  for insert to authenticated
  with check (
    exists (
      select 1 from public.enquiries e
      where e.id = enquiry_id and e.buyer_id = public.my_buyer_id() and e.status = 'new'
    )
    and assigned_supplier_product_id is null
  );
create policy "See own enquiry items" on public.enquiry_items
  for select to authenticated
  using (
    public.is_admin()
    or exists (select 1 from public.enquiries e where e.id = enquiry_id and e.buyer_id = public.my_buyer_id())
  );
create policy "Admin manages enquiry items" on public.enquiry_items
  for update to authenticated
  using (public.is_admin());

-- Orders: created by Excipure; buyer and supplier each read their own
create policy "Admin manages orders" on public.orders
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
create policy "Parties see their orders" on public.orders
  for select to authenticated
  using (buyer_id = public.my_buyer_id() or supplier_id = public.my_supplier_id());

create policy "Admin manages order items" on public.order_items
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
create policy "Parties see their order items" on public.order_items
  for select to authenticated
  using (public.can_see_order(order_id));

create policy "Admin manages sale prices" on public.order_item_prices
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
create policy "Buyer sees own sale prices" on public.order_item_prices
  for select to authenticated
  using (
    exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.id = order_item_id and o.buyer_id = public.my_buyer_id()
    )
  );

create policy "Admin manages purchase prices" on public.order_item_costs
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
create policy "Supplier sees own purchase prices" on public.order_item_costs
  for select to authenticated
  using (
    exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.id = order_item_id and o.supplier_id = public.my_supplier_id()
    )
  );

-- Verification log: Excipure only (suppliers see the outcome through review_note)
create policy "Admin manages verifications" on public.verifications
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Download log: read by Excipure, written by the service role
create policy "Admin reads downloads" on public.document_downloads
  for select to authenticated
  using (public.is_admin());


-- =========================================================================
-- Grants
-- Stated explicitly so the schema works whether or not the project exposes
-- new tables to the API automatically. Row level security above decides
-- which rows each user actually gets.
-- =========================================================================

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant select on public.products, public.product_documents, public.public_catalog to anon;
grant execute on all functions in schema public to anon, authenticated;

-- The expiry job runs only from the scheduler, never from the website.
revoke execute on function public.suspend_expired_records() from public, anon, authenticated;
