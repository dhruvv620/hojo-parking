-- Howard Johnson Parking Manager: database setup
-- Run this whole file once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again: it only creates things that do not exist yet and
-- replaces the functions/trigger.

-- 1. How many cars fit inside the fence.
--    If the lot size ever changes, change section 23 below AND src/lib/config.ts.
create or replace function public.lot_capacity()
returns int
language sql
immutable
as $$ select 59 $$;

-- 2. The parking book.
create table if not exists public.parking_records (
  id             uuid primary key default gen_random_uuid(),
  guest_name     text not null check (length(trim(guest_name)) > 0),
  phone          text,
  room_number    text,
  source         text not null default 'walk_in' check (source in ('walk_in', 'online')),
  license_plate  text not null check (length(trim(license_plate)) > 0),
  plate_state    text,
  make           text,
  model          text,
  color          text,
  -- inside  = inside the fence, counts toward the Lot 1 limit
  -- outside = parked outside the fence because the lot was full
  location       text not null default 'inside' check (location in ('inside', 'outside')),
  -- reserved    = future reservation, not here yet, takes no spot
  -- parked      = car is here (auto checks out when checkout_at passes)
  -- checked_out = checked out early by staff
  -- cancelled   = reservation that never came
  status         text not null default 'parked'
                 check (status in ('reserved', 'parked', 'checked_out', 'cancelled')),
  arrival_at     timestamptz not null default now(),
  days           int not null default 1 check (days between 1 and 365),
  -- always arrival_at + days x 24 hours, filled in by the trigger below
  checkout_at    timestamptz not null default now(),
  checked_out_at timestamptz,
  fence_told     boolean not null default false,
  notes          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  created_by     uuid default auth.uid(),
  updated_by     uuid default auth.uid()
);

-- Added later: confirmation number from online bookings, map pin.
-- Where the car is parked on the lot map (optional).
-- Stored as a position on the map picture: 0-100 from the left and from the top.
alter table public.parking_records add column if not exists spot_x numeric(5, 2) check (spot_x between 0 and 100);
alter table public.parking_records add column if not exists spot_y numeric(5, 2) check (spot_y between 0 and 100);
-- Which parking area the map pin is on: fenced (402/406 E Melvin St),
-- lot401 (401 E Melvin St) or hotel (behind the hotel, 4120 E Van Buren St).
alter table public.parking_records add column if not exists spot_map text;
update public.parking_records set spot_map = 'fenced' where spot_x is not null and spot_map is null;
-- confirmation number:
alter table public.parking_records add column if not exists confirmation_number text;

create index if not exists parking_records_status_idx   on public.parking_records (status, checkout_at);
create index if not exists parking_records_arrival_idx  on public.parking_records (arrival_at);
create index if not exists parking_records_plate_idx    on public.parking_records (license_plate);
create index if not exists parking_records_name_idx     on public.parking_records (lower(guest_name));
create index if not exists parking_records_conf_idx     on public.parking_records (confirmation_number);

-- 3. Before every save: clean up the plate, work out the check-out time,
--    and refuse to go over the limit inside the fence.
create or replace function public.parking_records_before_save()
returns trigger
language plpgsql
as $$
declare
  inside_now int;
  newly_inside boolean;
begin
  new.license_plate := upper(regexp_replace(trim(new.license_plate), '\s+', ' ', 'g'));
  new.plate_state   := nullif(upper(trim(coalesce(new.plate_state, ''))), '');
  new.checkout_at   := new.arrival_at + make_interval(hours => new.days * 24);
  new.updated_at    := now();
  new.updated_by    := coalesce(auth.uid(), new.updated_by);

  if new.status = 'checked_out' and new.checked_out_at is null then
    new.checked_out_at := now();
  elsif new.status <> 'checked_out' then
    new.checked_out_at := null;
  end if;

  -- Only check the limit when this save makes the car take an inside spot
  -- it did not already have (so editing a parked car's name never fails).
  if new.status = 'parked' and new.location = 'inside' and new.checkout_at > now() then
    if tg_op = 'INSERT' then
      newly_inside := true;
    else
      newly_inside := not (old.status = 'parked' and old.location = 'inside' and old.checkout_at > now());
    end if;

    if newly_inside then
      -- one save at a time, so two desks cannot both take the last spot
      perform pg_advisory_xact_lock(67067);
      select count(*) into inside_now
        from public.parking_records
       where status = 'parked'
         and location = 'inside'
         and checkout_at > now()
         and id <> new.id;
      if inside_now >= public.lot_capacity() then
        raise exception 'LOT_FULL: all % inside spots are taken', public.lot_capacity()
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists parking_records_before_save on public.parking_records;
create trigger parking_records_before_save
  before insert or update on public.parking_records
  for each row execute function public.parking_records_before_save();

-- 4. Only logged-in staff can see or change anything.
alter table public.parking_records enable row level security;

drop policy if exists "staff can read"   on public.parking_records;
drop policy if exists "staff can add"    on public.parking_records;
drop policy if exists "staff can edit"   on public.parking_records;
drop policy if exists "staff can delete" on public.parking_records;

create policy "staff can read"   on public.parking_records for select to authenticated using (true);
create policy "staff can add"    on public.parking_records for insert to authenticated with check (true);
create policy "staff can edit"   on public.parking_records for update to authenticated using (true) with check (true);
create policy "staff can delete" on public.parking_records for delete to authenticated using (true);

-- 5. Live updates: when one desk adds a car, every open screen updates.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'parking_records'
  ) then
    alter publication supabase_realtime add table public.parking_records;
  end if;
end;
$$;

-- 6. Tell Supabase's API to pick up any new columns right away.
notify pgrst, 'reload schema';

-- 7. Stay history log (same as update-3-stay-history.sql)

-- Fields the app fills in with an update so the log can record WHY it changed.
-- They are cleared again straight away; the log keeps the values.
alter table public.parking_records add column if not exists change_note    text;
alter table public.parking_records add column if not exists change_payment text;
alter table public.parking_records add column if not exists change_amount  numeric(10, 2);

-- One row per change to a stay.
create table if not exists public.stay_changes (
  id             uuid primary key default gen_random_uuid(),
  record_id      uuid not null references public.parking_records (id) on delete cascade,
  changed_at     timestamptz not null default now(),
  changed_by     uuid default auth.uid(),
  changed_by_email text,
  -- created, arrived, extended, shortened, dates_changed, checked_out, reopened,
  -- cancelled, restored, moved, edited, note
  kind           text not null,
  old_arrival_at timestamptz,
  old_days       int,
  old_checkout_at timestamptz,
  new_arrival_at timestamptz,
  new_days       int,
  new_checkout_at timestamptz,
  old_location   text,
  new_location   text,
  details        text,
  -- paid / unpaid / free (null = not about money)
  payment        text check (payment in ('paid', 'unpaid', 'free')),
  amount         numeric(10, 2),
  note           text,
  paid_marked_at timestamptz
);
create index if not exists stay_changes_record_idx on public.stay_changes (record_id, changed_at desc);

-- Email of the staff member making the change (from their login).
create or replace function public.current_staff_email()
returns text
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claims', true), '')::json ->> 'email'
$$;

-- Writes a log row for every meaningful change.
create or replace function public.parking_records_log_changes()
returns trigger
language plpgsql
as $$
declare
  k text;
  changed text[] := '{}';
  dates_changed boolean;
begin
  if tg_op = 'INSERT' then
    insert into public.stay_changes (record_id, kind, new_arrival_at, new_days, new_checkout_at, new_location, changed_by_email)
    values (new.id, case when new.status = 'reserved' then 'reserved' else 'created' end,
            new.arrival_at, new.days, new.checkout_at, new.location, public.current_staff_email());
    return null;
  end if;

  dates_changed := new.days is distinct from old.days or new.arrival_at is distinct from old.arrival_at;

  if new.status is distinct from old.status then
    k := case
      when old.status = 'reserved' and new.status = 'parked' then 'arrived'
      when new.status = 'checked_out' then 'checked_out'
      when new.status = 'cancelled' then 'cancelled'
      when old.status = 'cancelled' then 'restored'
      when old.status = 'checked_out' then 'reopened'
      else 'edited' end;
  elsif dates_changed then
    k := case
      when new.arrival_at is distinct from old.arrival_at and new.days = old.days then 'dates_changed'
      when new.checkout_at > old.checkout_at then 'extended'
      when new.checkout_at < old.checkout_at then 'shortened'
      else 'dates_changed' end;
  elsif new.location is distinct from old.location then
    k := 'moved';
  end if;

  if new.guest_name    is distinct from old.guest_name    then changed := array_append(changed, 'name'::text); end if;
  if new.license_plate is distinct from old.license_plate then changed := array_append(changed, 'plate'::text); end if;
  if new.plate_state   is distinct from old.plate_state   then changed := array_append(changed, 'state'::text); end if;
  if new.make          is distinct from old.make          then changed := array_append(changed, 'make'::text); end if;
  if new.model         is distinct from old.model         then changed := array_append(changed, 'model'::text); end if;
  if new.color         is distinct from old.color         then changed := array_append(changed, 'color'::text); end if;
  if new.phone         is distinct from old.phone         then changed := array_append(changed, 'phone'::text); end if;
  if new.room_number   is distinct from old.room_number   then changed := array_append(changed, 'room'::text); end if;
  if new.confirmation_number is distinct from old.confirmation_number then changed := array_append(changed, 'confirmation #'::text); end if;
  if new.notes         is distinct from old.notes         then changed := array_append(changed, 'notes'::text); end if;
  if new.spot_x is distinct from old.spot_x or new.spot_y is distinct from old.spot_y or new.spot_map is distinct from old.spot_map then changed := array_append(changed, 'map pin'::text); end if;

  if k is null and cardinality(changed) > 0 then k := 'edited'; end if;
  if k is null and new.change_note is not null then k := 'note'; end if;

  if k is not null then
    insert into public.stay_changes (
      record_id, kind, old_arrival_at, old_days, old_checkout_at, new_arrival_at, new_days, new_checkout_at,
      old_location, new_location, details, payment, amount, note, changed_by_email)
    values (
      new.id, k, old.arrival_at, old.days, old.checkout_at, new.arrival_at, new.days, new.checkout_at,
      old.location, new.location,
      case when cardinality(changed) > 0 then 'Changed ' || array_to_string(changed, ', ') end,
      new.change_payment, new.change_amount, nullif(trim(new.change_note), ''), public.current_staff_email());
  end if;

  -- clear the one-time fields so they are never reused
  new.change_note := null;
  new.change_payment := null;
  new.change_amount := null;
  return new;
end;
$$;

-- Runs after parking_records_before_save (triggers run in name order),
-- so check-out time is already worked out.
drop trigger if exists parking_records_log_update on public.parking_records;
create trigger parking_records_log_update
  before update on public.parking_records
  for each row execute function public.parking_records_log_changes();

drop trigger if exists parking_records_log_insert on public.parking_records;
create trigger parking_records_log_insert
  after insert on public.parking_records
  for each row execute function public.parking_records_log_changes();

-- Staff can read the log, add to it, and mark an unpaid change as paid.
-- Nobody can delete log rows (they go only when the whole record is deleted).
alter table public.stay_changes enable row level security;
drop policy if exists "staff can read log"   on public.stay_changes;
drop policy if exists "staff can add log"    on public.stay_changes;
drop policy if exists "staff can mark paid"  on public.stay_changes;
create policy "staff can read log"  on public.stay_changes for select to authenticated using (true);
create policy "staff can add log"   on public.stay_changes for insert to authenticated with check (true);
create policy "staff can mark paid" on public.stay_changes for update to authenticated using (true) with check (true);

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'stay_changes'
  ) then
    alter publication supabase_realtime add table public.stay_changes;
  end if;
end;
$$;

notify pgrst, 'reload schema';

-- 8. Lots, vehicle type and guest self check-in (same as update-6-lots-and-guest-form.sql)

-- 1. New columns ----------------------------------------------------------
-- lot1 = fenced lot, 402/406 E Melvin St (Cars & SUVs, counts toward the limit)
-- lot2 = 401 E Melvin St (Trucks only)
-- lot3 = any vehicle
-- hotel = behind the hotel
alter table public.parking_records add column if not exists lot text check (lot in ('lot1', 'lot2', 'lot3', 'hotel'));
alter table public.parking_records add column if not exists vehicle_type text check (vehicle_type in ('car', 'suv', 'truck'));

-- guests who check themselves in are marked as such
alter table public.parking_records drop constraint if exists parking_records_source_check;
alter table public.parking_records add constraint parking_records_source_check
  check (source in ('walk_in', 'online', 'guest_form'));

-- 2. Keep lot and inside/outside in step, then the old checks still work ----
create or replace function public.parking_records_before_save()
returns trigger
language plpgsql
as $$
declare
  inside_now int;
  newly_inside boolean;
