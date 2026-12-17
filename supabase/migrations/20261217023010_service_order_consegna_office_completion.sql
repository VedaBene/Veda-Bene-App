BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preconditions$
DECLARE
  transition regprocedure := pg_catalog.to_regprocedure('public.transition_service_order_activity(uuid,uuid,text,integer,text)');
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc
    WHERE oid = transition AND NOT prosecdef
      AND pg_catalog.md5(pg_catalog.replace(prosrc, E'\r\n', E'\n')) = 'dcdbc559b45cf14358a855c46d493d0f'
  ) OR pg_catalog.has_function_privilege('anon', transition, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', transition, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', transition, 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected Consegna transition definition or grants';
  END IF;
END;
$preconditions$;

CREATE OR REPLACE FUNCTION public.transition_service_order_activity(
  p_id uuid, p_actor_id uuid, p_activity text, p_cycle integer, p_notes text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  current_order public.service_orders;
  actor public.profiles;
  workflow text;
  enabled boolean := private.is_service_order_consegna_enabled();
  completed_at_now timestamptz;
  closes_order boolean;
BEGIN
  SELECT * INTO STRICT actor FROM public.profiles WHERE id = p_actor_id;
  SELECT * INTO STRICT current_order FROM public.service_orders WHERE id = p_id FOR UPDATE;
  workflow := current_order.delivery_workflow;
  IF workflow IS NULL THEN
    workflow := CASE
      WHEN current_order.status = 'done' OR NOT enabled THEN 'legacy'
      WHEN current_order.consegna_staff_id IS NULL THEN 'cleaning'
      ELSE 'mixed'
    END;
  END IF;
  completed_at_now := pg_catalog.clock_timestamp();

  IF p_activity = 'consegna' THEN
    IF current_order.consegna_staff_id IS NULL OR current_order.cleaning_date IS NULL
       OR current_order.cleaning_date > pg_catalog.timezone('Europe/Rome', completed_at_now)::date
       OR (actor.role NOT IN ('admin', 'secretaria') AND (
         actor.role NOT IN ('limpeza', 'consegna') OR current_order.consegna_staff_id IS DISTINCT FROM actor.id
       )) THEN
      RAISE insufficient_privilege USING MESSAGE = 'Consegna non assegnata o non disponibile.';
    END IF;
    IF current_order.consegna_done THEN RETURN; END IF;
    IF NOT enabled OR workflow NOT IN ('mixed', 'solo_consegna')
       OR current_order.status = 'done' OR current_order.cleaning_cycle IS DISTINCT FROM p_cycle THEN
      RAISE check_violation USING MESSAGE = 'La consegna non può essere completata nello stato attuale.';
    END IF;
    closes_order := workflow = 'solo_consegna' OR current_order.completed_at IS NOT NULL;
    UPDATE public.service_orders
    SET delivery_workflow = workflow, consegna_done = true, consegna_completed_at = completed_at_now,
        consegna_completed_by = actor.id,
        consegna_staff_name = (
          SELECT profile.full_name FROM public.profiles AS profile WHERE profile.id = current_order.consegna_staff_id
        ),
        status = CASE WHEN closes_order THEN 'done' ELSE status END,
        closed_at = CASE WHEN closes_order THEN completed_at_now END
    WHERE id = p_id;
    RETURN;
  END IF;

  IF p_activity NOT IN ('finish_cleaning', 'reopen') OR p_activity IS NULL THEN
    RAISE invalid_parameter_value USING MESSAGE = 'Attività O.L. non valida.';
  END IF;
  IF actor.role NOT IN ('admin', 'secretaria') AND (
    p_activity = 'reopen' OR actor.role <> 'limpeza' OR current_order.cleaning_date IS NULL
    OR current_order.cleaning_date > pg_catalog.timezone('Europe/Rome', completed_at_now)::date
    OR NOT EXISTS (
      SELECT 1 FROM public.service_order_cleaning_staff WHERE service_order_id = p_id AND profile_id = actor.id
    )
  ) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Operazione pulizia non autorizzata.';
  END IF;
  IF current_order.cleaning_cycle IS DISTINCT FROM p_cycle OR workflow = 'solo_consegna'
     OR (workflow = 'mixed' AND NOT enabled) THEN
    RAISE check_violation USING MESSAGE = 'La pulizia non può essere modificata nello stato attuale.';
  END IF;

  IF p_activity = 'reopen' THEN
    IF current_order.status <> 'done' THEN
      RAISE check_violation USING MESSAGE = 'Solo una pulizia completata può essere riaperta.';
    END IF;
    UPDATE public.service_orders
    SET delivery_workflow = workflow, status = 'open', cleaning_cycle = cleaning_cycle + 1,
        started_at = NULL, completed_at = NULL, completion_notes = NULL,
        cleaning_staff_names = NULL, closed_at = NULL,
        total_price = CASE WHEN pricing_mode = 'out_long_stay' THEN NULL ELSE total_price END
    WHERE id = p_id;
    RETURN;
  END IF;

  IF current_order.completed_at IS NOT NULL THEN RETURN; END IF;
  IF current_order.status <> 'in_progress' OR current_order.started_at IS NULL
     OR current_order.started_at > completed_at_now THEN
    RAISE check_violation USING MESSAGE = 'Avvia la pulizia prima di completarla.';
  END IF;

  closes_order := workflow <> 'mixed' OR current_order.consegna_done;
  UPDATE public.service_orders
  SET delivery_workflow = workflow, completed_at = completed_at_now, completion_notes = p_notes,
      cleaning_staff_names = CASE WHEN workflow <> 'legacy' THEN ARRAY(
        SELECT profile.full_name
        FROM public.profiles AS profile
        WHERE profile.id IN (
          SELECT profile_id FROM public.service_order_cleaning_staff WHERE service_order_id = p_id
        ) OR (profile.id = current_order.cleaning_staff_id AND NOT EXISTS (
          SELECT 1 FROM public.service_order_cleaning_staff WHERE service_order_id = p_id
        ))
        ORDER BY profile.full_name, profile.id
      ) END,
      status = CASE WHEN closes_order THEN 'done' ELSE status END,
      closed_at = CASE WHEN closes_order AND workflow <> 'legacy' THEN completed_at_now END,
      total_price = CASE WHEN pricing_mode = 'out_long_stay' THEN NULL ELSE total_price END
  WHERE id = p_id;
END;
$$;

COMMIT;
