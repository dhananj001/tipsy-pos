-- =====================================================================
-- MIGRATION: Single-RPC Analytics Summary for Low-IO POS Analytics
-- =====================================================================

CREATE OR REPLACE FUNCTION public.get_analytics_summary(
  p_restaurant_id uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_prev_start timestamptz DEFAULT NULL,
  p_prev_end timestamptz DEFAULT NULL,
  p_tz text DEFAULT 'Asia/Kolkata'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_result jsonb;
BEGIN
  WITH
  curr_orders AS (
    SELECT
      o.id,
      o.table_id,
      o.status::text AS status,
      COALESCE(o.total_amount, 0)::numeric AS total_amount,
      COALESCE(o.subtotal, COALESCE(o.total_amount, 0) / 1.05)::numeric AS subtotal,
      COALESCE(o.tax_amount, COALESCE(o.total_amount, 0) - COALESCE(o.subtotal, COALESCE(o.total_amount, 0) / 1.05))::numeric AS tax_amount,
      COALESCE(o.discount_amount, 0)::numeric AS discount_amount,
      COALESCE(o.service_charge, 0)::numeric AS service_charge,
      COALESCE(p.method::text, NULLIF(o.payment_method::text, 'pending'), 'cash') AS resolved_method,
      o.payment_status,
      COALESCE(o.captain_id, o.created_by) AS staff_id,
      COALESCE(o.completed_at, o.created_at) AS event_time,
      CASE
        WHEN o.completed_at IS NOT NULL AND o.created_at IS NOT NULL AND o.completed_at >= o.created_at
        THEN EXTRACT(EPOCH FROM (o.completed_at - o.created_at)) / 60.0
        ELSE NULL
      END AS turn_minutes
    FROM public.orders o
    LEFT JOIN LATERAL (
      SELECT pay.method
      FROM public.payments pay
      WHERE pay.order_id = o.id
      ORDER BY pay.created_at DESC
      LIMIT 1
    ) p ON true
    WHERE o.restaurant_id = p_restaurant_id
      AND o.created_at >= p_start
      AND o.created_at <= p_end
  ),
  curr_valid AS (
    SELECT * FROM curr_orders WHERE status <> 'cancelled'
  ),
  curr_agg AS (
    SELECT
      COALESCE(SUM(total_amount), 0) AS gross_sales,
      COALESCE(SUM(subtotal), 0) AS net_sales,
      COALESCE(SUM(tax_amount), 0) AS tax_collected,
      COALESCE(SUM(discount_amount), 0) AS discounts,
      COALESCE(SUM(service_charge), 0) AS service_charges,
      COUNT(*) AS total_bills,
      COUNT(*) FILTER (WHERE status = 'completed' OR payment_status = 'paid') AS settled_bills,
      COUNT(*) FILTER (WHERE status <> 'completed' AND COALESCE(payment_status, '') <> 'paid') AS open_bills,
      COALESCE(AVG(total_amount), 0) AS avg_ticket,
      COALESCE(AVG(turn_minutes), 0) AS avg_turn_minutes,
      COALESCE(SUM(total_amount) FILTER (WHERE LOWER(resolved_method) = 'cash'), 0) AS cash_total,
      COALESCE(SUM(total_amount) FILTER (WHERE LOWER(resolved_method) = 'card'), 0) AS card_total,
      COALESCE(SUM(total_amount) FILTER (WHERE LOWER(resolved_method) NOT IN ('cash', 'card')), 0) AS upi_total
    FROM curr_valid
  ),
  cancelled_agg AS (
    SELECT
      COUNT(*) AS cancelled_count,
      COALESCE(SUM(total_amount), 0) AS cancelled_amount
    FROM curr_orders
    WHERE status = 'cancelled'
  ),
  prev_agg AS (
    SELECT
      COALESCE(SUM(o.total_amount), 0) AS gross_sales,
      COALESCE(SUM(COALESCE(o.subtotal, COALESCE(o.total_amount, 0) / 1.05)), 0) AS net_sales,
      COUNT(*) AS total_bills,
      COALESCE(AVG(o.total_amount), 0) AS avg_ticket
    FROM public.orders o
    WHERE p_prev_start IS NOT NULL
      AND p_prev_end IS NOT NULL
      AND o.restaurant_id = p_restaurant_id
      AND o.created_at >= p_prev_start
      AND o.created_at <= p_prev_end
      AND o.status::text <> 'cancelled'
  ),
  item_rows AS (
    SELECT
      COALESCE(mi.name, 'Unknown Item') AS item_name,
      COALESCE(mc.name, 'Uncategorized') AS category_name,
      COALESCE(mi.printer_type::text, mc.printer_type::text, 'kitchen') AS printer_type,
      COALESCE(oi.quantity, 1)::int AS qty,
      COALESCE(
        NULLIF(oi.total_price, 0),
        COALESCE(oi.price_at_order, oi.unit_price, 0) * COALESCE(oi.quantity, 1)
      )::numeric AS line_revenue
    FROM curr_valid cv
    JOIN public.order_items oi ON oi.order_id = cv.id
    LEFT JOIN public.menu_items mi ON mi.id = oi.menu_item_id
    LEFT JOIN public.menu_categories mc ON mc.id = mi.category_id
  ),
  split_agg AS (
    SELECT
      COALESCE(SUM(line_revenue) FILTER (WHERE printer_type = 'kitchen'), 0) AS food_sales,
      COALESCE(SUM(line_revenue) FILTER (WHERE printer_type = 'bar'), 0) AS bar_sales,
      COALESCE(SUM(line_revenue) FILTER (WHERE printer_type NOT IN ('kitchen', 'bar')), 0) AS other_sales,
      COALESCE(SUM(qty) FILTER (WHERE printer_type = 'kitchen'), 0) AS food_qty,
      COALESCE(SUM(qty) FILTER (WHERE printer_type = 'bar'), 0) AS bar_qty
    FROM item_rows
  ),
  top_items_agg AS (
    SELECT
      item_name AS name,
      MAX(printer_type) AS printer_type,
      SUM(qty)::int AS qty,
      ROUND(SUM(line_revenue), 2) AS revenue
    FROM item_rows
    GROUP BY item_name
    ORDER BY revenue DESC, qty DESC
    LIMIT 10
  ),
  categories_agg AS (
    SELECT
      category_name AS name,
      MAX(printer_type) AS printer_type,
      SUM(qty)::int AS qty,
      ROUND(SUM(line_revenue), 2) AS revenue
    FROM item_rows
    GROUP BY category_name
    ORDER BY revenue DESC, qty DESC
    LIMIT 10
  ),
  hourly_agg AS (
    SELECT
      EXTRACT(HOUR FROM (event_time AT TIME ZONE p_tz))::int AS hr,
      COUNT(*)::int AS orders,
      ROUND(COALESCE(SUM(total_amount), 0), 2) AS sales
    FROM curr_valid
    GROUP BY 1
  ),
  staff_agg AS (
    SELECT
      COALESCE(u.name, 'Counter / Admin') AS name,
      COALESCE(u.role::text, 'staff') AS role,
      COUNT(cv.id)::int AS orders,
      ROUND(COALESCE(SUM(cv.total_amount), 0), 2) AS sales,
      ROUND(COALESCE(AVG(cv.total_amount), 0), 2) AS avg_ticket
    FROM curr_valid cv
    LEFT JOIN public.users u ON u.id = cv.staff_id
    GROUP BY u.id, u.name, u.role
    ORDER BY sales DESC
    LIMIT 10
  ),
  tables_agg AS (
    SELECT
      cv.table_id,
      COALESCE(NULLIF(trim(t.label), ''), 'T' || COALESCE(t.number::text, '?')) AS table_label,
      COUNT(cv.id)::int AS orders,
      ROUND(COALESCE(SUM(cv.total_amount), 0), 2) AS sales,
      ROUND(COALESCE(AVG(cv.total_amount), 0), 2) AS avg_ticket
    FROM curr_valid cv
    LEFT JOIN public.tables t ON t.id = cv.table_id
    GROUP BY cv.table_id, t.label, t.number
    ORDER BY sales DESC
    LIMIT 12
  )
  SELECT jsonb_build_object(
    'current', jsonb_build_object(
      'gross_sales', ROUND(ca.gross_sales, 2),
      'net_sales', ROUND(ca.net_sales, 2),
      'tax_collected', ROUND(ca.tax_collected, 2),
      'discounts', ROUND(ca.discounts, 2),
      'service_charges', ROUND(ca.service_charges, 2),
      'total_bills', ca.total_bills,
      'settled_bills', ca.settled_bills,
      'open_bills', ca.open_bills,
      'cancelled_count', xa.cancelled_count,
      'cancelled_amount', ROUND(xa.cancelled_amount, 2),
      'avg_ticket', ROUND(ca.avg_ticket, 2),
      'avg_turn_minutes', ROUND(ca.avg_turn_minutes, 1),
      'cash_total', ROUND(ca.cash_total, 2),
      'upi_total', ROUND(ca.upi_total, 2),
      'card_total', ROUND(ca.card_total, 2)
    ),
    'previous', jsonb_build_object(
      'gross_sales', ROUND(pa.gross_sales, 2),
      'net_sales', ROUND(pa.net_sales, 2),
      'total_bills', pa.total_bills,
      'avg_ticket', ROUND(pa.avg_ticket, 2)
    ),
    'split', jsonb_build_object(
      'food_sales', ROUND(sa.food_sales, 2),
      'bar_sales', ROUND(sa.bar_sales, 2),
      'other_sales', ROUND(sa.other_sales, 2),
      'food_qty', sa.food_qty,
      'bar_qty', sa.bar_qty
    ),
    'hourly', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('hour', h.hr, 'orders', h.orders, 'sales', h.sales)
        ORDER BY CASE WHEN h.hr >= 5 THEN h.hr - 5 ELSE h.hr + 19 END
      )
      FROM hourly_agg h
    ), '[]'::jsonb),
    'top_items', COALESCE((SELECT jsonb_agg(to_jsonb(ti)) FROM top_items_agg ti), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(to_jsonb(ct)) FROM categories_agg ct), '[]'::jsonb),
    'staff', COALESCE((SELECT jsonb_agg(to_jsonb(st)) FROM staff_agg st), '[]'::jsonb),
    'tables', COALESCE((SELECT jsonb_agg(to_jsonb(tb)) FROM tables_agg tb), '[]'::jsonb)
  ) INTO v_result
  FROM curr_agg ca, cancelled_agg xa, prev_agg pa, split_agg sa;

  RETURN v_result;
END;
$$;

