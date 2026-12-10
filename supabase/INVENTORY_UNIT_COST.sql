-- INVENTORY_UNIT_COST.sql
--
-- Separates the two prices of an inventory item:
--   unit_cost  = what the clinic PAID THE SUPPLIER for one unit (new, optional)
--   unit_price = what the clinic CHARGES THE PET OWNER for one unit
--                (shown in the app as "Selling Price"; unchanged)
--
-- unit_cost is optional: blank (null) means "not recorded yet", never zero,
-- so existing items keep working exactly as before.
--
-- Safe to run more than once. Run it in the Supabase SQL Editor.

alter table public.inventory_items
  add column if not exists unit_cost numeric(12,2);

alter table public.inventory_items
  drop constraint if exists inventory_items_unit_cost_nonnegative;

alter table public.inventory_items
  add constraint inventory_items_unit_cost_nonnegative
  check (unit_cost is null or unit_cost >= 0);

comment on column public.inventory_items.unit_cost is
  'Unit Cost: what the clinic paid the supplier for one unit. Null = not recorded.';

comment on column public.inventory_items.unit_price is
  'Selling Price: what the pet owner is charged for one unit.';

-- Let the API see the new column right away.
notify pgrst, 'reload schema';
