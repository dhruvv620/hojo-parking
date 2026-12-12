-- Update 17: "Where did you book your parking?" (required on the guest form, with
-- suggestions), phone number required on the guest form, and the Booking sources report.
-- Safe to run more than once. Run in Supabase: SQL Editor > New query > Run.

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
