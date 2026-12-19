import {
  cp,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const repositoryRoot = resolve(import.meta.dirname, '..')
const sourceSupabaseDir = join(repositoryRoot, 'supabase')
const temporaryPrefix = join(tmpdir(), 'veda-bene-supabase-sprint-01-')
const supabaseEntrypoint = join(
  repositoryRoot,
  'node_modules',
  'supabase',
  'dist',
  'supabase.js',
)

const childEnvironment = { ...process.env, SUPABASE_TELEMETRY_DISABLED: '1' }
for (const variable of [
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_DB_PASSWORD',
  'SUPABASE_PROJECT_ID',
  'SUPABASE_PROJECT_REF',
]) {
  delete childEnvironment[variable]
}

function redact(value) {
  return value
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[local-db-url-redacted]')
    .replace(/sb_(?:secret|publishable)_[A-Za-z0-9._-]+/g, '[local-key-redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[jwt-redacted]')
    .replace(/(SUPABASE_[A-Z0-9_]+)=([^\r\n]+)/g, '$1=[redacted]')
}

function assertLocalOnly(argumentsList) {
  if (argumentsList.includes('--linked')) {
    throw new Error('Remote Supabase targets are forbidden in Sprint 01.')
  }

  const dbUrlIndex = argumentsList.indexOf('--db-url')
  if (dbUrlIndex >= 0) {
    const databaseUrl = new URL(argumentsList[dbUrlIndex + 1])
    if (!['127.0.0.1', 'localhost', '::1'].includes(databaseUrl.hostname)) {
      throw new Error('Only loopback database URLs are allowed in Sprint 01.')
    }
  }
}

function executeCli(label, argumentsList, { showOutput = false, allowFailure = false } = {}) {
  assertLocalOnly(argumentsList)
  process.stdout.write(`\n[Supabase local] ${label}\n`)

  const result = spawnSync(process.execPath, [supabaseEntrypoint, ...argumentsList], {
    cwd: repositoryRoot,
    env: childEnvironment,
    encoding: 'utf8',
    windowsHide: true,
  })

  const combinedOutput = redact(`${result.stdout ?? ''}${result.stderr ?? ''}`).trim()
  if (showOutput && combinedOutput) {
    process.stdout.write(`${combinedOutput}\n`)
  }

  if (result.status !== 0 && !allowFailure) {
    if (result.error) {
      process.stderr.write(`${redact(result.error.message)}\n`)
    }
    if (!showOutput && combinedOutput) {
      process.stderr.write(`${combinedOutput}\n`)
    }
    throw new Error(`${label} failed with exit code ${result.status ?? 'unknown'}.`)
  }

  return { ...result, output: combinedOutput }
}

function localDatabaseUrlFromStatus(workdir) {
  const status = executeCli(
    'Read disposable stack status without printing credentials',
    ['--workdir', workdir, 'status', '--output', 'json'],
  )
  const values = JSON.parse(status.stdout)
  const candidate = Object.values(values).find(
    (value) => typeof value === 'string' && value.startsWith('postgresql://'),
  )

  if (!candidate) {
    throw new Error('The disposable local database URL was not reported by Supabase CLI.')
  }

  const databaseUrl = new URL(candidate)
  if (!['127.0.0.1', 'localhost', '::1'].includes(databaseUrl.hostname)) {
    throw new Error('Supabase CLI reported a non-loopback database URL.')
  }
  return databaseUrl
}

async function prepareDisposableProject() {
  const temporaryRoot = await mkdtemp(temporaryPrefix)
  const temporarySupabaseDir = join(temporaryRoot, 'supabase')

  await cp(sourceSupabaseDir, temporarySupabaseDir, {
    recursive: true,
    filter: (source) => basename(source) !== '.temp',
  })

  const configPath = join(temporarySupabaseDir, 'config.toml')
  const config = await readFile(configPath, 'utf8')
  const projectId = `veda-bene-sprint-01-${process.pid}-${Date.now()}`
  const isolatedConfig = config.replace(
    /^project_id\s*=\s*"[^"]+"/m,
    `project_id = "${projectId}"`,
  )

  if (isolatedConfig === config) {
    throw new Error('Could not isolate the disposable Supabase project_id.')
  }
  await writeFile(configPath, isolatedConfig, 'utf8')

  const migrationsDir = join(temporarySupabaseDir, 'migrations')
  const guardMigrationFile = '20260818031745_guard_service_order_updates.sql'
  const guardMigrationPath = join(migrationsDir, guardMigrationFile)
  const guardMigrationSql = await readFile(guardMigrationPath, 'utf8')
  const confidentialityMigrationFile = '20260819030134_restrict_sensitive_column_grants.sql'
  const confidentialityMigrationPath = join(migrationsDir, confidentialityMigrationFile)
  const confidentialityMigrationSql = await readFile(confidentialityMigrationPath, 'utf8')
  const lockoutMigrationFile = '20260820041055_atomic_login_lockout.sql'
  const lockoutMigrationPath = join(migrationsDir, lockoutMigrationFile)
  const lockoutMigrationSql = await readFile(lockoutMigrationPath, 'utf8')
  const atomicOrderWriteMigrationFile = '20260821010446_atomic_service_order_write.sql'
  const atomicOrderWriteMigrationPath = join(migrationsDir, atomicOrderWriteMigrationFile)
  const atomicOrderWriteMigrationSql = await readFile(atomicOrderWriteMigrationPath, 'utf8')
  const atomicPropertyWriteMigrationFile = '20260821020922_atomic_property_write.sql'
  const atomicPropertyWriteMigrationPath = join(migrationsDir, atomicPropertyWriteMigrationFile)
  const atomicPropertyWriteMigrationSql = await readFile(atomicPropertyWriteMigrationPath, 'utf8')
  const checkinIndexMigrationFile = '20260821100000_add_service_orders_checkin_idx.sql'
  const checkinIndexMigrationPath = join(migrationsDir, checkinIndexMigrationFile)
  const checkinIndexMigrationSql = await readFile(checkinIndexMigrationPath, 'utf8')
  const clientVisibilityMigrationFile = '20261216161458_restrict_client_service_order_visibility.sql'
  const clientVisibilityMigrationPath = join(migrationsDir, clientVisibilityMigrationFile)
  const clientVisibilityMigrationSql = await readFile(clientVisibilityMigrationPath, 'utf8')
  const consegnaMigrationFile = '20261217003610_service_order_consegna_workflow.sql'
  const consegnaMigrationPath = join(migrationsDir, consegnaMigrationFile)
  const consegnaMigrationSql = await readFile(consegnaMigrationPath, 'utf8')
  const consegnaOfficeMigrationFile = '20261217023010_service_order_consegna_office_completion.sql'
  const consegnaOfficeMigrationPath = join(migrationsDir, consegnaOfficeMigrationFile)
  const consegnaOfficeMigrationSql = await readFile(consegnaOfficeMigrationPath, 'utf8')
  const consegnaNotesMigrationFile = '20261219124212_allow_solo_consegna_notes.sql'
  const consegnaNotesMigrationPath = join(migrationsDir, consegnaNotesMigrationFile)
  const consegnaNotesMigrationSql = await readFile(consegnaNotesMigrationPath, 'utf8')
  const consegnaExtraDescriptionMigrationFile = '20261219135137_allow_solo_consegna_extra_description.sql'
  const consegnaExtraDescriptionMigrationPath = join(migrationsDir, consegnaExtraDescriptionMigrationFile)
  const consegnaExtraDescriptionMigrationSql = await readFile(consegnaExtraDescriptionMigrationPath, 'utf8')

  // Hold back migrations that are tested against before/after data snapshots.
  for (const [migrationPath, migrationFile] of [
    [guardMigrationPath, guardMigrationFile],
    [confidentialityMigrationPath, confidentialityMigrationFile],
    [lockoutMigrationPath, lockoutMigrationFile],
    [atomicOrderWriteMigrationPath, atomicOrderWriteMigrationFile],
    [atomicPropertyWriteMigrationPath, atomicPropertyWriteMigrationFile],
    [checkinIndexMigrationPath, checkinIndexMigrationFile],
    [clientVisibilityMigrationPath, clientVisibilityMigrationFile],
    [consegnaMigrationPath, consegnaMigrationFile],
    [consegnaOfficeMigrationPath, consegnaOfficeMigrationFile],
    [consegnaNotesMigrationPath, consegnaNotesMigrationFile],
    [consegnaExtraDescriptionMigrationPath, consegnaExtraDescriptionMigrationFile],
  ]) {
    await rename(migrationPath, join(temporaryRoot, `${migrationFile}.pending`))
  }

  return {
    atomicOrderWriteMigrationFile,
    atomicOrderWriteMigrationSql,
    atomicPropertyWriteMigrationFile,
    atomicPropertyWriteMigrationSql,
    checkinIndexMigrationSql,
    clientVisibilityMigrationSql,
    consegnaMigrationSql,
    consegnaOfficeMigrationSql,
    consegnaNotesMigrationSql,
    consegnaExtraDescriptionMigrationSql,
    confidentialityMigrationFile,
    confidentialityMigrationSql,
    guardMigrationFile,
    guardMigrationSql,
    lockoutMigrationFile,
    lockoutMigrationSql,
    projectId,
    temporaryRoot,
  }
}