begin
  -- Lot decides inside/outside: only Lot 1 (the fenced lot) is "inside" and counts toward the limit.
  if new.lot is not null then
    new.location := case when new.lot = 'lot1' then 'inside' else 'outside' end;
  elsif new.location = 'inside' then
    new.lot := 'lot1';
  end if;

  new.license_plate := upper(regexp_replace(trim(new.license_plate), '\s+', ' ', 'g'));
  new.plate_state   := nullif(upper(trim(coalesce(new.plate_state, ''))), '');
  new.checkout_at   := new.arrival_at + make_interval(hours => new.days * 24);
  new.updated_at    := now();
  new.updated_by    := coalesce(auth.uid(), new.updated_by);

  if new.status = 'checked_out' and new.checked_out_at is null then
    new.checked_out_at := now();
  elsif new.status <> 'checked_out' then
    new.checked_out_at := null;
  end if;

  -- Only check the limit when this save makes the car take an inside spot
  -- it did not already have (so editing a parked car's name never fails).
  if new.status = 'parked' and new.location = 'inside' and new.checkout_at > now() then
    if tg_op = 'INSERT' then
      newly_inside := true;
    else
      newly_inside := not (old.status = 'parked' and old.location = 'inside' and old.checkout_at > now());
    end if;

    if newly_inside then
      -- one save at a time, so two desks cannot both take the last spot
      perform pg_advisory_xact_lock(67067);
      select count(*) into inside_now
        from public.parking_records
       where status = 'parked'
         and location = 'inside'
         and checkout_at > now()
         and id <> new.id;
      if inside_now >= public.lot_capacity() then
        raise exception 'LOT_FULL: all % inside spots are taken', public.lot_capacity()
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  return new;
end;
$$;

-- 3. Stay history also records lot and vehicle type changes -------------------
create or replace function public.parking_records_log_changes()
returns trigger
language plpgsql
as $$
declare
  k text;
  changed text[] := '{}';
  dates_changed boolean;
begin
  if tg_op = 'INSERT' then
    insert into public.stay_changes (record_id, kind, new_arrival_at, new_days, new_checkout_at, new_location, changed_by_email)
    values (new.id, case when new.status = 'reserved' then 'reserved' else 'created' end,
            new.arrival_at, new.days, new.checkout_at, coalesce(new.lot, new.location), public.current_staff_email());
    return null;
  end if;

  dates_changed := new.days is distinct from old.days or new.arrival_at is distinct from old.arrival_at;

  if new.status is distinct from old.status then
    k := case
      when old.status = 'reserved' and new.status = 'parked' then 'arrived'
      when new.status = 'checked_out' then 'checked_out'
      when new.status = 'cancelled' then 'cancelled'
      when old.status = 'cancelled' then 'restored'
      when old.status = 'checked_out' then 'reopened'
      else 'edited' end;
  elsif dates_changed then
    k := case
      when new.arrival_at is distinct from old.arrival_at and new.days = old.days then 'dates_changed'
      when new.checkout_at > old.checkout_at then 'extended'
      when new.checkout_at < old.checkout_at then 'shortened'
      else 'dates_changed' end;
  elsif new.lot is distinct from old.lot or new.location is distinct from old.location then
    k := 'moved';
  end if;

  if new.guest_name    is distinct from old.guest_name    then changed := array_append(changed, 'name'::text); end if;
  if new.license_plate is distinct from old.license_plate then changed := array_append(changed, 'plate'::text); end if;
  if new.plate_state   is distinct from old.plate_state   then changed := array_append(changed, 'state'::text); end if;
  if new.make          is distinct from old.make          then changed := array_append(changed, 'make'::text); end if;
  if new.model         is distinct from old.model         then changed := array_append(changed, 'model'::text); end if;
  if new.color         is distinct from old.color         then changed := array_append(changed, 'color'::text); end if;
  if new.phone         is distinct from old.phone         then changed := array_append(changed, 'phone'::text); end if;
  if new.room_number   is distinct from old.room_number   then changed := array_append(changed, 'room'::text); end if;
  if new.confirmation_number is distinct from old.confirmation_number then changed := array_append(changed, 'confirmation #'::text); end if;
  if new.vehicle_type is distinct from old.vehicle_type then changed := array_append(changed, 'vehicle type'::text); end if;
  if new.notes         is distinct from old.notes         then changed := array_append(changed, 'notes'::text); end if;
  if new.spot_x is distinct from old.spot_x or new.spot_y is distinct from old.spot_y or new.spot_map is distinct from old.spot_map then changed := array_append(changed, 'map pin'::text); end if;

  if k is null and cardinality(changed) > 0 then k := 'edited'; end if;
  if k is null and new.change_note is not null then k := 'note'; end if;

  if k is not null then
    insert into public.stay_changes (
      record_id, kind, old_arrival_at, old_days, old_checkout_at, new_arrival_at, new_days, new_checkout_at,
      old_location, new_location, details, payment, amount, note, changed_by_email)
    values (
      new.id, k, old.arrival_at, old.days, old.checkout_at, new.arrival_at, new.days, new.checkout_at,
      coalesce(old.lot, old.location), coalesce(new.lot, new.location),
      case when cardinality(changed) > 0 then 'Changed ' || array_to_string(changed, ', ') end,
      new.change_payment, new.change_amount, nullif(trim(new.change_note), ''), public.current_staff_email());
  end if;

  -- clear the one-time fields so they are never reused
  new.change_note := null;
  new.change_payment := null;
  new.change_amount := null;
  return new;
end;
$$;

-- 4. Move existing data to the new lot names (without filling the history) --
alter table public.parking_records disable trigger parking_records_log_update;
update public.parking_records set spot_map = 'lot1' where spot_map = 'fenced';
update public.parking_records set spot_map = 'lot2' where spot_map = 'lot401';
update public.parking_records set lot = 'lot1' where lot is null and location = 'inside';
update public.parking_records set lot = spot_map where lot is null and location = 'outside' and spot_map in ('lot2', 'lot3', 'hotel');
alter table public.parking_records enable trigger parking_records_log_update;

-- 5. Settings: the secret code inside the check-in QR code -------------------
create table if not exists public.app_settings (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
drop policy if exists "staff can read settings"   on public.app_settings;
drop policy if exists "staff can change settings" on public.app_settings;
create policy "staff can read settings"   on public.app_settings for select to authenticated using (true);
create policy "staff can change settings" on public.app_settings for update to authenticated using (true) with check (true);
insert into public.app_settings (key, value)
values ('checkin_token', replace(gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- 6. What the public check-in page may ask: is the code valid, and is Lot 1 full?
create or replace function public.guest_lot_info(p_token text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  ok boolean;
  used int;
begin
  select exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) into ok;
  if not ok then
    return json_build_object('ok', false);
  end if;
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  return json_build_object('ok', true, 'capacity', lot_capacity(), 'lot1_available', greatest(0, lot_capacity() - used));
end;
$$;

-- 7. The only thing the public check-in page can do: check a guest in -------
create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null  -- hidden spam trap; real people leave it empty
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  n_days int;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  recent int;
begin
  if not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    raise exception 'INVALID_LINK: This check-in link is no longer valid. Please ask the front desk.';
  end if;
  if coalesce(p_website, '') <> '' then
    raise exception 'INVALID: Could not submit.';
  end if;

  select count(*) into recent from parking_records
   where source = 'guest_form' and created_at > now() - interval '1 minute';
  if recent >= 10 then
    raise exception 'BUSY: Too many check-ins right now. Please wait a minute and try again.';
  end if;

  p_name  := trim(coalesce(p_name, ''));
  p_plate := trim(coalesce(p_plate, ''));
  p_make  := trim(coalesce(p_make, ''));
  p_model := trim(coalesce(p_model, ''));
  if length(p_name) < 2 or length(p_name) > 80 then raise exception 'CHECK: Please enter your full name.'; end if;
  if length(p_plate) < 2 or length(p_plate) > 12 then raise exception 'CHECK: Please enter your license plate.'; end if;
  if p_vehicle_type not in ('car', 'suv', 'truck') then raise exception 'CHECK: Please choose Car, SUV or Truck.'; end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    raise exception 'CHECK: Please enter the make and model.';
  end if;
  n_days := p_checkout_date - today;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    raise exception 'CHECK: Please pick a check-out date after today (up to 60 days).';
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    select count(*) into used from parking_records
     where status = 'parked' and location = 'inside' and checkout_at > now();
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;

  -- the Stay history shows who did it
  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- if they booked online and the confirmation # matches a waiting reservation, check that in
  if nullif(trim(coalesce(p_confirmation, '')), '') is not null then
    select id into res_id from parking_records
     where status = 'reserved' and lower(trim(confirmation_number)) = lower(trim(p_confirmation))
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = 'parked', arrival_at = now(), days = n_days, lot = chosen,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(trim(coalesce(p_state, '')), ''),
          make = p_make, model = p_model, color = nullif(trim(coalesce(p_color, '')), ''),
          phone = coalesce(nullif(trim(coalesce(p_phone, '')), ''), phone)
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, status, arrival_at, days, created_by, updated_by)
        values (
          p_name, nullif(trim(coalesce(p_phone, '')), ''), 'guest_form', p_vehicle_type, p_plate,
          nullif(trim(coalesce(p_state, '')), ''), p_make, p_model, nullif(trim(coalesce(p_color, '')), ''),
          nullif(trim(coalesce(p_confirmation, '')), ''), chosen, 'parked', now(), n_days, null, null)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      -- Lot 1 filled up at this very moment: send them to Lot 3 instead
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        chosen := 'lot3';
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null);
end;
$$;

revoke all on function public.guest_lot_info(text) from public;
revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text) from public;
grant execute on function public.guest_lot_info(text) to anon, authenticated;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- 9. Automatic Google Sheet backup (same as update-7-sheet-backup.sql)

-- pg_net lets the database send web requests (Supabase includes it).
create extension if not exists pg_net;

-- Where to send backups (set from the app's Backup page). Empty = backup off.
insert into public.app_settings (key, value) values ('backup_url', '') on conflict (key) do nothing;
insert into public.app_settings (key, value)
values ('backup_key', replace(gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;
insert into public.app_settings (key, value) values ('backup_last_full', '') on conflict (key) do nothing;

-- Send one message to the Google Sheet. Never lets a backup problem stop a save.
create or replace function public.backup_send(payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target text;
begin
  select value into target from app_settings where key = 'backup_url';
  if coalesce(target, '') = '' then
    return;
  end if;
  perform net.http_post(
    url := target,
    body := payload,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 10000
  );
exception when others then
  raise warning 'backup_send failed: %', sqlerrm;
end;
$$;

-- Every new, changed or deleted car goes to the "Cars" tab.
create or replace function public.backup_car_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform backup_send(jsonb_build_object(
    'kind', 'car',
    'op', tg_op,
    'record', to_jsonb(case when tg_op = 'DELETE' then old else new end)
  ));
  return null;
end;
$$;

drop trigger if exists backup_parking_records on public.parking_records;
create trigger backup_parking_records
  after insert or update or delete on public.parking_records
  for each row execute function public.backup_car_trigger();

-- Every Stay history entry goes to the "Stay history" tab.
create or replace function public.backup_change_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform backup_send(jsonb_build_object('kind', 'change', 'op', tg_op, 'record', to_jsonb(new)));
  return null;
end;
$$;

drop trigger if exists backup_stay_changes on public.stay_changes;
create trigger backup_stay_changes
  after insert or update on public.stay_changes
  for each row execute function public.backup_change_trigger();

-- "Send everything now": rewrites both tabs with all data (used when first
-- connecting the sheet, or any time you want a fresh full copy).
create or replace function public.backup_full()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  n_cars int;
  n_changes int;
begin
  if auth.uid() is null then
    raise exception 'Staff only';
  end if;
  if coalesce((select value from app_settings where key = 'backup_url'), '') = '' then
    raise exception 'NO_BACKUP: Connect a Google Sheet first.';
  end if;
  select count(*) into n_cars from parking_records;
  select count(*) into n_changes from stay_changes;
  perform backup_send(jsonb_build_object(
    'kind', 'full',
    'cars', coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at) from parking_records p), '[]'::jsonb),
    'changes', coalesce((select jsonb_agg(to_jsonb(s) order by s.changed_at) from stay_changes s), '[]'::jsonb)
  ));
  update app_settings set value = now()::text, updated_at = now() where key = 'backup_last_full';
  return json_build_object('cars', n_cars, 'changes', n_changes);
end;
$$;

-- "Send test": one small message so you can see the sheet is connected.
create or replace function public.backup_test()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Staff only';
  end if;
  perform backup_send(jsonb_build_object('kind', 'test', 'at', now()));
end;
$$;

revoke all on function public.backup_send(jsonb) from public, anon, authenticated;
revoke all on function public.backup_full() from public, anon;
revoke all on function public.backup_test() from public, anon;
grant execute on function public.backup_full() to authenticated;
grant execute on function public.backup_test() to authenticated;

notify pgrst, 'reload schema';

-- 10. Security hardening (same as update-8-security.sql)
-- 1. Staff allowlist ----------------------------------------------------------
create table if not exists public.staff (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  email    text,
  added_at timestamptz not null default now(),
  added_by text
);
alter table public.staff enable row level security;

-- everyone who already has an account keeps working. Only done the very
-- first time (empty staff list), so running this file again never approves
-- accounts made since.
insert into public.staff (user_id, email, added_by)
select id, email, 'existing account' from auth.users
where not exists (select 1 from public.staff)
on conflict (user_id) do nothing;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and exists (select 1 from staff where user_id = auth.uid());
$$;
revoke all on function public.is_staff() from public;
grant execute on function public.is_staff() to anon, authenticated;

-- a brand-new setup: the first account ever made becomes staff
create or replace function public.staff_first_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (select 1 from staff) then
    insert into staff (user_id, email, added_by) values (new.id, new.email, 'first account');
  end if;
  return new;
end;
$$;
drop trigger if exists staff_first_user on auth.users;
create trigger staff_first_user after insert on auth.users
  for each row execute function public.staff_first_user();

-- staff can see the list of accounts (approved and waiting)
create or replace function public.staff_list()
returns table (user_id uuid, email text, approved boolean, created_at timestamptz, last_sign_in_at timestamptz, added_by text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  return query
    select u.id, u.email::text, s.user_id is not null, u.created_at, u.last_sign_in_at, s.added_by
      from auth.users u left join staff s on s.user_id = u.id
     order by (s.user_id is null) desc, u.created_at;
end;
$$;

-- approve (p_on = true) or remove (false) an account
create or replace function public.staff_set(p_user uuid, p_on boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me text := (select email from auth.users where id = auth.uid());
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if p_on then
    insert into staff (user_id, email, added_by)
    select id, email, coalesce(me, 'staff') from auth.users where id = p_user
    on conflict (user_id) do nothing;
  else
    if p_user = auth.uid() then
      raise exception 'You can''t remove your own access.';
    end if;
    delete from staff where user_id = p_user;
  end if;
end;
$$;
revoke all on function public.staff_list() from public, anon;
revoke all on function public.staff_set(uuid, boolean) from public, anon;
grant execute on function public.staff_list() to authenticated;
grant execute on function public.staff_set(uuid, boolean) to authenticated;

drop policy if exists "staff can see staff" on public.staff;
create policy "staff can see staff" on public.staff for select to authenticated using (public.is_staff());

-- 2. Every table: approved staff only ----------------------------------------
drop policy if exists "staff can read"   on public.parking_records;
drop policy if exists "staff can add"    on public.parking_records;
drop policy if exists "staff can edit"   on public.parking_records;
drop policy if exists "staff can delete" on public.parking_records;
create policy "staff can read"   on public.parking_records for select to authenticated using (public.is_staff());
create policy "staff can add"    on public.parking_records for insert to authenticated with check (public.is_staff());
create policy "staff can edit"   on public.parking_records for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "staff can delete" on public.parking_records for delete to authenticated using (public.is_staff());

-- Stay history: read only. Rows are written by the database (trigger below).
drop policy if exists "staff can read log"  on public.stay_changes;
drop policy if exists "staff can add log"   on public.stay_changes;
drop policy if exists "staff can mark paid" on public.stay_changes;
create policy "staff can read log" on public.stay_changes for select to authenticated using (public.is_staff());

-- the history trigger writes with its own rights, so nobody needs insert rights
alter function public.parking_records_log_changes() security definer;
alter function public.parking_records_log_changes() set search_path = public, pg_temp;

-- unpaid -> paid is the only change allowed to a history row
create or replace function public.mark_change_paid(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  update stay_changes set payment = 'paid', paid_marked_at = now()
   where id = p_id and payment = 'unpaid';
end;
$$;
revoke all on function public.mark_change_paid(uuid) from public, anon;
grant execute on function public.mark_change_paid(uuid) to authenticated;

-- Settings: staff can read; the only thing changed directly is the backup URL.
drop policy if exists "staff can read settings"   on public.app_settings;
drop policy if exists "staff can change settings" on public.app_settings;
create policy "staff can read settings" on public.app_settings for select to authenticated using (public.is_staff());
create policy "staff can change settings" on public.app_settings for update to authenticated
  using (public.is_staff() and key = 'backup_url')
  with check (public.is_staff() and key = 'backup_url'
              and (value = '' or value ~ '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec\?key=[A-Za-z0-9]+$'));

-- new QR code (old one stops working); strong random code from the database
create or replace function public.rotate_checkin_token()
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  t text := replace(gen_random_uuid()::text, '-', '');
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  update app_settings set value = t, updated_at = now() where key = 'checkin_token';
  return t;
end;
$$;
revoke all on function public.rotate_checkin_token() from public, anon;
grant execute on function public.rotate_checkin_token() to authenticated;

-- 3. Records: who created a record and when can't be rewritten ----------------
create or replace function public.parking_records_keep_created()
returns trigger
language plpgsql
as $$
begin
  new.id := old.id;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  return new;
end;
$$;
drop trigger if exists parking_records_keep_created on public.parking_records;
create trigger parking_records_keep_created before update on public.parking_records
  for each row execute function public.parking_records_keep_created();

-- 4. Backup functions: approved staff only ------------------------------------
create or replace function public.backup_full()
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n_cars int;
  n_changes int;
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if coalesce((select value from app_settings where key = 'backup_url'), '') = '' then
    raise exception 'NO_BACKUP: Connect a Google Sheet first.';
  end if;
  select count(*) into n_cars from parking_records;
  select count(*) into n_changes from stay_changes;
  perform backup_send(jsonb_build_object(
    'kind', 'full',
    'cars', coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at) from parking_records p), '[]'::jsonb),
    'changes', coalesce((select jsonb_agg(to_jsonb(s) order by s.changed_at) from stay_changes s), '[]'::jsonb)
  ));
  update app_settings set value = now()::text, updated_at = now() where key = 'backup_last_full';
  return json_build_object('cars', n_cars, 'changes', n_changes);
end;
$$;

create or replace function public.backup_test()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  perform backup_send(jsonb_build_object('kind', 'test', 'at', now()));
end;
$$;

alter function public.backup_send(jsonb) set search_path = public, pg_temp;
alter function public.backup_car_trigger() set search_path = public, pg_temp;
alter function public.backup_change_trigger() set search_path = public, pg_temp;
alter function public.guest_lot_info(text) set search_path = public, pg_temp;

-- 5. Guest check-in: limits, duplicates, safer reservation match -------------
-- Every attempt (even failed ones) is counted, per device and overall.
create table if not exists public.guest_checkin_attempts (
  id bigserial primary key,
  ip text not null,
  at timestamptz not null default now()
);
create index if not exists guest_checkin_attempts_at_idx on public.guest_checkin_attempts (at);
alter table public.guest_checkin_attempts enable row level security;  -- no policies: private

drop function if exists public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text);
create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null  -- hidden spam trap; real people leave it empty
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  if length(p_phone) > 25 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  n_days := p_checkout_date - today;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after today (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = 'parked' and checkout_at > now() and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    select count(*) into used from parking_records
     where status = 'parked' and location = 'inside' and checkout_at > now();
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = 'parked', arrival_at = now(), days = n_days, lot = chosen,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone)
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, status, arrival_at, days, created_by, updated_by)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen, 'parked', now(), n_days, null, null)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        chosen := 'lot3';
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- 11. History paging (same as update-9-history-paging.sql)
-- When the car left: the early check-out time, or the planned check-out time.
-- The database keeps it up to date by itself.
alter table public.parking_records
  add column if not exists left_at timestamptz
  generated always as (
    case
      when status = 'checked_out' then checked_out_at
      when status = 'parked' then checkout_at
    end
  ) stored;

