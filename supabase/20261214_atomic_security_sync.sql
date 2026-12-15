-- ---------------------------------------------------------------------------
-- 2026-12-14: transactional billing, server-side validation, audit trail,
-- KOT bulk completion and permission hardening.
--
-- Backup of every public table taken before this migration:
--   schema narius_backup_20261214 (see narius_backup_20261214 migration).
--
-- Rollback notes:
--   * Functions are CREATE OR REPLACE - restore the previous definition from
--     the migration history / backup.
--   * New objects (audit_logs, triggers, complete_all_active_kots) can be
--     dropped without touching business rows.
--   * No business data is modified by this migration.
-- ---------------------------------------------------------------------------

-- ------------------------------------------------------------------ audit ---

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  table_name text not null,
  row_id uuid,
  action text not null,
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_logs_user_created_idx
  on public.audit_logs (user_id, created_at desc);
create index if not exists audit_logs_table_created_idx
  on public.audit_logs (table_name, created_at desc);

alter table public.audit_logs enable row level security;

drop policy if exists "Users read own audit logs" on public.audit_logs;
create policy "Users read own audit logs"
  on public.audit_logs for select to authenticated
  using (user_id = auth.uid());

-- Row-level audit trigger used on every business table. Runs as the definer so
-- the insert succeeds regardless of the caller's table grants.
create or replace function public.narius_audit_row()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_user uuid;
  v_row uuid;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'DELETE' then
    v_old := to_jsonb(old);
    v_new := null;
    v_row := nullif(v_old->>'id', '')::uuid;
    v_user := coalesce(auth.uid(), nullif(v_old->>'user_id', '')::uuid);
  elsif tg_op = 'UPDATE' then
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    v_row := nullif(v_new->>'id', '')::uuid;
    v_user := coalesce(auth.uid(), nullif(v_new->>'user_id', '')::uuid);
  else
    v_old := null;
    v_new := to_jsonb(new);
    v_row := nullif(v_new->>'id', '')::uuid;
    v_user := coalesce(auth.uid(), nullif(v_new->>'user_id', '')::uuid);
  end if;

  insert into public.audit_logs (user_id, table_name, row_id, action, old_data, new_data)
  values (v_user, tg_table_name, v_row, lower(tg_op), v_old, v_new);
  return coalesce(new, old);
end;
$function$;

do $$
declare
  t text;
  tables text[] := array[
    'addon_options', 'addons', 'bill_audits', 'bill_feedback', 'bill_item_addons',
    'bill_items', 'bill_sequences', 'bills', 'business_profiles', 'categories',
    'customers', 'expenses', 'kot_sequences', 'kots', 'order_sequences', 'orders',
    'payments', 'product_addons', 'product_variants', 'products', 'token_sequences',
    'users'
  ];
begin
  foreach t in array tables loop
    execute format('drop trigger if exists narius_audit_row_trg on public.%I', t);
    execute format(
      'create trigger narius_audit_row_trg after insert or update or delete on public.%I for each row execute function public.narius_audit_row()',
      t
    );
  end loop;
end $$;

-- ------------------------------------------------------ KOT bulk complete ---

create or replace function public.complete_all_active_kots()
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_uid uuid := auth.uid();
  v_ids uuid[];
  v_count integer := 0;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;

  -- Lock only the tickets that are still active. Completed, cancelled and
  -- archived tickets are never touched.
  perform 1 from public.kots
   where user_id = v_uid
     and status in ('new', 'preparing', 'ready')
   for update;

  select coalesce(array_agg(id order by kot_no), '{}'::uuid[])
    into v_ids
    from public.kots
   where user_id = v_uid
     and status in ('new', 'preparing', 'ready');

  v_count := coalesce(array_length(v_ids, 1), 0);
  if v_count = 0 then
    return jsonb_build_object('updated', 0, 'kot_ids', '[]'::jsonb, 'status', 'completed');
  end if;

  update public.kots
     set status = 'completed', updated_at = now()
   where user_id = v_uid
     and id = any(v_ids)
     and status in ('new', 'preparing', 'ready');

  insert into public.audit_logs (user_id, table_name, action, old_data, new_data)
  values (
    v_uid,
    'kots',
    'bulk_complete',
    jsonb_build_object('active_statuses', jsonb_build_array('new', 'preparing', 'ready'), 'count', v_count),
    jsonb_build_object('status', 'completed', 'count', v_count, 'kot_ids', to_jsonb(v_ids))
  );

  return jsonb_build_object('updated', v_count, 'kot_ids', to_jsonb(v_ids), 'status', 'completed');