function runColumnConfidentialityMigrationSmoke(
  workdir,
  projectId,
  migrationFile,
  migrationSql,
) {
  localDatabaseUrlFromStatus(workdir)
  const containerName = `supabase_db_${projectId}`
  const snapshotSql = String.raw`
CREATE TEMP TABLE column_confidentiality_before AS
SELECT
  (SELECT count(*) FROM public.profiles) AS profile_count,
  (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), ''))
   FROM public.profiles AS rows) AS profile_digest,
  (SELECT count(*) FROM public.properties) AS property_count,
  (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), ''))
   FROM public.properties AS rows) AS property_digest,
  (SELECT count(*) FROM public.service_orders) AS order_count,
  (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), ''))
   FROM public.service_orders AS rows) AS order_digest,
  (SELECT md5(coalesce(string_agg(
     schemaname || ':' || tablename || ':' || policyname || ':' || cmd || ':' ||
     coalesce(qual, '') || ':' || coalesce(with_check, ''),
     ',' ORDER BY schemaname, tablename, policyname
   ), ''))
   FROM pg_catalog.pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('profiles', 'properties', 'service_orders')) AS policy_digest,
  (SELECT md5(coalesce(string_agg(
     grantee || ':' || table_name || ':' || privilege_type || ':' || is_grantable,
     ',' ORDER BY grantee, table_name, privilege_type, is_grantable
   ), ''))
   FROM information_schema.role_table_grants
   WHERE table_schema = 'public'
     AND table_name IN ('profiles', 'properties', 'service_orders')
     AND NOT (
       grantee = 'authenticated'
       AND privilege_type IN ('SELECT', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')
     )) AS other_table_grants_digest,
  (SELECT md5(coalesce(string_agg(
     grantee || ':' || table_name || ':' || column_name || ':' || privilege_type || ':' || is_grantable,
     ',' ORDER BY grantee, table_name, column_name, privilege_type, is_grantable
   ), ''))
   FROM information_schema.role_column_grants
   WHERE table_schema = 'public'
     AND table_name IN ('profiles', 'properties', 'service_orders')
     AND NOT (
       grantee = 'authenticated'
       AND privilege_type IN ('SELECT', 'REFERENCES')
     )) AS other_column_grants_digest;
`
  const invariantSql = String.raw`
DO $column_confidentiality_invariants$
DECLARE
  before_row pg_temp.column_confidentiality_before%ROWTYPE;
  after_row pg_temp.column_confidentiality_before%ROWTYPE;
BEGIN
  SELECT * INTO before_row FROM pg_temp.column_confidentiality_before;
  SELECT
    (SELECT count(*) FROM public.profiles),
    (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), '')) FROM public.profiles AS rows),
    (SELECT count(*) FROM public.properties),
    (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), '')) FROM public.properties AS rows),
    (SELECT count(*) FROM public.service_orders),
    (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), '')) FROM public.service_orders AS rows),
    (SELECT md5(coalesce(string_agg(
       schemaname || ':' || tablename || ':' || policyname || ':' || cmd || ':' ||
       coalesce(qual, '') || ':' || coalesce(with_check, ''),
       ',' ORDER BY schemaname, tablename, policyname
     ), ''))
     FROM pg_catalog.pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('profiles', 'properties', 'service_orders')),
    (SELECT md5(coalesce(string_agg(
       grantee || ':' || table_name || ':' || privilege_type || ':' || is_grantable,
       ',' ORDER BY grantee, table_name, privilege_type, is_grantable
     ), ''))
     FROM information_schema.role_table_grants
     WHERE table_schema = 'public'
       AND table_name IN ('profiles', 'properties', 'service_orders')
       AND NOT (
         grantee = 'authenticated'
         AND privilege_type IN ('SELECT', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')
       )),
    (SELECT md5(coalesce(string_agg(
       grantee || ':' || table_name || ':' || column_name || ':' || privilege_type || ':' || is_grantable,
       ',' ORDER BY grantee, table_name, column_name, privilege_type, is_grantable
     ), ''))
     FROM information_schema.role_column_grants
     WHERE table_schema = 'public'
       AND table_name IN ('profiles', 'properties', 'service_orders')
       AND NOT (
         grantee = 'authenticated'
         AND privilege_type IN ('SELECT', 'REFERENCES')
       ))
  INTO after_row;

  IF before_row IS DISTINCT FROM after_row THEN
    RAISE EXCEPTION 'Sprint 05 migration changed protected data, policies, or unrelated grants';
  END IF;
END
$column_confidentiality_invariants$;
`

  executeSqlTextInContainer(
    `Apply ${migrationFile} and compare data/policy/grant fingerprints`,
    containerName,
    'postgres',
    `${snapshotSql}\n${migrationSql}\n${invariantSql}`,
  )
}

