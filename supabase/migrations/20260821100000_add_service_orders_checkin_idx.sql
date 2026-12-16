-- Migration: 20260821100000_add_service_orders_checkin_idx.sql
-- Description: Adiciona índice parcial em checkin_at para otimizar buscas por data de check-in no perfil do cliente e no DAL.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $preconditions$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute
    WHERE attrelid = pg_catalog.to_regclass('public.service_orders')
      AND attname = 'checkin_at'
      AND atttypid = 'timestamptz'::regtype
      AND attnum > 0
      AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'Check-in index requires a timestamptz service_orders.checkin_at column';
  END IF;
END;
$preconditions$;

CREATE INDEX service_orders_checkin_at_idx
  ON public.service_orders (checkin_at)
  WHERE checkin_at IS NOT NULL;

COMMIT;
