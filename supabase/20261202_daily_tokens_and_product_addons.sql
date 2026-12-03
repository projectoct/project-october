-- ============================================================================
-- NARIUS By Abhinash - daily reset tokens + product-specific add-ons
--
-- Additive migration. Nothing here drops or rewrites existing business data.
-- Legacy orders / KOTs / bills keep token_no = null.
-- ============================================================================

-- ---------------------------------------------------------------- profile
-- Every business profile field is optional. business_name loses its NOT NULL
-- and default so a fresh profile can be saved blank.
alter table public.business_profiles
  alter column business_name drop not null,
  alter column business_name drop default;

alter table public.business_profiles
  add column if not exists business_timezone text not null default 'Asia/Kolkata',
  add column if not exists business_city text,
  add column if not exists business_state text,
  add column if not exists business_pincode text,
  add column if not exists business_website text,
  add column if not exists business_notes text;

-- ------------------------------------------------------- token columns
alter table public.orders
  add column if not exists token_no bigint,
  add column if not exists business_date date;

alter table public.kots
  add column if not exists token_no bigint,
  add column if not exists business_date date;

alter table public.bills
  add column if not exists token_no bigint,
  add column if not exists business_date date;

-- One token per business per business date. The sequence below guarantees the
-- value; these indexes guarantee it can never be duplicated.
create unique index if not exists orders_user_date_token_key
  on public.orders (user_id, business_date, token_no)
  where token_no is not null and business_date is not null;

-- KOTs of the same order intentionally share a token, so this index is not
-- unique. It only speeds up the token/history lookups.
create index if not exists kots_user_date_token_idx
  on public.kots (user_id, business_date, token_no)
  where token_no is not null and business_date is not null;

create unique index if not exists bills_user_date_token_key
  on public.bills (user_id, business_date, token_no)
  where token_no is not null and business_date is not null;

create index if not exists orders_user_date_idx
  on public.orders (user_id, business_date desc);
create index if not exists kots_user_date_idx
  on public.kots (user_id, business_date desc);

-- ------------------------------------------------------ token sequence
-- One row per business per business date. The row is locked by the upsert in
-- narius_allocate_token(), so concurrent terminals cannot share a token.
create table if not exists public.token_sequences (
  user_id uuid not null references auth.users(id) on delete cascade,
  business_date date not null,
  last_number bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, business_date)
);

alter table public.token_sequences enable row level security;

drop policy if exists "Users read own token sequence" on public.token_sequences;
create policy "Users read own token sequence" on public.token_sequences
  for select using (auth.uid() = user_id);

-- --------------------------------------------------- product add-on map
-- Which add-on groups a product offers. The POS only shows these groups for
-- that product; the existing global add-on list stays intact.
create table if not exists public.product_addons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  addon_id uuid not null references public.addons(id) on delete cascade,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (product_id, addon_id)
);

create index if not exists product_addons_product_idx
  on public.product_addons (product_id);
create index if not exists product_addons_user_idx
  on public.product_addons (user_id);

alter table public.product_addons enable row level security;