function runAtomicLoginLockoutMigrationSmoke(
  workdir,
  projectId,
  migrationFile,
  migrationSql,
) {
  localDatabaseUrlFromStatus(workdir)
  const containerName = `supabase_db_${projectId}`
  const snapshotSql = String.raw`
CREATE TEMP TABLE lockout_migration_before AS
SELECT
  (SELECT count(*) FROM public.auth_login_attempts) AS attempt_count,
  (SELECT count(*) FROM public.profiles) AS profile_count,
  (SELECT count(*) FROM public.properties) AS property_count,
  (SELECT count(*) FROM public.service_orders) AS order_count;
`
  const invariantSql = String.raw`
DO $lockout_invariants$
DECLARE
  before_row pg_temp.lockout_migration_before%ROWTYPE;
  after_row pg_temp.lockout_migration_before%ROWTYPE;
BEGIN
  SELECT * INTO before_row FROM pg_temp.lockout_migration_before;
  SELECT
    (SELECT count(*) FROM public.auth_login_attempts),
    (SELECT count(*) FROM public.profiles),
    (SELECT count(*) FROM public.properties),
    (SELECT count(*) FROM public.service_orders)
  INTO after_row;

  IF before_row IS DISTINCT FROM after_row THEN
    RAISE EXCEPTION 'Sprint 07 migration changed unexpected data counts';
  END IF;

  IF pg_catalog.to_regprocedure('public.record_failed_login(text,text)') IS NULL THEN
    RAISE EXCEPTION 'Sprint 07 function record_failed_login was not created';
  END IF;
END
$lockout_invariants$;
`

  executeSqlTextInContainer(
    `Apply ${migrationFile} and compare invariants`,
    containerName,
    'postgres',
    `${snapshotSql}\n${migrationSql}\n${invariantSql}`,
  )
}

