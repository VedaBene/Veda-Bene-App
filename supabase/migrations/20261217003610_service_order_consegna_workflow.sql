BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $preconditions$
BEGIN
  IF pg_catalog.to_regclass('public.service_order_cleaning_staff') IS NULL
     OR pg_catalog.to_regprocedure('private.guard_service_order_update()') IS NULL
     OR pg_catalog.to_regprocedure('private.operational_staff_service_order_ids()') IS NULL
     OR pg_catalog.has_table_privilege('authenticated', 'public.service_orders', 'SELECT') THEN
    RAISE EXCEPTION 'Unexpected service-order schema or grants';
  END IF;
END;
$preconditions$;

CREATE TABLE private.service_order_consegna_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false
);
ALTER TABLE private.service_order_consegna_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.service_order_consegna_settings FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.service_order_consegna_settings DEFAULT VALUES;

CREATE FUNCTION private.is_service_order_consegna_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT enabled FROM private.service_order_consegna_settings WHERE singleton;
$$;
REVOKE ALL ON FUNCTION private.is_service_order_consegna_enabled() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_service_order_consegna_enabled() TO authenticated, service_role;
GRANT USAGE ON SCHEMA private TO service_role;

CREATE FUNCTION public.is_service_order_consegna_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.is_service_order_consegna_enabled();
$$;
REVOKE ALL ON FUNCTION public.is_service_order_consegna_enabled() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_service_order_consegna_enabled() TO authenticated;

ALTER TABLE public.service_orders
  ADD COLUMN delivery_workflow text,
  ADD COLUMN consegna_done boolean NOT NULL DEFAULT false,
  ADD COLUMN consegna_completed_at timestamptz,
  ADD COLUMN consegna_completed_by uuid,
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN consegna_staff_name text,
  ADD COLUMN cleaning_staff_names text[],
  ADD CONSTRAINT service_orders_delivery_workflow_check
    CHECK (delivery_workflow IN ('legacy', 'cleaning', 'mixed', 'solo_consegna')),
  ADD CONSTRAINT service_orders_consegna_completion_check CHECK (
    consegna_done = (consegna_completed_at IS NOT NULL)
    AND consegna_done = (consegna_completed_by IS NOT NULL)
    AND consegna_done = (consegna_staff_name IS NOT NULL)
    AND (NOT consegna_done OR (delivery_workflow IN ('mixed', 'solo_consegna') AND delivery_workflow IS NOT NULL))
  ),
  ADD CONSTRAINT service_orders_workflow_closure_check CHECK (
    (closed_at IS NULL OR status = 'done')
    AND (delivery_workflow NOT IN ('cleaning', 'mixed', 'solo_consegna') OR status <> 'done'
      OR (closed_at IS NOT NULL
        AND (delivery_workflow = 'solo_consegna' OR completed_at IS NOT NULL)
        AND (delivery_workflow = 'cleaning' OR consegna_done)))
  ),
  ADD CONSTRAINT service_orders_solo_consegna_check CHECK (
    delivery_workflow <> 'solo_consegna' OR (
      cleaning_date IS NOT NULL
      AND cleaning_staff_id IS NULL AND started_at IS NULL AND completed_at IS NULL
      AND completion_notes IS NULL AND cleaning_notes IS NULL AND cleaning_staff_names IS NULL
      AND extra_services_description IS NULL AND extra_services_price IS NOT DISTINCT FROM 0
      AND total_price IS NOT DISTINCT FROM consegna_fee
    )
  );

GRANT SELECT (delivery_workflow, consegna_done) ON public.service_orders TO authenticated;

