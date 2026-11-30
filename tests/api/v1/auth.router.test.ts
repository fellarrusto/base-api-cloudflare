import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { auth, call } from '../helpers';
import { apiToken, installProvider, someone } from '../oidc-helpers';

const URL = '/api/v1/auth';

beforeAll(installProvider);
afterAll(() => vi.restoreAllMocks());

describe('auth router', () => {
  it('me creates the user at the first sign-in with the provider, then finds the same one', async () => {
    const identity = someone({ name: 'Mario Rossi' });

    const first = await call(`${URL}/me`, { headers: await apiToken(identity) });
    const again = await call(`${URL}/me`, { headers: await apiToken(identity) });

    expect(first.status).toBe(200);
    const user = await first.json<Record<string, unknown>>();
    expect(user).toMatchObject({ subject: identity.sub, email: identity.email, name: 'Mario Rossi', roles: ['user'], active_services: [] });
    expect((await again.json<{ id: string }>()).id).toBe(user.id);
  });

  it('me without a name in the token uses the email', async () => {
    const identity = someone({ name: undefined });

    const user = await (await call(`${URL}/me`, { headers: await apiToken(identity) })).json<{ name: string }>();

    expect(user.name).toBe(identity.email);
  });

  it('me refuses an email the provider did not verify', async () => {
    const response = await call(`${URL}/me`, { headers: await apiToken(someone({ email_verified: false })) });

    expect(response.status).toBe(401);
  });

  it('me returns the mock user of a mock token', async () => {
    const response = await call(`${URL}/me`, { headers: auth('mock-editor', 'editor') });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: 'mock-editor', roles: ['editor'] });
  });

  it('me requires a token', async () => {
    const response = await call(`${URL}/me`);

    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe('Bearer');
  });

  it('me rejects a malformed token with 401, not 500', async () => {
    const response = await call(`${URL}/me`, { headers: { Authorization: 'Bearer not-a-jwt' } });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'UnauthorizedError', message: 'Invalid token format' });
  });

  it('me answers 502 when the sign-in is not configured', async () => {
    const response = await call(`${URL}/me`, { headers: await apiToken(someone()) }, { OIDC_ISSUER: '' });

    expect(response.status).toBe(502);
  });
});
