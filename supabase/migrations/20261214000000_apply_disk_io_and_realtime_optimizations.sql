-- =====================================================================
-- MIGRATION: Apply Disk IO Indexes, Drop Duplicates, Trim Realtime
-- =====================================================================

-- 1. Composite performance indexes (idempotent)
CREATE INDEX IF NOT EXISTS idx_orders_restaurant_created_at
  ON public.orders (restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_table_status
  ON public.orders (table_id, status);

CREATE INDEX IF NOT EXISTS idx_payments_restaurant_created_at
  ON public.payments (restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payments_restaurant_status
  ON public.payments (restaurant_id, status);

CREATE INDEX IF NOT EXISTS idx_print_jobs_restaurant_created_at
  ON public.print_jobs (restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_printers_routing
  ON public.printers (restaurant_id, is_active, type);

CREATE INDEX IF NOT EXISTS idx_order_items_restaurant_order
  ON public.order_items (restaurant_id, order_id);

-- (idx_menu_items_available already covers (restaurant_id, is_available))

CREATE INDEX IF NOT EXISTS idx_users_restaurant_role_name
  ON public.users (restaurant_id, role, name);

-- 2. Drop duplicate indexes flagged by Supabase Advisors
DROP INDEX IF EXISTS public.idx_orders_restaurant_id;
DROP INDEX IF EXISTS public.idx_orders_table_id;
DROP INDEX IF EXISTS public.idx_order_items_order_id;
DROP INDEX IF EXISTS public.idx_printers_restaurant_id;
DROP INDEX IF EXISTS public.idx_tables_restaurant_id;

-- 3. Trim unused tables from supabase_realtime publication
-- (tables, orders, order_items, print_jobs remain active)
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['menu_items', 'table_sessions', 'table_calls']
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;

-- 4. Refresh planner statistics
ANALYZE public.orders;
ANALYZE public.order_items;
ANALYZE public.payments;
ANALYZE public.print_jobs;
ANALYZE public.printers;
ANALYZE public.menu_items;
ANALYZE public.tables;
ANALYZE public.users;
