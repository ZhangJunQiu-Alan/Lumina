BEGIN;
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  fn TEXT;
  exposed TEXT;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO exposed
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND p.prosecdef
    AND has_function_privilege('anon', p.oid, 'EXECUTE');
  IF exposed IS NOT NULL THEN
    RAISE EXCEPTION 'anon can execute SECURITY DEFINER functions: %', exposed;
  END IF;

  FOREACH fn IN ARRAY ARRAY[
    'public.persist_vocabulary_entries(jsonb, text)',
    'public.submit_ielts_reading_attempt(text, uuid, timestamptz, timestamptz, integer, integer, integer, jsonb)',
    'public.submit_ielts_listening_attempt(text, uuid, timestamptz, timestamptz, integer, integer, integer, jsonb)',
    'public.record_vocabulary_lookup_miss(text, text, text)',
    'public.review_at_local_nine(text, timestamptz)',
    'public.normalize_review_morning()',
    'public.remove_learned_saved_word()'
  ] LOOP
    IF has_function_privilege('anon', fn, 'EXECUTE') OR has_function_privilege('authenticated', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Browser roles can execute backend-only function %', fn;
    END IF;
  END LOOP;

  FOREACH fn IN ARRAY ARRAY[
    'public.official_next_batch(text, text, text, integer)',
    'public.create_learning_group_exclusive(text, text, text, text, uuid[])',
    'public.mark_learning_group_word_progress(uuid, uuid[], text, boolean, boolean)',
    'public.official_completion_counts()',
    'public.complete_learning_group_atomic(text, uuid, uuid[], text, date)',
    'public.record_review_attempt_atomic(text, uuid, uuid, text, boolean, integer, text, timestamptz, boolean, text, real, integer, date, timestamptz)'
  ] LOOP
    CONTINUE WHEN to_regprocedure(fn) IS NULL;
    IF has_function_privilege('anon', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'anon can execute %', fn;
    END IF;
    IF NOT has_function_privilege('authenticated', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated cannot execute %', fn;
    END IF;
  END LOOP;
END;
$$;

SELECT set_config('lumina_test.library_id', (SELECT library_id FROM public.official_vocab LIMIT 1), true);
SELECT set_config('lumina_test.owner', (
  SELECT g.user_id FROM public.learning_groups g JOIN auth.users u ON u.id::text = g.user_id
  WHERE g.source_type = 'system' GROUP BY g.user_id ORDER BY count(*) DESC LIMIT 1
), true);
SELECT set_config('lumina_test.owner_library', (
  SELECT g.library_id FROM public.learning_groups g
  WHERE g.user_id = current_setting('lumina_test.owner') AND g.source_type = 'system' LIMIT 1
), true);

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('lumina_test.expected_batch', (
  SELECT coalesce(string_agg(word, ',' ORDER BY word_position), '')
  FROM public.official_next_batch(current_setting('lumina_test.owner'), current_setting('lumina_test.owner_library'), 'sequential', 5)
), true);
RESET ROLE;
DO $$
BEGIN
  IF current_setting('lumina_test.expected_batch') = '' THEN
    RAISE EXCEPTION 'Service role got an empty batch for an active official library';
  END IF;
END;
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM * FROM public.official_next_batch('00000000-0000-4000-8000-000000000002', current_setting('lumina_test.library_id'), 'sequential', 1);
  RAISE EXCEPTION 'official_next_batch served another user''s data';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END;
$$;
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('lumina_test.owner'), 'role', 'authenticated')::text, true);
DO $$
BEGIN
  IF (
    SELECT coalesce(string_agg(word, ',' ORDER BY word_position), '')
    FROM public.official_next_batch(current_setting('lumina_test.owner'), current_setting('lumina_test.owner_library'), 'sequential', 5)
  ) <> current_setting('lumina_test.expected_batch') THEN
    RAISE EXCEPTION 'Owner and service role get different official batches';
  END IF;
END;
$$;
RESET ROLE;

SELECT 'ALL CHECKS PASSED' AS result;
ROLLBACK;
