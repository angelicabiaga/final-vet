-- PawCruz: login approval by EMAIL + readable device names.
--
-- When someone logs in on a device that isn't trusted, PawCruz emails the
-- account owner a "Is this you trying to log in?" link. The owner opens it
-- and taps "Yes, it's me" (or "No, deny"). The new device waits and logs in
-- as soon as it's approved. Trusted devices still skip this step.
--
-- Run this once in the Supabase SQL editor, after TRUSTED_DEVICES.sql.
-- Safe to re-run. It only adds columns and a new table -- it does not
-- change or delete any existing data.

-- Readable names for trusted devices, e.g. "Chrome on Windows".
alter table public.trusted_devices add column if not exists device_name text;
alter table public.trusted_devices add column if not exists location text;

create table if not exists public.login_approval_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- Only the new device knows the raw secret; it proves the request is its own.
  secret_hash text not null,
  -- Token in the emailed link; only the account owner's inbox has it.
  approve_token_hash text,
  device_name text,
  location text,
  user_agent text,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'denied', 'cancelled', 'expired', 'used')),
  approved_by uuid references public.trusted_devices(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  responded_at timestamptz
);

-- In case an earlier copy of this file was already run.
alter table public.login_approval_requests add column if not exists approve_token_hash text;

create index if not exists login_approval_requests_user_status_idx
  on public.login_approval_requests (user_id, status);

-- Same lock-down as trusted_devices: RLS on with NO policies, so the
-- browser's anon key can't read or change requests. Only the
-- login-approval Edge Function (service role) can.
alter table public.login_approval_requests enable row level security;

notify pgrst, 'reload schema';
