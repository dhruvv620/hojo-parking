-- Update 20: the guest form's check-in date can be any day: a past day (the form is filled
-- in late) or a future day, which is saved as a reservation (status reserved, no spot used).
-- When that car arrives and fills in the form again, the reservation becomes the parked car.
-- Safe to run more than once. Run in Supabase: SQL Editor > New query > Run.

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