function runAtomicServiceOrderWriteMigrationSmoke(
  workdir,
  projectId,
  migrationFile,
  migrationSql,
) {
  localDatabaseUrlFromStatus(workdir)
  const containerName = `supabase_db_${projectId}`
  const snapshotSql = String.raw`
CREATE TEMP TABLE atomic_so_migration_before AS
SELECT
  (SELECT count(*) FROM public.auth_login_attempts) AS attempt_count,
  (SELECT count(*) FROM public.profiles) AS profile_count,
  (SELECT count(*) FROM public.properties) AS property_count,
  (SELECT count(*) FROM public.service_orders) AS order_count,
  (SELECT count(*) FROM public.service_order_cleaning_staff) AS staff_link_count;
`
  const invariantSql = String.raw`
DO $atomic_so_invariants$
DECLARE
  before_row pg_temp.atomic_so_migration_before%ROWTYPE;
  after_row pg_temp.atomic_so_migration_before%ROWTYPE;
BEGIN
  SELECT * INTO before_row FROM pg_temp.atomic_so_migration_before;
  SELECT
    (SELECT count(*) FROM public.auth_login_attempts),
    (SELECT count(*) FROM public.profiles),
    (SELECT count(*) FROM public.properties),
    (SELECT count(*) FROM public.service_orders),
    (SELECT count(*) FROM public.service_order_cleaning_staff)
  INTO after_row;

  IF before_row IS DISTINCT FROM after_row THEN
    RAISE EXCEPTION 'Sprint 08 migration changed unexpected data counts';
  END IF;

  IF pg_catalog.to_regprocedure('public.save_service_order_atomic(uuid,uuid,uuid[],uuid,date,timestamptz,timestamptz,integer,integer,integer,integer,integer,integer,integer,integer,integer,text,text,numeric,text,numeric)') IS NULL THEN
    RAISE EXCEPTION 'Sprint 08 function save_service_order_atomic was not created';
  END IF;
END
$atomic_so_invariants$;
`

  executeSqlTextInContainer(
    `Apply ${migrationFile} and compare invariants`,
    containerName,
    'postgres',
    `${snapshotSql}\n${migrationSql}\n${invariantSql}`,
  )
}

