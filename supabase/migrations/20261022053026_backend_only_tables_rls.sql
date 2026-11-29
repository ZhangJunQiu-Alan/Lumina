-- Audio cache access belongs to the backend, never to browser database clients.
ALTER TABLE public.example_audio_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.example_audio_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.example_audio_cache TO service_role;

-- Local authentication uses the table owner through a direct database connection.
ALTER TABLE IF EXISTS public.app_users ENABLE ROW LEVEL SECURITY;