end;
$function$;

-- ------------------------------------------------------- create_bill_atomic ---
-- The client sends what it displayed, but every number is recomputed here from
-- the catalogue (product/variant price, GST rate, profile tax mode) and the
-- submitted items. Any mismatch aborts the whole transaction. Stock is locked
-- and deducted exactly once with a strict availability check.

create or replace function public.create_bill_atomic(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_uid uuid := auth.uid();
  v_client text := nullif(btrim(coalesce(p_payload->>'client_token', '')), '');
  v_existing uuid;
  v_seq bigint;
  v_bill_id uuid;
  v_token text;
  v_phone text := nullif(btrim(coalesce(p_payload->>'customer_phone', '')), '');
  v_name text := left(nullif(btrim(coalesce(p_payload->>'customer_name', '')), ''), 200);
  v_customer_id uuid;
  v_items jsonb := p_payload->'items';
  v_payments jsonb := coalesce(p_payload->'payments', '[]'::jsonb);
  v_item jsonb;
  v_addon jsonb;
  v_item_id uuid;
  v_pay jsonb;
  v_prod_id uuid;
  v_prod public.products%rowtype;
  v_expected numeric;
  v_expected_rate numeric;
  v_variant text;
  v_variant_canonical text;
  v_track boolean;
  v_stock integer;
  v_qty numeric;
  v_unit_price numeric;
  v_addon_price numeric;
  v_addon_qty numeric;
  v_addons_total numeric;
  v_line_total numeric;
  v_line_net numeric;
  v_line_tax numeric;
  v_line_gross numeric;
  v_rate numeric;
  v_net numeric := 0;
  v_tax numeric := 0;
  v_gross numeric := 0;
  v_discount numeric := 0;
  v_ratio numeric := 0;
  v_subtotal numeric;
  v_tax_total numeric;
  v_total numeric;
  v_pay_total numeric := 0;
  v_pay_credit numeric := 0;
  v_status text;
  v_method text;
  v_payment_method text;
  v_tax_mode text := 'exclusive';
  v_profile public.business_profiles%rowtype;
  v_order uuid;
  v_order_row public.orders%rowtype;
  v_token_no bigint;
  v_bdate date;
  v_alloc jsonb;
  v_snapshot jsonb;
  v_bill_date timestamptz;
  v_discount_type text;
  v_order_type text;
  v_item_name text;
  v_unit text;
  v_hsn text;
  v_item_tax numeric;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if v_client is null then raise exception 'client_token is required'; end if;
  if v_client !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'client_token must be a valid UUID';
  end if;

  select id into v_existing from public.bills
   where user_id = v_uid and client_token = v_client limit 1;
  if v_existing is not null then
    return public.narius_bill_json(v_existing);
  end if;

  if v_items is null or jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then
    raise exception 'A bill needs at least one item';
  end if;
  if jsonb_array_length(v_items) > 200 then
    raise exception 'Too many items on one bill';
  end if;
  if jsonb_typeof(v_payments) <> 'array' then
    raise exception 'Payments must be a list';
  end if;

  select * into v_profile from public.business_profiles where user_id = v_uid limit 1;
  if found then
    v_tax_mode := case when v_profile.tax_mode = 'inclusive' then 'inclusive' else 'exclusive' end;
  end if;

  if v_phone is not null then
    v_phone := regexp_replace(v_phone, '[^0-9]', '', 'g');
    if length(v_phone) = 12 and left(v_phone, 2) = '91' then v_phone := right(v_phone, 10); end if;
    if length(v_phone) = 11 and left(v_phone, 1) = '0' then v_phone := right(v_phone, 10); end if;
    if length(v_phone) < 6 or length(v_phone) > 15 then
      raise exception 'Invalid customer phone number';
    end if;
  end if;

  v_discount_type := coalesce(nullif(p_payload->>'discount_type', ''), 'fixed');
  if v_discount_type not in ('fixed', 'percent') then raise exception 'Invalid discount type'; end if;
  v_order_type := nullif(p_payload->>'order_type', '');
  if v_order_type is not null and v_order_type not in ('dine_in', 'takeaway') then
    raise exception 'Invalid order type';
  end if;
  if length(coalesce(p_payload->>'notes', '')) > 500 then raise exception 'Bill note is too long'; end if;
  if length(coalesce(p_payload->>'kitchen_notes', '')) > 500 then raise exception 'Kitchen note is too long'; end if;
  if length(coalesce(p_payload->>'table_no', '')) > 30 then raise exception 'Table number is too long'; end if;
  if length(coalesce(p_payload->>'customer_address', '')) > 500 then raise exception 'Customer address is too long'; end if;

  if coalesce(p_payload->>'payment_method', 'cash') not in ('cash', 'upi', 'card', 'credit', 'split') then
    raise exception 'Invalid payment method';
  end if;
  v_payment_method := coalesce(nullif(p_payload->>'payment_method', ''), 'cash');

  -- ---- pass 1: validate every item and compute authoritative totals --------
  for v_item in select value from jsonb_array_elements(v_items) loop
    if jsonb_typeof(v_item) <> 'object' then raise exception 'Invalid item in bill'; end if;
    if coalesce(v_item->>'quantity', '') !~ '^[0-9]+(\.[0-9]+)?$' then
      raise exception 'Invalid item quantity';
    end if;
    v_qty := (v_item->>'quantity')::numeric;
    if v_qty <= 0 or v_qty <> trunc(v_qty) or v_qty > 10000 then
      raise exception 'Item quantity must be a positive whole number up to 10000';
    end if;

    if coalesce(v_item->>'unit_price', '') !~ '^[0-9]+(\.[0-9]+)?$' then
      raise exception 'Invalid item price';
    end if;
    v_unit_price := (v_item->>'unit_price')::numeric;
    if v_unit_price < 0 or v_unit_price > 10000000 then raise exception 'Invalid item price'; end if;

    v_prod_id := null;
    v_item_name := left(nullif(btrim(coalesce(v_item->>'product_name', '')), ''), 200);
    v_unit := left(coalesce(nullif(v_item->>'unit', ''), 'pcs'), 20);
    v_hsn := left(nullif(v_item->>'hsn_code', ''), 40);
    v_expected_rate := null;

    if coalesce(v_item->>'product_id', '') <> '' then
      if (v_item->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'Invalid product reference';
      end if;
      v_prod_id := (v_item->>'product_id')::uuid;
      select * into v_prod from public.products where id = v_prod_id and user_id = v_uid;
      if not found then raise exception 'Product not found or not owned by this business'; end if;

      v_item_name := v_prod.name;
      v_unit := coalesce(nullif(v_prod.unit, ''), 'pcs');
      v_hsn := coalesce(nullif(v_prod.hsn_code, ''), v_hsn);

      v_variant := left(nullif(btrim(coalesce(v_item->>'variant_name', '')), ''), 120);
      v_expected := null;
      v_variant_canonical := null;
      if v_variant is not null then
        select pv.price, pv.name into v_expected, v_variant_canonical
          from public.product_variants pv
         where pv.user_id = v_uid and pv.product_id = v_prod_id
           and lower(pv.name) = lower(v_variant) and coalesce(pv.is_active, true)
         order by pv.sort_order nulls last limit 1;
      end if;
      if v_expected is null and v_variant is null and not coalesce(v_prod.has_variants, false) then
        v_expected := coalesce(v_prod.selling_price, 0);
      end if;
      if v_expected is not null and abs(v_unit_price - v_expected) > 0.01 then
        raise exception 'Price for "%" changed (expected %, received %)', v_prod.name, v_expected, v_unit_price;
      end if;

      v_expected_rate := coalesce(v_prod.gst_rate, 0);
      if v_expected_rate = 0 and coalesce(v_profile.apply_default_tax, false) then
        v_expected_rate := coalesce(v_profile.default_tax_rate, 0);
      end if;
    end if;

    v_rate := 0;
    if coalesce(v_item->>'tax_rate', '') <> '' then
      if (v_item->>'tax_rate') !~ '^[0-9]+(\.[0-9]+)?$' then raise exception 'Invalid tax rate'; end if;
      v_rate := (v_item->>'tax_rate')::numeric;
    end if;
    if v_rate < 0 or v_rate > 100 then raise exception 'Tax rate must be between 0 and 100'; end if;
    if v_expected_rate is not null and abs(v_rate - v_expected_rate) > 0.01 then
      raise exception 'Tax rate for "%" does not match the catalogue (expected %)', v_item_name, v_expected_rate;
    end if;

    v_addons_total := 0;
    if (v_item->'addons') is not null and jsonb_typeof(v_item->'addons') = 'array' then
      if jsonb_array_length(v_item->'addons') > 50 then raise exception 'Too many add-ons on one item'; end if;
      for v_addon in select value from jsonb_array_elements(v_item->'addons') loop
        if jsonb_typeof(v_addon) <> 'object' then raise exception 'Invalid add-on in bill'; end if;
        if coalesce(v_addon->>'price', '0') !~ '^[0-9]+(\.[0-9]+)?$' then raise exception 'Invalid add-on price'; end if;
        v_addon_price := coalesce((v_addon->>'price')::numeric, 0);
        if coalesce(v_addon->>'quantity', '1') !~ '^[0-9]+$' then raise exception 'Invalid add-on quantity'; end if;
        v_addon_qty := coalesce((v_addon->>'quantity')::numeric, 1);
        if v_addon_price < 0 or v_addon_qty <= 0 or v_addon_qty > 1000 then
          raise exception 'Invalid add-on price or quantity';
        end if;
        v_addons_total := v_addons_total + (v_addon_price * v_addon_qty);
      end loop;
    end if;
    if (v_item->>'addons_total') is not null then
      if (v_item->>'addons_total') !~ '^[0-9]+(\.[0-9]+)?$' then raise exception 'Invalid add-on total'; end if;
      if abs((v_item->>'addons_total')::numeric - v_addons_total) > 0.05 then
        raise exception 'Add-on total does not match the selected add-ons';
      end if;
    end if;

    v_line_total := round((v_unit_price + v_addons_total) * v_qty, 2);
    if (v_item->>'total') is not null then
      if (v_item->>'total') !~ '^-?[0-9]+(\.[0-9]+)?$' then raise exception 'Invalid item total'; end if;
      if abs((v_item->>'total')::numeric - v_line_total) > 0.05 then
        raise exception 'Item total for "%" does not match price x quantity', coalesce(v_item_name, 'Item');
      end if;
    end if;

    if v_tax_mode = 'inclusive' and v_rate > 0 then
      v_line_net := v_line_total / (1 + v_rate / 100);
      v_line_tax := v_line_total - v_line_net;
      v_line_gross := v_line_total;
    else
      v_line_net := v_line_total;
      v_line_tax := v_line_total * v_rate / 100;
      v_line_gross := v_line_total + v_line_tax;
    end if;
    v_net := v_net + v_line_net;
    v_tax := v_tax + v_line_tax;
    v_gross := v_gross + v_line_gross;
  end loop;

  -- ---- bill level validation ------------------------------------------------
  if coalesce(p_payload->>'discount_amount', '') <> '' then
    if (p_payload->>'discount_amount') !~ '^-?[0-9]+(\.[0-9]+)?$' then raise exception 'Invalid discount amount'; end if;
    v_discount := (p_payload->>'discount_amount')::numeric;
  end if;
  v_discount := round(v_discount, 2);
  if v_discount < 0 then raise exception 'Discount cannot be negative'; end if;
  if v_discount > round(v_gross, 2) + 0.01 then raise exception 'Discount cannot be more than the bill total'; end if;

  v_ratio := case when v_gross > 0 then greatest(0, (v_gross - v_discount) / v_gross) else 0 end;
  v_subtotal := round(v_net * v_ratio, 2);
  v_tax_total := round(v_tax * v_ratio, 2);
  v_total := round(v_gross - v_discount, 2);
  if v_total <= 0 then raise exception 'The bill total must be greater than zero'; end if;

  if coalesce(p_payload->>'total_amount', '') !~ '^-?[0-9]+(\.[0-9]+)?$' then
    raise exception 'Bill total is required';
  end if;
  if abs((p_payload->>'total_amount')::numeric - v_total) > 0.05 then
    raise exception 'Bill total does not match the items (expected %, received %)', v_total, (p_payload->>'total_amount')::numeric;
  end if;
  if coalesce(p_payload->>'subtotal', '') <> '' then
    if (p_payload->>'subtotal') !~ '^-?[0-9]+(\.[0-9]+)?$' then raise exception 'Invalid subtotal'; end if;
    if abs((p_payload->>'subtotal')::numeric - v_subtotal) > 0.05 then
      raise exception 'Bill subtotal does not match the items (expected %)', v_subtotal;
    end if;
  end if;
  if coalesce(p_payload->>'tax_amount', '') <> '' then
    if (p_payload->>'tax_amount') !~ '^-?[0-9]+(\.[0-9]+)?$' then raise exception 'Invalid tax amount'; end if;
    if abs((p_payload->>'tax_amount')::numeric - v_tax_total) > 0.05 then
      raise exception 'Bill tax does not match the items (expected %)', v_tax_total;
    end if;
  end if;

  -- ---- payments -------------------------------------------------------------
  for v_pay in select value from jsonb_array_elements(v_payments) loop
    if jsonb_typeof(v_pay) <> 'object' then raise exception 'Invalid payment record'; end if;
    v_method := coalesce(nullif(v_pay->>'method', ''), '');
    if v_method not in ('cash', 'upi', 'card', 'credit') then
      raise exception 'Unsupported payment method: %', coalesce(nullif(v_method, ''), '(blank)');
    end if;
    if coalesce(v_pay->>'amount', '') !~ '^-?[0-9]+(\.[0-9]+)?$' then raise exception 'Invalid payment amount'; end if;
    if (v_pay->>'amount')::numeric <= 0 then raise exception 'Payment amount must be greater than zero'; end if;
    if (v_pay->>'amount')::numeric > v_total + 0.01 then
      raise exception 'Payment amount cannot exceed the bill total';
    end if;
    if length(coalesce(v_pay->>'upi_transaction_id', '')) > 120 then raise exception 'UPI reference is too long'; end if;
    if length(coalesce(v_pay->>'card_last_four', '')) > 4 then raise exception 'Card last four is invalid'; end if;
    if length(coalesce(v_pay->>'notes', '')) > 300 then raise exception 'Payment note is too long'; end if;
    v_pay_total := v_pay_total + (v_pay->>'amount')::numeric;
    if v_method = 'credit' then v_pay_credit := v_pay_credit + (v_pay->>'amount')::numeric; end if;
  end loop;
  if abs(v_pay_total - v_total) > 0.01 then
    raise exception 'Payments (%) must add up to the bill total (%)', round(v_pay_total, 2), v_total;
  end if;
  v_status := case when v_pay_credit >= v_total - 0.01 then 'credit' when v_pay_credit > 0 then 'partial' else 'paid' end;
  if coalesce(nullif(p_payload->>'payment_status', ''), v_status) <> v_status then
    raise exception 'Payment status does not match the payments (expected %)', v_status;
  end if;

  -- ---- order (locked) -------------------------------------------------------
  v_order := null;
  if coalesce(p_payload->>'order_id', '') <> '' then
    if (p_payload->>'order_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Invalid order reference';
    end if;
    v_order := (p_payload->>'order_id')::uuid;
    select * into v_order_row from public.orders
     where id = v_order and user_id = v_uid for update;
    if not found then raise exception 'Order not found'; end if;
    if v_order_row.bill_id is not null or v_order_row.status = 'billed' then
      raise exception 'This order has already been billed';
    end if;
  end if;

  -- ---- bill date ------------------------------------------------------------
  if coalesce(p_payload->>'bill_date', '') <> '' then
    begin
      v_bill_date := (p_payload->>'bill_date')::timestamptz;
    exception when others then
      raise exception 'Invalid bill date';
    end;
  else
    v_bill_date := now();
  end if;

  -- ---- token / business date ------------------------------------------------
  if coalesce(p_payload->>'token_no', '') <> '' then
    if (p_payload->>'token_no') !~ '^[0-9]+$' or (p_payload->>'token_no')::bigint <= 0 then
      raise exception 'Invalid token number';
    end if;
    v_token_no := (p_payload->>'token_no')::bigint;
    v_bdate := coalesce(nullif(p_payload->>'business_date', '')::date, public.narius_business_date(v_uid));
  elsif v_order is not null then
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

  -- ---- customer -------------------------------------------------------------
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

  -- ---- bill number + snapshot ----------------------------------------------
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
  v_snapshot := jsonb_set(v_snapshot, '{bill_footer}', '"Powered via NARIUS By Abhinash"'::jsonb, true);

  insert into public.bills(
    user_id, customer_id, bill_number, bill_no, public_token, client_token,
    bill_date, customer_name, customer_phone, customer_address,
    subtotal, discount_amount, discount_type, tax_amount, total_amount,
    payment_status, payment_method, payment_details, notes, is_synced,
    business_snapshot, order_type, table_no, kitchen_notes, order_id,
    token_no, business_date
  ) values (
    v_uid, v_customer_id, v_seq::text, v_seq, v_token, v_client,
    v_bill_date, v_name, v_phone, nullif(p_payload->>'customer_address', ''),
    v_subtotal, v_discount, v_discount_type, v_tax_total, v_total,
    v_status, v_payment_method,
    case when jsonb_typeof(coalesce(p_payload->'payment_details', '{}'::jsonb)) = 'object'
         then coalesce(p_payload->'payment_details', '{}'::jsonb) else '{}'::jsonb end,
    left(coalesce(p_payload->>'notes', ''), 500), true, v_snapshot,
    v_order_type,
    nullif(left(btrim(coalesce(p_payload->>'table_no', '')), 30), ''),
    nullif(left(coalesce(p_payload->>'kitchen_notes', ''), 500), ''),
    v_order, v_token_no, v_bdate
  ) returning id into v_bill_id;

  -- ---- pass 2: persist items/addons, deduct stock ---------------------------
  for v_item in select value from jsonb_array_elements(v_items) loop
    v_qty := (v_item->>'quantity')::numeric;
    v_unit_price := (v_item->>'unit_price')::numeric;
    v_rate := coalesce((v_item->>'tax_rate')::numeric, 0);
    v_prod_id := nullif(v_item->>'product_id', '')::uuid;
    v_item_name := left(coalesce(nullif(btrim(coalesce(v_item->>'product_name', '')), ''), 'Item'), 200);
    v_unit := left(coalesce(nullif(v_item->>'unit', ''), 'pcs'), 20);
    v_hsn := left(nullif(v_item->>'hsn_code', ''), 40);
    v_variant := left(nullif(btrim(coalesce(v_item->>'variant_name', '')), ''), 120);
    if v_prod_id is not null then
      select * into v_prod from public.products where id = v_prod_id and user_id = v_uid;
      v_item_name := v_prod.name;
      v_unit := coalesce(nullif(v_prod.unit, ''), 'pcs');
      v_hsn := coalesce(nullif(v_prod.hsn_code, ''), v_hsn);
    end if;

    v_addons_total := 0;
    if (v_item->'addons') is not null and jsonb_typeof(v_item->'addons') = 'array' then
      for v_addon in select value from jsonb_array_elements(v_item->'addons') loop
        v_addons_total := v_addons_total + coalesce((v_addon->>'price')::numeric, 0) * coalesce((v_addon->>'quantity')::numeric, 1);
      end loop;
    end if;
    v_line_total := round((v_unit_price + v_addons_total) * v_qty, 2);
    if v_tax_mode = 'inclusive' and v_rate > 0 then
      v_line_tax := v_line_total - (v_line_total / (1 + v_rate / 100));
    else
      v_line_tax := v_line_total * v_rate / 100;
    end if;
    v_item_tax := round(v_line_tax * v_ratio, 2);

    insert into public.bill_items(
      bill_id, product_id, product_name, variant_name, hsn_code, quantity, unit, unit_price,
      discount_amount, discount_type, tax_rate, tax_amount, addons_total, total
    ) values (
      v_bill_id, v_prod_id, v_item_name, v_variant, v_hsn, v_qty, v_unit, v_unit_price,
      0, 'fixed', v_rate, v_item_tax, round(v_addons_total, 2), v_line_total
    ) returning id into v_item_id;

    if (v_item->'addons') is not null and jsonb_typeof(v_item->'addons') = 'array' then
      for v_addon in select value from jsonb_array_elements(v_item->'addons') loop
        insert into public.bill_item_addons(bill_item_id, addon_name, option_name, price, quantity)
        values (
          v_item_id,
          left(coalesce(nullif(btrim(coalesce(v_addon->>'name', '')), ''), 'Add-on'), 160),
          left(nullif(v_addon->>'option', ''), 160),
          coalesce((v_addon->>'price')::numeric, 0),
          coalesce((v_addon->>'quantity')::numeric, 1)
        );
      end loop;
    end if;

    if v_prod_id is not null then
      select track_inventory, stock_quantity into v_track, v_stock
        from public.products
       where id = v_prod_id and user_id = v_uid
       for update;
      if coalesce(v_track, false) then
        if coalesce(v_stock, 0) < v_qty then
          raise exception 'Insufficient stock for "%" (available %, needed %)', v_item_name, coalesce(v_stock, 0), v_qty;
        end if;
        update public.products
           set stock_quantity = coalesce(v_stock, 0) - v_qty::integer
         where id = v_prod_id and user_id = v_uid;
      end if;
    end if;
  end loop;

  -- ---- payments -------------------------------------------------------------
  for v_pay in select value from jsonb_array_elements(v_payments) loop
    insert into public.payments(user_id, bill_id, amount, method, upi_transaction_id, card_last_four, paid_at, notes)
    values (
      v_uid, v_bill_id, (v_pay->>'amount')::numeric,
      v_pay->>'method',
      nullif(left(coalesce(v_pay->>'upi_transaction_id', ''), 120), ''),
      nullif(left(coalesce(v_pay->>'card_last_four', ''), 4), ''),
      now(),
      nullif(left(coalesce(v_pay->>'notes', ''), 300), '')
    );
  end loop;

  if v_customer_id is not null then
    update public.customers
       set total_purchases = coalesce(total_purchases, 0) + v_total,
           outstanding_balance = coalesce(outstanding_balance, 0) + coalesce(v_pay_credit, 0)
     where id = v_customer_id;
  end if;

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
$function$;

-- ------------------------------------------------------ permission hardening ---
-- Anonymous visitors only need the public bill + feedback RPCs. They never
-- need table access. Internal helper/trigger functions are not callable by
-- clients at all.

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

revoke all on all functions in schema public from public;
revoke all on all functions in schema public from anon;

grant select on public.audit_logs to authenticated;

revoke insert, update, delete, truncate, references, trigger on public.users from anon, authenticated;
revoke select on public.users from anon, authenticated;
grant select (id, username, role, created_at, updated_at) on public.users to authenticated;

grant execute on function public.get_public_bill(text) to anon, authenticated;
grant execute on function public.submit_bill_feedback(text, integer, text) to anon, authenticated;

grant execute on function public.create_bill_atomic(jsonb) to authenticated;
grant execute on function public.edit_bill_atomic(uuid, jsonb) to authenticated;
grant execute on function public.void_bill(uuid, text, numeric) to authenticated;
grant execute on function public.set_bill_print_status(uuid, text) to authenticated;
grant execute on function public.get_bill_full(uuid) to authenticated;
grant execute on function public.save_order(jsonb) to authenticated;
grant execute on function public.update_order(uuid, jsonb) to authenticated;
grant execute on function public.delete_order(uuid) to authenticated;
grant execute on function public.allocate_order_token(uuid) to authenticated;
grant execute on function public.create_kot(jsonb) to authenticated;
grant execute on function public.set_kot_status(uuid, text) to authenticated;
grant execute on function public.mark_kot_printed(uuid) to authenticated;
grant execute on function public.attach_bill_order(uuid, uuid, text, text, text) to authenticated;
grant execute on function public.complete_all_active_kots() to authenticated;
grant execute on function public.analytics_extras(timestamptz, timestamptz) to authenticated;
grant execute on function public.delete_all_business_data(text) to authenticated;
grant execute on function public.sync_business_sequences() to authenticated;

-- Trigger/helper functions are never callable by a client. Supabase grants
-- execute to authenticated by default on new functions, so revoke explicitly.
revoke execute on function public.narius_audit_row() from authenticated;
revoke execute on function public.narius_fill_bill_caption() from authenticated;
revoke execute on function public.narius_sync_order_bill_total() from authenticated;
