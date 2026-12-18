-- Excipure supplier platform: daily expiry job
--
-- Every night just after midnight India time, suspend expired licences and
-- documents, pause listings that no longer meet the minimum, and suspend
-- suppliers that no longer meet the Verified badge minimum.

-- Expiry dates are Indian dates, but the server runs on UTC. Without this,
-- something that expired yesterday in India could stay live until 5:30 am.
alter function public.suspend_expired_records() set timezone = 'Asia/Kolkata';

create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

-- 18:35 UTC is 00:05 IST. Scheduling again under the same name replaces the
-- job, so running this file twice is safe.
select cron.schedule(
  'suspend-expired-records',
  '35 18 * * *',
  $$select public.suspend_expired_records()$$
);
