-- Supabase's default privileges grant EXECUTE on every new public function to anon and
-- authenticated explicitly, so the earlier `REVOKE ALL ... FROM PUBLIC` left these
-- functions callable by anyone holding the public anon key through /rest/v1/rpc.

-- Backend-only: called by the API with the service role.
REVOKE ALL ON FUNCTION public.persist_vocabulary_entries(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_ielts_reading_attempt(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER, INTEGER, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_ielts_listening_attempt(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER, INTEGER, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_vocabulary_lookup_miss(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_vocabulary_entries(JSONB, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_ielts_reading_attempt(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER, INTEGER, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_ielts_listening_attempt(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER, INTEGER, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_vocabulary_lookup_miss(TEXT, TEXT, TEXT) TO service_role;
ALTER FUNCTION public.record_vocabulary_lookup_miss(TEXT, TEXT, TEXT) SET search_path = public;

-- Trigger functions and their helper run as the table owner; no client calls them.
REVOKE ALL ON FUNCTION public.review_at_local_nine(TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.normalize_review_morning() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.remove_learned_saved_word() FROM PUBLIC, anon, authenticated;

-- Signed-in clients only; both already check auth.uid() against the target user.
REVOKE ALL ON FUNCTION public.create_learning_group_exclusive(TEXT, TEXT, TEXT, TEXT, UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_learning_group_word_progress(UUID, UUID[], TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;

-- official_next_batch is SECURITY DEFINER and trusted p_user_id blindly, so any caller
-- could read which words another user has learned. Require the caller to be that user
-- (or the service role), like create_learning_group_exclusive does.
CREATE OR REPLACE FUNCTION public.official_next_batch(
  p_user_id TEXT,
  p_library_id TEXT,
  p_mode TEXT DEFAULT 'sequential',
  p_limit INT DEFAULT 30
)
RETURNS TABLE (word TEXT, word_position INT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF COALESCE((SELECT auth.role()), '') <> 'service_role'
     AND (SELECT auth.uid())::TEXT IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'authenticated user does not match p_user_id' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH learned AS (
    SELECT lower(btrim(vi.word)) AS word_key
    FROM learning_group_words gw
    JOIN learning_groups g    ON g.id  = gw.learning_group_id
    JOIN vocabulary_items  vi ON vi.id = gw.vocabulary_item_id
    WHERE g.user_id     = p_user_id
      AND g.source_type = 'system'
      AND g.library_id  = p_library_id
    UNION
    SELECT lower(btrim(vi.word)) AS word_key
    FROM review_states    rs
    JOIN vocabulary_items vi ON vi.id = rs.vocabulary_item_id
    WHERE rs.user_id      = p_user_id
      AND rs.memory_state <> 'new'
  )
  SELECT ov.word, ov.position AS word_position
  FROM official_vocab ov
  WHERE ov.library_id = p_library_id
    AND NOT EXISTS (SELECT 1 FROM learned l WHERE l.word_key = ov.word_key)
  ORDER BY
    CASE WHEN p_mode = 'shuffle' THEN NULL ELSE ov.position END ASC,
    CASE WHEN p_mode = 'shuffle' THEN random() ELSE NULL END ASC
  LIMIT GREATEST(COALESCE(p_limit, 30), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.official_next_batch(TEXT, TEXT, TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.official_next_batch(TEXT, TEXT, TEXT, INT) TO authenticated, service_role;

ALTER FUNCTION public.learning_group_library_key(TEXT, TEXT) SET search_path = pg_catalog;

-- Functions created by future migrations are no longer callable by anon unless granted.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;