drop policy if exists "Users manage own product addons" on public.product_addons;
create policy "Users manage own product addons" on public.product_addons
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ------------------------------------------------------------ date helper
-- Business date in the profile timezone. Falls back to Asia/Kolkata so a blank
-- or missing profile can never break billing.
create or replace function public.narius_business_date(p_uid uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (
    now() at time zone coalesce(
      nullif(btrim((select p.business_timezone from public.business_profiles p
                     where p.user_id = p_uid limit 1)), ''),
      'Asia/Kolkata'
    )
  )::date;
$$;

-- --------------------------------------------------------- token allocator
-- Atomic per business+date counter. Returns {token_no, business_date}.
create or replace function public.narius_allocate_token(p_uid uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date date;
  v_no bigint;
begin
  if p_uid is null then
    raise exception 'Not authenticated';
  end if;

  v_date := public.narius_business_date(p_uid);

  insert into public.token_sequences(user_id, business_date, last_number)
  values (p_uid, v_date, 1)
  on conflict (user_id, business_date) do update
    set last_number = public.token_sequences.last_number + 1,
        updated_at = now()
  returning last_number into v_no;

  return jsonb_build_object('token_no', v_no, 'business_date', v_date);
end;
$$;

-- Allocate a token for an existing order at most once. Safe to call twice:
-- the second call returns the token already stored on the order.
create or replace function public.allocate_order_token(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_alloc jsonb;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  select * into v_order from public.orders
   where id = p_order_id and user_id = v_uid
   for update;
  if not found then raise exception 'Order not found'; end if;

  if v_order.token_no is not null and v_order.business_date is not null then
    return jsonb_build_object('token_no', v_order.token_no,
                              'business_date', v_order.business_date);
  end if;

  v_alloc := public.narius_allocate_token(v_uid);
  update public.orders
     set token_no = (v_alloc->>'token_no')::bigint,
         business_date = (v_alloc->>'business_date')::date,
         updated_at = now()
   where id = p_order_id and user_id = v_uid;

  return v_alloc;
end;
$$;

-- ------------------------------------------------------------- save_order
create or replace function public.save_order(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_client text := nullif(btrim(coalesce(p_payload->>'client_token','')), '');
  v_id uuid;
  v_no bigint;
  v_status text := coalesce(nullif(p_payload->>'status',''), 'held');
  v_type text := coalesce(nullif(p_payload->>'order_type',''), 'dine_in');
  v_phone text := nullif(btrim(coalesce(p_payload->>'customer_phone','')), '');
  v_name text := nullif(btrim(coalesce(p_payload->>'customer_name','')), '');
  v_items jsonb := coalesce(p_payload->'items', '[]'::jsonb);
  v_customer uuid;
  v_assign boolean := coalesce((p_payload->>'assign_token')::boolean, false);
  v_alloc jsonb;
  v_token bigint;
  v_bdate date;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if v_client is null then raise exception 'client_token is required'; end if;
  if v_status not in ('held','open') then raise exception 'Invalid order status'; end if;
  if v_type not in ('dine_in','takeaway') then raise exception 'Invalid order type'; end if;
  if jsonb_array_length(v_items) = 0 then raise exception 'An order needs at least one item'; end if;

  select id into v_id from public.orders
   where user_id = v_uid and client_token = v_client limit 1;

  if v_id is not null then
    if v_assign then
      v_alloc := public.allocate_order_token(v_id);
      v_token := (v_alloc->>'token_no')::bigint;
      v_bdate := (v_alloc->>'business_date')::date;
    end if;
    return public.narius_order_json(v_id);
  end if;

  if v_assign then
    v_alloc := public.narius_allocate_token(v_uid);
    v_token := (v_alloc->>'token_no')::bigint;
    v_bdate := (v_alloc->>'business_date')::date;
  end if;

  if v_phone is not null then
    select id into v_customer from public.customers
     where user_id = v_uid and phone = v_phone order by created_at limit 1;
    if v_customer is null then
      insert into public.customers(user_id, name, phone, total_purchases, outstanding_balance)
      values (v_uid, coalesce(v_name,'Walk-in'), v_phone, 0, 0) returning id into v_customer;
    elsif v_name is not null then
      update public.customers set name = v_name
       where id = v_customer and name is distinct from v_name;
    end if;
  end if;

  insert into public.order_sequences(user_id, last_number) values (v_uid, 0)
  on conflict (user_id) do nothing;
  select last_number into v_no from public.order_sequences
   where user_id = v_uid for update;
  v_no := coalesce(v_no,0) + 1;
  update public.order_sequences set last_number = v_no, updated_at = now()
   where user_id = v_uid;

  insert into public.orders(
    user_id, order_no, status, order_type, table_no, customer_name, customer_phone,
    kitchen_notes, notes, items, subtotal, discount_amount, tax_amount, total_amount,
    payment_method, client_token, token_no, business_date
  ) values (
    v_uid, v_no, v_status, v_type,
    nullif(btrim(coalesce(p_payload->>'table_no','')),''), v_name, v_phone,
    nullif(p_payload->>'kitchen_notes',''), nullif(p_payload->>'notes',''), v_items,
    coalesce((p_payload->>'subtotal')::numeric,0),
    coalesce((p_payload->>'discount_amount')::numeric,0),
    coalesce((p_payload->>'tax_amount')::numeric,0),
    coalesce((p_payload->>'total_amount')::numeric,0),
    nullif(p_payload->>'payment_method',''), v_client, v_token, v_bdate
  ) returning id into v_id;

  return public.narius_order_json(v_id);
end;
$$;

-- ----------------------------------------------------------- update_order
create or replace function public.update_order(p_order_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_order public.orders%rowtype;
  v_type text := coalesce(nullif(p_payload->>'order_type',''), 'dine_in');
  v_status text := coalesce(nullif(p_payload->>'status',''), 'held');
  v_phone text := nullif(btrim(coalesce(p_payload->>'customer_phone','')), '');
  v_name text := nullif(btrim(coalesce(p_payload->>'customer_name','')), '');
  v_items jsonb := coalesce(p_payload->'items', '[]'::jsonb);
  v_customer uuid;
  v_assign boolean := coalesce((p_payload->>'assign_token')::boolean, false);
  v_alloc jsonb;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  select * into v_order from public.orders
   where id = p_order_id and user_id = v_uid for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.status = 'billed' then raise exception 'A billed order cannot be edited'; end if;
  if v_status not in ('held','open') then raise exception 'Invalid order status'; end if;
  if v_type not in ('dine_in','takeaway') then raise exception 'Invalid order type'; end if;
  if jsonb_array_length(v_items) = 0 then raise exception 'An order needs at least one item'; end if;

  if v_phone is not null then
    select id into v_customer from public.customers
     where user_id = v_uid and phone = v_phone order by created_at limit 1;
    if v_customer is null then
      insert into public.customers(user_id, name, phone, total_purchases, outstanding_balance)
      values (v_uid, coalesce(v_name,'Walk-in'), v_phone, 0, 0) returning id into v_customer;
    elsif v_name is not null then
      update public.customers set name = v_name
       where id = v_customer and name is distinct from v_name;
    end if;
  end if;

  update public.orders set
    status = v_status, order_type = v_type,
    table_no = nullif(btrim(coalesce(p_payload->>'table_no','')),''),
    customer_name = v_name, customer_phone = v_phone,
    kitchen_notes = nullif(p_payload->>'kitchen_notes',''),
    notes = nullif(p_payload->>'notes',''),
    items = v_items,
    subtotal = coalesce((p_payload->>'subtotal')::numeric,0),
    discount_amount = coalesce((p_payload->>'discount_amount')::numeric,0),
    tax_amount = coalesce((p_payload->>'tax_amount')::numeric,0),
    total_amount = coalesce((p_payload->>'total_amount')::numeric,0),
    payment_method = nullif(p_payload->>'payment_method',''),
    updated_at = now()
  where id = p_order_id and user_id = v_uid;

  if v_assign then
    v_alloc := public.allocate_order_token(p_order_id);
  end if;

  return public.narius_order_json(p_order_id);
end;
$$;

-- -------------------------------------------------------------- create_kot
create or replace function public.create_kot(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_client text := nullif(btrim(coalesce(p_payload->>'client_token','')), '');
  v_existing uuid;
  v_id uuid;
  v_no bigint;
  v_batch integer;
  v_order uuid := nullif(p_payload->>'order_id','')::uuid;
  v_items jsonb := coalesce(p_payload->'items', '[]'::jsonb);
  v_order_row public.orders%rowtype;
  v_alloc jsonb;
  v_token bigint;
  v_bdate date;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if v_client is null then raise exception 'client_token is required'; end if;
  if jsonb_array_length(v_items) = 0 then raise exception 'A KOT needs at least one item'; end if;

  select id into v_existing from public.kots
   where user_id = v_uid and client_token = v_client limit 1;
  if v_existing is not null then return public.narius_kot_json(v_existing); end if;

  if v_order is not null then
    select * into v_order_row from public.orders
     where id = v_order and user_id = v_uid for update;
    if not found then raise exception 'Order not found'; end if;
    select coalesce(max(batch_no),0) + 1 into v_batch
      from public.kots where order_id = v_order;
    v_token := v_order_row.token_no;
    v_bdate := v_order_row.business_date;
    if v_token is null or v_bdate is null then
      v_alloc := public.narius_allocate_token(v_uid);
      v_token := (v_alloc->>'token_no')::bigint;
      v_bdate := (v_alloc->>'business_date')::date;
      update public.orders
         set token_no = v_token, business_date = v_bdate, updated_at = now()
       where id = v_order and user_id = v_uid;
    end if;
  else
    v_batch := 1;
    v_alloc := public.narius_allocate_token(v_uid);
    v_token := (v_alloc->>'token_no')::bigint;
    v_bdate := (v_alloc->>'business_date')::date;
  end if;

  insert into public.kot_sequences(user_id, last_number) values (v_uid, 0)
  on conflict (user_id) do nothing;
  select last_number into v_no from public.kot_sequences
   where user_id = v_uid for update;
  v_no := coalesce(v_no,0) + 1;
  update public.kot_sequences set last_number = v_no, updated_at = now()
   where user_id = v_uid;

  insert into public.kots(
    user_id, order_id, kot_no, batch_no, status, order_type, table_no,
    customer_name, notes, items, client_token, token_no, business_date
  ) values (
    v_uid, v_order, v_no, v_batch, 'new',
    coalesce(nullif(p_payload->>'order_type',''), v_order_row.order_type, 'dine_in'),
    coalesce(nullif(p_payload->>'table_no',''), v_order_row.table_no),
    coalesce(nullif(p_payload->>'customer_name',''), v_order_row.customer_name),
    nullif(p_payload->>'notes',''), v_items, v_client, v_token, v_bdate
  ) returning id into v_id;

  return public.narius_kot_json(v_id);
end;
$$;

-- ------------------------------------------------------ create_bill_atomic
create or replace function public.create_bill_atomic(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_client text := nullif(btrim(coalesce(p_payload->>'client_token', '')), '');
  v_existing uuid;
  v_seq bigint;
  v_bill_id uuid;
  v_token text;
  v_total numeric := coalesce((p_payload->>'total_amount')::numeric, 0);
  v_customer_id uuid;
  v_phone text := nullif(btrim(coalesce(p_payload->>'customer_phone', '')), '');
  v_name text := nullif(btrim(coalesce(p_payload->>'customer_name', '')), '');
  v_item jsonb;
  v_item_id uuid;
  v_pay jsonb;
  v_addon jsonb;
  v_prod_id uuid;
  v_track boolean;
  v_qty numeric;
  v_credit numeric := 0;
  v_snapshot jsonb;
  v_order uuid := nullif(p_payload->>'order_id', '')::uuid;
  v_order_row public.orders%rowtype;
  v_token_no bigint;
  v_bdate date;
  v_alloc jsonb;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;
  if v_client is null then
    raise exception 'client_token is required';
  end if;

  select id into v_existing from public.bills
   where user_id = v_uid and client_token = v_client limit 1;
  if v_existing is not null then
    return public.narius_bill_json(v_existing);
  end if;

  -- Resolve the token before touching the bill. Prefer the order so the KOT,
  -- order and bill always print the same number, even across midnight.
  if nullif(p_payload->>'token_no', '') is not null then
    v_token_no := (p_payload->>'token_no')::bigint;
    v_bdate := coalesce(nullif(p_payload->>'business_date','')::date,
                        public.narius_business_date(v_uid));
  elsif v_order is not null then
    select * into v_order_row from public.orders
     where id = v_order and user_id = v_uid for update;
    if not found then raise exception 'Order not found'; end if;
    v_token_no := v_order_row.token_no;
    v_bdate := v_order_row.business_date;
    if v_token_no is null or v_bdate is null then
      v_alloc := public.narius_allocate_token(v_uid);
      v_token_no := (v_alloc->>'token_no')::bigint;
      v_bdate := (v_alloc->>'business_date')::date;
      update public.orders
         set token_no = v_token_no, business_date = v_bdate, updated_at = now()
       where id = v_order and user_id = v_uid;
    end if;
  else
    v_alloc := public.narius_allocate_token(v_uid);
    v_token_no := (v_alloc->>'token_no')::bigint;
    v_bdate := (v_alloc->>'business_date')::date;
  end if;

  if v_phone is not null then
    select id into v_customer_id from public.customers
     where user_id = v_uid and phone = v_phone
     order by created_at limit 1;

    if v_customer_id is null then
      insert into public.customers(user_id, name, phone, total_purchases, outstanding_balance)
      values (v_uid, coalesce(v_name, 'Walk-in'), v_phone, 0, 0)
      returning id into v_customer_id;
    elsif v_name is not null then
      update public.customers set name = v_name
       where id = v_customer_id and name is distinct from v_name;
    end if;
  end if;

  insert into public.bill_sequences(user_id, last_number) values (v_uid, 0)
  on conflict (user_id) do nothing;
  select last_number into v_seq from public.bill_sequences
   where user_id = v_uid for update;
  v_seq := coalesce(v_seq, 0) + 1;
  update public.bill_sequences set last_number = v_seq, updated_at = now()
   where user_id = v_uid;

  v_token := replace(gen_random_uuid()::text, '-', '');

  v_snapshot := coalesce(nullif(p_payload->'business_snapshot', 'null'::jsonb), (
    select jsonb_build_object(
      'business_name', p.business_name, 'business_address', p.business_address,
      'business_phone', p.business_phone, 'business_email', p.business_email,
      'gst_number', p.gst_number, 'business_logo_url', p.business_logo_url,
      'currency', p.currency, 'tax_name', p.tax_name,
      'bill_footer', 'Powered via NARIUS By Abhinash'
    ) from public.business_profiles p where p.user_id = v_uid limit 1
  ), '{}'::jsonb);

  -- The footer is mandatory and never editable, including when a caller sends
  -- its own snapshot.
  v_snapshot := jsonb_set(v_snapshot, '{bill_footer}',
                          '"Powered via NARIUS By Abhinash"'::jsonb, true);

  insert into public.bills(
    user_id, customer_id, bill_number, bill_no, public_token, client_token,
    bill_date, customer_name, customer_phone, customer_address,
    subtotal, discount_amount, discount_type, tax_amount, total_amount,
    payment_status, payment_method, payment_details, notes, is_synced,
    business_snapshot, order_type, table_no, kitchen_notes, order_id,
    token_no, business_date
  ) values (
    v_uid, v_customer_id, v_seq::text, v_seq, v_token, v_client,
    coalesce(nullif(p_payload->>'bill_date','')::timestamptz, now()),
    v_name, v_phone, p_payload->>'customer_address',
    coalesce((p_payload->>'subtotal')::numeric, 0),
    coalesce((p_payload->>'discount_amount')::numeric, 0),
    coalesce(nullif(p_payload->>'discount_type',''), 'fixed'),
    coalesce((p_payload->>'tax_amount')::numeric, 0), v_total,
    coalesce(nullif(p_payload->>'payment_status',''), 'paid'),
    coalesce(nullif(p_payload->>'payment_method',''), 'cash'),
    coalesce(p_payload->'payment_details', '{}'::jsonb),
    coalesce(p_payload->>'notes', ''), true, v_snapshot,
    nullif(p_payload->>'order_type',''),
    nullif(btrim(coalesce(p_payload->>'table_no','')), ''),
    nullif(p_payload->>'kitchen_notes',''),
    v_order, v_token_no, v_bdate
  ) returning id into v_bill_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb)) loop
    insert into public.bill_items(
      bill_id, product_id, product_name, variant_name, hsn_code, quantity, unit, unit_price,
      discount_amount, discount_type, tax_rate, tax_amount, addons_total, total
    ) values (
      v_bill_id, nullif(v_item->>'product_id','')::uuid,
      coalesce(nullif(v_item->>'product_name',''), 'Item'),
      nullif(v_item->>'variant_name',''), nullif(v_item->>'hsn_code',''),
      coalesce((v_item->>'quantity')::numeric, 1),
      coalesce(nullif(v_item->>'unit',''), 'pcs'),
      coalesce((v_item->>'unit_price')::numeric, 0),
      coalesce((v_item->>'discount_amount')::numeric, 0),
      coalesce(nullif(v_item->>'discount_type',''), 'fixed'),
      coalesce((v_item->>'tax_rate')::numeric, 0),
      coalesce((v_item->>'tax_amount')::numeric, 0),
      coalesce((v_item->>'addons_total')::numeric, 0),
      coalesce((v_item->>'total')::numeric, 0)
    ) returning id into v_item_id;

    for v_addon in select * from jsonb_array_elements(coalesce(v_item->'addons', '[]'::jsonb)) loop
      insert into public.bill_item_addons(bill_item_id, addon_name, option_name, price, quantity)
      values (
        v_item_id, coalesce(nullif(v_addon->>'name',''), 'Add-on'),
        nullif(v_addon->>'option',''),
        coalesce((v_addon->>'price')::numeric, 0),
        coalesce((v_addon->>'quantity')::numeric, 1)
      );
    end loop;

    v_prod_id := nullif(v_item->>'product_id','')::uuid;
    v_qty := coalesce((v_item->>'quantity')::numeric, 1);
    if v_prod_id is not null then
      v_track := false;
      select track_inventory into v_track from public.products
       where id = v_prod_id and user_id = v_uid;
      if coalesce(v_track, false) then
        update public.products
           set stock_quantity = greatest(0, coalesce(stock_quantity, 0) - v_qty)
         where id = v_prod_id and user_id = v_uid;
      end if;
    end if;
  end loop;

  for v_pay in select * from jsonb_array_elements(coalesce(p_payload->'payments', '[]'::jsonb)) loop
    insert into public.payments(user_id, bill_id, amount, method, upi_transaction_id, card_last_four, paid_at, notes)
    values (
      v_uid, v_bill_id, coalesce((v_pay->>'amount')::numeric, 0),
      coalesce(nullif(v_pay->>'method',''), 'cash'),
      nullif(v_pay->>'upi_transaction_id',''), nullif(v_pay->>'card_last_four',''),
      now(), nullif(v_pay->>'notes','')
    );
  end loop;

  if v_customer_id is not null then
    select coalesce(sum((pay_elem->>'amount')::numeric), 0) into v_credit
      from jsonb_array_elements(coalesce(p_payload->'payments', '[]'::jsonb)) as pay_elem
     where pay_elem->>'method' = 'credit';

    update public.customers
       set total_purchases = coalesce(total_purchases, 0) + v_total,
           outstanding_balance = coalesce(outstanding_balance, 0) + coalesce(v_credit, 0)
     where id = v_customer_id;
  end if;

  -- Link the order and every KOT of this order to the bill, keeping the same
  -- token. create_bill_atomic is now a complete bill operation on its own;
  -- attach_bill_order remains available for older callers.
  if v_order is not null then
    update public.orders
       set status = 'billed', bill_id = v_bill_id, updated_at = now()
     where id = v_order and user_id = v_uid;

    update public.kots
       set bill_id = v_bill_id,
           token_no = coalesce(token_no, v_token_no),
           business_date = coalesce(business_date, v_bdate),
           updated_at = now()
     where order_id = v_order and user_id = v_uid and bill_id is null;
  end if;

  return public.narius_bill_json(v_bill_id);

exception when unique_violation then
  select id into v_existing from public.bills
   where user_id = v_uid and client_token = v_client limit 1;
  if v_existing is not null then
    return public.narius_bill_json(v_existing);
  end if;
  raise;
end;
$$;

-- ------------------------------------------------------- attach_bill_order
create or replace function public.attach_bill_order(
  p_bill_id uuid,
  p_order_id uuid,
  p_order_type text default null,
  p_table_no text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_bill public.bills%rowtype;
  v_order public.orders%rowtype;
  v_exists uuid;
  v_token bigint;
  v_bdate date;
  v_alloc jsonb;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  select * into v_bill from public.bills
   where id = p_bill_id and user_id = v_uid for update;
  if not found then raise exception 'Bill not found'; end if;

  v_token := v_bill.token_no;
  v_bdate := v_bill.business_date;

  if p_order_id is not null then
    select * into v_order from public.orders
     where id = p_order_id and user_id = v_uid for update;
    if not found then raise exception 'Order not found'; end if;

    if v_token is null then
      v_token := v_order.token_no;
      v_bdate := v_order.business_date;
    end if;

    if v_token is null then
      v_alloc := public.narius_allocate_token(v_uid);
      v_token := (v_alloc->>'token_no')::bigint;
      v_bdate := (v_alloc->>'business_date')::date;
    end if;

    if v_order.token_no is not null and v_order.token_no <> v_token then
      raise exception 'Order and bill tokens do not match';
    end if;

    update public.orders
       set token_no = v_token, business_date = v_bdate,
           status = 'billed', bill_id = p_bill_id, updated_at = now()
     where id = p_order_id and user_id = v_uid;

    update public.kots
       set bill_id = p_bill_id,
           token_no = coalesce(token_no, v_token),
           business_date = coalesce(business_date, v_bdate),
           updated_at = now()
     where order_id = p_order_id and user_id = v_uid and bill_id is null;
  elsif v_token is null then
    v_alloc := public.narius_allocate_token(v_uid);
    v_token := (v_alloc->>'token_no')::bigint;
    v_bdate := (v_alloc->>'business_date')::date;
  end if;

  update public.bills set
    order_type = case when p_order_type in ('dine_in','takeaway') then p_order_type else order_type end,
    table_no = nullif(btrim(coalesce(p_table_no,'')), ''),
    kitchen_notes = nullif(btrim(coalesce(p_notes,'')), ''),
    order_id = coalesce(p_order_id, order_id),
    token_no = v_token,
    business_date = v_bdate
  where id = p_bill_id and user_id = v_uid;

  return public.narius_bill_json(p_bill_id);
end;
$$;

-- ---------------------------------------------------------- bill serializer
create or replace function public.narius_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', b.id,
    'bill_no', b.bill_no,
    'bill_number', b.bill_number,
    'token_no', b.token_no,
    'business_date', b.business_date,
    'public_token', b.public_token,
    'created_at', b.created_at,
    'bill_date', b.bill_date,
    'customer_name', b.customer_name,
    'customer_phone', b.customer_phone,
    'customer_address', b.customer_address,
    'order_type', b.order_type,
    'table_no', b.table_no,
    'kitchen_notes', b.kitchen_notes,
    'order_id', b.order_id,
    'voided_at', b.voided_at,
    'void_reason', b.void_reason,
    'refund_amount', b.refund_amount,
    'edited_at', b.edited_at,
    'edit_reason', b.edit_reason,
    'version', b.version,
    'subtotal', b.subtotal,
    'discount_amount', b.discount_amount,
    'discount_type', b.discount_type,
    'tax_amount', b.tax_amount,
    'total_amount', b.total_amount,
    'payment_status', b.payment_status,
    'payment_method', b.payment_method,
    'payment_details', b.payment_details,
    'notes', b.notes,
    'business_snapshot', coalesce(b.business_snapshot, '{}'::jsonb),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', i.product_id,
        'product_name', i.product_name,
        'variant_name', i.variant_name,
        'hsn_code', i.hsn_code,
        'quantity', i.quantity,
        'unit', i.unit,
        'unit_price', i.unit_price,
        'discount_amount', i.discount_amount,
        'discount_type', i.discount_type,
        'tax_rate', i.tax_rate,
        'tax_amount', i.tax_amount,
        'addons_total', i.addons_total,
        'total', i.total,
        'addons', coalesce((
          select jsonb_agg(jsonb_build_object('name', a.addon_name, 'option', a.option_name, 'price', a.price, 'quantity', a.quantity) order by a.created_at)
          from public.bill_item_addons a where a.bill_item_id = i.id
        ), '[]'::jsonb)
      ) order by i.created_at)
      from public.bill_items i where i.bill_id = b.id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object('method', p.method, 'amount', p.amount, 'upi_transaction_id', p.upi_transaction_id, 'card_last_four', p.card_last_four) order by p.created_at)
      from public.payments p where p.bill_id = b.id
    ), '[]'::jsonb)
  )
  from public.bills b where b.id = p_bill_id;
