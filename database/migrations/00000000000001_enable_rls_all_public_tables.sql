-- ==============================================================================
-- QUIZVERSE: ENABLE ROW LEVEL SECURITY (RLS) ON ALL PUBLIC TABLES
-- ==============================================================================
-- Fixes Supabase "Unrestricted" warnings on tables in schema `public`.
-- Architecture note: QUIZVERSE routes all database reads/writes through the
-- FastAPI backend (SQLAlchemy / asyncpg / service_role). The browser never queries
-- PostgreSQL tables directly over Supabase PostgREST (`anon` / `authenticated`).
--
-- Safe to run repeatedly (idempotent).
-- ==============================================================================

DO $$
DECLARE
    tbl_record RECORD;
    policy_roles NAME[];
BEGIN
    FOR tbl_record IN
        SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
        ORDER BY c.relname
    LOOP
        IF NOT tbl_record.rls_enabled THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl_record.table_name);
        END IF;

        SELECT p.roles INTO policy_roles
        FROM pg_policies p
        WHERE p.schemaname = 'public'
          AND p.tablename = tbl_record.table_name
          AND p.policyname = 'service_role_full_access'
        LIMIT 1;

        IF policy_roles IS NOT NULL AND policy_roles <> ARRAY['service_role']::name[] THEN
            EXECUTE format('DROP POLICY IF EXISTS service_role_full_access ON public.%I;', tbl_record.table_name);
            policy_roles := NULL;
        END IF;

        IF policy_roles IS NULL THEN
            EXECUTE format(
                'CREATE POLICY service_role_full_access ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true);',
                tbl_record.table_name
            );
        END IF;
    END LOOP;
END $$;
