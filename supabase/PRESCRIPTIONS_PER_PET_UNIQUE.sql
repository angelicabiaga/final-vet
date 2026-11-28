-- PawCruz: one prescription per pet, per visit, per item.
--
-- A multi-pet visit shares one queue_entries row. The original rule
-- (unique per queue_entry_id + inventory_item_id) meant two pets in the same
-- visit could not both be prescribed the same item (e.g. VANGUARD 5 IN 1 for
-- two dogs): the second pet's prescription overwrote the first or failed
-- with a duplicate-key error.
--
-- This constraint is ALREADY APPLIED on the live database. This file only
-- records it in the repo so the schema here matches. It is safe to run
-- again: it drops the old constraint only if it still exists and adds the
-- new one only if it is missing. It changes no rows.
--
-- The app upserts with onConflict 'queue_entry_id,pet_id,inventory_item_id'
-- (see syncPrescriptions in src/services/billingService.js).
--
-- Note: STAFF_POS_PARTIAL_PAYMENTS_AND_PRESCRIPTIONS.sql still shows the
-- original "create table if not exists" with the old unique rule. That is
-- history -- run this file after it on any fresh database.

alter table public.prescriptions
  drop constraint if exists prescriptions_queue_entry_id_inventory_item_id_key;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'prescriptions_queue_pet_item_key'
      and conrelid = 'public.prescriptions'::regclass
  ) then
    alter table public.prescriptions
      add constraint prescriptions_queue_pet_item_key
      unique (queue_entry_id, pet_id, inventory_item_id);
  end if;
end $$;

notify pgrst, 'reload schema';
