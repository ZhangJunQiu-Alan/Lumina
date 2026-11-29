BEGIN;
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  client_role TEXT;
  target_table TEXT;
  statement TEXT;
BEGIN
  FOREACH target_table IN ARRAY ARRAY['example_audio_cache', 'app_users'] LOOP
    IF to_regclass('public.' || target_table) IS NULL THEN
      IF target_table = 'app_users' THEN
        CONTINUE;
      END IF;
      RAISE EXCEPTION 'Missing table: %', target_table;
    END IF;

    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || target_table)) THEN
      RAISE EXCEPTION 'RLS is disabled on %', target_table;
    END IF;

    FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      EXECUTE format('SET LOCAL ROLE %I', client_role);
      FOREACH statement IN ARRAY ARRAY[
        format('SELECT 1 FROM public.%I LIMIT 0', target_table),
        format('INSERT INTO public.%I (id) SELECT gen_random_uuid() WHERE false', target_table),
        format('UPDATE public.%I SET id = id WHERE false', target_table),
        format('DELETE FROM public.%I WHERE false', target_table)
      ] LOOP
        BEGIN
          EXECUTE statement;
          RAISE EXCEPTION 'Unexpected access for %: %', client_role, statement;
        EXCEPTION WHEN insufficient_privilege THEN
          NULL;
        END;
      END LOOP;
      RESET ROLE;
    END LOOP;
  END LOOP;
END;
$$;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  test_id UUID := gen_random_uuid();
  test_hash TEXT := gen_random_uuid()::TEXT;
  cached_url TEXT;
  affected INTEGER;
BEGIN
  INSERT INTO public.example_audio_cache (id, sentence_hash, sentence_text, locale, voice_name, audio_url)
  VALUES (test_id, test_hash, 'Backend cache permission test.', 'uk', 'rls-test', 'https://example.invalid/rls-test.mp3');

  INSERT INTO public.example_audio_cache (sentence_hash, sentence_text, locale, voice_name, audio_url)
  VALUES (test_hash, 'Backend cache permission test.', 'uk', 'rls-test', 'https://example.invalid/rls-updated.mp3')
  ON CONFLICT (sentence_hash, locale, voice_name) DO UPDATE SET audio_url = EXCLUDED.audio_url;

  SELECT audio_url INTO cached_url FROM public.example_audio_cache WHERE id = test_id;
  IF cached_url IS DISTINCT FROM 'https://example.invalid/rls-updated.mp3' THEN
    RAISE EXCEPTION 'Backend cache read/upsert failed';
  END IF;

  DELETE FROM public.example_audio_cache WHERE id = test_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'Backend cache delete failed';
  END IF;
END;
$$;
RESET ROLE;

ROLLBACK;