function runAtomicPropertyWriteMigrationSmoke(
  workdir,
  projectId,
  migrationFile,
  migrationSql,
) {
  localDatabaseUrlFromStatus(workdir)
  const containerName = `supabase_db_${projectId}`
  const snapshotSql = String.raw`
CREATE TEMP TABLE atomic_prop_migration_before AS
SELECT
  (SELECT count(*) FROM public.auth_login_attempts) AS attempt_count,
  (SELECT count(*) FROM public.profiles) AS profile_count,
  (SELECT count(*) FROM public.properties) AS property_count,
  (SELECT count(*) FROM public.agencies) AS agency_count,
  (SELECT count(*) FROM public.owners) AS owner_count,
  (SELECT count(*) FROM public.service_orders) AS order_count,
  (SELECT count(*) FROM public.service_order_cleaning_staff) AS staff_link_count;
`
  const invariantSql = String.raw`
DO $atomic_prop_invariants$
DECLARE
  before_row pg_temp.atomic_prop_migration_before%ROWTYPE;
  after_row pg_temp.atomic_prop_migration_before%ROWTYPE;
BEGIN
  SELECT * INTO before_row FROM pg_temp.atomic_prop_migration_before;
  SELECT
    (SELECT count(*) FROM public.auth_login_attempts),
    (SELECT count(*) FROM public.profiles),
    (SELECT count(*) FROM public.properties),
    (SELECT count(*) FROM public.agencies),
    (SELECT count(*) FROM public.owners),
    (SELECT count(*) FROM public.service_orders),
    (SELECT count(*) FROM public.service_order_cleaning_staff)
  INTO after_row;

  IF before_row IS DISTINCT FROM after_row THEN
    RAISE EXCEPTION 'Sprint 09 migration changed unexpected data counts';
  END IF;

  IF pg_catalog.to_regprocedure('public.save_property_atomic(uuid,text,text,text,text,text,text,text,uuid,text,text,text,uuid,text,text,text,numeric,numeric,numeric,integer,integer,integer,integer,integer,integer,integer,integer,integer,integer,numeric,numeric,numeric,text)') IS NULL THEN
    RAISE EXCEPTION 'Sprint 09 function save_property_atomic was not created';
  END IF;
END
$atomic_prop_invariants$;
`

  executeSqlTextInContainer(
    `Apply ${migrationFile} and compare invariants`,
    containerName,
    'postgres',
    `${snapshotSql}\n${migrationSql}\n${invariantSql}`,
  )
}

function runServiceOrderReadMigrationsSmoke(
  workdir, projectId, checkinIndexSql, clientVisibilitySql, consegnaSql, consegnaOfficeSql, consegnaNotesSql,
  consegnaExtraDescriptionSql,
) {
  localDatabaseUrlFromStatus(workdir)
  const snapshotSql = String.raw`
INSERT INTO public.owners (id, name)
VALUES ('b1000000-0000-4000-8000-000000000001', 'Synthetic migration owner');
INSERT INTO public.properties (id, name, client_type, owner_id, zone)
VALUES ('b1000000-0000-4000-8000-000000000002', 'Synthetic migration property', 'particular',
  'b1000000-0000-4000-8000-000000000001', 'Other areas');
INSERT INTO auth.users (id, email)
VALUES ('b1000000-0000-4000-8000-000000000003', 'migration-test@example.invalid');
INSERT INTO public.service_orders (id, property_id, started_at, completed_at, status, total_price, consegna_staff_id)
VALUES ('b1000000-0000-4000-8000-000000000004', 'b1000000-0000-4000-8000-000000000002',
  '2026-11-30T20:00:00Z', '2026-11-30T21:30:00Z', 'done', 123.45, 'b1000000-0000-4000-8000-000000000003');
INSERT INTO public.service_order_cleaning_staff (service_order_id, profile_id)
VALUES ('b1000000-0000-4000-8000-000000000004', 'b1000000-0000-4000-8000-000000000003');

CREATE TEMP VIEW service_order_read_data AS
SELECT 'service_orders' AS object_name, count(*) AS row_count,
       count(DISTINCT id) AS distinct_keys,
       md5(coalesce(string_agg(md5((to_jsonb(so) - ARRAY[
         'delivery_workflow', 'consegna_done', 'consegna_completed_at', 'consegna_completed_by',
         'closed_at', 'consegna_staff_name', 'cleaning_staff_names'
       ])::text), '' ORDER BY id), '')) AS content_hash
FROM public.service_orders AS so
UNION ALL
SELECT 'service_order_cleaning_staff', count(*), count(DISTINCT (service_order_id, profile_id)),
       md5(coalesce(string_agg(md5(to_jsonb(assignment)::text), '' ORDER BY service_order_id, profile_id), ''))
FROM public.service_order_cleaning_staff AS assignment;

CREATE TEMP TABLE service_order_read_before AS TABLE service_order_read_data;
`
  const indexInvariantSql = String.raw`
DO $checkin_index_invariant$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index
    WHERE indexrelid = 'public.service_orders_checkin_at_idx'::regclass
      AND indrelid = 'public.service_orders'::regclass
      AND indisvalid AND indisready AND NOT indisunique
      AND indnatts = 1
      AND pg_catalog.pg_get_indexdef(indexrelid, 1, true) = 'checkin_at'
      AND pg_catalog.pg_get_expr(indpred, indrelid) = '(checkin_at IS NOT NULL)'
  ) THEN
    RAISE EXCEPTION 'The service order check-in index does not match the expected definition';
  END IF;
END;
$checkin_index_invariant$;
`
  const dataInvariantSql = String.raw`
DO $service_order_read_invariants$
BEGIN
  IF EXISTS (
    SELECT * FROM pg_temp.service_order_read_before
    EXCEPT
    SELECT * FROM pg_temp.service_order_read_data
  ) THEN
    RAISE EXCEPTION 'Service order read migrations changed orders or assignments';
  END IF;
END;
$service_order_read_invariants$;
`
  const consegnaSnapshotSql = String.raw`
CREATE TEMP TABLE consegna_orders_before AS
SELECT id, to_jsonb(so) AS order_data FROM public.service_orders AS so;
`
  const consegnaInvariantSql = String.raw`
DO $consegna_migration_invariants$
BEGIN
  IF EXISTS (
    SELECT id, to_jsonb(so) FROM public.service_orders AS so
    EXCEPT
    SELECT id, order_data FROM pg_temp.consegna_orders_before
  ) OR public.is_service_order_consegna_enabled() IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'The Consegna migration changed order data or the activation setting';
  END IF;
END;
$consegna_migration_invariants$;
`
  executeSqlTextInContainer(
    'Apply check-in, client visibility and Consegna migrations and compare data fingerprints after each',
    `supabase_db_${projectId}`,
    'postgres',
    [snapshotSql, checkinIndexSql, indexInvariantSql, dataInvariantSql, clientVisibilitySql, dataInvariantSql,
      consegnaSql, dataInvariantSql, consegnaSnapshotSql, consegnaOfficeSql,
      dataInvariantSql, consegnaInvariantSql, consegnaNotesSql, dataInvariantSql, consegnaInvariantSql,
      consegnaExtraDescriptionSql, dataInvariantSql, consegnaInvariantSql].join('\n'),
  )
}

