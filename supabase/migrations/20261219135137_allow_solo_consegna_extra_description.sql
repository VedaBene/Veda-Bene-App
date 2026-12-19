BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preconditions$
DECLARE
  save_order regprocedure := pg_catalog.to_regprocedure('private.save_service_order_with_consegna(jsonb,uuid[],boolean)');
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.service_orders'::regclass
      AND conname = 'service_orders_solo_consegna_check' AND contype = 'c' AND convalidated
      AND pg_catalog.md5(pg_catalog.pg_get_constraintdef(oid)) = '52c479ec4b0f889f128d7cce823ea411'
  ) THEN
    RAISE EXCEPTION 'Unexpected Solo Consegna constraint definition';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc
    WHERE oid = save_order AND prosecdef AND proconfig = ARRAY['search_path=""']
      AND pg_catalog.md5(pg_catalog.replace(prosrc, E'\r\n', E'\n')) = '929141a11866439903cb4d625d5b4a13'
  ) OR pg_catalog.has_function_privilege('anon', save_order, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', save_order, 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected Consegna save function definition or grants';
  END IF;
END;
$preconditions$;

-- The extra service description is exported for manual review. Solo Consegna still has no extra charge.
ALTER TABLE public.service_orders
  DROP CONSTRAINT service_orders_solo_consegna_check,
  ADD CONSTRAINT service_orders_solo_consegna_check CHECK (
    delivery_workflow <> 'solo_consegna' OR (
      cleaning_date IS NOT NULL
      AND cleaning_staff_id IS NULL AND started_at IS NULL AND completed_at IS NULL
      AND completion_notes IS NULL AND cleaning_staff_names IS NULL
      AND extra_services_price IS NOT DISTINCT FROM 0
      AND total_price IS NOT DISTINCT FROM consegna_fee
    )
  );

CREATE OR REPLACE FUNCTION private.save_service_order_with_consegna(p_order jsonb, p_cleaning_staff_ids uuid[], p_solo boolean)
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
    -- Older forms omit these fields. Explicit empty values still clear the text.
    IF p_solo AND existing.delivery_workflow = 'solo_consegna' THEN
      IF NOT (p_order ? 'cleaning_notes') THEN
        draft.cleaning_notes := existing.cleaning_notes;
      END IF;
      IF NOT (p_order ? 'extra_services_description') THEN
        draft.extra_services_description := existing.extra_services_description;
      END IF;
    END IF;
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
  ) THEN
    RAISE check_violation USING MESSAGE = 'Solo Consegna richiede data e addetto alla consegna, senza pulizia o supplementi a pagamento.';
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

COMMIT;
