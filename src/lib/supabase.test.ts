import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatAuthErrorFeedback } from './authErrors';

const storageKey = 'lumina.localAuth.session';
const session = () => ({
  access_token: 'test-token',
  refresh_token: 'test-refresh',
  expires_at: Date.now() / 1000 + 3600,
  user: { id: 'alice' },
});
let map: Map<string, string>;
beforeEach(() => {
  vi.resetModules();
  window.history.replaceState(null, '', '/');
  window.sessionStorage.clear();
  map = new Map([[storageKey, JSON.stringify(session())]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
  window.sessionStorage.clear();
});

describe('session recovery', () => {
  it('retains a valid session on network failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const { supabase } = await import('./supabase');
    const result = await supabase.auth.getSession();
    expect(result.data.session?.user.id).toBe('alice');
    expect(map.has(storageKey)).toBe(true);
  });
  it('retains a session during a server outage', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 503 })));
    const { supabase } = await import('./supabase');
    expect((await supabase.auth.getSession()).data.session?.user.id).toBe('alice');
  });
  it('removes a session only on an authoritative authentication rejection', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })));
    const { supabase } = await import('./supabase');
    expect((await supabase.auth.getSession()).data.session).toBeNull();
    expect(map.has(storageKey)).toBe(false);
  });
  it('deduplicates parallel validation and preserves the refresh token', async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(async () => new Response(JSON.stringify({ session: { ...session(), refresh_token: '' } })));
    vi.stubGlobal('fetch', fetcher);
    const { supabase } = await import('./supabase');
    await Promise.all([supabase.auth.getSession(), supabase.auth.getSession()]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await supabase.auth.getSession()).data.session?.refresh_token).toBe('test-refresh');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('refreshes an expired cloud session', async () => {
    map.set(storageKey, JSON.stringify({ ...session(), expires_at: Date.now() / 1000 - 10 }));
    vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...session(), access_token: 'renewed' })));
    vi.stubGlobal('fetch', fetcher);
    const { supabase } = await import('./supabase');
    expect((await supabase.auth.getSession()).data.session?.access_token).toBe('renewed');
    expect(fetcher.mock.calls[0][0]).toContain('grant_type=refresh_token');
  });
  it('refreshes an expired stored session before the first REST request', async () => {
    map.set(storageKey, JSON.stringify({ ...session(), access_token: 'stale', expires_at: Date.now() / 1000 - 10 }));
    vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
    const fetcher = vi
      .fn()
      .mockImplementation(async (input: string) =>
        input.includes('grant_type=refresh_token')
          ? new Response(JSON.stringify({ ...session(), access_token: 'renewed' }))
          : new Response('[]', { headers: { 'Content-Type': 'application/json' } }),
      );
    vi.stubGlobal('fetch', fetcher);
    const { supabase } = await import('./supabase');
    const { error } = await supabase.from('user_settings').select('user_id');
    expect(error).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [restUrl, restInit] = fetcher.mock.calls[1] as [string, RequestInit];
    expect(restUrl).toContain('/rest/v1/user_settings');
    expect(new Headers(restInit.headers).get('Authorization')).toBe('Bearer renewed');
  });
  it('sends a still-valid session token without an extra auth round trip', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
    const fetcher = vi.fn().mockResolvedValue(new Response('[]', { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetcher);
    const { supabase } = await import('./supabase');
    await supabase.from('user_settings').select('user_id');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(new Headers((fetcher.mock.calls[0] as [string, RequestInit])[1].headers).get('Authorization')).toBe(
      'Bearer test-token',
    );
  });
  it('adopts a token another tab already refreshed instead of sending the expired one', async () => {
    map.set(storageKey, JSON.stringify({ ...session(), access_token: 'stale', expires_at: Date.now() / 1000 - 10 }));
    vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
    const fetcher = vi.fn().mockResolvedValue(new Response('[]', { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetcher);
    const { supabase } = await import('./supabase');
    map.set(storageKey, JSON.stringify({ ...session(), access_token: 'other-tab' }));
    await supabase.from('user_settings').select('user_id');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(new Headers((fetcher.mock.calls[0] as [string, RequestInit])[1].headers).get('Authorization')).toBe(
      'Bearer other-tab',
    );
  });
  it('does not retry a failing refresh for every request in a burst', async () => {
    map.set(storageKey, JSON.stringify({ ...session(), expires_at: Date.now() / 1000 - 10 }));
    vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
    const fetcher = vi
      .fn()
      .mockImplementation(async (input: string) =>
        input.includes('grant_type=refresh_token')
          ? new Response('{}', { status: 503 })
          : new Response('[]', { headers: { 'Content-Type': 'application/json' } }),
      );
    vi.stubGlobal('fetch', fetcher);
    const { supabase } = await import('./supabase');
    await supabase.from('user_settings').select('user_id');
    await Promise.all([1, 2, 3].map(() => supabase.from('user_settings').select('user_id')));
    const refreshCalls = fetcher.mock.calls.filter(([input]) => String(input).includes('grant_type=refresh_token'));
    expect(refreshCalls).toHaveLength(1);
  });
  it('derives expires_at from expires_in so a signed-in session survives a reload', async () => {
    map.clear();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ session: { access_token: 't', expires_in: 3600, user: { id: 'alice' } } })),
        ),
    );
    const { supabase } = await import('./supabase');
    await supabase.auth.signInWithPassword({ email: 'a@example.com', password: 'not-a-real-password' });
    const stored = JSON.parse(map.get(storageKey) ?? '{}') as { expires_at?: number };
    expect(stored.expires_at).toBeGreaterThan(Date.now() / 1000 + 3000);
  });
  it('handles registration requiring email confirmation without a session', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ session: null, user: { id: 'pending' } }))),
    );
    const { supabase } = await import('./supabase');
    const result = await supabase.auth.signUp({ email: 'test@example.com', password: 'not-a-real-password' });
    expect(result.error).toBeNull();
    expect(result.data.session).toBeNull();
  });
});