async function removeDisposableProject(temporaryRoot) {
  const resolvedTemporaryRoot = resolve(temporaryRoot)
  if (
    dirname(resolvedTemporaryRoot) !== resolve(tmpdir())
    || !basename(resolvedTemporaryRoot).startsWith('veda-bene-supabase-sprint-01-')
  ) {
    throw new Error('Refusing to remove an unexpected temporary directory.')
  }
  await rm(resolvedTemporaryRoot, { recursive: true, force: true })
}

function executeSqlTextInContainer(label, containerName, databaseName, sql) {
  process.stdout.write(`\n[Supabase local] ${label}\n`)
  const result = spawnSync('docker', [
    'exec', '-i', containerName,
    'psql',
    '--username', 'postgres',
    '--dbname', databaseName,
    '--set', 'ON_ERROR_STOP=1',
    '--file', '-',
  ], {
    cwd: repositoryRoot,
    env: childEnvironment,
    encoding: 'utf8',
    input: sql,
    windowsHide: true,
  })

  if (result.status !== 0) {
    const output = redact(`${result.stdout ?? ''}${result.stderr ?? ''}`).trim()
    if (result.error) {
      process.stderr.write(`${redact(result.error.message)}\n`)
    }
    if (output) {
      process.stderr.write(`${output}\n`)
    }
    throw new Error(`${label} failed with exit code ${result.status ?? 'unknown'}.`)
  }
}

async function executeSqlFileInContainer(label, containerName, databaseName, filePath) {
  const sql = await readFile(filePath, 'utf8')
  executeSqlTextInContainer(label, containerName, databaseName, sql)
}

