-- Migration 0006 — orders are created only by the server (/api/orders).
-- Run AFTER deploying the new code (and after SUPABASE_SERVICE_ROLE_KEY is set
-- in Vercel), otherwise checkout will fail.

-- 1. No more direct INSERT on orders from the browser (anon/authenticated).
do $$
declare p record;
begin
  for p in select policyname from pg_policies
           where schemaname='public' and tablename='orders' and cmd = 'INSERT'
  loop
    execute format('drop policy if exists %I on public.orders', p.policyname);
  end loop;
end $$;
-- (admin "for all" policy and customer-read-own policy stay as they are)

-- BEFORE running this: products imported from data/products.json have stock = 0.
-- Set real stock in Admin -> Products (or: update public.products set stock = 100 where stock = 0;)
-- otherwise every order for those products is rejected as out of stock.
--
-- 2. Atomic stock reservation. Returns true when there is nothing to track
--    (product not in DB) or when stock was decremented; false when short.
create or replace function public.reserve_stock(p_id text, p_qty int) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not exists (select 1 from public.products where id = p_id) then
    return true;
  end if;
  update public.products set stock = stock - p_qty
   where id = p_id and stock >= p_qty;
  get diagnostics n = row_count;
  return n = 1;
end $$;

create or replace function public.release_stock(p_id text, p_qty int) returns void
language sql security definer set search_path = public as $$
  update public.products set stock = stock + p_qty where id = p_id;
$$;

revoke all on function public.reserve_stock(text,int) from public, anon, authenticated;
revoke all on function public.release_stock(text,int) from public, anon, authenticated;
grant execute on function public.reserve_stock(text,int) to service_role;
grant execute on function public.release_stock(text,int) to service_role;
