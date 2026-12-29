-- Update 24: the price per day of each stay (empty = the usual $5).
-- Safe to run more than once. Run in Supabase: SQL Editor > New query > Run.
alter table public.parking_records add column if not exists daily_rate numeric(8, 2)
  check (daily_rate >= 0 and daily_rate < 10000);

notify pgrst, 'reload schema';

-- What you should see: daily_rate, numeric.
select column_name, data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'parking_records' and column_name = 'daily_rate';
