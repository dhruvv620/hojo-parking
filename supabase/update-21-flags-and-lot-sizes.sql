-- Update 21: lot sizes and flags.
--   * Lot 1 has 59 spots, Lot 2 has 11, Lot 3 has 18.
--   * flag = 'overstayed': the paid time is over but the car is still in the lot.
--   * flag = 'unregistered': the car is in the lot but nobody checked it in.
-- A flagged car counts in its lot until staff press Check out.
-- Safe to run more than once. Run in Supabase: SQL Editor > New query > Run.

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