-- Allow the old application to write its usual fields with the feature disabled.
-- Once active, protected transitions use the server-only RPC below.
CREATE FUNCTION private.guard_service_order_consegna()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  enabled boolean := private.is_service_order_consegna_enabled();
  trusted_writer boolean := current_user IN ('postgres', 'service_role');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT trusted_writer AND (
      NEW.delivery_workflow IS NOT NULL OR NEW.consegna_done OR NEW.consegna_completed_at IS NOT NULL
      OR NEW.consegna_completed_by IS NOT NULL OR NEW.closed_at IS NOT NULL
      OR NEW.consegna_staff_name IS NOT NULL OR NEW.cleaning_staff_names IS NOT NULL
    ) THEN
      RAISE insufficient_privilege USING MESSAGE = 'Campi della consegna riservati.';
    END IF;

    IF enabled AND NEW.status <> 'done' AND NEW.delivery_workflow IS NULL THEN
      NEW.delivery_workflow := CASE WHEN NEW.consegna_staff_id IS NULL THEN 'cleaning' ELSE 'mixed' END;
    END IF;
    RETURN NEW;
  END IF;

  IF NOT trusted_writer THEN
    IF ROW(NEW.delivery_workflow, NEW.consegna_done, NEW.consegna_completed_at,
           NEW.consegna_completed_by, NEW.closed_at, NEW.consegna_staff_name, NEW.cleaning_staff_names)
       IS DISTINCT FROM
       ROW(OLD.delivery_workflow, OLD.consegna_done, OLD.consegna_completed_at,
           OLD.consegna_completed_by, OLD.closed_at, OLD.consegna_staff_name, OLD.cleaning_staff_names) THEN
      RAISE insufficient_privilege USING MESSAGE = 'Campi della consegna riservati.';
    END IF;

    IF (OLD.delivery_workflow IN ('cleaning', 'mixed', 'solo_consegna')
        OR (enabled AND OLD.delivery_workflow IS NULL AND OLD.status <> 'done'))
       AND (NEW.completed_at IS DISTINCT FROM OLD.completed_at
         OR NEW.cleaning_cycle IS DISTINCT FROM OLD.cleaning_cycle
         OR ((NEW.status = 'done') <> (OLD.status = 'done'))) THEN
      RAISE insufficient_privilege USING MESSAGE = 'Usa i comandi di completamento della O.L.';
    END IF;

    IF NOT enabled AND OLD.delivery_workflow IN ('mixed', 'solo_consegna')
       AND (NEW.started_at IS DISTINCT FROM OLD.started_at
         OR NEW.consegna_staff_id IS DISTINCT FROM OLD.consegna_staff_id
         OR NEW.cleaning_date IS DISTINCT FROM OLD.cleaning_date) THEN
      RAISE insufficient_privilege USING MESSAGE = 'Il flusso della consegna è sospeso.';
    END IF;
  END IF;

  IF NEW.delivery_workflow IS DISTINCT FROM OLD.delivery_workflow THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'done' THEN
    IF enabled AND NEW.status <> 'done' AND OLD.delivery_workflow IS NULL THEN
      NEW.delivery_workflow := 'legacy';
    END IF;
    RETURN NEW;
  END IF;

  IF enabled AND NEW.status <> 'done' AND coalesce(OLD.delivery_workflow, '') NOT IN ('legacy', 'solo_consegna') THEN
    -- A role or assignment change cannot cancel work already required in this cycle.
    NEW.delivery_workflow := CASE
      WHEN NEW.consegna_staff_id IS NOT NULL THEN 'mixed'
      WHEN (OLD.delivery_workflow = 'mixed' OR OLD.consegna_staff_id IS NOT NULL)
        AND (NEW.started_at IS NOT NULL OR NEW.completed_at IS NOT NULL OR NEW.consegna_done) THEN 'mixed'
      ELSE 'cleaning'
    END;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_service_order_consegna() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_service_order_consegna
  BEFORE INSERT OR UPDATE ON public.service_orders
  FOR EACH ROW EXECUTE FUNCTION private.guard_service_order_consegna();

