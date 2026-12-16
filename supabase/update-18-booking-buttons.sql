-- Update 18: the guest form shows 6 main booking sites as buttons (the rest in a search),
-- "At the front desk" becomes "Front Desk", answers like "online" or "lot 1" are refused,
-- and staff can move cars from a wrong name to the right site (or Unknown).
-- Safe to run more than once. Run in Supabase: SQL Editor > New query > Run.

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