describe('password reset', () => {
  it('validates implicit recovery tokens, clears the URL, and uses the recovery bearer to update the password', async () => {
    window.history.replaceState(
      null,
      '',
      '/auth?next=%2Fapp%2Fhome#access_token=recovered&refresh_token=renew&type=recovery',
    );
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ session: { ...session(), access_token: 'recovered', refresh_token: '' } }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetcher);
    const { supabase } = await import('./supabase');
    const listener = vi.fn();
    supabase.auth.onAuthStateChange(listener);

    expect((await supabase.auth.getSession()).data.session?.refresh_token).toBe('renew');
    expect(listener).toHaveBeenCalledWith('PASSWORD_RECOVERY', expect.objectContaining({ access_token: 'recovered' }));
    expect(location.search).toBe('?next=%2Fapp%2Fhome');
    expect(location.hash).toBe('');
    expect(fetcher.mock.calls[0]).toEqual([
      expect.stringContaining('/api/auth/session'),
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer recovered' }) }),
    ]);
    expect((await supabase.auth.updateUser({ password: 'updated-password' })).error).toBeNull();
    expect(fetcher.mock.calls[1]).toEqual([
      expect.stringContaining('/api/auth/update-password'),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer recovered' }),
        body: JSON.stringify({ password: 'updated-password' }),
      }),
    ]);
  });

  it('sends the redirect and PKCE challenge, then exchanges the callback code once', async () => {
    map.clear();
    vi.stubGlobal('crypto', webcrypto);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ session: { ...session(), access_token: 'exchanged' } }));
    vi.stubGlobal('fetch', fetcher);
    const { supabase } = await import('./supabase');
    const redirectTo = 'https://lumina.college/auth';
    expect((await supabase.auth.resetPasswordForEmail('user@example.com', { redirectTo })).error).toBeNull();
    const request = JSON.parse(fetcher.mock.calls[0][1].body);
    const verifier = map.get('lumina.localAuth.recoveryVerifier')!;
    expect(request).toEqual({
      email: 'user@example.com',
      redirectTo,
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    window.history.replaceState(null, '', '/auth?code=received-code');
    const listener = vi.fn();
    supabase.auth.onAuthStateChange(listener);
    const [first, second] = await Promise.all([supabase.auth.getSession(), supabase.auth.getSession()]);
    expect(first).toEqual(second);
    expect(listener).toHaveBeenCalledWith('PASSWORD_RECOVERY', expect.objectContaining({ access_token: 'exchanged' }));
    expect(location.search).toBe('');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toContain('/api/auth/recovery-exchange');
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ code: 'received-code', codeVerifier: verifier });
    expect(map.has('lumina.localAuth.recoveryVerifier')).toBe(false);
  });

  it('rejects an expired callback without replacing an existing session or leaving its credentials in the URL', async () => {
    window.history.replaceState(null, '', '/auth#access_token=expired&refresh_token=expired&type=recovery');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 401 })));
    const { supabase } = await import('./supabase');
    const result = await supabase.auth.getSession();
    expect(result.error).toMatchObject({ code: 'invalid_recovery_link' });
    expect(result.data.session?.access_token).toBe('test-token');
    expect(location.hash).toBe('');
  });
});

describe('sign-in feedback', () => {
  it.each([
    ['invalid_credentials', '邮箱或密码错误'],
    ['email_not_confirmed', '邮箱尚未验证'],
    ['rate_limited', '尝试次数过多'],
  ])('preserves and translates API error code %s', async (code, message) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: '登录失败', code }, { status: 401 })));
    const { supabase } = await import('./supabase');
    const { error } = await supabase.auth.signInWithPassword({ email: 'user@example.com', password: 'wrong' });
    expect(error).toMatchObject({ code });
    expect(formatAuthErrorFeedback(error)).toContain(message);
  });
});
