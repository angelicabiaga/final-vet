-- PawCruz: pet owners may message only the veterinarians assigned to their
-- confirmed appointments.
--
-- Run once in the Supabase SQL Editor, after FINAL_REPAIR_messages_api.sql
-- and appointment_module.sql. Safe to run more than once.
--
-- The rule: a pet owner can start a conversation with, or send a message
-- into a conversation that includes, a veterinarian only while an
-- appointment with status 'Confirmed' links that owner
-- (appointments.owner_id) to that veterinarian (appointments.veterinarian_id).
-- When the appointment is completed or cancelled, or reassigned to another
-- veterinarian, the owner can still read the conversation but can no longer
-- send in it.
--
-- Not affected: pet owners messaging staff or admins, and anything sent by
-- staff, admins or veterinarians.
--
-- Rejected writes raise SQLSTATE 'PCV01'; the app recognises that code
-- (src/services/vetMessagingAccess.js) and shows a plain explanation.
--
-- Pet owners don't start conversations themselves. Instead, whenever a
-- veterinarian is assigned to one of their confirmed appointments (a new
-- booking, or a reassignment to another vet), the owner's conversation with
-- that vet is created if needed and gets the message "You have been assigned
-- to Dr. ...". The existing new-message notification then pops up for the
-- owner. Upcoming confirmed appointments that have no conversation yet get
-- the same message once, when this file is first run.

begin;

-- True when the owner has a Confirmed appointment with the veterinarian.
create or replace function public.pawcruz_owner_can_message_vet(
  p_owner_id uuid,
  p_vet_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.appointments a
    where a.owner_id = p_owner_id
      and a.veterinarian_id = p_vet_id
      and a.status::text = 'Confirmed'
  );
$$;

revoke all on function public.pawcruz_owner_can_message_vet(uuid, uuid) from public;
grant execute on function public.pawcruz_owner_can_message_vet(uuid, uuid) to anon, authenticated;

-- Messages: reject a pet owner's message when the conversation includes a
-- veterinarian the owner has no confirmed appointment with. Runs before the
-- existing AFTER INSERT triggers, so a rejected message sends no notification.
create or replace function public.pawcruz_guard_owner_vet_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_vet_name text;
begin
  if not exists (
    select 1 from public.profiles
    where id = new.sender_id and lower(role::text) = 'pet_owner'
  ) then
    return new;
  end if;

  select p.full_name into v_vet_name
  from public.conversation_participants cp
  join public.profiles p on p.id = cp.profile_id
  where cp.conversation_id = new.conversation_id
    and lower(p.role::text) = 'veterinarian'
    and not public.pawcruz_owner_can_message_vet(new.sender_id, p.id)
  limit 1;

  if found then
    raise exception using
      errcode = 'PCV01',
      message = 'You can only message a veterinarian who is assigned to one of your confirmed appointments.',
      detail = format('No confirmed appointment with %s.', coalesce(v_vet_name, 'this veterinarian'));
  end if;

  return new;
end;
$$;

drop trigger if exists trg_pawcruz_guard_owner_vet_message on public.messages;
create trigger trg_pawcruz_guard_owner_vet_message
before insert on public.messages
for each row execute function public.pawcruz_guard_owner_vet_message();

-- Participants: a conversation started by a pet owner can't add a
-- veterinarian the owner has no confirmed appointment with. This covers both
-- the app's direct insert and pawcruz_create_conversation (whose whole
-- transaction, conversation row included, rolls back on the error).
create or replace function public.pawcruz_guard_owner_vet_participant()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner_id uuid;
begin
  if not exists (
    select 1 from public.profiles
    where id = new.profile_id and lower(role::text) = 'veterinarian'
  ) then
    return new;
  end if;

  select c.created_by into v_owner_id
  from public.conversations c
  join public.profiles p on p.id = c.created_by
  where c.id = new.conversation_id
    and lower(p.role::text) = 'pet_owner';

  if v_owner_id is not null
     and not public.pawcruz_owner_can_message_vet(v_owner_id, new.profile_id) then
    raise exception using
      errcode = 'PCV01',
      message = 'You can only message a veterinarian who is assigned to one of your confirmed appointments.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_pawcruz_guard_owner_vet_participant on public.conversation_participants;
create trigger trg_pawcruz_guard_owner_vet_participant
before insert on public.conversation_participants
for each row execute function public.pawcruz_guard_owner_vet_participant();