$$;

-- ------------------------------------------------------------ public bill
create or replace function public.get_public_bill(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'bill_no', b.bill_no,
    'token_no', b.token_no,
    'business_date', b.business_date,
    'bill_date', b.bill_date,
    'created_at', b.created_at,
    'customer_name', b.customer_name,
    'order_type', b.order_type,
    'table_no', b.table_no,
    'subtotal', b.subtotal,
    'discount_amount', b.discount_amount,
    'discount_type', b.discount_type,
    'tax_amount', b.tax_amount,
    'total_amount', b.total_amount,
    'payment_status', b.payment_status,
    'payment_method', b.payment_method,
    'voided_at', b.voided_at,
    'version', b.version,
    'cafe_menu_url', coalesce(nullif(p.cafe_menu_url, ''), 'https://greatbelgiumwaffle.netlify.app/'),
    'business', coalesce(b.business_snapshot, '{}'::jsonb),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_name', i.product_name, 'variant_name', i.variant_name,
        'quantity', i.quantity, 'unit', i.unit, 'unit_price', i.unit_price,
        'tax_rate', i.tax_rate, 'tax_amount', i.tax_amount,
        'addons_total', i.addons_total, 'total', i.total,
        'addons', coalesce((
          select jsonb_agg(jsonb_build_object('name', a.addon_name, 'option', a.option_name, 'price', a.price, 'quantity', a.quantity) order by a.created_at)
          from public.bill_item_addons a where a.bill_item_id = i.id
        ), '[]'::jsonb)
      ) order by i.created_at)
      from public.bill_items i where i.bill_id = b.id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object('method', p2.method, 'amount', p2.amount) order by p2.created_at)
      from public.payments p2 where p2.bill_id = b.id
    ), '[]'::jsonb)
  )
  from public.bills b
  left join public.business_profiles p on p.user_id = b.user_id
  where b.public_token = p_token and p_token is not null and length(p_token) >= 20;