-- Indexes so each History page loads quickly however many records there are.
create index if not exists parking_records_left_idx    on public.parking_records (left_at desc, id);
create index if not exists parking_records_arrival2_idx on public.parking_records (arrival_at desc, id);
create index if not exists parking_records_name2_idx   on public.parking_records (guest_name, id);
create index if not exists parking_records_lot_idx     on public.parking_records (lot, arrival_at desc);

notify pgrst, 'reload schema';

-- 12. Lot "Full" switches (same as update-10-lot-full-switches.sql)
-- Lots marked full, e.g. 'lot1,lot3'. Empty = all open.
insert into public.app_settings (key, value) values ('lots_full', '') on conflict (key) do nothing;

-- Staff turn a lot's Full switch on or off.
create or replace function public.set_lot_full(p_lot text, p_full boolean)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cur text[];
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if p_lot not in ('lot1', 'lot2', 'lot3', 'hotel') then
    raise exception 'Unknown lot';
  end if;
  select coalesce(string_to_array(nullif(value, ''), ','), '{}') into cur from app_settings where key = 'lots_full';
  cur := array_remove(coalesce(cur, '{}'), p_lot);
  if p_full then
    cur := cur || p_lot;
  end if;
  update app_settings set value = array_to_string(cur, ','), updated_at = now() where key = 'lots_full';
  return array_to_string(cur, ',');
end;
$$;
revoke all on function public.set_lot_full(text, boolean) from public, anon;
grant execute on function public.set_lot_full(text, boolean) to authenticated;

-- The check-in page also learns which lots are marked full.
create or replace function public.guest_lot_info(p_token text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  used int;
begin
  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false);
  end if;
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  return json_build_object(
    'ok', true,
    'capacity', lot_capacity(),
    'lot1_available', greatest(0, lot_capacity() - used),
    'lots_full', coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}'));
end;
$$;

-- Guest check-in: a lot marked full means "ask the front desk" (no lot assigned).
create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null  -- hidden spam trap; real people leave it empty
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  wanted text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  if length(p_phone) > 25 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  n_days := p_checkout_date - today;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after today (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = 'parked' and checkout_at > now() and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    select count(*) into used from parking_records
     where status = 'parked' and location = 'inside' and checkout_at > now();
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;
  -- staff marked that lot full: no lot; the guest asks the front desk
  wanted := chosen;
  if chosen = any (flagged) then
    chosen := null;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = 'parked', arrival_at = now(), days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone)
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, 'parked', now(), n_days, null, null)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        wanted := 'lot3';
        chosen := case when 'lot3' = any (flagged) then null else 'lot3' end;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then wanted end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- 13. Guests choose their lot (same as update-11-guest-lot-choice.sql)
drop function if exists public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text);

create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null,  -- hidden spam trap; real people leave it empty
  p_lot text default null       -- the lot the guest picked (optional)
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  wanted text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  if length(p_phone) > 25 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  n_days := p_checkout_date - today;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after today (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = 'parked' and checkout_at > now() and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;
  -- the guest picked a lot: use it if their vehicle is allowed there, it isn't
  -- marked full, and (for Lot 1) there is still a spot
  if p_lot in ('lot1', 'lot2', 'lot3') and not (p_lot = any (flagged))
     and (p_lot = 'lot3'
          or (p_lot = 'lot1' and p_vehicle_type in ('car', 'suv') and used < lot_capacity())
          or (p_lot = 'lot2' and p_vehicle_type = 'truck')) then
    chosen := p_lot;
  end if;

  -- staff marked that lot full: no lot; the guest asks the front desk
  wanted := chosen;
  if chosen = any (flagged) then
    chosen := null;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = 'parked', arrival_at = now(), days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone)
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, 'parked', now(), n_days, null, null)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        wanted := 'lot3';
        chosen := case when 'lot3' = any (flagged) then null else 'lot3' end;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then wanted end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- 14. Guests only learn if Lot 1 is open (same as update-12-hide-spot-count.sql)
create or replace function public.guest_lot_info(p_token text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  used int;
begin
  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false);
  end if;
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  return json_build_object(
    'ok', true,
    'lot1_open', used < lot_capacity(),
    'lots_full', coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}'));
end;
$$;

notify pgrst, 'reload schema';

-- 15. Device log and Remove device (same as update-13-devices.sql)
create table if not exists public.devices (
  id          uuid primary key default gen_random_uuid(),
  device_key  text not null unique check (length(device_key) between 16 and 64),
  user_id     uuid references auth.users (id) on delete set null,
  user_email  text,
  name        text check (length(name) <= 40),        -- set by staff, e.g. "Front desk PC"
  label       text check (length(label) <= 60),       -- e.g. "Chrome on Windows"
  user_agent  text check (length(user_agent) <= 400),
  first_ip    text,
  last_ip     text,
  country     text,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  sign_ins    int not null default 1,
  removed_at  timestamptz,
  removed_by  text
);
create index if not exists devices_last_seen_idx on public.devices (last_seen desc);
alter table public.devices enable row level security;

-- The hotel's internet address, to tell "at the hotel" from "outside".
insert into public.app_settings (key, value) values ('hotel_ip', '') on conflict (key) do nothing;

-- Which device made this request (from the x-device-id header).
create or replace function public.current_device_key()
returns text
language sql
stable
as $$
  select nullif(coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json ->> 'x-device-id', '')
$$;

create or replace function public.current_device_name()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(name, label) from devices where device_key = public.current_device_key()
$$;

create or replace function public.request_ip()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json ->> 'cf-connecting-ip', ''),
    nullif(trim(split_part(coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json ->> 'x-forwarded-for', ',', 1)), ''))
$$;

-- Staff only, and never from a removed device.
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (select 1 from staff where user_id = auth.uid())
     and not exists (select 1 from devices where device_key = public.current_device_key() and removed_at is not null);
$$;