CREATE FUNCTION private.guard_solo_consegna_cleaning_staff()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Serialize assignment changes with the parent row used by the activity RPC.
  IF TG_OP = 'DELETE' THEN
    PERFORM id FROM public.service_orders WHERE id = OLD.service_order_id FOR UPDATE;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    PERFORM id FROM public.service_orders
      WHERE id IN (OLD.service_order_id, NEW.service_order_id) ORDER BY id FOR UPDATE;
  ELSE
    PERFORM id FROM public.service_orders WHERE id = NEW.service_order_id FOR UPDATE;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.service_orders WHERE id = NEW.service_order_id AND delivery_workflow = 'solo_consegna'
  ) THEN
    RAISE check_violation USING MESSAGE = 'Una O.L. Solo Consegna non prevede una squadra di pulizia.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_solo_consegna_cleaning_staff() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_solo_consegna_cleaning_staff
  BEFORE INSERT OR UPDATE OR DELETE ON public.service_order_cleaning_staff
  FOR EACH ROW EXECUTE FUNCTION private.guard_solo_consegna_cleaning_staff();

CREATE OR REPLACE FUNCTION private.operational_staff_service_order_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH viewer AS (
    SELECT (SELECT auth.uid()) AS user_id, (SELECT public.get_my_role()) AS app_role,
           pg_catalog.timezone('Europe/Rome', pg_catalog.now())::date AS today,
           (SELECT private.is_service_order_consegna_enabled()) AS enabled
  )
  SELECT so.id
  FROM public.service_orders AS so CROSS JOIN viewer
  WHERE so.cleaning_date IS NOT NULL AND so.cleaning_date <= viewer.today
    AND viewer.app_role IN ('"limpeza"', '"consegna"')
    AND (
      (so.consegna_staff_id = viewer.user_id AND (
        viewer.app_role = '"consegna"'
        OR so.delivery_workflow IN ('mixed', 'solo_consegna')
        OR (viewer.enabled AND so.delivery_workflow IS NULL AND so.status <> 'done')
      ))
      OR ((
        viewer.app_role = '"limpeza"'
        OR so.delivery_workflow = 'mixed'
        OR (viewer.enabled AND so.delivery_workflow IS NULL AND so.status <> 'done' AND so.consegna_staff_id IS NOT NULL)
      ) AND EXISTS (
        SELECT 1 FROM public.service_order_cleaning_staff AS assignment
        WHERE assignment.service_order_id = so.id AND assignment.profile_id = viewer.user_id
      ))
    );
$$;

ALTER POLICY service_orders_limpeza_update ON public.service_orders TO authenticated
  USING (
    (SELECT public.get_my_role()) = '"limpeza"'
    AND id IN (SELECT private.operational_staff_service_order_ids())
    AND EXISTS (
      SELECT 1 FROM public.service_order_cleaning_staff AS assignment
      WHERE assignment.service_order_id = service_orders.id AND assignment.profile_id = (SELECT auth.uid())
    )
  );

