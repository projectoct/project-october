# ============================================================================
# NARIUS By Abhinash - Supabase schema (reference)
#
# Auth model: Supabase Auth (email + password). The browser maps the Admin ID
# to <id>@narius.local and signs in with supabase.auth.signInWithPassword.
# RLS keys off auth.uid(); there is no client-side password check.
#
# This file is safe to re-run. It does NOT create an admin account - create the
# Auth user first, then insert the matching row in public.users.
# See supabase/AUTH-SETUP.md.
# ============================================================================

create extension if not exists "pgcrypto";

-- ------------------------------------------------------------------ profiles
-- Mirrors auth.users. id MUST equal auth.users.id.
create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null,
  password_hash text not null default '!', -- legacy, unused
  role text not null default 'owner',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.business_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  business_name text not null default 'NARIUS By Abhinash',
  business_address text,
  business_phone text,
  business_email text,
  gst_number text,
  business_logo_url text,
  primary_color text default '#F5D76E',
  invoice_template text default 'classic',
  currency text default 'INR',
  tax_name text default 'GST',
  default_tax_rate numeric default 18,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  name text not null,
  phone text,
  address text,
  gst_number text,
  total_purchases numeric default 0,
  outstanding_balance numeric default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  name text not null,
  sku text,
  barcode text,
  category text,
  purchase_price numeric default 0,
  selling_price numeric default 0,
  stock_quantity integer default 0,
  min_stock_level integer default 0,
  unit text default 'pcs',
  hsn_code text,
  gst_rate numeric default 18,
  is_active boolean default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.bills (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete set null,
  bill_number text not null,
  bill_date timestamptz default now(),
  customer_name text,
  customer_phone text,
  customer_address text,
  subtotal numeric default 0,
  discount_amount numeric default 0,
  discount_type text default 'fixed',
  tax_amount numeric default 0,
  total_amount numeric default 0,
  payment_status text default 'pending',
  payment_method text,
  payment_details jsonb default '{}',
  notes text,
  is_synced boolean default true,
  offline_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, bill_number)
);

create table if not exists public.bill_items (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.bills(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  product_name text not null,
  hsn_code text,
  quantity numeric not null default 1,
  unit text default 'pcs',
  unit_price numeric not null default 0,
  discount_amount numeric default 0,
  discount_type text default 'fixed',
  tax_rate numeric default 18,
  tax_amount numeric default 0,
  total numeric not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  bill_id uuid not null references public.bills(id) on delete cascade,
  amount numeric not null default 0,
  method text not null,
  upi_transaction_id text,
  card_last_four text,
  paid_at timestamptz default now(),
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  category text not null,
  description text,
  amount numeric not null default 0,
  expense_date timestamptz default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.users(id) on delete set null,
  action text not null,
  table_name text,
  record_id uuid,
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now()
);

-- Rate limiting is handled by Supabase Auth. This table is kept for history
-- only and is not writable from the browser.
create table if not exists public.login_attempts (
  id uuid primary key default gen_random_uuid(),
  username text not null,
  attempt_count integer default 1,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------------- indexes
create index if not exists idx_bills_user_id on public.bills(user_id);
create index if not exists idx_bills_bill_number on public.bills(bill_number);
create index if not exists idx_bills_customer_id on public.bills(customer_id);
create index if not exists idx_bills_created_at on public.bills(created_at);
create index if not exists idx_bill_items_bill_id on public.bill_items(bill_id);
create index if not exists idx_payments_bill_id on public.payments(bill_id);
create index if not exists idx_customers_user_id on public.customers(user_id);
create index if not exists idx_products_user_id on public.products(user_id);
create index if not exists idx_expenses_user_id on public.expenses(user_id);

-- ----------------------------------------------------------------------- RLS
alter table public.users enable row level security;
alter table public.business_profiles enable row level security;
alter table public.customers enable row level security;
alter table public.products enable row level security;
alter table public.bills enable row level security;
alter table public.bill_items enable row level security;
alter table public.payments enable row level security;
alter table public.expenses enable row level security;
alter table public.audit_logs enable row level security;
alter table public.login_attempts enable row level security;

-- Owner can read/update their own profile row.
drop policy if exists "Users can manage own record" on public.users;
create policy "Users can manage own record" on public.users
  for all using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "Users can manage own business profile" on public.business_profiles;
create policy "Users can manage own business profile" on public.business_profiles
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can manage own customers" on public.customers;
create policy "Users can manage own customers" on public.customers
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can manage own products" on public.products;
create policy "Users can manage own products" on public.products
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can manage own bills" on public.bills;
create policy "Users can manage own bills" on public.bills
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can manage own bill items" on public.bill_items;
create policy "Users can manage own bill items" on public.bill_items
  for all
  using (exists (select 1 from public.bills b where b.id = bill_items.bill_id and b.user_id = auth.uid()))
  with check (exists (select 1 from public.bills b where b.id = bill_items.bill_id and b.user_id = auth.uid()));

drop policy if exists "Users can manage own payments" on public.payments;
create policy "Users can manage own payments" on public.payments
  for all
  using (exists (select 1 from public.bills b where b.id = payments.bill_id and b.user_id = auth.uid()))
  with check (exists (select 1 from public.bills b where b.id = payments.bill_id and b.user_id = auth.uid()));

drop policy if exists "Users can manage own expenses" on public.expenses;
create policy "Users can manage own expenses" on public.expenses
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can read own audit logs" on public.audit_logs;
create policy "Users can read own audit logs" on public.audit_logs
  for select using (auth.uid() = user_id);

-- login_attempts: no browser policies on purpose. RLS enabled + no policy means
-- the anon/authenticated roles cannot read or write it.

-- --------------------------------------------------------------- updated_at
create or replace function public.update_updated_at_column()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists update_users_updated_at on public.users;
create trigger update_users_updated_at before update on public.users
  for each row execute function public.update_updated_at_column();

drop trigger if exists update_business_profiles_updated_at on public.business_profiles;
create trigger update_business_profiles_updated_at before update on public.business_profiles
  for each row execute function public.update_updated_at_column();

drop trigger if exists update_customers_updated_at on public.customers;
create trigger update_customers_updated_at before update on public.customers
  for each row execute function public.update_updated_at_column();

drop trigger if exists update_products_updated_at on public.products;
create trigger update_products_updated_at before update on public.products
  for each row execute function public.update_updated_at_column();

drop trigger if exists update_bills_updated_at on public.bills;
create trigger update_bills_updated_at before update on public.bills
  for each row execute function public.update_updated_at_column();