$$;

-- ---------------------------------------------------------------- grants
revoke all on function public.narius_business_date(uuid) from public, anon, authenticated;
revoke all on function public.narius_allocate_token(uuid) from public, anon, authenticated;

revoke all on function public.allocate_order_token(uuid) from public, anon;
grant execute on function public.allocate_order_token(uuid) to authenticated;

revoke all on function public.save_order(jsonb) from public, anon;
revoke all on function public.update_order(uuid, jsonb) from public, anon;
revoke all on function public.create_kot(jsonb) from public, anon;
revoke all on function public.create_bill_atomic(jsonb) from public, anon;
revoke all on function public.attach_bill_order(uuid, uuid, text, text, text) from public, anon;
revoke all on function public.narius_bill_json(uuid) from public, anon, authenticated;
revoke all on function public.get_public_bill(text) from public;

grant execute on function public.save_order(jsonb) to authenticated;
grant execute on function public.update_order(uuid, jsonb) to authenticated;
grant execute on function public.create_kot(jsonb) to authenticated;
grant execute on function public.create_bill_atomic(jsonb) to authenticated;
grant execute on function public.attach_bill_order(uuid, uuid, text, text, text) to authenticated;
grant execute on function public.get_public_bill(text) to anon, authenticated;

-- ------------------------------------------------- seed product add-ons
-- Waffle and dessert products get every configured topping group. Burgers,
-- sandwiches, drinks and mocktails keep no add-ons unless mapped later in the
-- product editor.
insert into public.product_addons(user_id, product_id, addon_id, sort_order)
select p.user_id, p.id, a.id, a.sort_order
from public.products p
join public.categories c on c.id = p.category_id
cross join public.addons a
where a.user_id = p.user_id
  and c.name in (
    'Classic Waffles', 'Loaded Waffles', 'Cookies Waffles',
    'Red Velvet Waffles', 'Belgium Specials', 'Fruity Tropical',
    'Waffle Cakes', 'Waffle Sundae', 'Banana Drizzle'
  )
on conflict (product_id, addon_id) do nothing;