-- Only the fixed input contract below is forwarded to the existing atomic writer.
-- auth.uid() and the real profile authorize the definer in the private schema.
CREATE FUNCTION private.save_service_order_with_consegna(p_order jsonb, p_cleaning_staff_ids uuid[], p_solo boolean)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  draft public.service_orders := pg_catalog.jsonb_populate_record(NULL::public.service_orders, p_order);
  existing public.service_orders;
  result_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid()) AND role IN ('admin', 'secretaria')
  ) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Salvataggio O.L. non autorizzato.';
  END IF;
  IF NOT private.is_service_order_consegna_enabled() THEN
    RAISE check_violation USING MESSAGE = 'Il flusso della consegna è sospeso.';
  END IF;
  IF p_solo IS NULL THEN
    RAISE invalid_parameter_value USING MESSAGE = 'Tipo di servizio obbligatorio.';
  END IF;
  IF p_solo THEN
    draft.cleaning_notes := nullif(pg_catalog.btrim(draft.cleaning_notes), '');
    draft.extra_services_description := nullif(pg_catalog.btrim(draft.extra_services_description), '');
  END IF;

  IF draft.id IS NOT NULL THEN
    SELECT * INTO STRICT existing FROM public.service_orders WHERE id = draft.id FOR UPDATE;
    IF (p_solo IS DISTINCT FROM (existing.delivery_workflow IS NOT DISTINCT FROM 'solo_consegna'))
       AND (existing.status = 'done' OR existing.started_at IS NOT NULL OR existing.completed_at IS NOT NULL
         OR existing.consegna_done OR existing.cleaning_cycle > 1) THEN
      RAISE check_violation USING MESSAGE = 'Il tipo di una O.L. con attività registrate non può essere cambiato.';
    END IF;
    IF NOT p_solo AND existing.delivery_workflow = 'solo_consegna' THEN
      UPDATE public.service_orders SET delivery_workflow = 'cleaning' WHERE id = draft.id;
    END IF;
  END IF;

  IF p_solo AND (
    draft.cleaning_date IS NULL OR draft.consegna_staff_id IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = draft.consegna_staff_id AND role IN ('limpeza', 'consegna'))
    OR coalesce(pg_catalog.cardinality(p_cleaning_staff_ids), 0) <> 0
    OR coalesce(draft.extra_services_price, 0) <> 0
    OR draft.extra_services_description IS NOT NULL OR draft.cleaning_notes IS NOT NULL
  ) THEN
    RAISE check_violation USING MESSAGE = 'Solo Consegna richiede data e addetto alla consegna, senza pulizia o extra.';
  END IF;

  result_id := public.save_service_order_atomic(
    draft.id, draft.property_id, p_cleaning_staff_ids, draft.consegna_staff_id,
    draft.cleaning_date, draft.checkout_at, draft.checkin_at, draft.real_guests,
    draft.double_beds, draft.single_beds, draft.sofa_beds, draft.armchair_beds,
    draft.bedrooms, draft.bathrooms, draft.bidets, draft.cribs, draft.cleaning_notes,
    draft.extra_services_description, draft.extra_services_price, coalesce(draft.pricing_mode, 'standard'),
    CASE WHEN p_solo THEN 10 ELSE draft.total_price END
  );

  IF p_solo THEN
    UPDATE public.service_orders
    SET delivery_workflow = 'solo_consegna', status = CASE WHEN status = 'done' THEN 'done' ELSE 'open' END,
        cleaning_staff_id = NULL
    WHERE id = result_id;
  END IF;
  RETURN result_id;
END;
$$;

CREATE FUNCTION public.save_service_order_with_consegna(p_order jsonb, p_cleaning_staff_ids uuid[], p_solo boolean)
RETURNS uuid
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.save_service_order_with_consegna(p_order, p_cleaning_staff_ids, p_solo);
$$;
REVOKE ALL ON FUNCTION private.save_service_order_with_consegna(jsonb, uuid[], boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.save_service_order_with_consegna(jsonb, uuid[], boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.save_service_order_with_consegna(jsonb, uuid[], boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_service_order_with_consegna(jsonb, uuid[], boolean) TO authenticated;

CREATE FUNCTION public.transition_service_order_activity(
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
    IF actor.role NOT IN ('limpeza', 'consegna') OR current_order.consegna_staff_id IS DISTINCT FROM actor.id
       OR current_order.cleaning_date IS NULL
       OR current_order.cleaning_date > pg_catalog.timezone('Europe/Rome', completed_at_now)::date THEN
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
        consegna_completed_by = actor.id, consegna_staff_name = actor.full_name,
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

REVOKE ALL ON FUNCTION public.transition_service_order_activity(uuid, uuid, text, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transition_service_order_activity(uuid, uuid, text, integer, text) TO service_role;

DO $postconditions$
BEGIN
  IF private.is_service_order_consegna_enabled()
     OR pg_catalog.has_column_privilege('authenticated', 'public.service_orders', 'consegna_completed_at', 'SELECT')
     OR pg_catalog.has_column_privilege('authenticated', 'public.service_orders', 'closed_at', 'SELECT')
     OR pg_catalog.has_function_privilege('authenticated', 'public.transition_service_order_activity(uuid,uuid,text,integer,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected Consegna activation or grants';
  END IF;
END;
$postconditions$;

COMMIT;