function runServiceOrderGuardMigrationSmoke(
  workdir,
  projectId,
  guardMigrationFile,
  guardMigrationSql,
) {
  localDatabaseUrlFromStatus(workdir)
  const containerName = `supabase_db_${projectId}`
  const fixtureAndSnapshotSql = String.raw`
INSERT INTO auth.users (id, email)
VALUES ('65000000-0000-0000-0000-000000000001', 'guard-migration@local.invalid');

UPDATE public.profiles
SET full_name = 'Guard Migration Fixture', role = 'limpeza'
WHERE id = '65000000-0000-0000-0000-000000000001';

INSERT INTO public.owners (id, name, email)
VALUES (
  '65000000-0000-0000-0000-000000000002',
  'Guard Migration Owner',
  'guard-owner@local.invalid'
);

INSERT INTO public.properties (id, name, client_type, owner_id, zone)
VALUES (
  '65000000-0000-0000-0000-000000000003',
  'Guard Migration Property',
  'particular',
  '65000000-0000-0000-0000-000000000002',
  'Other areas'
);

INSERT INTO public.service_orders (
  id, property_id, cleaning_date, status, total_price, pricing_mode,
  cleaning_cycle
)
VALUES (
  '65000000-0000-0000-0000-000000000004',
  '65000000-0000-0000-0000-000000000003',
  (timezone('Europe/Rome', now()))::date,
  'open',
  321.45,
  'standard',
  1
);

INSERT INTO public.service_order_cleaning_staff (service_order_id, profile_id)
VALUES (
  '65000000-0000-0000-0000-000000000004',
  '65000000-0000-0000-0000-000000000001'
);

INSERT INTO public.service_order_photos (
  id, service_order_id, cycle_no, phase, status, content_type, display_path,
  thumbnail_path, uploaded_by, sort_order
)
VALUES (
  '65000000-0000-0000-0000-000000000005',
  '65000000-0000-0000-0000-000000000004',
  1,
  'before',
  'pending',
  'image/webp',
  'guard-migration/display.webp',
  'guard-migration/thumb.webp',
  '65000000-0000-0000-0000-000000000001',
  0
);

CREATE TEMP TABLE guard_migration_before AS
SELECT
  (SELECT count(*) FROM public.service_orders) AS order_count,
  (SELECT array_agg(id ORDER BY id) FROM public.service_orders) AS order_ids,
  (SELECT array_agg(order_number ORDER BY order_number) FROM public.service_orders) AS order_numbers,
  (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), ''))
   FROM public.service_orders AS rows) AS order_digest,
  (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY service_order_id, profile_id), ''))
   FROM public.service_order_cleaning_staff AS rows) AS assignment_digest,
  (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), ''))
   FROM public.service_order_photos AS rows) AS photo_digest,
  (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), ''))
   FROM storage.objects AS rows) AS storage_object_digest,
  (SELECT md5(coalesce(string_agg(grantee || ':' || privilege_type || ':' || is_grantable, ',' ORDER BY grantee, privilege_type), ''))
   FROM information_schema.role_table_grants
   WHERE table_schema = 'public'
      AND table_name = 'service_orders'
      AND privilege_type = 'SELECT') AS select_grant_digest;
`
  const invariantSql = String.raw`
DO $guard_invariants$
DECLARE
  before_row pg_temp.guard_migration_before%ROWTYPE;
  after_row pg_temp.guard_migration_before%ROWTYPE;
BEGIN
  SELECT * INTO before_row FROM pg_temp.guard_migration_before;
  SELECT
    (SELECT count(*) FROM public.service_orders),
    (SELECT array_agg(id ORDER BY id) FROM public.service_orders),
    (SELECT array_agg(order_number ORDER BY order_number) FROM public.service_orders),
    (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), '')) FROM public.service_orders AS rows),
    (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY service_order_id, profile_id), '')) FROM public.service_order_cleaning_staff AS rows),
    (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), '')) FROM public.service_order_photos AS rows),
    (SELECT md5(coalesce(string_agg(md5(to_jsonb(rows)::text), '' ORDER BY id), '')) FROM storage.objects AS rows),
    (SELECT md5(coalesce(string_agg(grantee || ':' || privilege_type || ':' || is_grantable, ',' ORDER BY grantee, privilege_type), ''))
     FROM information_schema.role_table_grants
     WHERE table_schema = 'public'
       AND table_name = 'service_orders'
       AND privilege_type = 'SELECT')
  INTO after_row;

  IF before_row IS DISTINCT FROM after_row THEN
    RAISE EXCEPTION 'Sprint 04 migration changed protected data or SELECT grants';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.service_orders'::regclass
      AND tgname = 'guard_service_order_updates'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Sprint 04 trigger was not created';
  END IF;
END
$guard_invariants$;
`

  executeSqlTextInContainer(
    `Apply ${guardMigrationFile} and compare before/after fingerprints`,
    containerName,
    'postgres',
    `${fixtureAndSnapshotSql}\n${guardMigrationSql}\n${invariantSql}`,
  )
}

