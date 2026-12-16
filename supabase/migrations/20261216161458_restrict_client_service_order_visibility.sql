BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $preconditions$
BEGIN
  IF (
    SELECT count(*)
    FROM pg_catalog.pg_class
    WHERE oid IN (
      pg_catalog.to_regclass('public.service_orders'),
      pg_catalog.to_regclass('public.service_order_cleaning_staff')
    ) AND relrowsecurity
  ) <> 2 THEN
    RAISE EXCEPTION 'Client order visibility requires both order and assignment tables with RLS enabled';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public.service_orders', 'id', 'uuid'::regtype),
      ('public.service_orders', 'property_id', 'uuid'::regtype),
      ('public.service_orders', 'status', 'text'::regtype),
      ('public.service_orders', 'cleaning_date', 'date'::regtype),
      ('public.service_order_cleaning_staff', 'service_order_id', 'uuid'::regtype)
    ) AS expected(relation_name, column_name, column_type)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_attribute AS column_info
      WHERE column_info.attrelid = pg_catalog.to_regclass(expected.relation_name)
        AND column_info.attname = expected.column_name
        AND column_info.atttypid = expected.column_type
        AND column_info.attnum > 0
        AND NOT column_info.attisdropped
    )
  ) THEN
    RAISE EXCEPTION 'Unexpected table layout for client order visibility';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'service_orders'
      AND policyname = 'service_orders_cliente_select'
      AND cmd = 'SELECT'
      AND permissive = 'PERMISSIVE'
      AND roles = ARRAY['authenticated']::name[]
      AND qual LIKE '%get_my_role()%'
      AND qual LIKE '%"cliente"%'
      AND qual LIKE '%private.client_property_ids(%'
  ) THEN
    RAISE EXCEPTION 'Unexpected client property authorization policy on service_orders';
  END IF;
END;
$preconditions$;

-- Clients have no SELECT access to staff assignments. The helper returns only
-- visible order IDs and repeats the property scope so it is safe on its own.
CREATE FUNCTION private.client_visible_service_order_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT so.id
  FROM public.service_orders AS so
  WHERE (SELECT auth.uid()) IS NOT NULL
    AND (SELECT public.get_my_role()) = '"cliente"'
    AND so.property_id IN (
      SELECT private.client_property_ids((SELECT auth.uid()))
    )
    AND (
      so.status IN ('in_progress', 'done')
      OR (
        so.status = 'open'
        AND so.cleaning_date = (SELECT pg_catalog.timezone('Europe/Rome', pg_catalog.now())::date)
      )
    )
    AND EXISTS (
      SELECT 1
      FROM public.service_order_cleaning_staff AS assignment
      WHERE assignment.service_order_id = so.id
    );
$function$;

REVOKE EXECUTE ON FUNCTION private.client_visible_service_order_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.client_visible_service_order_ids() TO authenticated;

CREATE POLICY "service_orders_cliente_visibility"
  ON public.service_orders
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    (SELECT public.get_my_role()) IS DISTINCT FROM '"cliente"'
    OR id IN (SELECT private.client_visible_service_order_ids())
  );

COMMIT;
