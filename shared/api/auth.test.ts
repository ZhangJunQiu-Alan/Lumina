import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server/supabase.ts', () => ({ supabaseAdmin: {} }));
vi.mock('../server/localAuth.ts', () => ({ isLocalAuthEnabled: () => false }));

const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.resetModules();
  fetcher.mockReset();
  vi.stubGlobal('fetch', fetcher);
  vi.stubEnv('SUPABASE_URL', 'https://test.supabase.co');
  vi.stubEnv('SUPABASE_ANON_KEY', 'test-key');
  vi.stubEnv('APP_ORIGIN', 'https://configured.example');
  vi.stubEnv('LUMINA_APP_ORIGINS', '*');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function post(path: string, body: object, origin?: string) {
  const { authRouter } = await import('./routes/auth');
  return authRouter.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(body),
  });
}

describe('password recovery API', () => {
  it.each(['https://lumina.college', 'http://localhost:3000', 'https://configured.example'])(
    'sends the validated redirect and challenge to GoTrue for %s',
    async (origin) => {
      fetcher.mockResolvedValueOnce(Response.json({}));
      const redirectTo = `${origin}/auth?next=%2Fapp%2Fhome`;
      const codeChallenge = 'A'.repeat(43);
      const response = await post('/reset-password', { email: 'user@example.com', redirectTo, codeChallenge }, origin);
      expect(response.status).toBe(200);
      const [input, init] = fetcher.mock.calls[0];
      const url = new URL(String(input));
      expect(url.pathname).toBe('/auth/v1/recover');
      expect(url.searchParams.get('redirect_to')).toBe(redirectTo);
      expect(JSON.parse(String(init?.body))).toEqual({
        email: 'user@example.com',
        code_challenge: codeChallenge,
        code_challenge_method: 's256',
      });
    },
  );

  it.each([
    'https://evil.example/auth',
    'https://lumina.college.evil.example/auth',
    'https://lumina.college/other',
    'https://lumina.college@evil.example/auth',
    'http://localhost:3000/auth',
  ])('rejects invalid, untrusted, or cross-origin redirects (%s)', async (redirectTo) => {
    const response = await post('/reset-password', { email: 'user@example.com', redirectTo }, 'https://lumina.college');
    expect(response.status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('exchanges the recovery code and verifier with GoTrue', async () => {
    const session = { access_token: 'recovery-token', user: { id: 'user1' } };
    fetcher.mockResolvedValueOnce(Response.json(session));
    const codeVerifier = 'A'.repeat(64);
    const response = await post('/recovery-exchange', { code: 'recovery-code', codeVerifier });
    expect(await response.json()).toEqual({ session });
    expect(String(fetcher.mock.calls[0][0])).toContain('/auth/v1/token?grant_type=pkce');
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
      auth_code: 'recovery-code',
      code_verifier: codeVerifier,
    });
  });
});

describe('sign-in API', () => {
  it.each([
    [400, { error_code: 'invalid_credentials' }, 401, 'invalid_credentials'],
    [400, { error_code: 'email_not_confirmed' }, 401, 'email_not_confirmed'],
    [400, { msg: 'Email not confirmed' }, 401, 'email_not_confirmed'],
    [429, { error_code: 'over_request_rate_limit' }, 429, 'rate_limited'],
    [503, {}, 502, 'authentication_failed'],
  ])('maps GoTrue HTTP %s and payload %j to %s', async (status, payload, expectedStatus, code) => {
    fetcher.mockResolvedValueOnce(Response.json(payload, { status }));
    const response = await post('/sign-in', { email: 'user@example.com', password: 'password' });
    expect(response.status).toBe(expectedStatus);
    expect(await response.json()).toMatchObject({ code });
  });
});