async function runPhotoMigrationSmoke(workdir, projectId) {
  const databaseName = `veda_bene_photo_smoke_${process.pid}_${Date.now()}`
  localDatabaseUrlFromStatus(workdir)
  const containerName = `supabase_db_${projectId}`
  let databaseCreated = false

  try {
    executeCli('Create isolated photo migration smoke database', [
      '--workdir', workdir,
      'db', 'query', '--local',
      `CREATE DATABASE "${databaseName}"`,
    ])
    databaseCreated = true

    for (const relativeFile of [
      'tests/service_order_photos_migration_bootstrap.sql',
      'migrations/20260722041920_add_service_order_cleaning_photos.sql',
      'migrations/20260730231155_allow_jpeg_cleaning_photos.sql',
      'tests/service_order_photo_formats_invariants.sql',
    ]) {
      await executeSqlFileInContainer(
        `Photo smoke: ${relativeFile}`,
        containerName,
        databaseName,
        join(workdir, 'supabase', relativeFile),
      )
    }
  } finally {
    if (databaseCreated) {
      executeCli('Remove isolated photo migration smoke database', [
        '--workdir', workdir,
        'db', 'query', '--local',
        `DROP DATABASE "${databaseName}" WITH (FORCE)`,
      ], { allowFailure: true })
    }
  }
}

async function main() {
  const {
    atomicOrderWriteMigrationFile,
    atomicOrderWriteMigrationSql,
    atomicPropertyWriteMigrationFile,
    atomicPropertyWriteMigrationSql,
    checkinIndexMigrationSql,
    clientVisibilityMigrationSql,
    consegnaMigrationSql,
    consegnaOfficeMigrationSql,
    consegnaNotesMigrationSql,
    consegnaExtraDescriptionMigrationSql,
    confidentialityMigrationFile,
    confidentialityMigrationSql,
    guardMigrationFile,
    guardMigrationSql,
    lockoutMigrationFile,
    lockoutMigrationSql,
    projectId,
    temporaryRoot: workdir,
  } = await prepareDisposableProject()
  let stackStarted = false

  try {
    executeCli('Start isolated stack from repository migrations', [
      '--workdir', workdir,
      'start',
      '--exclude', 'studio,mailpit,realtime,imgproxy,edge-runtime,logflare,vector,supavisor',
    ])
    stackStarted = true

    executeCli('Rebuild disposable database from migration baseline', [
      '--workdir', workdir,
      'db', 'reset', '--local', '--no-seed',
    ])

    runServiceOrderGuardMigrationSmoke(
      workdir,
      projectId,
      guardMigrationFile,
      guardMigrationSql,
    )
    runColumnConfidentialityMigrationSmoke(
      workdir,
      projectId,
      confidentialityMigrationFile,
      confidentialityMigrationSql,
    )
    runAtomicLoginLockoutMigrationSmoke(
      workdir,
      projectId,
      lockoutMigrationFile,
      lockoutMigrationSql,
    )
    runAtomicServiceOrderWriteMigrationSmoke(
      workdir,
      projectId,
      atomicOrderWriteMigrationFile,
      atomicOrderWriteMigrationSql,
    )
    runAtomicPropertyWriteMigrationSmoke(
      workdir,
      projectId,
      atomicPropertyWriteMigrationFile,
      atomicPropertyWriteMigrationSql,
    )
    runServiceOrderReadMigrationsSmoke(
      workdir, projectId, checkinIndexMigrationSql, clientVisibilityMigrationSql, consegnaMigrationSql,
      consegnaOfficeMigrationSql, consegnaNotesMigrationSql, consegnaExtraDescriptionMigrationSql,
    )

    executeCli('Run role × table × operation × column pgTAP matrix', [
      '--workdir', workdir,
      'test', 'db', '--local',
      join(workdir, 'supabase', 'tests', 'database'),
    ], { showOutput: true })

    for (const relativeFile of [
      'tests/operational_staff_visibility_invariants.sql',
      'tests/service_order_photo_formats_invariants.sql',
    ]) {
      executeCli(`Run existing invariant: ${relativeFile}`, [
        '--workdir', workdir,
        'db', 'query', '--local',
        '--file', join(workdir, 'supabase', relativeFile),
      ])
    }

    executeCli('Run local Supabase schema lint', [
      '--workdir', workdir,
      'db', 'lint', '--local',
      '--schema', 'public,private',
      '--level', 'warning',
      '--fail-on', 'error',
    ], { showOutput: true })

    executeCli('Run local Supabase security advisor', [
      '--workdir', workdir,
      'db', 'advisors', '--local',
      '--type', 'security',
      '--level', 'warn',
      '--fail-on', 'error',
    ], { showOutput: true })

    await runPhotoMigrationSmoke(workdir, projectId)
    process.stdout.write('\nSupabase authorization and Sprint 09 atomic property write tests passed without a remote target.\n')
  } finally {
    if (stackStarted) {
      executeCli('Stop and delete only the isolated local stack', [
        '--workdir', workdir,
        'stop', '--no-backup',
      ], { allowFailure: true })
    }
    await removeDisposableProject(workdir)
  }
}

main().catch((error) => {
  process.stderr.write(`${redact(error instanceof Error ? error.message : String(error))}\n`)
  process.exitCode = 1
})
