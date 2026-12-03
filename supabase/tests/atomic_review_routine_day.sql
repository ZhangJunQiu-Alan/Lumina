BEGIN;
SET LOCAL statement_timeout = '30s';
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

DO $$
DECLARE
  v_user TEXT := gen_random_uuid()::TEXT;
  v_other_user TEXT := gen_random_uuid()::TEXT;
  v_word UUID := gen_random_uuid();
  v_prelearned_word UUID := gen_random_uuid();
  v_owned_group UUID := gen_random_uuid();
  v_foreign_group UUID := gen_random_uuid();
  v_routine_day DATE := DATE '2026-09-15';
  v_result JSONB;
  v_stats public.daily_user_statistics%ROWTYPE;
BEGIN
  INSERT INTO public.vocabulary_items (id, word) VALUES
    (v_word, 'review-routine-test-' || v_word),
    (v_prelearned_word, 'review-routine-test-' || v_prelearned_word);
  INSERT INTO public.learning_groups (id, user_id, status) VALUES
    (v_owned_group, v_user, 'active'), (v_foreign_group, v_other_user, 'active');
  INSERT INTO public.daily_routine_progress (user_id, local_date, timezone, day_kind)
    VALUES (v_user, v_routine_day, 'Asia/Shanghai', 'review_day');

  PERFORM public.record_review_attempt_atomic(
    v_user, v_word, v_foreign_group, p_routine_date => v_routine_day,
    p_assessed_at => TIMESTAMPTZ '2026-09-15 16:30:00+00'
  );
  PERFORM public.record_review_attempt_atomic(
    v_user, v_word, gen_random_uuid(), p_routine_date => v_routine_day,
    p_assessed_at => TIMESTAMPTZ '2026-09-15 20:00:00+00'
  );
  PERFORM public.record_review_attempt_atomic(
    v_user, v_word, v_owned_group, p_assessed_at => TIMESTAMPTZ '2026-09-15 21:00:00+00'
  );
  PERFORM public.record_review_attempt_atomic(
    v_user, v_word, v_owned_group, p_routine_date => v_routine_day + 1,
    p_assessed_at => TIMESTAMPTZ '2026-09-15 23:00:00+00'
  );
  PERFORM public.record_review_attempt_atomic(
    v_user, v_word, v_owned_group, p_routine_date => v_routine_day + 1,
    p_assessed_at => TIMESTAMPTZ '2026-09-15 23:00:00+00'
  );

  FOR v_stats IN SELECT * FROM public.daily_user_statistics WHERE user_id = v_user LOOP
    IF v_stats.review_word_count <> 1 OR v_stats.attempt_count <> 2 THEN
      RAISE EXCEPTION 'Incorrect review stats for %: %', v_stats.date_key, row_to_json(v_stats);
    END IF;
  END LOOP;
  IF (SELECT COUNT(*) FROM public.daily_user_statistics WHERE user_id = v_user) <> 2 THEN
    RAISE EXCEPTION 'Expected two routine days';
  END IF;
  IF (SELECT COUNT(*) FROM public.review_events WHERE user_id = v_user AND learning_group_id IS NULL) <> 2
     OR (SELECT COUNT(*) FROM public.review_events WHERE user_id = v_user AND learning_group_id = v_owned_group) <> 2 THEN
    RAISE EXCEPTION 'Review events should retain only owned group IDs and remain unique on retry';
  END IF;

  INSERT INTO public.learning_group_words (learning_group_id, vocabulary_item_id, learned_at) VALUES
    (v_owned_group, v_word, NULL), (v_owned_group, v_prelearned_word, NOW());

  v_result := public.complete_learning_group_atomic(
    v_user, v_owned_group, ARRAY[v_word, v_prelearned_word], 'Asia/Shanghai', v_routine_day
  );
  IF (v_result ->> 'newly_learned_count')::INTEGER IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Expected one newly learned group word: %', v_result;
  END IF;
  v_result := public.complete_learning_group_atomic(
    v_user, v_owned_group, ARRAY[v_word, v_prelearned_word], 'Asia/Shanghai', v_routine_day
  );
  IF (v_result ->> 'newly_learned_count')::INTEGER IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Completion replay should add zero learned words: %', v_result;
  END IF;
  IF (
    SELECT learned_word_count FROM public.daily_user_statistics WHERE user_id = v_user AND date_key = v_routine_day
  ) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Learned words should be counted once on p_local_date';
  END IF;
END;
$$;

ROLLBACK;
