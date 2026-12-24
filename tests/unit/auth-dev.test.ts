// api/auth-dev mints a session for any email, so these tests pin its gate:
// never reachable on a production deployment, and secret-protected elsewhere.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { sql, createAccessToken } = vi.hoisted(() => ({
  sql: vi.fn(),
  createAccessToken: vi.fn(),
}));
vi.mock('../../api/_shared/db', () => ({ sql }));
vi.mock('../../api/_shared/jwt', () => ({ createAccessToken }));

import handler from '../../api/auth-dev';

const SECRET = 'test-dev-secret';

function request(secret?: string, method = 'POST') {
  return new Request('http://localhost/api/auth-dev', {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(secret !== undefined && { 'x-premeet-dev-secret': secret }),
    },
    body: method === 'POST' ? JSON.stringify({ email: 'dev@premeet.test' }) : undefined,
  });
}

async function expectClosed(req: Request) {
  const res = await handler(req);
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'Not found' });
  expect(sql).not.toHaveBeenCalled();
  expect(createAccessToken).not.toHaveBeenCalled();
}

describe('auth-dev gate', () => {
  beforeEach(() => {
    sql.mockReset().mockResolvedValue([
      { id: 'user-1', email: 'dev@premeet.test', subscription_tier: 'free' },
    ]);
    createAccessToken.mockReset().mockResolvedValue('dev-token');
    vi.stubEnv('VERCEL_ENV', 'development');
    vi.stubEnv('PREMEET_DEV_AUTH', '1');
    vi.stubEnv('PREMEET_DEV_AUTH_SECRET', SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(['POST', 'GET'])('is closed to %s in production even with the flag and correct secret', async (method) => {
    vi.stubEnv('VERCEL_ENV', 'production');
    await expectClosed(request(SECRET, method));
  });

  it('is closed when VERCEL_ENV is missing and only the old flag is set', async () => {
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('PREMEET_DEV_AUTH_SECRET', '');
    await expectClosed(request());
    await expectClosed(request(''));
  });

  it('is closed on preview deployments without the correct secret', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    await expectClosed(request());
    await expectClosed(request('wrong'));
  });

  it('is closed when the flag is off', async () => {
    vi.stubEnv('PREMEET_DEV_AUTH', '');
    await expectClosed(request(SECRET));
  });

  it('still issues a token in local development with the flag and secret', async () => {
    const res = await handler(request(SECRET));
    expect(res.status).toBe(200);
    expect((await res.json()).accessToken).toBe('dev-token');
  });
});
