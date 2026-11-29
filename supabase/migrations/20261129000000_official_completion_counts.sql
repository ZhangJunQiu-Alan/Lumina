-- Per-library count of official words the caller has stabilised (stable_recall or
-- mastered). Replaces a client loop that paged every stabilised review_state plus its
-- word through PostgREST just to produce at most one number per official library.
-- Matching is by word_key = lower(trim(word)), the same rule the client used.

CREATE INDEX IF NOT EXISTS official_vocab_word_key_idx ON official_vocab (word_key);

CREATE OR REPLACE FUNCTION public.official_completion_counts()
RETURNS TABLE (library_id TEXT, completed_count INTEGER)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT ov.library_id, COUNT(DISTINCT ov.word_key)::INTEGER AS completed_count
  FROM review_states rs
  JOIN vocabulary_items vi ON vi.id = rs.vocabulary_item_id
  JOIN official_vocab ov ON ov.word_key = lower(btrim(vi.word))
  WHERE rs.user_id = (SELECT auth.uid()::TEXT)
    AND rs.memory_state IN ('stable_recall', 'mastered')
  GROUP BY ov.library_id;
$$;

REVOKE ALL ON FUNCTION public.official_completion_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.official_completion_counts() TO authenticated;
