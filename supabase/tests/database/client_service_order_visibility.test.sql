BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path = public, extensions;
SELECT plan(17);

CREATE FUNCTION pg_temp.authenticate_as(user_id uuid, app_role text)
RETURNS void
LANGUAGE sql
AS $$
  SELECT set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', user_id, 'role', 'authenticated', 'app_role', app_role)::text,
    true
  );
$$;

INSERT INTO auth.users (id, email)
VALUES
  ('91000000-0000-0000-0000-000000000001', 'owner@client-scope.example.invalid'),
  ('91000000-0000-0000-0000-000000000002', 'agency@client-scope.example.invalid'),
  ('91000000-0000-0000-0000-000000000003', 'cleaning@client-scope.example.invalid'),
  ('91000000-0000-0000-0000-000000000004', 'delivery@client-scope.example.invalid'),
  ('91000000-0000-0000-0000-000000000005', 'admin@client-scope.example.invalid'),
  ('91000000-0000-0000-0000-000000000006', 'office@client-scope.example.invalid'),
  ('91000000-0000-0000-0000-000000000007', 'cleaning-two@client-scope.example.invalid');

UPDATE public.profiles AS profile
SET role = fixture.role
FROM (VALUES
  ('91000000-0000-0000-0000-000000000003'::uuid, 'limpeza'),
  ('91000000-0000-0000-0000-000000000004'::uuid, 'consegna'),
  ('91000000-0000-0000-0000-000000000005'::uuid, 'admin'),
  ('91000000-0000-0000-0000-000000000006'::uuid, 'secretaria'),
  ('91000000-0000-0000-0000-000000000007'::uuid, 'limpeza')
) AS fixture(id, role)
WHERE profile.id = fixture.id;

INSERT INTO public.owners (id, name, email)
VALUES ('92000000-0000-0000-0000-000000000001', 'Client Scope Owner', 'owner@client-scope.example.invalid');
INSERT INTO public.agencies (id, name, email)
VALUES ('92000000-0000-0000-0000-000000000002', 'Client Scope Agency', 'agency@client-scope.example.invalid');
INSERT INTO public.properties (id, name, client_type, owner_id, agency_id, zone)
VALUES
  ('93000000-0000-0000-0000-000000000001', 'Client Scope Owner Property', 'particular', '92000000-0000-0000-0000-000000000001', NULL, 'Other areas'),
  ('93000000-0000-0000-0000-000000000002', 'Client Scope Agency Property', 'rental', NULL, '92000000-0000-0000-0000-000000000002', 'Other areas');

INSERT INTO public.service_orders (
  id, order_number, property_id, cleaning_date, status, consegna_staff_id, cleaning_staff_id
)
SELECT
  ('94000000-0000-0000-0000-' || lpad(fixture.order_number::text, 12, '0'))::uuid,
  fixture.order_number,
  CASE WHEN fixture.agency THEN '93000000-0000-0000-0000-000000000002'::uuid
       ELSE '93000000-0000-0000-0000-000000000001'::uuid END,
  timezone('Europe/Rome', now())::date + fixture.day_offset,
  fixture.status,
  CASE WHEN fixture.delivery THEN '91000000-0000-0000-0000-000000000004'::uuid END,
  CASE WHEN fixture.legacy THEN '91000000-0000-0000-0000-000000000003'::uuid END
FROM (VALUES
  (91001, false, 0, 'open', true, false),
  (91002, false, -1, 'open', true, false),
  (91003, false, 1, 'open', false, false),
  (91004, false, NULL, 'open', false, false),
  (91005, false, 0, 'open', true, false),
  (91006, false, 0, 'open', false, false),
  (91007, false, -2, 'in_progress', false, false),
  (91008, false, 0, 'in_progress', true, false),
  (91009, false, -30, 'done', false, false),
  (91010, false, -30, 'done', true, false),
  (91011, false, 0, 'done', false, false),
  (91012, false, -30, 'done', true, true),
  (91013, true, 0, 'open', false, false),
  (91014, true, -30, 'done', true, false),
  (91015, true, -30, 'done', true, false),
  (91016, false, NULL, 'in_progress', false, false)
) AS fixture(order_number, agency, day_offset, status, delivery, legacy);

INSERT INTO public.service_order_cleaning_staff (service_order_id, profile_id)
SELECT id, '91000000-0000-0000-0000-000000000003'::uuid
FROM public.service_orders
WHERE order_number IN (91001, 91002, 91003, 91004, 91007, 91009, 91013, 91014, 91016);
INSERT INTO public.service_order_cleaning_staff (service_order_id, profile_id)
SELECT id, '91000000-0000-0000-0000-000000000007'::uuid
FROM public.service_orders WHERE order_number = 91001;

SELECT ok(
  EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'service_orders'
    AND policyname = 'service_orders_cliente_visibility' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT'),
  'The customer restriction composes with the existing permissive policies'
);
SELECT ok(NOT has_function_privilege('anon', 'private.client_visible_service_order_ids()', 'EXECUTE'),
  'The private helper has no anonymous execute grant');

