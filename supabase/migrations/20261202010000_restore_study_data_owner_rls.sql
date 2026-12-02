-- Production still carried the initial `public_all` policies (USING true WITH CHECK true)
-- on these five tables, and the owner policies from 20260415010000_auth_routing_rls were
-- missing, so anyone holding the public anon key could read, change or delete every
-- user's study data. Restore owner-only access; the API keeps full access as service_role.

DROP POLICY IF EXISTS "public_all" ON public.learning_groups;
DROP POLICY IF EXISTS "public_all" ON public.learning_group_words;
DROP POLICY IF EXISTS "public_all" ON public.review_states;
DROP POLICY IF EXISTS "public_all" ON public.review_events;
DROP POLICY IF EXISTS "public_all" ON public.generated_articles;

DROP POLICY IF EXISTS "learning_groups_owner_select" ON public.learning_groups;
DROP POLICY IF EXISTS "learning_groups_owner_insert" ON public.learning_groups;
DROP POLICY IF EXISTS "learning_groups_owner_update" ON public.learning_groups;
DROP POLICY IF EXISTS "learning_groups_owner_delete" ON public.learning_groups;
CREATE POLICY "learning_groups_owner_select" ON public.learning_groups
  FOR SELECT TO authenticated USING ((SELECT auth.uid())::text = user_id);
CREATE POLICY "learning_groups_owner_insert" ON public.learning_groups
  FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid())::text = user_id);
CREATE POLICY "learning_groups_owner_update" ON public.learning_groups
  FOR UPDATE TO authenticated USING ((SELECT auth.uid())::text = user_id) WITH CHECK ((SELECT auth.uid())::text = user_id);
CREATE POLICY "learning_groups_owner_delete" ON public.learning_groups
  FOR DELETE TO authenticated USING ((SELECT auth.uid())::text = user_id);

DROP POLICY IF EXISTS "learning_group_words_owner_select" ON public.learning_group_words;
DROP POLICY IF EXISTS "learning_group_words_owner_insert" ON public.learning_group_words;
DROP POLICY IF EXISTS "learning_group_words_owner_update" ON public.learning_group_words;
DROP POLICY IF EXISTS "learning_group_words_owner_delete" ON public.learning_group_words;
CREATE POLICY "learning_group_words_owner_select" ON public.learning_group_words
  FOR SELECT TO authenticated USING (EXISTS (
      SELECT 1
      FROM learning_groups lg
      WHERE lg.id = learning_group_words.learning_group_id
        AND lg.user_id = (SELECT auth.uid())::text
    ));
CREATE POLICY "learning_group_words_owner_insert" ON public.learning_group_words
  FOR INSERT TO authenticated WITH CHECK (EXISTS (
      SELECT 1
      FROM learning_groups lg
      WHERE lg.id = learning_group_words.learning_group_id
        AND lg.user_id = (SELECT auth.uid())::text
    ));
CREATE POLICY "learning_group_words_owner_update" ON public.learning_group_words
  FOR UPDATE TO authenticated USING (EXISTS (
      SELECT 1
      FROM learning_groups lg
      WHERE lg.id = learning_group_words.learning_group_id
        AND lg.user_id = (SELECT auth.uid())::text
    )) WITH CHECK (EXISTS (
      SELECT 1
      FROM learning_groups lg
      WHERE lg.id = learning_group_words.learning_group_id
        AND lg.user_id = (SELECT auth.uid())::text
    ));
CREATE POLICY "learning_group_words_owner_delete" ON public.learning_group_words
  FOR DELETE TO authenticated USING (EXISTS (
      SELECT 1
      FROM learning_groups lg
      WHERE lg.id = learning_group_words.learning_group_id
        AND lg.user_id = (SELECT auth.uid())::text
    ));

DROP POLICY IF EXISTS "review_states_owner_select" ON public.review_states;
DROP POLICY IF EXISTS "review_states_owner_insert" ON public.review_states;
DROP POLICY IF EXISTS "review_states_owner_update" ON public.review_states;
DROP POLICY IF EXISTS "review_states_owner_delete" ON public.review_states;
CREATE POLICY "review_states_owner_select" ON public.review_states
  FOR SELECT TO authenticated USING ((SELECT auth.uid())::text = user_id);
CREATE POLICY "review_states_owner_insert" ON public.review_states
  FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid())::text = user_id);
CREATE POLICY "review_states_owner_update" ON public.review_states
  FOR UPDATE TO authenticated USING ((SELECT auth.uid())::text = user_id) WITH CHECK ((SELECT auth.uid())::text = user_id);
CREATE POLICY "review_states_owner_delete" ON public.review_states
  FOR DELETE TO authenticated USING ((SELECT auth.uid())::text = user_id);

DROP POLICY IF EXISTS "review_events_owner_select" ON public.review_events;
DROP POLICY IF EXISTS "review_events_owner_insert" ON public.review_events;
DROP POLICY IF EXISTS "review_events_owner_update" ON public.review_events;
DROP POLICY IF EXISTS "review_events_owner_delete" ON public.review_events;
CREATE POLICY "review_events_owner_select" ON public.review_events
  FOR SELECT TO authenticated USING ((SELECT auth.uid())::text = user_id);
CREATE POLICY "review_events_owner_insert" ON public.review_events
  FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid())::text = user_id);
CREATE POLICY "review_events_owner_update" ON public.review_events
  FOR UPDATE TO authenticated USING ((SELECT auth.uid())::text = user_id) WITH CHECK ((SELECT auth.uid())::text = user_id);
CREATE POLICY "review_events_owner_delete" ON public.review_events
  FOR DELETE TO authenticated USING ((SELECT auth.uid())::text = user_id);

DROP POLICY IF EXISTS "generated_articles_owner_select" ON public.generated_articles;
DROP POLICY IF EXISTS "generated_articles_owner_insert" ON public.generated_articles;
DROP POLICY IF EXISTS "generated_articles_owner_update" ON public.generated_articles;
DROP POLICY IF EXISTS "generated_articles_owner_delete" ON public.generated_articles;
CREATE POLICY "generated_articles_owner_select" ON public.generated_articles
  FOR SELECT TO authenticated USING ((SELECT auth.uid())::text = user_id);
CREATE POLICY "generated_articles_owner_insert" ON public.generated_articles
  FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid())::text = user_id);
CREATE POLICY "generated_articles_owner_update" ON public.generated_articles
  FOR UPDATE TO authenticated USING ((SELECT auth.uid())::text = user_id) WITH CHECK ((SELECT auth.uid())::text = user_id);
CREATE POLICY "generated_articles_owner_delete" ON public.generated_articles
  FOR DELETE TO authenticated USING ((SELECT auth.uid())::text = user_id);

-- Signed-out clients never touch study data.
REVOKE ALL ON TABLE public.learning_groups, public.learning_group_words, public.review_states, public.review_events, public.generated_articles FROM anon;
