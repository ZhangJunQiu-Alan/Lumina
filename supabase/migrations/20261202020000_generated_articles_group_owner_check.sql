-- learning_group_id is unique, so an article row pointing at someone else's group would
-- block that group's owner from ever saving their article. Writes must reference a group
-- the caller owns.
DROP POLICY IF EXISTS "generated_articles_owner_insert" ON public.generated_articles;
DROP POLICY IF EXISTS "generated_articles_owner_update" ON public.generated_articles;

CREATE POLICY "generated_articles_owner_insert" ON public.generated_articles
  FOR INSERT TO authenticated WITH CHECK (
    (SELECT auth.uid())::text = user_id
    AND EXISTS (
      SELECT 1
      FROM learning_groups lg
      WHERE lg.id = generated_articles.learning_group_id
        AND lg.user_id = (SELECT auth.uid())::text
    )
  );
CREATE POLICY "generated_articles_owner_update" ON public.generated_articles
  FOR UPDATE TO authenticated USING ((SELECT auth.uid())::text = user_id) WITH CHECK (
    (SELECT auth.uid())::text = user_id
    AND EXISTS (
      SELECT 1
      FROM learning_groups lg
      WHERE lg.id = generated_articles.learning_group_id
        AND lg.user_id = (SELECT auth.uid())::text
    )
  );
