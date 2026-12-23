-- Update 22: Lot 3 has 18 spots (was 17). Run after update 21.
-- Safe to run more than once. Run in Supabase: SQL Editor > New query > Run.
create or replace function public.lot_size(p_lot text)
returns int language sql immutable as $$
  select case p_lot when 'lot1' then public.lot_capacity() when 'lot2' then 11 when 'lot3' then 18 end
$$;

select public.lot_size('lot1') as lot_1, public.lot_size('lot2') as lot_2, public.lot_size('lot3') as lot_3;