-- Make the session date differ from Rome while preserving the same instant.
SELECT set_config('TimeZone', CASE
  WHEN (now() AT TIME ZONE 'Pacific/Kiritimati')::date = (now() AT TIME ZONE 'Europe/Rome')::date
    THEN 'Etc/GMT+12' ELSE 'Pacific/Kiritimati' END, true);
SELECT isnt(current_date, timezone('Europe/Rome', now())::date, 'Session date differs from the Rome date');

SET LOCAL ROLE authenticated;
SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000001', 'cliente');
SELECT results_eq(
  $$SELECT order_number FROM public.service_orders WHERE order_number BETWEEN 91001 AND 91016 ORDER BY order_number$$,
  ARRAY[91001, 91007, 91009, 91016],
  'Particular sees assigned opens for Rome today and assigned active/done orders across dates'
);
SELECT is_empty(
  $$SELECT id FROM public.service_orders WHERE id = '94000000-0000-0000-0000-000000091002'$$,
  'Direct reads respect the date restriction'
);
SELECT is_empty(
  $$SELECT id FROM public.service_orders WHERE id = '94000000-0000-0000-0000-000000091012'$$,
  'The legacy column alone does not make a completed order visible'
);
SELECT is_empty(
  $$SELECT profile_id FROM public.service_order_cleaning_staff WHERE service_order_id = '94000000-0000-0000-0000-000000091001'$$,
  'Customers cannot read the assignment rows of their visible orders'
);
SELECT results_eq(
  $$SELECT so.order_number FROM private.client_visible_service_order_ids() AS visible(id)
    JOIN public.service_orders AS so USING (id) WHERE so.order_number BETWEEN 91001 AND 91016 ORDER BY so.order_number$$,
  ARRAY[91001, 91007, 91009, 91016],
  'The helper includes every eligible order only once even with multiple staff members'
);
SELECT is_empty(
  $$SELECT id FROM private.client_visible_service_order_ids() AS visible(id)
    WHERE id IN ('94000000-0000-0000-0000-000000091012', '94000000-0000-0000-0000-000000091013')$$,
  'Calling the helper alone reveals neither hidden nor foreign orders'
);

SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000002', 'cliente');
SELECT results_eq(
  $$SELECT order_number FROM public.service_orders WHERE order_number BETWEEN 91001 AND 91016 ORDER BY order_number$$,
  ARRAY[91013, 91014],
  'Agency accounts use the same rule and do not see particular orders'
);

SELECT pg_temp.authenticate_as(NULL, 'cliente');
SELECT is_empty($$SELECT * FROM private.client_visible_service_order_ids()$$,
  'Without a user ID, the private helper returns no orders');

SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000005', 'admin');
SELECT results_eq(
  $$SELECT count(*) FROM public.service_orders WHERE order_number BETWEEN 91001 AND 91016$$,
  ARRAY[16::bigint], 'Admin retains access to all fixture orders'
);
SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000006', 'secretaria');
SELECT results_eq(
  $$SELECT count(*) FROM public.service_orders WHERE order_number BETWEEN 91001 AND 91016$$,
  ARRAY[16::bigint], 'Secretaria retains access to all fixture orders'
);

SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000003', 'limpeza');
SELECT results_eq(
  $$SELECT order_number FROM public.service_orders WHERE order_number BETWEEN 91001 AND 91016 ORDER BY order_number$$,
  ARRAY[91001, 91002, 91007, 91009, 91013, 91014], 'Pulizia keeps its own assignment and date scope'
);
SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000004', 'consegna');
SELECT results_eq(
  $$SELECT order_number FROM public.service_orders WHERE order_number BETWEEN 91001 AND 91016 ORDER BY order_number$$,
  ARRAY[91001, 91002, 91005, 91008, 91010, 91012, 91014, 91015], 'Consegna still sees assigned delivery-only orders'
);

SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000005', 'admin');
INSERT INTO public.service_order_cleaning_staff (service_order_id, profile_id)
VALUES ('94000000-0000-0000-0000-000000091005', '91000000-0000-0000-0000-000000000003');
SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000001', 'cliente');
SELECT results_eq($$SELECT order_number FROM public.service_orders WHERE order_number = 91005$$,
  ARRAY[91005], 'The first Pulizia assignment makes an otherwise eligible order visible');

SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000005', 'admin');
DELETE FROM public.service_order_cleaning_staff WHERE service_order_id = '94000000-0000-0000-0000-000000091005';
SELECT pg_temp.authenticate_as('91000000-0000-0000-0000-000000000001', 'cliente');
SELECT is_empty($$SELECT order_number FROM public.service_orders WHERE order_number = 91005$$,
  'Removing the last Pulizia assignment immediately hides the order');

SELECT * FROM finish();
ROLLBACK;
