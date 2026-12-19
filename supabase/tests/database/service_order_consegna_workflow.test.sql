BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path = public, extensions;
SELECT no_plan();

CREATE FUNCTION pg_temp.as_profile(profile_id uuid, app_role text)
RETURNS void
LANGUAGE sql
AS $$
  SELECT set_config('request.jwt.claims',
    jsonb_build_object('sub', profile_id, 'role', 'authenticated', 'app_role', app_role)::text, true);
$$;

INSERT INTO auth.users (id, email)
VALUES
  ('a1000000-0000-4000-8000-000000000001', 'office@consegna.example.invalid'),
  ('a1000000-0000-4000-8000-000000000002', 'cleaning@consegna.example.invalid'),
  ('a1000000-0000-4000-8000-000000000003', 'delivery@consegna.example.invalid'),
  ('a1000000-0000-4000-8000-000000000004', 'other@consegna.example.invalid'),
  ('a1000000-0000-4000-8000-000000000005', 'admin@consegna.example.invalid');

UPDATE public.profiles AS profile SET full_name = fixture.name, role = fixture.role
FROM (VALUES
  ('a1000000-0000-4000-8000-000000000001'::uuid, 'Ufficio', 'secretaria'),
  ('a1000000-0000-4000-8000-000000000002'::uuid, 'Tainá Test', 'limpeza'),
  ('a1000000-0000-4000-8000-000000000003'::uuid, 'Pietro Test', 'consegna'),
  ('a1000000-0000-4000-8000-000000000004'::uuid, 'Altro Test', 'limpeza'),
  ('a1000000-0000-4000-8000-000000000005'::uuid, 'Admin Test', 'admin')
) AS fixture(id, name, role) WHERE profile.id = fixture.id;

INSERT INTO public.owners (id, name) VALUES ('a2000000-0000-4000-8000-000000000001', 'Proprietario');
INSERT INTO public.properties (id, name, client_type, owner_id, zone)
VALUES ('a3000000-0000-4000-8000-000000000001', 'Immobile senza prezzo', 'particular',
  'a2000000-0000-4000-8000-000000000001', 'Other areas');

INSERT INTO public.service_orders (id, property_id, cleaning_date, status, started_at, completed_at, total_price, consegna_staff_id)
SELECT id, 'a3000000-0000-4000-8000-000000000001', timezone('Europe/Rome', now())::date,
       status, began, ended, 135, assignee
FROM (VALUES
  ('a4000000-0000-4000-8000-000000000001'::uuid, 'in_progress', now() - interval '1 hour', NULL::timestamptz, 'a1000000-0000-4000-8000-000000000003'::uuid),
  ('a4000000-0000-4000-8000-000000000002'::uuid, 'done', now() - interval '2 hours', now() - interval '1 hour', 'a1000000-0000-4000-8000-000000000003'::uuid),
  ('a4000000-0000-4000-8000-000000000003'::uuid, 'open', NULL::timestamptz, NULL::timestamptz, 'a1000000-0000-4000-8000-000000000002'::uuid),
  ('a4000000-0000-4000-8000-000000000004'::uuid, 'in_progress', now() - interval '45 minutes', NULL::timestamptz, 'a1000000-0000-4000-8000-000000000002'::uuid)
) AS fixture(id, status, began, ended, assignee);

INSERT INTO public.service_order_cleaning_staff (service_order_id, profile_id)
VALUES
  ('a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000002'),
  ('a4000000-0000-4000-8000-000000000004', 'a1000000-0000-4000-8000-000000000002');

SELECT is(public.is_service_order_consegna_enabled(), false, 'Migration installs the workflow disabled');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_profile('a1000000-0000-4000-8000-000000000002', 'limpeza');
SELECT is_empty($$SELECT id FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000003'$$,
  'A cleaning profile does not gain new delivery scope during the schema-only deployment');
RESET ROLE;
UPDATE private.service_order_consegna_settings SET enabled = true WHERE singleton;

SET LOCAL ROLE authenticated;
SELECT pg_temp.as_profile('a1000000-0000-4000-8000-000000000002', 'limpeza');
SELECT isnt_empty($$SELECT id FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000003'$$,
  'A cleaning profile can see its own delivery assignment after activation');
SELECT is_empty($$UPDATE public.service_orders SET started_at = now(), status = 'in_progress'
  WHERE id = 'a4000000-0000-4000-8000-000000000003' RETURNING id$$,
  'Delivery assignment grants no permission to start cleaning');