-- Posts "You have been assigned to Dr. ..." for a confirmed appointment into
-- the owner's one-to-one conversation with its veterinarian, creating that
-- conversation if there isn't one. The message is sent from the vet's
-- account, so the owner sees it in that chat and is notified.
-- Returns the conversation id, or null if the appointment isn't Confirmed.
create or replace function public.pawcruz_post_vet_assignment(p_appointment_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_appt record;
  v_vet_name text;
  v_pet_name text;
  v_conversation_id uuid;
begin
  select a.owner_id, a.veterinarian_id, a.pet_id, a.appointment_date, a.start_time
    into v_appt
  from public.appointments a
  where a.id = p_appointment_id
    and a.status::text = 'Confirmed';
  if not found then
    return null;
  end if;

  -- Names are stored with and without "Dr."; add the title exactly once
  -- (same as src/utils/vetName.js).
  select 'Dr. ' || nullif(btrim(regexp_replace(coalesce(full_name, ''), '^(dr\.\s*|dr\s+)+', '', 'i')), '')
    into v_vet_name
  from public.profiles
  where id = v_appt.veterinarian_id;

  select nullif(btrim(pet_name), '') into v_pet_name
  from public.pets
  where id = v_appt.pet_id;

  select c.id into v_conversation_id
  from public.conversations c
  where exists (select 1 from public.conversation_participants cp
                where cp.conversation_id = c.id and cp.profile_id = v_appt.owner_id)
    and exists (select 1 from public.conversation_participants cp
                where cp.conversation_id = c.id and cp.profile_id = v_appt.veterinarian_id)
    and (select count(*) from public.conversation_participants cp
         where cp.conversation_id = c.id) = 2
  order by coalesce(c.last_message_at, c.created_at) desc
  limit 1;

  if v_conversation_id is null then
    insert into public.conversations(subject, created_by)
    values ('New conversation', v_appt.veterinarian_id)
    returning id into v_conversation_id;

    insert into public.conversation_participants(conversation_id, profile_id, last_read_at)
    values (v_conversation_id, v_appt.owner_id, null),
           (v_conversation_id, v_appt.veterinarian_id, now());
  end if;

  insert into public.messages(conversation_id, sender_id, body)
  values (
    v_conversation_id,
    v_appt.veterinarian_id,
    format(
      'You have been assigned to %s for %s appointment on %s at %s. You can message your veterinarian here.',
      coalesce(v_vet_name, 'a veterinarian'),
      coalesce(v_pet_name || '''s', 'your'),
      to_char(v_appt.appointment_date, 'FMMon FMDD, YYYY'),
      to_char(v_appt.appointment_date + v_appt.start_time, 'FMHH12:MI AM')
    )
  );

  return v_conversation_id;
end;
$$;

revoke all on function public.pawcruz_post_vet_assignment(uuid) from public, anon, authenticated;

-- Appointments: post the assignment message when an appointment is booked as
-- Confirmed, becomes Confirmed, or moves to a different veterinarian.
-- Reschedules and repeated "Confirmed" updates (e.g. from queue sync) don't
-- post again. A messaging failure never blocks the appointment itself.
create or replace function public.pawcruz_vet_assignment_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status::text <> 'Confirmed' then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and old.status::text = 'Confirmed'
     and old.veterinarian_id is not distinct from new.veterinarian_id then
    return new;
  end if;

  begin
    perform public.pawcruz_post_vet_assignment(new.id);
  exception when others then
    raise warning 'PawCruz: vet assignment message for appointment % not posted: %', new.id, sqlerrm;
  end;

  return new;
end;
$$;

drop trigger if exists trg_pawcruz_vet_assignment_message on public.appointments;
create trigger trg_pawcruz_vet_assignment_message
after insert or update of status, veterinarian_id on public.appointments
for each row execute function public.pawcruz_vet_assignment_message();

-- One-time catch-up for appointments confirmed before this file was run:
-- each upcoming owner/vet pair with no conversation yet gets the message for
-- its earliest appointment. Running the file again doesn't repeat it, because
-- the conversation exists by then.
do $$
declare
  r record;
begin
  for r in
    select distinct on (a.owner_id, a.veterinarian_id) a.id
    from public.appointments a
    where a.status::text = 'Confirmed'
      and a.appointment_date >= current_date
      and not exists (
        select 1
        from public.conversation_participants o
        join public.conversation_participants v on v.conversation_id = o.conversation_id
        where o.profile_id = a.owner_id
          and v.profile_id = a.veterinarian_id
      )
    order by a.owner_id, a.veterinarian_id, a.appointment_date, a.start_time
  loop
    perform public.pawcruz_post_vet_assignment(r.id);
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;