-- Called by the app when it opens and every minute: records the device and
-- says whether it has been removed.
create or replace function public.register_device(p_label text, p_user_agent text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  k text := public.current_device_key();
  ip text := public.request_ip();
  ctry text := nullif(coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json ->> 'cf-ipcountry', '');
  d devices;
  hotel text := (select value from app_settings where key = 'hotel_ip');
begin
  if auth.uid() is null or not exists (select 1 from staff where user_id = auth.uid()) then
    return json_build_object('ok', false, 'reason', 'not_staff');
  end if;
  if k is null or length(k) < 16 or length(k) > 64 then
    return json_build_object('ok', false, 'reason', 'no_device');
  end if;

  select * into d from devices where device_key = k;
  if found and d.removed_at is not null then
    return json_build_object('ok', false, 'reason', 'removed', 'removed_at', d.removed_at);
  end if;

  if not found then
    insert into devices (device_key, user_id, user_email, label, user_agent, first_ip, last_ip, country)
    values (k, auth.uid(), (select email from auth.users where id = auth.uid()),
            left(nullif(trim(p_label), ''), 60), left(p_user_agent, 400), ip, ip, ctry)
    returning * into d;
  else
    update devices set
      last_seen = now(),
      last_ip = coalesce(ip, last_ip),
      country = coalesce(ctry, country),
      label = coalesce(left(nullif(trim(p_label), ''), 60), label),
      user_agent = coalesce(left(p_user_agent, 400), user_agent),
      user_id = auth.uid(),
      -- a new sign-in = first time seen in more than 12 hours
      sign_ins = sign_ins + case when last_seen < now() - interval '12 hours' then 1 else 0 end
    where id = d.id
    returning * into d;
  end if;

  return json_build_object('ok', true, 'id', d.id, 'at_hotel', coalesce(hotel, '') <> '' and d.last_ip = hotel);
end;
$$;

-- Remove a device (it is blocked straight away) or bring it back.
create or replace function public.set_device_removed(p_id uuid, p_removed boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if p_removed and exists (select 1 from devices where id = p_id and device_key = public.current_device_key()) then
    raise exception 'You can''t remove the device you are using right now.';
  end if;
  update devices set
    removed_at = case when p_removed then now() end,
    removed_by = case when p_removed then coalesce(public.current_device_name(), public.current_staff_email(), 'staff') end
  where id = p_id;
end;
$$;

-- Give a device a name like "Front desk PC".
create or replace function public.rename_device(p_id uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  update devices set name = left(nullif(trim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g')), ''), 40) where id = p_id;
end;
$$;

-- "This is the hotel's network": remember the internet address this request comes from.
create or replace function public.set_hotel_network()
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ip text := public.request_ip();
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if ip is null then
    raise exception 'Could not tell this network''s address.';
  end if;
  update app_settings set value = ip, updated_at = now() where key = 'hotel_ip';
  return ip;
end;
$$;

revoke all on function public.register_device(text, text) from public, anon;
revoke all on function public.set_device_removed(uuid, boolean) from public, anon;
revoke all on function public.rename_device(uuid, text) from public, anon;
revoke all on function public.set_hotel_network() from public, anon;
revoke all on function public.current_device_name() from public, anon;
grant execute on function public.register_device(text, text) to authenticated;
grant execute on function public.set_device_removed(uuid, boolean) to authenticated;
grant execute on function public.rename_device(uuid, text) to authenticated;
grant execute on function public.set_hotel_network() to authenticated;
grant execute on function public.current_device_name() to authenticated;

-- staff can read the device list; changes only through the functions above
drop policy if exists "staff can read devices" on public.devices;
create policy "staff can read devices" on public.devices for select to authenticated using (public.is_staff());

-- Stay history also records which device made each change.
alter table public.stay_changes add column if not exists changed_by_device text;

create or replace function public.parking_records_log_changes()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  dev text := public.current_device_name();
  k text;
  changed text[] := '{}';
  dates_changed boolean;
begin
  if tg_op = 'INSERT' then
    insert into public.stay_changes (record_id, kind, new_arrival_at, new_days, new_checkout_at, new_location, changed_by_email, changed_by_device)
    values (new.id, case when new.status = 'reserved' then 'reserved' else 'created' end,
            new.arrival_at, new.days, new.checkout_at, coalesce(new.lot, new.location), public.current_staff_email(), dev);
    return null;
  end if;

  dates_changed := new.days is distinct from old.days or new.arrival_at is distinct from old.arrival_at;

  if new.status is distinct from old.status then
    k := case
      when old.status = 'reserved' and new.status = 'parked' then 'arrived'
      when new.status = 'checked_out' then 'checked_out'
      when new.status = 'cancelled' then 'cancelled'
      when old.status = 'cancelled' then 'restored'
      when old.status = 'checked_out' then 'reopened'
      else 'edited' end;
  elsif dates_changed then
    k := case
      when new.arrival_at is distinct from old.arrival_at and new.days = old.days then 'dates_changed'
      when new.checkout_at > old.checkout_at then 'extended'
      when new.checkout_at < old.checkout_at then 'shortened'
      else 'dates_changed' end;
  elsif new.lot is distinct from old.lot or new.location is distinct from old.location then
    k := 'moved';
  end if;

  if new.guest_name    is distinct from old.guest_name    then changed := array_append(changed, 'name'::text); end if;
  if new.license_plate is distinct from old.license_plate then changed := array_append(changed, 'plate'::text); end if;
  if new.plate_state   is distinct from old.plate_state   then changed := array_append(changed, 'state'::text); end if;
  if new.make          is distinct from old.make          then changed := array_append(changed, 'make'::text); end if;
  if new.model         is distinct from old.model         then changed := array_append(changed, 'model'::text); end if;
  if new.color         is distinct from old.color         then changed := array_append(changed, 'color'::text); end if;
  if new.phone         is distinct from old.phone         then changed := array_append(changed, 'phone'::text); end if;
  if new.room_number   is distinct from old.room_number   then changed := array_append(changed, 'room'::text); end if;
  if new.confirmation_number is distinct from old.confirmation_number then changed := array_append(changed, 'confirmation #'::text); end if;
  if new.vehicle_type is distinct from old.vehicle_type then changed := array_append(changed, 'vehicle type'::text); end if;
  if new.notes         is distinct from old.notes         then changed := array_append(changed, 'notes'::text); end if;
  if new.spot_x is distinct from old.spot_x or new.spot_y is distinct from old.spot_y or new.spot_map is distinct from old.spot_map then changed := array_append(changed, 'map pin'::text); end if;

  if k is null and cardinality(changed) > 0 then k := 'edited'; end if;
  if k is null and new.change_note is not null then k := 'note'; end if;

  if k is not null then
    insert into public.stay_changes (
      record_id, kind, old_arrival_at, old_days, old_checkout_at, new_arrival_at, new_days, new_checkout_at,
      old_location, new_location, details, payment, amount, note, changed_by_email, changed_by_device)
    values (
      new.id, k, old.arrival_at, old.days, old.checkout_at, new.arrival_at, new.days, new.checkout_at,
      coalesce(old.lot, old.location), coalesce(new.lot, new.location),
      case when cardinality(changed) > 0 then 'Changed ' || array_to_string(changed, ', ') end,
      new.change_payment, new.change_amount, nullif(trim(new.change_note), ''), public.current_staff_email(), dev);
  end if;

  -- clear the one-time fields so they are never reused
  new.change_note := null;
  new.change_payment := null;
  new.change_amount := null;
  return new;
end;
$$;

notify pgrst, 'reload schema';

-- 16. Manager PIN and payments (same as update-14-pin-and-payments.sql)
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- 1. Payment on each stay ---------------------------------------------------
alter table public.parking_records add column if not exists amount_paid numeric(10, 2) check (amount_paid >= 0 and amount_paid < 100000);
alter table public.parking_records add column if not exists payment_method text check (payment_method in ('cash', 'card', 'online', 'other'));

-- 2. Manager PIN ----------------------------------------------------------------
insert into public.app_settings (key, value) values ('manager_pin', '') on conflict (key) do nothing;

-- every PIN try (to lock after 5 wrong ones in 15 minutes); private
create table if not exists public.pin_attempts (
  id bigserial primary key,
  at timestamptz not null default now(),
  ok boolean not null
);
alter table public.pin_attempts enable row level security;

-- the PIN's scrambled form must never be readable by the app
drop policy if exists "staff can read settings" on public.app_settings;
create policy "staff can read settings" on public.app_settings for select to authenticated
  using (public.is_staff() and key <> 'manager_pin');
-- nothing in settings is changed directly any more (backup URL now goes through set_backup_url)
drop policy if exists "staff can change settings" on public.app_settings;

-- Checks the PIN. Returns null when OK, or a message to show.
-- (Returns instead of raising so wrong tries are still counted.)
create or replace function public.pin_problem(p_pin text)
returns text
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  h text := (select value from app_settings where key = 'manager_pin');
begin
  if coalesce(h, '') = '' then
    return null;  -- no PIN set yet: allowed (the Staff page asks you to set one)
  end if;
  delete from pin_attempts where at < now() - interval '1 day';
  if (select count(*) from pin_attempts where not ok and at > now() - interval '15 minutes') >= 5 then
    return 'Too many wrong PINs. Try again in 15 minutes.';
  end if;
  if p_pin is null or p_pin !~ '^[0-9]{4,6}$' or crypt(p_pin, h) <> h then
    insert into pin_attempts (ok) values (false);
    return 'Wrong PIN.';
  end if;
  insert into pin_attempts (ok) values (true);
  return null;
end;
$$;
revoke all on function public.pin_problem(text) from public, anon, authenticated;

create or replace function public.pin_status()
returns json
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  return json_build_object(
    'set', coalesce((select value from app_settings where key = 'manager_pin'), '') <> '',
    'locked', (select count(*) from pin_attempts where not ok and at > now() - interval '15 minutes') >= 5);
end;
$$;

create or replace function public.set_manager_pin(p_old text, p_new text)
returns json
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  problem text;
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  problem := pin_problem(p_old);
  if problem is not null then
    return json_build_object('ok', false, 'error', problem);
  end if;
  if p_new is null or p_new !~ '^[0-9]{4,6}$' then
    return json_build_object('ok', false, 'error', 'The PIN must be 4 to 6 digits.');
  end if;
  update app_settings set value = crypt(p_new, gen_salt('bf', 8)), updated_at = now() where key = 'manager_pin';
  return json_build_object('ok', true);
end;
$$;

-- 3. Risky actions now need the PIN ------------------------------------------
-- Each returns {"ok": true} or {"ok": false, "error": "..."}.

-- delete a record (no longer possible directly)
drop policy if exists "staff can delete" on public.parking_records;
create or replace function public.delete_record(p_id uuid, p_pin text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  problem text;
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  problem := pin_problem(p_pin);
  if problem is not null then
    return json_build_object('ok', false, 'error', problem);
  end if;
  delete from parking_records where id = p_id;
  return json_build_object('ok', true);
end;
$$;

-- remove / restore a device
drop function if exists public.set_device_removed(uuid, boolean);
create or replace function public.set_device_removed(p_id uuid, p_removed boolean, p_pin text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  problem text;
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if p_removed and exists (select 1 from devices where id = p_id and device_key = public.current_device_key()) then
    return json_build_object('ok', false, 'error', 'You can''t remove the device you are using right now.');
  end if;
  problem := pin_problem(p_pin);
  if problem is not null then
    return json_build_object('ok', false, 'error', problem);
  end if;
  update devices set
    removed_at = case when p_removed then now() end,
    removed_by = case when p_removed then coalesce(public.current_device_name(), public.current_staff_email(), 'staff') end
  where id = p_id;
  return json_build_object('ok', true);
end;
$$;

-- new QR code
drop function if exists public.rotate_checkin_token();
create or replace function public.rotate_checkin_token(p_pin text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  t text := replace(gen_random_uuid()::text, '-', '');
  problem text;
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  problem := pin_problem(p_pin);
  if problem is not null then
    return json_build_object('ok', false, 'error', problem);
  end if;
  update app_settings set value = t, updated_at = now() where key = 'checkin_token';
  return json_build_object('ok', true, 'token', t);
end;
$$;

-- approve staff (no PIN) / remove staff (PIN)
drop function if exists public.staff_set(uuid, boolean);
create or replace function public.staff_set(p_user uuid, p_on boolean, p_pin text default null)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me text := (select email from auth.users where id = auth.uid());
  problem text;
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if p_on then
    insert into staff (user_id, email, added_by)
    select id, email, coalesce(me, 'staff') from auth.users where id = p_user
    on conflict (user_id) do nothing;
    return json_build_object('ok', true);
  end if;
  if p_user = auth.uid() then
    return json_build_object('ok', false, 'error', 'You can''t remove your own access.');
  end if;
  problem := pin_problem(p_pin);
  if problem is not null then
    return json_build_object('ok', false, 'error', problem);
  end if;
  delete from staff where user_id = p_user;
  return json_build_object('ok', true);
end;
$$;

-- connect / change / stop the Google Sheet backup
create or replace function public.set_backup_url(p_url text, p_pin text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  problem text;
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if coalesce(p_url, '') <> '' and p_url !~ '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec\?key=[A-Za-z0-9]+$' then
    return json_build_object('ok', false, 'error', 'That isn''t a Google Apps Script web app URL.');
  end if;
  problem := pin_problem(p_pin);
  if problem is not null then
    return json_build_object('ok', false, 'error', problem);
  end if;
  update app_settings set value = coalesce(p_url, ''), updated_at = now() where key = 'backup_url';
  return json_build_object('ok', true);
end;
$$;

-- hotel network
drop function if exists public.set_hotel_network();
create or replace function public.set_hotel_network(p_pin text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ip text := public.request_ip();
  problem text;
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if ip is null then
    return json_build_object('ok', false, 'error', 'Could not tell this network''s address.');
  end if;
  problem := pin_problem(p_pin);
  if problem is not null then
    return json_build_object('ok', false, 'error', problem);
  end if;
  update app_settings set value = ip, updated_at = now() where key = 'hotel_ip';
  return json_build_object('ok', true, 'ip', ip);
end;
$$;

revoke all on function public.pin_status() from public, anon;
revoke all on function public.set_manager_pin(text, text) from public, anon;
revoke all on function public.delete_record(uuid, text) from public, anon;
revoke all on function public.set_device_removed(uuid, boolean, text) from public, anon;
revoke all on function public.rotate_checkin_token(text) from public, anon;
revoke all on function public.staff_set(uuid, boolean, text) from public, anon;
revoke all on function public.set_backup_url(text, text) from public, anon;
revoke all on function public.set_hotel_network(text) from public, anon;
grant execute on function public.pin_status() to authenticated;
grant execute on function public.set_manager_pin(text, text) to authenticated;
grant execute on function public.delete_record(uuid, text) to authenticated;
grant execute on function public.set_device_removed(uuid, boolean, text) to authenticated;
grant execute on function public.rotate_checkin_token(text) to authenticated;
grant execute on function public.staff_set(uuid, boolean, text) to authenticated;
grant execute on function public.set_backup_url(text, text) to authenticated;
grant execute on function public.set_hotel_network(text) to authenticated;

-- 4. Stay history also notes payment changes ---------------------------------
create or replace function public.parking_records_log_changes()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  dev text := public.current_device_name();
  k text;
  changed text[] := '{}';
  dates_changed boolean;
begin
  if tg_op = 'INSERT' then
    insert into public.stay_changes (record_id, kind, new_arrival_at, new_days, new_checkout_at, new_location, changed_by_email, changed_by_device)
    values (new.id, case when new.status = 'reserved' then 'reserved' else 'created' end,
            new.arrival_at, new.days, new.checkout_at, coalesce(new.lot, new.location), public.current_staff_email(), dev);
    return null;
  end if;

  dates_changed := new.days is distinct from old.days or new.arrival_at is distinct from old.arrival_at;

  if new.status is distinct from old.status then
    k := case
      when old.status = 'reserved' and new.status = 'parked' then 'arrived'
      when new.status = 'checked_out' then 'checked_out'
      when new.status = 'cancelled' then 'cancelled'
      when old.status = 'cancelled' then 'restored'
      when old.status = 'checked_out' then 'reopened'
      else 'edited' end;
  elsif dates_changed then
    k := case
      when new.arrival_at is distinct from old.arrival_at and new.days = old.days then 'dates_changed'
      when new.checkout_at > old.checkout_at then 'extended'
      when new.checkout_at < old.checkout_at then 'shortened'
      else 'dates_changed' end;
  elsif new.lot is distinct from old.lot or new.location is distinct from old.location then
    k := 'moved';
  end if;

  if new.guest_name    is distinct from old.guest_name    then changed := array_append(changed, 'name'::text); end if;
  if new.license_plate is distinct from old.license_plate then changed := array_append(changed, 'plate'::text); end if;
  if new.plate_state   is distinct from old.plate_state   then changed := array_append(changed, 'state'::text); end if;
  if new.make          is distinct from old.make          then changed := array_append(changed, 'make'::text); end if;
  if new.model         is distinct from old.model         then changed := array_append(changed, 'model'::text); end if;
  if new.color         is distinct from old.color         then changed := array_append(changed, 'color'::text); end if;
  if new.phone         is distinct from old.phone         then changed := array_append(changed, 'phone'::text); end if;
  if new.room_number   is distinct from old.room_number   then changed := array_append(changed, 'room'::text); end if;
  if new.confirmation_number is distinct from old.confirmation_number then changed := array_append(changed, 'confirmation #'::text); end if;
  if new.vehicle_type is distinct from old.vehicle_type then changed := array_append(changed, 'vehicle type'::text); end if;
  if new.amount_paid is distinct from old.amount_paid or new.payment_method is distinct from old.payment_method then changed := array_append(changed, 'payment'::text); end if;
  if new.notes         is distinct from old.notes         then changed := array_append(changed, 'notes'::text); end if;
  if new.spot_x is distinct from old.spot_x or new.spot_y is distinct from old.spot_y or new.spot_map is distinct from old.spot_map then changed := array_append(changed, 'map pin'::text); end if;

  if k is null and cardinality(changed) > 0 then k := 'edited'; end if;
  if k is null and new.change_note is not null then k := 'note'; end if;
  -- the Undo button on a toast puts things back; show that plainly
  if k is not null and new.change_note = 'Undo' then k := 'undone'; end if;

  if k is not null then
    insert into public.stay_changes (
      record_id, kind, old_arrival_at, old_days, old_checkout_at, new_arrival_at, new_days, new_checkout_at,
      old_location, new_location, details, payment, amount, note, changed_by_email, changed_by_device)
    values (
      new.id, k, old.arrival_at, old.days, old.checkout_at, new.arrival_at, new.days, new.checkout_at,
      coalesce(old.lot, old.location), coalesce(new.lot, new.location),
      case when cardinality(changed) > 0 then 'Changed ' || array_to_string(changed, ', ') end,
      new.change_payment, new.change_amount, nullif(trim(new.change_note), ''), public.current_staff_email(), dev);
  end if;

  -- clear the one-time fields so they are never reused
  new.change_note := null;
  new.change_payment := null;
  new.change_amount := null;
  return new;
end;
$$;

-- Undo of "Update stay": the payment logged with that change no longer applies.
-- Only the newest entry of the last 2 minutes, so it can't touch old history.
create or replace function public.void_last_payment(p_record uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  update stay_changes set payment = null, amount = null,
         details = concat_ws(' · ', details, 'Payment cancelled by Undo')
   where id = (select id from stay_changes where record_id = p_record order by changed_at desc limit 1)
     and changed_at > now() - interval '2 minutes'
     and payment is not null;
end;
$$;
revoke all on function public.void_last_payment(uuid) from public, anon;
grant execute on function public.void_last_payment(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 17. Guests can choose the Hotel Lot (same as update-15-guest-hotel-lot.sql)
create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null,  -- hidden spam trap; real people leave it empty
  p_lot text default null       -- the lot the guest picked (optional)
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  wanted text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  if length(p_phone) > 25 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  n_days := p_checkout_date - today;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after today (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = 'parked' and checkout_at > now() and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;
  -- the guest picked a lot: use it if their vehicle is allowed there, it isn't
  -- marked full, and (for Lot 1) there is still a spot. Hotel Lot: cars and SUVs.
  if p_lot in ('lot1', 'lot2', 'lot3', 'hotel') and not (p_lot = any (flagged))
     and (p_lot = 'lot3'
          or (p_lot = 'lot1' and p_vehicle_type in ('car', 'suv') and used < lot_capacity())
          or (p_lot = 'hotel' and p_vehicle_type in ('car', 'suv'))
          or (p_lot = 'lot2' and p_vehicle_type = 'truck')) then
    chosen := p_lot;
  end if;

  -- staff marked that lot full: no lot; the guest asks the front desk
  wanted := chosen;
  if chosen = any (flagged) then
    chosen := null;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = 'parked', arrival_at = now(), days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone)
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, 'parked', now(), n_days, null, null)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        wanted := 'lot3';
        chosen := case when 'lot3' = any (flagged) then null else 'lot3' end;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then wanted end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text) to anon, authenticated;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 18. Pickups and large vans count as trucks (same as update-16-truck-models.sql)
-- Is this make/model a pickup or a large van? Same patterns as src/lib/truckModels.ts.
create or replace function public.is_truck_model(p_make text, p_model text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select t ~ ' (sprinter|transit(?! connect)|promaster(?! city)|express|savana|econoline|ford e ?(150|250|350)|nv ?(1500|2500|3500)|cargo van|box truck) ' or t ~ ' (tacoma|tundra|hilux|ranger|maverick|f ?(150|250|350|450)|f series|super duty|raptor|lightning|silverado|colorado|avalanche|s ?10|sierra|canyon|sonoma|ram|ram ?(1500|2500|3500)|dakota|frontier|titan|ridgeline|gladiator|santa cruz|cybertruck|r1t|hummer|(chevy|chevrolet|gmc|dodge) (1500|2500|3500)|pickup|pick up|truck) '
  from (select ' ' || trim(regexp_replace(lower(coalesce(p_make, '') || ' ' || coalesce(p_model, '')), '[^a-z0-9]+', ' ', 'g')) || ' ' as t) x;
$$;
grant execute on function public.is_truck_model(text, text) to anon, authenticated;

create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null,  -- hidden spam trap; real people leave it empty
  p_lot text default null       -- the lot the guest picked (optional)
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  wanted text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  -- a pickup or large van entered as Car or SUV counts as a Truck
  -- (so it can't be put in Lot 1 or the Hotel Lot)
  if p_vehicle_type in ('car', 'suv') and public.is_truck_model(p_make, p_model) then
    p_vehicle_type := 'truck';
  end if;
  if length(p_phone) > 25 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  n_days := p_checkout_date - today;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after today (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = 'parked' and checkout_at > now() and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;
  -- the guest picked a lot: use it if their vehicle is allowed there, it isn't
  -- marked full, and (for Lot 1) there is still a spot. Hotel Lot: cars and SUVs.
  if p_lot in ('lot1', 'lot2', 'lot3', 'hotel') and not (p_lot = any (flagged))
     and (p_lot = 'lot3'
          or (p_lot = 'lot1' and p_vehicle_type in ('car', 'suv') and used < lot_capacity())
          or (p_lot = 'hotel' and p_vehicle_type in ('car', 'suv'))
          or (p_lot = 'lot2' and p_vehicle_type = 'truck')) then
    chosen := p_lot;
  end if;

  -- staff marked that lot full: no lot; the guest asks the front desk
  wanted := chosen;
  if chosen = any (flagged) then
    chosen := null;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = 'parked', arrival_at = now(), days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone)
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, 'parked', now(), n_days, null, null)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        wanted := 'lot3';
        chosen := case when 'lot3' = any (flagged) then null else 'lot3' end;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then wanted end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text) to anon, authenticated;


notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 19. Booking sites and required phone (same as update-17-booking-sites.sql)
-- the old guest_check_in without p_booking_site: remove it so there is only one
drop function if exists public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text);

-- where the guest booked their parking
alter table public.parking_records add column if not exists booking_site text;
create index if not exists parking_records_booking_site_idx on public.parking_records (booking_site);

-- the names offered as suggestions. key = the name with only letters and digits,
-- lower case, so "Right Way Parking" and "rightway parking" are the same site.
-- approved = staff typed or kept it; guest-typed names show to other guests
-- once 2 different guests used them.
create table if not exists public.booking_sites (
  key text primary key,
  name text not null,
  approved boolean not null default false,
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.booking_sites enable row level security;
drop policy if exists "staff read booking sites" on public.booking_sites;
create policy "staff read booking sites" on public.booking_sites for select to authenticated using (public.is_staff());
revoke all on public.booking_sites from anon;

insert into public.booking_sites (key, name, approved) values
  ('rightwayparking', 'Rightway Parking', true),
  ('airportparkingreservations', 'Airport Parking Reservations', true),
  ('waycom', 'Way.com', true),
  ('spothero', 'SpotHero', true),
  ('atthefrontdesk', 'At the front desk', true)
on conflict (key) do nothing;

create or replace function public.site_key(t text)
returns text language sql immutable set search_path = public, pg_temp
as $$ select lower(regexp_replace(coalesce(t, ''), '[^A-Za-z0-9]+', '', 'g')) $$;

-- every saved booking site is cleaned up and spelled the way it was first saved
create or replace function public.tidy_booking_site()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  k text;
  nm text;
  by_guest boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'email', '') = 'Guest self check-in';
begin
  if tg_op = 'UPDATE' and new.booking_site is not distinct from old.booking_site then
    return new;
  end if;
  new.booking_site := nullif(left(trim(regexp_replace(regexp_replace(coalesce(new.booking_site, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g')), 60), '');
  k := public.site_key(new.booking_site);
  if k = '' then
    new.booking_site := null;
    return new;
  end if;
  select name into nm from public.booking_sites where key = k;
  if found then
    new.booking_site := nm;
    if not by_guest then
      update public.booking_sites set approved = true, hidden = false where key = k and (not approved or hidden);
    end if;
  else
    insert into public.booking_sites (key, name, approved) values (k, new.booking_site, not by_guest) on conflict (key) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists parking_records_booking_site on public.parking_records;
create trigger parking_records_booking_site before insert or update of booking_site on public.parking_records
  for each row execute function public.tidy_booking_site();

-- names the guest form suggests, most used first (no counts are sent)
create or replace function public.guest_booking_sites(p_token text)
returns json
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    coalesce((
      select json_agg(name order by uses desc, name)
      from (
        select s.name, s.approved,
               count(r.id) as uses,
               count(distinct lower(r.guest_name)) as people
        from booking_sites s
        left join parking_records r on r.booking_site = s.name and r.status <> 'cancelled'
        where not s.hidden
        group by s.name, s.approved
      ) x
      where approved or people >= 2
    ), '[]'::json)
  else '[]'::json end;
$$;
revoke all on function public.guest_booking_sites(text) from public;
grant execute on function public.guest_booking_sites(text) to anon, authenticated;

-- staff: every name with how often it was used
create or replace function public.staff_booking_sites()
returns json
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_staff() then
    raise exception 'Not allowed';
  end if;
  return coalesce((
    select json_agg(json_build_object('name', name, 'approved', approved, 'hidden', hidden, 'uses', uses, 'people', people) order by uses desc, name)
    from (
      select s.name, s.approved, s.hidden,
             count(r.id) as uses,
             count(distinct lower(r.guest_name)) as people
      from booking_sites s
      left join parking_records r on r.booking_site = s.name and r.status <> 'cancelled'
      group by s.name, s.approved, s.hidden
    ) x
  ), '[]'::json);
end;
$$;
revoke all on function public.staff_booking_sites() from public, anon;
grant execute on function public.staff_booking_sites() to authenticated;

-- staff: keep (approve), hide, or merge one name into another
create or replace function public.manage_booking_site(p_action text, p_name text, p_into text default null)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  k text := public.site_key(p_name);
  target text;
begin
  if not public.is_staff() then
    raise exception 'Not allowed';
  end if;
  if not exists (select 1 from booking_sites where key = k) then
    return json_build_object('ok', false, 'error', 'That name is no longer in the list.');
  end if;
  if p_action = 'keep' then
    update booking_sites set approved = true, hidden = false where key = k;
  elsif p_action = 'hide' then
    update booking_sites set hidden = true where key = k;
  elsif p_action = 'merge' then
    select name into target from booking_sites where key = public.site_key(p_into);
    if target is null or public.site_key(p_into) = k then
      return json_build_object('ok', false, 'error', 'Pick a different name to merge into.');
    end if;
    update parking_records set booking_site = target where booking_site = (select name from booking_sites where key = k);
    delete from booking_sites where key = k;
    update booking_sites set approved = true, hidden = false where key = public.site_key(target);
  else
    return json_build_object('ok', false, 'error', 'Unknown action.');
  end if;
  return json_build_object('ok', true);
end;
$$;
revoke all on function public.manage_booking_site(text, text, text) from public, anon;
grant execute on function public.manage_booking_site(text, text, text) to authenticated;

create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null,  -- hidden spam trap; real people leave it empty
  p_lot text default null,      -- the lot the guest picked (optional)
  p_booking_site text default null  -- where they booked the parking (Rightway Parking...)
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  wanted text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_booking_site := trim(regexp_replace(regexp_replace(coalesce(p_booking_site, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  -- a pickup or large van entered as Car or SUV counts as a Truck
  -- (so it can't be put in Lot 1 or the Hotel Lot)
  if p_vehicle_type in ('car', 'suv') and public.is_truck_model(p_make, p_model) then
    p_vehicle_type := 'truck';
  end if;
  if length(regexp_replace(p_phone, '[^0-9]', '', 'g')) < 7 then
    return json_build_object('ok', false, 'error', 'Please enter your phone number.');
  end if;
  if p_booking_site = '' then
    return json_build_object('ok', false, 'error', 'Please tell us where you booked your parking.');
  end if;
  if length(p_booking_site) > 60 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  n_days := p_checkout_date - today;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after today (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = 'parked' and checkout_at > now() and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;
  -- the guest picked a lot: use it if their vehicle is allowed there, it isn't
  -- marked full, and (for Lot 1) there is still a spot. Hotel Lot: cars and SUVs.
  if p_lot in ('lot1', 'lot2', 'lot3', 'hotel') and not (p_lot = any (flagged))
     and (p_lot = 'lot3'
          or (p_lot = 'lot1' and p_vehicle_type in ('car', 'suv') and used < lot_capacity())
          or (p_lot = 'hotel' and p_vehicle_type in ('car', 'suv'))
          or (p_lot = 'lot2' and p_vehicle_type = 'truck')) then
    chosen := p_lot;
  end if;

  -- staff marked that lot full: no lot; the guest asks the front desk
  wanted := chosen;
  if chosen = any (flagged) then
    chosen := null;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = 'parked', arrival_at = now(), days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone),
          booking_site = p_booking_site
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by, booking_site)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, 'parked', now(), n_days, null, null, p_booking_site)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        wanted := 'lot3';
        chosen := case when 'lot3' = any (flagged) then null else 'lot3' end;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then wanted end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 20. Booking site buttons and clean-up (same as update-18-booking-buttons.sql)
-- one shared word list for answers that are not a booking site
create or replace function public.is_junk_site(t text)
returns boolean language sql immutable set search_path = public, pg_temp
as $$
  select public.site_key(t) = '' or length(public.site_key(t)) < 2
      or public.site_key(t) ~ '^[0-9]+$'
      or public.site_key(t) in ('lot', 'lots', 'lot1', 'lot2', 'lot3', 'lotone', 'lottwo', 'lotthree', 'online', 'onlinebooking', 'website', 'web', 'site', 'internet', 'app', 'theapp', 'hotel', 'thehotel', 'hotels', 'parking', 'parkinglot', 'airport', 'na', 'none', 'no', 'nope', 'idk', 'dontknow', 'donotknow', 'notsure', 'unknown', 'nothing', 'other', 'others', 'phone', 'call', 'calling', 'google', 'hojo', 'howardjohnson', 'howardjohnsons', 'here', 'x', 'xx', 'xxx', 'test', 'asdf');
$$;

-- main = shown as a button on the guest form, in sort order
alter table public.booking_sites add column if not exists main boolean not null default false;
alter table public.booking_sites add column if not exists sort int;

-- "At the front desk" is now "Front Desk"
do $$
begin
  if exists (select 1 from public.booking_sites where key = 'atthefrontdesk') then
    if not exists (select 1 from public.booking_sites where key = 'frontdesk') then
      insert into public.booking_sites (key, name, approved) values ('frontdesk', 'Front Desk', true);
    end if;
    update public.parking_records set booking_site = 'Front Desk' where booking_site = 'At the front desk';
    delete from public.booking_sites where key = 'atthefrontdesk';
  end if;
end $$;

insert into public.booking_sites (key, name, approved) values
  ('rightwayparking', 'Rightway Parking', true),
  ('globalairportparking', 'Global Airport Parking', true),
  ('airportparkingreservations', 'Airport Parking Reservations', true),
  ('waycom', 'Way.com', true),
  ('spothero', 'SpotHero', true),
  ('frontdesk', 'Front Desk', true),
  ('parksleepfly', 'Park Sleep Fly', true),
  ('onairparking', 'On Air Parking', true),
  ('parkingaccess', 'ParkingAccess', true),
  ('book2park', 'Book2Park', true),
  ('onestopparking', 'OneStopParking', true),
  ('instapark', 'InstaPark', true),
  ('parkos', 'Parkos', true),
  ('looking4', 'Looking4', true),
  ('stowit', 'Stowit', true)
on conflict (key) do nothing;

-- where staff move cars when they can't tell (never offered to guests)
insert into public.booking_sites (key, name, approved, hidden) values ('unknown', 'Unknown', true, true)
on conflict (key) do update set hidden = true, approved = true;

-- the 6 buttons, only set the first time (staff can change them on the Reports page)
do $$
begin
  if not exists (select 1 from public.booking_sites where main) then
    update public.booking_sites b set main = true, sort = v.n
    from (values ('rightwayparking', 1), ('globalairportparking', 2), ('airportparkingreservations', 3),
                 ('waycom', 4), ('spothero', 5), ('frontdesk', 6)) as v(k, n)
    where b.key = v.k;
  end if;
end $$;

create or replace function public.tidy_booking_site()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  k text;
  nm text;
  by_guest boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'email', '') = 'Guest self check-in';
begin
  if tg_op = 'UPDATE' and new.booking_site is not distinct from old.booking_site then
    return new;
  end if;
  new.booking_site := nullif(left(trim(regexp_replace(regexp_replace(coalesce(new.booking_site, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g')), 60), '');
  k := public.site_key(new.booking_site);
  if k = '' then
    new.booking_site := null;
    return new;
  end if;
  select name into nm from public.booking_sites where key = k;
  if found then
    new.booking_site := nm;
    if not by_guest then
      -- staff using a name makes it a real site (Unknown stays out of the guest form)
      update public.booking_sites set approved = true, hidden = (key = 'unknown') where key = k and (not approved or (hidden and key <> 'unknown'));
    end if;
  else
    insert into public.booking_sites (key, name, approved) values (k, new.booking_site, not by_guest) on conflict (key) do nothing;
  end if;
  return new;
end;
$$;


-- the guest form: buttons (main) and the rest for the search
drop function if exists public.guest_booking_sites(text);
create or replace function public.guest_booking_sites(p_token text)
returns json
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with s as (
    select s.name, s.approved, s.main, s.sort,
           count(r.id) as uses,
           count(distinct lower(r.guest_name)) as people
    from booking_sites s
    left join parking_records r on r.booking_site = s.name and r.status <> 'cancelled'
    where not s.hidden
    group by s.name, s.approved, s.main, s.sort
  )
  select case when exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    json_build_object(
      'main', coalesce((select json_agg(name order by sort nulls last, name) from s where main), '[]'::json),
      'more', coalesce((select json_agg(name order by uses desc, name) from s where not main and (approved or people >= 2)), '[]'::json))
  else json_build_object('main', '[]'::json, 'more', '[]'::json) end;
$$;
revoke all on function public.guest_booking_sites(text) from public;
grant execute on function public.guest_booking_sites(text) to anon, authenticated;

create or replace function public.staff_booking_sites()
returns json
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_staff() then
    raise exception 'Not allowed';
  end if;
  return coalesce((
    select json_agg(json_build_object('name', name, 'approved', approved, 'hidden', hidden, 'main', main, 'sort', sort,
                                      'uses', uses, 'people', people) order by uses desc, name)
    from (
      select s.name, s.approved, s.hidden, s.main, s.sort,
             count(r.id) as uses,
             count(distinct lower(r.guest_name)) as people
      from booking_sites s
      left join parking_records r on r.booking_site = s.name and r.status <> 'cancelled'
      group by s.name, s.approved, s.hidden, s.main, s.sort
    ) x
  ), '[]'::json);
end;
$$;
revoke all on function public.staff_booking_sites() from public, anon;
grant execute on function public.staff_booking_sites() to authenticated;

-- staff: keep (add to list), merge (move the cars), main_on / main_off (guest form button)
create or replace function public.manage_booking_site(p_action text, p_name text, p_into text default null)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  k text := public.site_key(p_name);
  target text;
begin
  if not public.is_staff() then
    raise exception 'Not allowed';
  end if;
  if not exists (select 1 from booking_sites where key = k) then
    return json_build_object('ok', false, 'error', 'That name is no longer in the list.');
  end if;
  if p_action = 'keep' then
    update booking_sites set approved = true, hidden = (key = 'unknown') where key = k;
  elsif p_action = 'hide' then
    update booking_sites set hidden = true, main = false where key = k;
  elsif p_action = 'main_on' then
    if k = 'unknown' then
      return json_build_object('ok', false, 'error', 'Unknown can''t be a button.');
    end if;
    update booking_sites set main = true, approved = true, hidden = false,
      sort = coalesce((select max(sort) from booking_sites where main), 0) + 1
    where key = k and not main;
  elsif p_action = 'main_off' then
    update booking_sites set main = false, sort = null where key = k;
  elsif p_action = 'merge' then
    select name into target from booking_sites where key = public.site_key(p_into);
    if target is null or public.site_key(p_into) = k then
      return json_build_object('ok', false, 'error', 'Pick a different name to move the cars to.');
    end if;
    update parking_records set booking_site = target where booking_site = (select name from booking_sites where key = k);
    delete from booking_sites where key = k;
    update booking_sites set approved = true, hidden = (key = 'unknown') where key = public.site_key(target);
  else
    return json_build_object('ok', false, 'error', 'Unknown action.');
  end if;
  return json_build_object('ok', true);
end;
$$;
revoke all on function public.manage_booking_site(text, text, text) from public, anon;
grant execute on function public.manage_booking_site(text, text, text) to authenticated;

create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null,  -- hidden spam trap; real people leave it empty
  p_lot text default null,      -- the lot the guest picked (optional)
  p_booking_site text default null  -- where they booked the parking (Rightway Parking...)
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  wanted text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_booking_site := trim(regexp_replace(regexp_replace(coalesce(p_booking_site, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  -- a pickup or large van entered as Car or SUV counts as a Truck
  -- (so it can't be put in Lot 1 or the Hotel Lot)
  if p_vehicle_type in ('car', 'suv') and public.is_truck_model(p_make, p_model) then
    p_vehicle_type := 'truck';
  end if;
  if length(regexp_replace(p_phone, '[^0-9]', '', 'g')) < 7 then
    return json_build_object('ok', false, 'error', 'Please enter your phone number.');
  end if;
  if p_booking_site = '' then
    return json_build_object('ok', false, 'error', 'Please tell us where you booked your parking.');
  end if;
  if public.is_junk_site(p_booking_site) then
    return json_build_object('ok', false, 'error', 'Please write the name of the website or company where you booked, for example Rightway Parking.');
  end if;
  if length(p_booking_site) > 60 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  n_days := p_checkout_date - today;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after today (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = 'parked' and checkout_at > now() and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;
  -- the guest picked a lot: use it if their vehicle is allowed there, it isn't
  -- marked full, and (for Lot 1) there is still a spot. Hotel Lot: cars and SUVs.
  if p_lot in ('lot1', 'lot2', 'lot3', 'hotel') and not (p_lot = any (flagged))
     and (p_lot = 'lot3'
          or (p_lot = 'lot1' and p_vehicle_type in ('car', 'suv') and used < lot_capacity())
          or (p_lot = 'hotel' and p_vehicle_type in ('car', 'suv'))
          or (p_lot = 'lot2' and p_vehicle_type = 'truck')) then
    chosen := p_lot;
  end if;

  -- staff marked that lot full: no lot; the guest asks the front desk
  wanted := chosen;
  if chosen = any (flagged) then
    chosen := null;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = 'parked', arrival_at = now(), days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone),
          booking_site = p_booking_site
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by, booking_site)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, 'parked', now(), n_days, null, null, p_booking_site)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        wanted := 'lot3';
        chosen := case when 'lot3' = any (flagged) then null else 'lot3' end;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then wanted end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 21. Check-in date on the guest form (same as update-19-checkin-date.sql)
drop function if exists public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text);

create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null,  -- hidden spam trap; real people leave it empty
  p_lot text default null,      -- the lot the guest picked (optional)
  p_booking_site text default null,  -- where they booked the parking (Rightway Parking...)
  p_checkin_date date default null   -- check-in day the guest picked: today, or yesterday after midnight
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  v_checkin date;
  v_arrival timestamptz;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  wanted text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_booking_site := trim(regexp_replace(regexp_replace(coalesce(p_booking_site, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  -- a pickup or large van entered as Car or SUV counts as a Truck
  -- (so it can't be put in Lot 1 or the Hotel Lot)
  if p_vehicle_type in ('car', 'suv') and public.is_truck_model(p_make, p_model) then
    p_vehicle_type := 'truck';
  end if;
  if length(regexp_replace(p_phone, '[^0-9]', '', 'g')) < 7 then
    return json_build_object('ok', false, 'error', 'Please enter your phone number.');
  end if;
  if p_booking_site = '' then
    return json_build_object('ok', false, 'error', 'Please tell us where you booked your parking.');
  end if;
  if public.is_junk_site(p_booking_site) then
    return json_build_object('ok', false, 'error', 'Please write the name of the website or company where you booked, for example Rightway Parking.');
  end if;
  if length(p_booking_site) > 60 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  -- check-in is today, or yesterday for a guest who arrived after midnight (never a future day,
  -- so the form can't be filled in before arriving)
  v_checkin := coalesce(p_checkin_date, today);
  if v_checkin > today or v_checkin < today - 1 then
    return json_build_object('ok', false, 'error', 'Please pick today as your check-in date (or yesterday if you arrived after midnight).');
  end if;
  -- the stay counts from the check-in day, at the time of day the form was sent
  v_arrival := now() - make_interval(days => today - v_checkin);
  n_days := p_checkout_date - v_checkin;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after your check-in date (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = 'parked' and checkout_at > now() and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;
  -- the guest picked a lot: use it if their vehicle is allowed there, it isn't
  -- marked full, and (for Lot 1) there is still a spot. Hotel Lot: cars and SUVs.
  if p_lot in ('lot1', 'lot2', 'lot3', 'hotel') and not (p_lot = any (flagged))
     and (p_lot = 'lot3'
          or (p_lot = 'lot1' and p_vehicle_type in ('car', 'suv') and used < lot_capacity())
          or (p_lot = 'hotel' and p_vehicle_type in ('car', 'suv'))
          or (p_lot = 'lot2' and p_vehicle_type = 'truck')) then
    chosen := p_lot;
  end if;

  -- staff marked that lot full: no lot; the guest asks the front desk
  wanted := chosen;
  if chosen = any (flagged) then
    chosen := null;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = 'parked', arrival_at = v_arrival, days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone),
          booking_site = p_booking_site
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by, booking_site)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, 'parked', v_arrival, n_days, null, null, p_booking_site)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        wanted := 'lot3';
        chosen := case when 'lot3' = any (flagged) then null else 'lot3' end;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then wanted end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text, date) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text, date) to anon, authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 22. Any check-in date, future ones saved as reservations (same as update-20-any-checkin-date.sql)
create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null,  -- hidden spam trap; real people leave it empty
  p_lot text default null,      -- the lot the guest picked (optional)
  p_booking_site text default null,  -- where they booked the parking (Rightway Parking...)
  p_checkin_date date default null   -- check-in day the guest picked (past for a late form, future for a reservation)
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  v_checkin date;
  v_arrival timestamptz;
  v_status text;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  wanted text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_booking_site := trim(regexp_replace(regexp_replace(coalesce(p_booking_site, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  -- a pickup or large van entered as Car or SUV counts as a Truck
  -- (so it can't be put in Lot 1 or the Hotel Lot)
  if p_vehicle_type in ('car', 'suv') and public.is_truck_model(p_make, p_model) then
    p_vehicle_type := 'truck';
  end if;
  if length(regexp_replace(p_phone, '[^0-9]', '', 'g')) < 7 then
    return json_build_object('ok', false, 'error', 'Please enter your phone number.');
  end if;
  if p_booking_site = '' then
    return json_build_object('ok', false, 'error', 'Please tell us where you booked your parking.');
  end if;
  if public.is_junk_site(p_booking_site) then
    return json_build_object('ok', false, 'error', 'Please write the name of the website or company where you booked, for example Rightway Parking.');
  end if;
  if length(p_booking_site) > 60 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  -- check-in can be a past day (form filled in late) or a future day (a reservation)
  v_checkin := coalesce(p_checkin_date, today);
  if v_checkin < today - 60 or v_checkin > today + 365 then
    return json_build_object('ok', false, 'error', 'Please pick a check-in date within 60 days back or one year ahead.');
  end if;
  -- a future check-in is saved as a reservation: the car isn't here yet, so it doesn't use a spot
  v_status := case when v_checkin > today then 'reserved' else 'parked' end;
  -- the stay counts from the check-in day, at the time of day the form was sent
  v_arrival := now() - make_interval(days => today - v_checkin);
  n_days := p_checkout_date - v_checkin;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after your check-in date (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = v_status and checkout_at > now() and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  select count(*) into used from parking_records
   where status = 'parked' and location = 'inside' and checkout_at > now();
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;
  -- the guest picked a lot: use it if their vehicle is allowed there, it isn't
  -- marked full, and (for Lot 1) there is still a spot. Hotel Lot: cars and SUVs.
  if p_lot in ('lot1', 'lot2', 'lot3', 'hotel') and not (p_lot = any (flagged))
     and (p_lot = 'lot3'
          or (p_lot = 'lot1' and p_vehicle_type in ('car', 'suv') and used < lot_capacity())
          or (p_lot = 'hotel' and p_vehicle_type in ('car', 'suv'))
          or (p_lot = 'lot2' and p_vehicle_type = 'truck')) then
    chosen := p_lot;
  end if;

  -- staff marked that lot full: no lot; the guest asks the front desk
  wanted := chosen;
  if chosen = any (flagged) then
    chosen := null;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;
  -- arriving for a reservation this car made on the form before: use that one
  if res_id is null and v_status = 'parked' then
    select id into res_id from parking_records
     where status = 'reserved' and source = 'guest_form' and license_plate = plate_norm
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = v_status, arrival_at = v_arrival, days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone),
          booking_site = p_booking_site
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by, booking_site)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, v_status, v_arrival, n_days, null, null, p_booking_site)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        wanted := 'lot3';
        chosen := case when 'lot3' = any (flagged) then null else 'lot3' end;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'reserved', v_status = 'reserved',
    'checkin_at', v_arrival,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then wanted end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text, date) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text, date) to anon, authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 23. Lot sizes, Overstayed and Not registered flags (same as update-21-flags-and-lot-sizes.sql)
-- Lot sizes. If one ever changes, change it here AND in src/lib/config.ts (LOT_SIZES).
create or replace function public.lot_capacity()
returns int language sql immutable as $$ select 59 $$;

create or replace function public.lot_size(p_lot text)
returns int language sql immutable as $$
  select case p_lot when 'lot1' then public.lot_capacity() when 'lot2' then 11 when 'lot3' then 18 end
$$;

alter table public.parking_records add column if not exists flag text;
alter table public.parking_records drop constraint if exists parking_records_flag_check;
alter table public.parking_records add constraint parking_records_flag_check check (flag in ('overstayed', 'unregistered'));
create index if not exists parking_records_flag_idx on public.parking_records (flag) where flag is not null;

/* Letters and numbers only, so "ABC 123" and "ABC-123" are the same plate. */
create or replace function public.plate_key(p text)
returns text language sql immutable as $$ select regexp_replace(upper(coalesce(p, '')), '[^A-Z0-9]', '', 'g') $$;

/* Cars in a lot right now, flagged ones included. p_plate: leave out a flagged
   entry of this same car, because checking it in replaces that entry. */
create or replace function public.cars_in_lot(p_lot text, p_plate text default null, p_not uuid default null)
returns int
language sql
stable
set search_path = public, pg_temp
as $$
  select count(*)::int from parking_records
   where status = 'parked' and (checkout_at > now() or flag is not null)
     and coalesce(lot, case when location = 'inside' then 'lot1' end) = p_lot
     and (p_not is null or id <> p_not)
     and not (p_plate is not null and flag is not null and plate_key(license_plate) = plate_key(p_plate))
$$;

/* Lots guests can't use: marked full by staff, or (Lots 2 and 3) every spot taken. */
create or replace function public.lots_closed(p_plate text default null)
returns text[]
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(l), '{}') from unnest(array['lot1', 'lot2', 'lot3', 'hotel']) l
   where l = any (string_to_array(coalesce((select value from app_settings where key = 'lots_full'), ''), ','))
      or (l in ('lot2', 'lot3') and cars_in_lot(l, p_plate) >= lot_size(l))
$$;

-- guests must not be able to read the number of cars
revoke all on function public.cars_in_lot(text, text, uuid) from public, anon;
revoke all on function public.lots_closed(text) from public, anon;
grant execute on function public.cars_in_lot(text, text, uuid) to authenticated;
grant execute on function public.lots_closed(text) to authenticated;

create or replace function public.parking_records_before_save()
returns trigger
language plpgsql
as $$
declare
  newly_inside boolean;
begin
  -- Lot decides inside/outside: only Lot 1 (the fenced lot) is "inside".
  if new.lot is not null then
    new.location := case when new.lot = 'lot1' then 'inside' else 'outside' end;
  elsif new.location = 'inside' then
    new.lot := 'lot1';
  end if;

  new.license_plate := upper(regexp_replace(trim(new.license_plate), '\s+', ' ', 'g'));
  new.plate_state   := nullif(upper(trim(coalesce(new.plate_state, ''))), '');
  new.checkout_at   := new.arrival_at + make_interval(hours => new.days * 24);
  new.updated_at    := now();
  new.updated_by    := coalesce(auth.uid(), new.updated_by);

  if new.status = 'checked_out' and new.checked_out_at is null then
    new.checked_out_at := now();
  elsif new.status <> 'checked_out' then
    new.checked_out_at := null;
  end if;

  -- Overstayed ends by itself once the stay is extended past now. Only cars
  -- that are (or were) in a lot can have a flag.
  if new.flag = 'overstayed' and new.status = 'parked' and new.checkout_at > now() then
    new.flag := null;
  elsif new.status in ('reserved', 'cancelled') then
    new.flag := null;
  end if;

  -- Only check the limit when this save makes the car take a Lot 1 spot it did
  -- not already have. A flagged car is already standing there, so it always saves.
  if new.status = 'parked' and new.location = 'inside' and new.checkout_at > now() and new.flag is null then
    if tg_op = 'INSERT' then
      newly_inside := true;
    else
      newly_inside := not (old.status = 'parked' and old.location = 'inside' and (old.checkout_at > now() or old.flag is not null));
    end if;

    if newly_inside then
      -- one save at a time, so two desks cannot both take the last spot
      perform pg_advisory_xact_lock(67067);
      if public.cars_in_lot('lot1', new.license_plate, new.id) >= public.lot_capacity() then
        raise exception 'LOT_FULL: all % inside spots are taken', public.lot_capacity()
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  return new;
end;
$$;

/* A flagged car that is checked in properly gets a new entry. Close the flagged
   one, so the same car is never counted twice. */
create or replace function public.close_flagged_twin()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.status = 'parked' and new.flag is null and new.checkout_at > now() then
    update parking_records
       set status = 'checked_out', change_note = 'Closed: this car was checked in again'
     where status = 'parked' and flag is not null and id <> new.id
       and plate_key(license_plate) = plate_key(new.license_plate)
       and (plate_state is null or new.plate_state is null or plate_state = new.plate_state);
  end if;
  return null;
end;
$$;
drop trigger if exists parking_records_close_twin on public.parking_records;
create trigger parking_records_close_twin after insert or update of status, flag, license_plate, days, arrival_at
  on public.parking_records for each row execute function public.close_flagged_twin();

create or replace function public.guest_lot_info(p_token text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false);
  end if;
  return json_build_object(
    'ok', true,
    'lot1_open', cars_in_lot('lot1') < lot_capacity(),
    'lots_full', lots_closed());
end;
$$;

create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null,  -- hidden spam trap; real people leave it empty
  p_lot text default null,      -- the lot the guest picked (optional)
  p_booking_site text default null,  -- where they booked the parking (Rightway Parking...)
  p_checkin_date date default null   -- check-in day the guest picked (past for a late form, future for a reservation)
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  v_checkin date;
  v_arrival timestamptz;
  v_status text;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  wanted text;
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_booking_site := trim(regexp_replace(regexp_replace(coalesce(p_booking_site, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  -- a pickup or large van entered as Car or SUV counts as a Truck
  -- (so it can't be put in Lot 1 or the Hotel Lot)
  if p_vehicle_type in ('car', 'suv') and public.is_truck_model(p_make, p_model) then
    p_vehicle_type := 'truck';
  end if;
  if length(regexp_replace(p_phone, '[^0-9]', '', 'g')) < 7 then
    return json_build_object('ok', false, 'error', 'Please enter your phone number.');
  end if;
  if p_booking_site = '' then
    return json_build_object('ok', false, 'error', 'Please tell us where you booked your parking.');
  end if;
  if public.is_junk_site(p_booking_site) then
    return json_build_object('ok', false, 'error', 'Please write the name of the website or company where you booked, for example Rightway Parking.');
  end if;
  if length(p_booking_site) > 60 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  -- check-in can be a past day (form filled in late) or a future day (a reservation)
  v_checkin := coalesce(p_checkin_date, today);
  if v_checkin < today - 60 or v_checkin > today + 365 then
    return json_build_object('ok', false, 'error', 'Please pick a check-in date within 60 days back or one year ahead.');
  end if;
  -- a future check-in is saved as a reservation: the car isn't here yet, so it doesn't use a spot
  v_status := case when v_checkin > today then 'reserved' else 'parked' end;
  -- the stay counts from the check-in day, at the time of day the form was sent
  v_arrival := now() - make_interval(days => today - v_checkin);
  n_days := p_checkout_date - v_checkin;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after your check-in date (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = v_status and checkout_at > now() and flag is null and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- where to park: trucks in Lot 2; cars and SUVs in Lot 1, or Lot 3 if Lot 1 is full
  used := cars_in_lot('lot1', plate_norm);
  -- Lots 2 and 3 also close by themselves when every spot is taken
  if v_status = 'parked' then
    flagged := lots_closed(plate_norm);
  end if;
  if p_vehicle_type = 'truck' then
    chosen := 'lot2';
  else
    chosen := case when used < lot_capacity() then 'lot1' else 'lot3' end;
  end if;
  -- the guest picked a lot: use it if their vehicle is allowed there, it isn't
  -- marked full, and (for Lot 1) there is still a spot. Hotel Lot: cars and SUVs.
  if p_lot in ('lot1', 'lot2', 'lot3', 'hotel') and not (p_lot = any (flagged))
     and (p_lot = 'lot3'
          or (p_lot = 'lot1' and p_vehicle_type in ('car', 'suv') and used < lot_capacity())
          or (p_lot = 'hotel' and p_vehicle_type in ('car', 'suv'))
          or (p_lot = 'lot2' and p_vehicle_type = 'truck')) then
    chosen := p_lot;
  end if;

  -- staff marked that lot full: no lot; the guest asks the front desk
  wanted := chosen;
  if chosen = any (flagged) then
    chosen := null;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;
  -- arriving for a reservation this car made on the form before: use that one
  if res_id is null and v_status = 'parked' then
    select id into res_id from parking_records
     where status = 'reserved' and source = 'guest_form' and license_plate = plate_norm
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = v_status, arrival_at = v_arrival, days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone),
          booking_site = p_booking_site
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by, booking_site)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, v_status, v_arrival, n_days, null, null, p_booking_site)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        wanted := 'lot3';
        chosen := case when 'lot3' = any (flagged) then null else 'lot3' end;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'reserved', v_status = 'reserved',
    'checkin_at', v_arrival,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then wanted end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text, date) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text, date) to anon, authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- 24. Spots outside the fence (same as update-23-outside-spots.sql)
-- Lot sizes. If one ever changes, change it here AND in src/lib/config.ts (LOT_SIZES).
create or replace function public.lot_size(p_lot text)
returns int language sql immutable as $$
  select case p_lot when 'lot1' then public.lot_capacity() when 'lot1_out' then 9
                    when 'lot2' then 11 when 'lot2_out' then 4 when 'lot3' then 18 end
$$;

alter table public.parking_records drop constraint if exists parking_records_lot_check;
alter table public.parking_records add constraint parking_records_lot_check
  check (lot in ('lot1', 'lot1_out', 'lot2', 'lot2_out', 'lot3', 'hotel'));

/* Lots guests can't use: marked full by staff, or every spot taken (Lot 1 is checked on its own). */
create or replace function public.lots_closed(p_plate text default null)
returns text[]
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(l), '{}') from unnest(array['lot1', 'lot1_out', 'lot2', 'lot2_out', 'lot3', 'hotel']) l
   where l = any (string_to_array(coalesce((select value from app_settings where key = 'lots_full'), ''), ','))
      or (l in ('lot1_out', 'lot2', 'lot2_out', 'lot3') and cars_in_lot(l, p_plate) >= lot_size(l))
$$;

-- Staff can mark the outside spots full too.
create or replace function public.set_lot_full(p_lot text, p_full boolean)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cur text[];
begin
  if not is_staff() then
    raise exception 'Staff only';
  end if;
  if p_lot not in ('lot1', 'lot1_out', 'lot2', 'lot2_out', 'lot3', 'hotel') then
    raise exception 'Unknown lot';
  end if;
  select coalesce(string_to_array(nullif(value, ''), ','), '{}') into cur from app_settings where key = 'lots_full';
  cur := array_remove(coalesce(cur, '{}'), p_lot);
  if p_full then
    cur := cur || p_lot;
  end if;
  update app_settings set value = array_to_string(cur, ','), updated_at = now() where key = 'lots_full';
  return array_to_string(cur, ',');
end;
$$;

create or replace function public.guest_lot_info(p_token text)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false);
  end if;
  return json_build_object(
    'ok', true,
    'outside', true, -- outside spots exist (update 23)
    'lot1_open', cars_in_lot('lot1') < lot_capacity(),
    'lots_full', lots_closed());
end;
$$;

create or replace function public.guest_check_in(
  p_token text,
  p_name text,
  p_phone text,
  p_vehicle_type text,
  p_plate text,
  p_state text,
  p_make text,
  p_model text,
  p_color text,
  p_confirmation text,
  p_checkout_date date,
  p_website text default null,  -- hidden spam trap; real people leave it empty
  p_lot text default null,      -- the lot the guest picked (optional)
  p_booking_site text default null,  -- where they booked the parking (Rightway Parking...)
  p_checkin_date date default null   -- check-in day the guest picked (past for a late form, future for a reservation)
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  headers json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text;
  n_days int;
  v_checkin date;
  v_arrival timestamptz;
  v_status text;
  chosen text;
  used int;
  rec_id uuid;
  res_id uuid;
  dup record;
  plate_norm text;
  last_name text;
  flagged text[] := coalesce(string_to_array(nullif((select value from app_settings where key = 'lots_full'), ''), ','), '{}');
  try_order text[];
begin
  -- who is asking (Supabase sits behind Cloudflare, which sets cf-connecting-ip)
  v_ip := coalesce(nullif(headers ->> 'cf-connecting-ip', ''), nullif(trim(split_part(headers ->> 'x-forwarded-for', ',', 1)), ''), 'unknown');
  delete from guest_checkin_attempts where at < now() - interval '1 day';
  insert into guest_checkin_attempts (ip) values (v_ip);
  if (select count(*) from guest_checkin_attempts where guest_checkin_attempts.ip = v_ip and at > now() - interval '10 minutes') > 6 then
    return json_build_object('ok', false, 'error', 'Too many tries from this phone. Please wait a few minutes or ask the front desk.');
  end if;
  if (select count(*) from guest_checkin_attempts where at > now() - interval '10 minutes') > 40 then
    return json_build_object('ok', false, 'error', 'The check-in form is busy. Please wait a few minutes or ask the front desk.');
  end if;

  if p_token is null or not exists (select 1 from app_settings where key = 'checkin_token' and value = p_token) then
    return json_build_object('ok', false, 'error', 'This check-in link is no longer valid. Please ask the front desk.');
  end if;
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', false, 'error', 'Could not submit.');
  end if;

  -- clean every text: no control characters, trimmed
  p_name := trim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_phone := trim(regexp_replace(regexp_replace(coalesce(p_phone, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_plate := trim(regexp_replace(regexp_replace(coalesce(p_plate, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_state := trim(regexp_replace(regexp_replace(coalesce(p_state, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_make := trim(regexp_replace(regexp_replace(coalesce(p_make, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_model := trim(regexp_replace(regexp_replace(coalesce(p_model, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_color := trim(regexp_replace(regexp_replace(coalesce(p_color, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_booking_site := trim(regexp_replace(regexp_replace(coalesce(p_booking_site, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  p_confirmation := trim(regexp_replace(regexp_replace(coalesce(p_confirmation, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));

  if length(p_name) < 2 or length(p_name) > 80 then return json_build_object('ok', false, 'error', 'Please enter your full name.'); end if;
  if length(p_plate) < 2 or length(p_plate) > 12 or p_plate !~ '^[A-Za-z0-9 -]+$' then
    return json_build_object('ok', false, 'error', 'Please enter your license plate (letters and numbers only).');
  end if;
  if p_vehicle_type is null or p_vehicle_type not in ('car', 'suv', 'truck') then return json_build_object('ok', false, 'error', 'Please choose Car, SUV or Truck.'); end if;
  if p_make = '' or p_model = '' or length(p_make) > 40 or length(p_model) > 40 then
    return json_build_object('ok', false, 'error', 'Please enter the make and model.');
  end if;
  -- a pickup or large van entered as Car or SUV counts as a Truck
  -- (so it can't be put in Lot 1 or the Hotel Lot)
  if p_vehicle_type in ('car', 'suv') and public.is_truck_model(p_make, p_model) then
    p_vehicle_type := 'truck';
  end if;
  if length(regexp_replace(p_phone, '[^0-9]', '', 'g')) < 7 then
    return json_build_object('ok', false, 'error', 'Please enter your phone number.');
  end if;
  if p_booking_site = '' then
    return json_build_object('ok', false, 'error', 'Please tell us where you booked your parking.');
  end if;
  if public.is_junk_site(p_booking_site) then
    return json_build_object('ok', false, 'error', 'Please write the name of the website or company where you booked, for example Rightway Parking.');
  end if;
  if length(p_booking_site) > 60 or length(p_state) > 3 or length(p_color) > 30 or length(p_confirmation) > 40 then
    return json_build_object('ok', false, 'error', 'One of the fields is too long.');
  end if;
  -- check-in can be a past day (form filled in late) or a future day (a reservation)
  v_checkin := coalesce(p_checkin_date, today);
  if v_checkin < today - 60 or v_checkin > today + 365 then
    return json_build_object('ok', false, 'error', 'Please pick a check-in date within 60 days back or one year ahead.');
  end if;
  -- a future check-in is saved as a reservation: the car isn't here yet, so it doesn't use a spot
  v_status := case when v_checkin > today then 'reserved' else 'parked' end;
  -- the stay counts from the check-in day, at the time of day the form was sent
  v_arrival := now() - make_interval(days => today - v_checkin);
  n_days := p_checkout_date - v_checkin;
  if p_checkout_date is null or n_days < 1 or n_days > 60 then
    return json_build_object('ok', false, 'error', 'Please pick a check-out date after your check-in date (up to 60 days).');
  end if;

  -- same car already checked in (e.g. pressed Submit twice): show that one
  plate_norm := upper(regexp_replace(p_plate, '\s+', ' ', 'g'));
  select id, lot, checkout_at into dup from parking_records
   where status = v_status and checkout_at > now() and flag is null and license_plate = plate_norm
   order by created_at desc limit 1;
  if found then
    return json_build_object('ok', true, 'ref', upper(substr(dup.id::text, 1, 5)), 'lot', dup.lot,
      'checkout_at', dup.checkout_at, 'matched_reservation', false, 'already', true, 'ask_desk', dup.lot is null);
  end if;

  -- one guest at a time, so two phones cannot both take the last spot
  perform pg_advisory_xact_lock(67067);
  used := cars_in_lot('lot1', plate_norm);
  -- lots also close by themselves when every spot is taken
  if v_status = 'parked' then
    flagged := lots_closed(plate_norm);
  end if;
  if used >= lot_capacity() then
    flagged := array_append(flagged, 'lot1');
  end if;

  -- where to park: cars and SUVs in Lot 1, trucks in Lot 2; then Lot 3; then
  -- outside the fence of their own lot (cars: then outside Lot 2). All full: no lot, ask the front desk.
  try_order := case when p_vehicle_type = 'truck' then array['lot2', 'lot3', 'lot2_out'] else array['lot1', 'lot3', 'lot1_out', 'lot2_out'] end;
  if v_status = 'reserved' then
    try_order := try_order[1:2]; -- outside spots are only for cars that are here now
  end if;
  select l into chosen from unnest(try_order) with ordinality as o(l, n) where not (l = any (flagged)) order by n limit 1;
  -- the guest picked a lot that is open and allowed for their vehicle. Outside
  -- spots can't be picked: they are only given when the other lots are full.
  if not (p_lot = any (flagged)) and (p_lot = any (try_order[1:2]) or (p_lot = 'hotel' and p_vehicle_type in ('car', 'suv'))) then
    chosen := p_lot;
  end if;

  perform set_config('request.jwt.claims', json_build_object('email', 'Guest self check-in')::text, true);

  -- online booking: confirmation # AND last name must both match
  if p_confirmation <> '' then
    last_name := lower((regexp_split_to_array(p_name, '\s+'))[array_length(regexp_split_to_array(p_name, '\s+'), 1)]);
    select id into res_id from parking_records
     where status = 'reserved'
       and lower(trim(confirmation_number)) = lower(p_confirmation)
       and last_name = any (regexp_split_to_array(lower(trim(guest_name)), '\s+'))
     order by arrival_at limit 1;
  end if;
  -- arriving for a reservation this car made on the form before: use that one
  if res_id is null and v_status = 'parked' then
    select id into res_id from parking_records
     where status = 'reserved' and source = 'guest_form' and license_plate = plate_norm
     order by arrival_at limit 1;
  end if;

  <<save>>
  loop
    begin
      if res_id is not null then
        update parking_records set
          status = v_status, arrival_at = v_arrival, days = n_days, lot = chosen,
          location = case when chosen = 'lot1' then 'inside' else 'outside' end,
          vehicle_type = p_vehicle_type, license_plate = p_plate, plate_state = nullif(p_state, ''),
          make = p_make, model = p_model, color = nullif(p_color, ''),
          phone = coalesce(nullif(p_phone, ''), phone),
          booking_site = p_booking_site
        where id = res_id
        returning id into rec_id;
      else
        insert into parking_records (
          guest_name, phone, source, vehicle_type, license_plate, plate_state, make, model, color,
          confirmation_number, lot, location, status, arrival_at, days, created_by, updated_by, booking_site)
        values (
          p_name, nullif(p_phone, ''), 'guest_form', p_vehicle_type, p_plate, nullif(p_state, ''),
          p_make, p_model, nullif(p_color, ''), nullif(p_confirmation, ''), chosen,
          case when chosen = 'lot1' then 'inside' else 'outside' end, v_status, v_arrival, n_days, null, null, p_booking_site)
        returning id into rec_id;
      end if;
      exit save;
    exception when others then
      if sqlerrm like 'LOT_FULL%' and chosen = 'lot1' then
        flagged := array_append(flagged, 'lot1');
        chosen := null;
        select l into chosen from unnest(try_order) with ordinality as o(l, n) where not (l = any (flagged)) order by n limit 1;
      else
        raise;
      end if;
    end;
  end loop;

  return json_build_object(
    'ok', true,
    'ref', upper(substr(rec_id::text, 1, 5)),
    'lot', chosen,
    'checkout_at', (select checkout_at from parking_records where id = rec_id),
    'matched_reservation', res_id is not null,
    'reserved', v_status = 'reserved',
    'checkin_at', v_arrival,
    'ask_desk', chosen is null,
    'full_lot', case when chosen is null then try_order[1] end);
end;
$$;

revoke all on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text, date) from public;
grant execute on function public.guest_check_in(text, text, text, text, text, text, text, text, text, text, date, text, text, text, date) to anon, authenticated;

notify pgrst, 'reload schema';


-- =====================================================================
-- 25. Price per day of each stay (same as update-24-daily-rate.sql)
-- =====================================================================
alter table public.parking_records add column if not exists daily_rate numeric(8, 2)
  check (daily_rate >= 0 and daily_rate < 10000);

notify pgrst, 'reload schema';