SELECT throws_ok($$SELECT public.transition_service_order_activity(
   'a4000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000002', 'consegna', 1)$$,
   '42501', NULL, 'A browser database session cannot invoke the privileged transition');
SELECT throws_ok($$SELECT consegna_completed_at FROM public.service_orders$$,
   '42501', NULL, 'The exact timestamp cannot be selected by authenticated');
SELECT throws_ok($$SELECT closed_at FROM public.service_orders$$,
   '42501', NULL, 'The closure timestamp cannot reveal the delivery time');

SELECT pg_temp.as_profile('a1000000-0000-4000-8000-000000000001', 'secretaria');
SELECT throws_ok($$SELECT public.transition_service_order_activity(
  'a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 'consegna', 1)$$,
  '42501', NULL, 'Office completion still requires the authorized server action');
SELECT throws_ok($$UPDATE public.service_orders SET status = 'done', completed_at = now()
  WHERE id = 'a4000000-0000-4000-8000-000000000001'$$,
  '42501', NULL, 'An ordinary client update cannot bypass a pending delivery');
SELECT throws_ok($$SELECT public.save_service_order_with_consegna(
  '{"property_id":"a3000000-0000-4000-8000-000000000001"}', '{}', true)$$,
  '23514', NULL, 'Solo Consegna requires a date and a responsible employee');
SELECT lives_ok($$SELECT public.save_service_order_with_consegna(
  jsonb_build_object('property_id', 'a3000000-0000-4000-8000-000000000001',
   'cleaning_date', timezone('Europe/Rome', now())::date,
   'consegna_staff_id', 'a1000000-0000-4000-8000-000000000003',
   'cleaning_notes', 'Suonare al citofono', 'extra_services_description', '  Consegnare asciugamani  '), '{}', true)$$,
  'The secretary can save Solo Consegna with operational notes and an extra description for an unpriced property');
SELECT lives_ok($$SELECT public.save_service_order_with_consegna(
  jsonb_build_object('id', id, 'property_id', property_id, 'cleaning_date', cleaning_date,
    'consegna_staff_id', consegna_staff_id), '{}', true)
  FROM public.service_orders WHERE delivery_workflow = 'solo_consegna'$$,
  'A client using the previous save format can edit the order with both text fields omitted');
SELECT throws_ok($$SELECT public.save_service_order_with_consegna(
  jsonb_build_object('id', id, 'property_id', property_id, 'cleaning_date', cleaning_date,
    'consegna_staff_id', consegna_staff_id, 'extra_services_description', 'Servizio extra', 'extra_services_price', 1), '{}', true)
  FROM public.service_orders WHERE delivery_workflow = 'solo_consegna'$$,
  '23514', NULL, 'Solo Consegna rejects extra charges even when a description is present');

SELECT pg_temp.as_profile('a1000000-0000-4000-8000-000000000003', 'consegna');
SELECT results_eq($$SELECT cleaning_notes FROM public.service_orders WHERE delivery_workflow = 'solo_consegna'$$,
  ARRAY['Suonare al citofono'], 'The assigned employee can read the note after a save using the previous format');
SELECT throws_ok($$SELECT public.save_service_order_with_consegna(
  jsonb_build_object('id', id, 'property_id', property_id, 'cleaning_date', cleaning_date,
    'consegna_staff_id', consegna_staff_id, 'cleaning_notes', 'Nota diversa'), '{}', true)
  FROM public.service_orders WHERE delivery_workflow = 'solo_consegna'$$,
  '42501', NULL, 'The assigned employee cannot edit the operational note');
SELECT pg_temp.as_profile('a1000000-0000-4000-8000-000000000004', 'limpeza');
SELECT is_empty($$SELECT cleaning_notes FROM public.service_orders WHERE delivery_workflow = 'solo_consegna'$$,
  'An employee without access to the order cannot read the note');
RESET ROLE;

SET LOCAL ROLE service_role;
SELECT throws_ok($$UPDATE public.service_orders SET extra_services_price = 1 WHERE delivery_workflow = 'solo_consegna'$$,
  '23514', NULL, 'The table still rejects extra charges for Solo Consegna');
UPDATE public.service_orders SET cleaning_date = timezone('Europe/Rome', now())::date + 1
WHERE id = 'a4000000-0000-4000-8000-000000000003';
SELECT throws_ok($$SELECT public.transition_service_order_activity(
  'a4000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000005', 'consegna', 1)$$,
  '42501', NULL, 'The administrator cannot confirm delivery before the scheduled date');
SELECT public.transition_service_order_activity(
   'a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000002', 'finish_cleaning', 1);
SELECT results_eq($$SELECT status, worked_minutes, closed_at IS NULL, cleaning_staff_names
  FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000001'$$,
  $$VALUES ('in_progress'::text, 60, true, ARRAY['Tainá Test'])$$,
  'Cleaning first records minutes and the team while global closure waits');
SELECT throws_ok($$SELECT public.transition_service_order_activity(
  'a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000004', 'consegna', 1)$$,
  '42501', NULL, 'A different employee cannot complete the delivery');
SELECT public.transition_service_order_activity(
  'a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 'consegna', 1);
CREATE TEMP TABLE first_consegna_confirmation AS
  SELECT consegna_completed_at, completed_at, worked_minutes, closed_at, total_price, consegna_completed_by
  FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000001';
SELECT public.transition_service_order_activity(
  'a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000003', 'consegna', 1);
SELECT results_eq($$SELECT consegna_completed_at, completed_at, worked_minutes, closed_at, total_price, consegna_completed_by
  FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000001'$$,
  $$TABLE first_consegna_confirmation$$, 'Retries preserve the first confirmer, timestamps, duration, closure and price');
SELECT results_eq($$SELECT status, closed_at = consegna_completed_at, consegna_staff_id, consegna_staff_name, consegna_completed_by
  FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000001'$$,
  $$VALUES ('done'::text, true, 'a1000000-0000-4000-8000-000000000003'::uuid, 'Pietro Test'::text,
    'a1000000-0000-4000-8000-000000000001'::uuid)$$,
  'The secretary closes the mixed order while the delivery assignment and name identify the employee');

SELECT public.transition_service_order_activity(
  'a4000000-0000-4000-8000-000000000004', 'a1000000-0000-4000-8000-000000000002', 'consegna', 1);
SELECT results_eq($$SELECT status, consegna_done, completed_at IS NULL
  FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000004'$$,
  $$VALUES ('in_progress'::text, true, true)$$, 'The same person registers delivery independently of cleaning');
SELECT public.transition_service_order_activity(
  'a4000000-0000-4000-8000-000000000004', 'a1000000-0000-4000-8000-000000000002', 'finish_cleaning', 1);
SELECT results_eq($$SELECT status, worked_minutes, closed_at = completed_at
  FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000004'$$,
  $$VALUES ('done'::text, 45, true)$$, 'Cleaning last closes the order with its own duration');

SELECT public.transition_service_order_activity(
  (SELECT id FROM public.service_orders WHERE delivery_workflow = 'solo_consegna'),
  'a1000000-0000-4000-8000-000000000005', 'consegna', 1);
SELECT results_eq($$SELECT status, total_price::numeric, extra_services_price::numeric,
    started_at IS NULL, completed_at IS NULL, worked_minutes IS NULL, closed_at = consegna_completed_at,
    consegna_staff_name, consegna_completed_by, cleaning_notes, extra_services_description
  FROM public.service_orders WHERE delivery_workflow = 'solo_consegna'$$,
  $$VALUES ('done'::text, 10::numeric, 0::numeric, true, true, true, true, 'Pietro Test'::text,
    'a1000000-0000-4000-8000-000000000005'::uuid, 'Suonare al citofono'::text, 'Consegnare asciugamani'::text)$$,
  'The administrator closes Solo Consegna for ten euros with assignee, notes and the preserved extra description');

SELECT public.transition_service_order_activity(
  'a4000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 'reopen', 1);
SELECT results_eq($$SELECT status, cleaning_cycle, completed_at IS NULL, closed_at IS NULL, consegna_done
  FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000001'$$,
  $$VALUES ('open'::text, 2, true, true, true)$$, 'Reopening cleaning preserves the confirmed delivery');
SELECT results_eq($$SELECT status, total_price::numeric, delivery_workflow, consegna_done, closed_at IS NULL
  FROM public.service_orders WHERE id = 'a4000000-0000-4000-8000-000000000002'$$,
  $$VALUES ('done'::text, 135::numeric, NULL::text, false, true)$$, 'An order closed before activation is preserved');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
