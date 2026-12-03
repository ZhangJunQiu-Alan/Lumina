CREATE INDEX IF NOT EXISTS idx_review_events_user_created_at
  ON public.review_events (user_id, created_at);

CREATE OR REPLACE FUNCTION public.record_review_attempt_atomic(
  p_user_id TEXT,
  p_vocabulary_item_id UUID,
  p_learning_group_id UUID DEFAULT NULL,
  p_source TEXT DEFAULT 'review',
  p_was_correct BOOLEAN DEFAULT FALSE,
  p_elapsed_ms INTEGER DEFAULT 0,
  p_next_state TEXT DEFAULT 'fuzzy',
  p_next_review_at TIMESTAMPTZ DEFAULT NULL,
  p_should_increment_review_counters BOOLEAN DEFAULT TRUE,
  p_result TEXT DEFAULT 'wrong',
  p_ease_factor REAL DEFAULT 2.5,
  p_interval_days INTEGER DEFAULT 1,
  p_routine_date DATE DEFAULT NULL,
  p_assessed_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current_state TEXT;
  v_review_count INTEGER;
  v_lapse_count INTEGER;
  v_last_assessed_at TIMESTAMPTZ;
  v_existing_next_review_at TIMESTAMPTZ;
  v_graduated_at TIMESTAMPTZ;
  v_new_review_count INTEGER;
  v_new_lapse_count INTEGER;
  v_new_last_reviewed_at TIMESTAMPTZ;
  v_new_graduated_at TIMESTAMPTZ;
  v_is_graduated BOOLEAN;
  v_new_event_id UUID := gen_random_uuid();
  v_event_prev TEXT;
  v_event_next TEXT;
  v_event_source TEXT;
  v_event_correct BOOLEAN;
  v_event_elapsed INTEGER;
  v_event_next_review TIMESTAMPTZ;
  v_owned_group_id UUID;
  v_zone TEXT;
  v_routine_date DATE;
  v_day_start TIMESTAMPTZ;
  v_day_end TIMESTAMPTZ;
  v_review_word_increment INTEGER := 0;
BEGIN
  -- Security check: when called by an authenticated user, prevent impersonation
  IF COALESCE((SELECT auth.role()), '') <> 'service_role' AND (SELECT auth.uid())::TEXT IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Unauthorized: user ID mismatch';
  END IF;

  -- Acquire user-level transaction advisory lock to serialize attempts for this user
  PERFORM pg_advisory_xact_lock(hashtext(p_user_id)::BIGINT);

  SELECT
    memory_state,
    review_count,
    lapse_count,
    last_assessed_at,
    next_review_at,
    graduated_at
  INTO
    v_current_state,
    v_review_count,
    v_lapse_count,
    v_last_assessed_at,
    v_existing_next_review_at,
    v_graduated_at
  FROM public.review_states
  WHERE user_id = p_user_id AND vocabulary_item_id = p_vocabulary_item_id;

  -- Stale attempt guard: database already has a strictly newer assessment
  IF v_last_assessed_at IS NOT NULL AND v_last_assessed_at > p_assessed_at THEN
    RETURN jsonb_build_object(
      'success', true,
      'ignored', true,
      'memory_state', v_current_state,
      'next_review_at', v_existing_next_review_at,
      'graduated', false,
      'transition', jsonb_build_object(
        'from', v_current_state,
        'to', v_current_state,
        'source', p_source,
        'result', p_result,
        'graduated', false,
        'nextReviewAt', v_existing_next_review_at
      )
    );
  END IF;

  -- Duplicate attempt guard: if database already processed this exact assessment timestamp
  IF v_last_assessed_at IS NOT NULL AND v_last_assessed_at = p_assessed_at THEN
    SELECT previous_state, next_state, source, was_correct, elapsed_ms, next_review_at
    INTO v_event_prev, v_event_next, v_event_source, v_event_correct, v_event_elapsed, v_event_next_review
    FROM public.review_events
    WHERE user_id = p_user_id
      AND vocabulary_item_id = p_vocabulary_item_id
      AND created_at = p_assessed_at
    ORDER BY created_at DESC
    LIMIT 1;

    IF FOUND THEN
      v_is_graduated := (COALESCE(v_event_prev, '') <> 'mastered' AND v_event_next = 'mastered');
      RETURN jsonb_build_object(
        'success', true,
        'ignored', false,
        'memory_state', v_current_state,
        'next_review_at', v_existing_next_review_at,
        'graduated', v_is_graduated,
        'transition', jsonb_build_object(
          'from', v_event_prev,
          'to', v_event_next,
          'source', v_event_source,
          'result', p_result,
          'graduated', v_is_graduated,
          'nextReviewAt', v_event_next_review
        )
      );
    ELSE
      RETURN jsonb_build_object(
        'success', true,
        'ignored', true,
        'memory_state', v_current_state,
        'next_review_at', v_existing_next_review_at,
        'graduated', false,
        'transition', jsonb_build_object(
          'from', v_current_state,
          'to', v_current_state,
          'source', p_source,
          'result', p_result,
          'graduated', false,
          'nextReviewAt', v_existing_next_review_at
        )
      );
    END IF;
  END IF;

  -- Compute updated counters and fields
  v_new_review_count := COALESCE(v_review_count, 0) + (CASE WHEN p_should_increment_review_counters THEN 1 ELSE 0 END);
  v_new_lapse_count := COALESCE(v_lapse_count, 0) + (CASE WHEN p_should_increment_review_counters AND p_result = 'wrong' THEN 1 ELSE 0 END);
  v_is_graduated := (COALESCE(v_current_state, 'new') <> 'mastered' AND p_next_state = 'mastered');

  v_new_graduated_at := CASE
    WHEN p_next_state = 'mastered' THEN COALESCE(v_graduated_at, p_assessed_at)
    ELSE NULL
  END;

  v_new_last_reviewed_at := CASE
    WHEN p_should_increment_review_counters THEN p_assessed_at
    ELSE NULL
  END;

  SELECT id INTO v_owned_group_id
  FROM public.learning_groups
  WHERE id = p_learning_group_id AND user_id = p_user_id
  FOR SHARE;

  -- The zone is only needed to derive a missing routine date or the review-day window.
  -- Validate it with a cast instead of scanning pg_timezone_names (reads tzdata on every call).
  IF p_routine_date IS NULL OR p_source = 'review' THEN
    SELECT timezone INTO v_zone
    FROM public.daily_routine_progress
    WHERE user_id = p_user_id
    ORDER BY local_date DESC, updated_at DESC
    LIMIT 1;

    IF v_zone IS NOT NULL THEN
      BEGIN
        PERFORM p_assessed_at AT TIME ZONE v_zone;
      EXCEPTION WHEN invalid_parameter_value THEN
        v_zone := NULL;
      END;
    END IF;
  END IF;
  v_zone := COALESCE(v_zone, 'UTC');

  v_routine_date := COALESCE(p_routine_date, ((p_assessed_at AT TIME ZONE v_zone) - INTERVAL '5 hours')::DATE);
  IF p_source = 'review' THEN
    v_day_start := (v_routine_date + TIME '05:00') AT TIME ZONE v_zone;
    v_day_end := ((v_routine_date + 1) + TIME '05:00') AT TIME ZONE v_zone;
    IF NOT EXISTS (
      SELECT 1 FROM public.review_events
      WHERE user_id = p_user_id
        AND vocabulary_item_id = p_vocabulary_item_id
        AND source = 'review'
        AND created_at >= v_day_start
        AND created_at < v_day_end
    ) THEN
      v_review_word_increment := 1;
    END IF;
  END IF;

  -- 1. Atomic UPSERT review_states
  INSERT INTO public.review_states (
    user_id,
    vocabulary_item_id,
    memory_state,
    review_count,
    lapse_count,
    last_reviewed_at,
    next_review_at,
    ease_factor,
    interval_days,
    last_result,
    last_elapsed_ms,
    last_assessed_at,
    graduated_at
  )
  VALUES (
    p_user_id,
    p_vocabulary_item_id,
    p_next_state,
    v_new_review_count,
    v_new_lapse_count,
    v_new_last_reviewed_at,
    p_next_review_at,
    p_ease_factor,
    p_interval_days,
    p_result,
    p_elapsed_ms,
    p_assessed_at,
    v_new_graduated_at
  )
  ON CONFLICT (user_id, vocabulary_item_id) DO UPDATE SET
    memory_state = EXCLUDED.memory_state,
    review_count = EXCLUDED.review_count,
    lapse_count = EXCLUDED.lapse_count,
    last_reviewed_at = COALESCE(EXCLUDED.last_reviewed_at, public.review_states.last_reviewed_at),
    next_review_at = EXCLUDED.next_review_at,
    ease_factor = EXCLUDED.ease_factor,
    interval_days = EXCLUDED.interval_days,
    last_result = EXCLUDED.last_result,
    last_elapsed_ms = EXCLUDED.last_elapsed_ms,
    last_assessed_at = EXCLUDED.last_assessed_at,
    graduated_at = EXCLUDED.graduated_at;

  -- 2. Atomic INSERT review_events audit log
  INSERT INTO public.review_events (
    id,
    user_id,
    vocabulary_item_id,
    learning_group_id,
    source,
    was_correct,
    elapsed_ms,
    previous_state,
    next_state,
    next_review_at,
    created_at
  )
  VALUES (
    v_new_event_id,
    p_user_id,
    p_vocabulary_item_id,
    v_owned_group_id,
    p_source,
    p_was_correct,
    p_elapsed_ms,
    v_current_state,
    p_next_state,
    p_next_review_at,
    p_assessed_at
  );

  -- 3. Atomic UPSERT daily_user_statistics
  INSERT INTO public.daily_user_statistics (
    user_id,
    date_key,
    review_word_count,
    attempt_count,
    correct_count,
    updated_at
  )
  VALUES (
    p_user_id,
    v_routine_date,
    v_review_word_increment,
    1,
    CASE WHEN p_was_correct THEN 1 ELSE 0 END,
    NOW()
  )
  ON CONFLICT (user_id, date_key) DO UPDATE SET
    review_word_count = public.daily_user_statistics.review_word_count + EXCLUDED.review_word_count,
    attempt_count = public.daily_user_statistics.attempt_count + 1,
    correct_count = public.daily_user_statistics.correct_count + (CASE WHEN p_was_correct THEN 1 ELSE 0 END),
    updated_at = NOW();

  RETURN jsonb_build_object(
    'success', true,
    'ignored', false,
    'memory_state', p_next_state,
    'next_review_at', p_next_review_at,
    'graduated', v_is_graduated,
    'transition', jsonb_build_object(
      'from', v_current_state,
      'to', p_next_state,
      'source', p_source,
      'result', p_result,
      'graduated', v_is_graduated,
      'nextReviewAt', p_next_review_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_review_attempt_atomic(
  TEXT, UUID, UUID, TEXT, BOOLEAN, INTEGER, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, REAL, INTEGER, DATE, TIMESTAMPTZ
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_review_attempt_atomic(
  TEXT, UUID, UUID, TEXT, BOOLEAN, INTEGER, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, REAL, INTEGER, DATE, TIMESTAMPTZ
) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_review_attempt_atomic(
  TEXT, UUID, UUID, TEXT, BOOLEAN, INTEGER, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, REAL, INTEGER, DATE, TIMESTAMPTZ
) TO service_role;
