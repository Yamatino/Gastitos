-- Read-only: describes the structure of the public schema as one JSON value, to
-- compare a live project with schema.sql. Returns no rows of user data.
SELECT jsonb_pretty(jsonb_build_object(
    'columns', (SELECT jsonb_agg(concat_ws(' ', table_name || '.' || column_name, data_type, CASE is_nullable WHEN 'NO' THEN 'not null' END, 'default ' || column_default) ORDER BY table_name, column_name)
                FROM information_schema.columns WHERE table_schema = 'public'),
    'constraints', (SELECT jsonb_agg(conrelid::regclass || ' ' || pg_get_constraintdef(oid) ORDER BY conrelid::regclass::text, pg_get_constraintdef(oid))
                    FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype <> 'n'),
    'indexes', (SELECT jsonb_agg(indexdef ORDER BY indexdef) FROM pg_indexes WHERE schemaname = 'public'),
    'policies', (SELECT jsonb_agg(concat_ws(' | ', tablename, policyname, cmd, roles::text, qual, with_check) ORDER BY tablename, policyname) FROM pg_policies WHERE schemaname = 'public'),
    'rls_off', (SELECT jsonb_agg(relname ORDER BY relname) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity),
    'functions', (SELECT jsonb_agg(oid::regprocedure::text || CASE WHEN prosecdef THEN ' security definer' ELSE '' END ORDER BY oid::regprocedure::text) FROM pg_proc WHERE pronamespace = 'public'::regnamespace),
    'triggers', (SELECT jsonb_agg(pg_get_triggerdef(oid) ORDER BY tgname) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text !~ '^(auth|storage|realtime)\.')
)) AS structure;
