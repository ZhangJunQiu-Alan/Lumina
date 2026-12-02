BEGIN;
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  target_table TEXT;
  privilege TEXT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('learning_groups', 'learning_group_words', 'review_states', 'review_events', 'generated_articles')
      AND (qual = 'true' OR with_check = 'true' OR roles::text ~ '(public|anon)')
  ) THEN
    RAISE EXCEPTION 'Study data has a policy open to every caller';
  END IF;

  FOREACH target_table IN ARRAY ARRAY['learning_groups', 'learning_group_words', 'review_states', 'review_events', 'generated_articles'] LOOP
    FOREACH privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
      IF has_table_privilege('anon', 'public.' || target_table, privilege) THEN
        RAISE EXCEPTION 'anon has % on %', privilege, target_table;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

-- Owner: the account with the most review states; intruder: an id with no data.
SELECT set_config('lumina_test.owner', (
  SELECT rs.user_id FROM public.review_states rs JOIN auth.users u ON u.id::text = rs.user_id
  GROUP BY rs.user_id ORDER BY count(*) DESC LIMIT 1
), true);
SELECT set_config('lumina_test.owner_states', (
  SELECT count(*)::text FROM public.review_states WHERE user_id = current_setting('lumina_test.owner')
), true);
SELECT set_config('lumina_test.owner_group_words', (
  SELECT count(*)::text FROM public.learning_group_words w JOIN public.learning_groups g ON g.id = w.learning_group_id
  WHERE g.user_id = current_setting('lumina_test.owner')
), true);

SET LOCAL ROLE authenticated;

SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('lumina_test.owner'), 'role', 'authenticated')::text, true);
DO $$
BEGIN
  IF (SELECT count(*) FROM public.review_states)::text <> current_setting('lumina_test.owner_states') THEN
    RAISE EXCEPTION 'Owner does not see exactly their own review states';
  END IF;
  IF (SELECT count(*) FROM public.learning_group_words)::text <> current_setting('lumina_test.owner_group_words') THEN
    RAISE EXCEPTION 'Owner does not see exactly their own group words';
  END IF;
  IF EXISTS (SELECT 1 FROM public.review_events WHERE user_id <> current_setting('lumina_test.owner'))
     OR EXISTS (SELECT 1 FROM public.learning_groups WHERE user_id <> current_setting('lumina_test.owner'))
     OR EXISTS (SELECT 1 FROM public.generated_articles WHERE user_id <> current_setting('lumina_test.owner')) THEN
    RAISE EXCEPTION 'Owner sees another user''s study data';
  END IF;
END;
$$;

DO $$
DECLARE
  affected INTEGER;
  group_id UUID;
BEGIN
  UPDATE public.review_states SET review_count = review_count;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected::text <> current_setting('lumina_test.owner_states') THEN
    RAISE EXCEPTION 'Owner cannot update their own review states';
  END IF;

  INSERT INTO public.learning_groups (user_id, group_name, source_type, status)
  VALUES (current_setting('lumina_test.owner'), 'rls-test', 'custom', 'completed')
  RETURNING id INTO group_id;
  INSERT INTO public.generated_articles (user_id, learning_group_id, title, content)
  VALUES (current_setting('lumina_test.owner'), group_id, 'rls-test', 'rls-test');
  UPDATE public.generated_articles SET title = 'rls-test-2' WHERE learning_group_id = group_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'Owner cannot update their own article';
  END IF;

  INSERT INTO public.learning_groups (user_id, group_name, source_type, status)
  VALUES (current_setting('lumina_test.owner'), 'rls-test-empty', 'custom', 'completed')
  RETURNING id INTO group_id;
  PERFORM set_config('lumina_test.owner_group', group_id::text, true);
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000ff","role":"authenticated"}', true);
DO $$
DECLARE
  affected INTEGER;
BEGIN
  IF EXISTS (SELECT 1 FROM public.review_states) OR EXISTS (SELECT 1 FROM public.review_events)
     OR EXISTS (SELECT 1 FROM public.learning_groups) OR EXISTS (SELECT 1 FROM public.learning_group_words)
     OR EXISTS (SELECT 1 FROM public.generated_articles) THEN
    RAISE EXCEPTION 'Intruder can read study data';
  END IF;

  UPDATE public.review_states SET review_count = review_count WHERE user_id = current_setting('lumina_test.owner');
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'Intruder updated another user''s review states';
  END IF;

  DELETE FROM public.learning_groups WHERE user_id = current_setting('lumina_test.owner');
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'Intruder deleted another user''s learning groups';
  END IF;

  BEGIN
    INSERT INTO public.generated_articles (user_id, learning_group_id, title, content)
    VALUES ('00000000-0000-4000-8000-0000000000ff', current_setting('lumina_test.owner_group')::uuid, 'x', 'x');
    RAISE EXCEPTION 'Intruder attached an article to another user''s group';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.review_events (user_id, vocabulary_item_id, source, was_correct)
    VALUES (current_setting('lumina_test.owner'), gen_random_uuid(), 'review', true);
    RAISE EXCEPTION 'Intruder inserted a review event for another user';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$$;

RESET ROLE;

SELECT 'ALL CHECKS PASSED' AS result;
ROLLBACK;
