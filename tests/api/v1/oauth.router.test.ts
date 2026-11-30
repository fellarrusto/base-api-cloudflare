import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { auth, call } from '../helpers';
import {
  REDIRECT,
  authorizationCode,
  authorizationRequest,
  consentFields,
  form,
  installProvider,
  pkce,
  providerCallback,
  registerClient,
  someone,
  startSignIn,
  tokensFor,
} from '../oidc-helpers';
import { jsonBody } from '../helpers';

beforeAll(installProvider);
afterAll(() => vi.restoreAllMocks());

describe('oauth router', () => {
  it('getProtectedResource points MCP clients to this authorization server', async () => {
    const response = await call('/.well-known/oauth-protected-resource');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ resource: 'http://test/mcp', authorization_servers: ['http://test'], scopes_supported: ['mcp'] });
  });

  it('getMcpProtectedResource answers at the path-specific location too', async () => {
    const response = await call('/.well-known/oauth-protected-resource/mcp');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ resource: 'http://test/mcp' });
  });

  it('getAuthorizationServer lists the endpoints and requires PKCE S256', async () => {
    const response = await call('/.well-known/oauth-authorization-server');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      issuer: 'http://test',
      authorization_endpoint: 'http://test/oauth/authorize',
      token_endpoint: 'http://test/oauth/token',
      registration_endpoint: 'http://test/oauth/register',
      code_challenge_methods_supported: ['S256'],
    });
  });

  it('registerClient registers a public client', async () => {
    const response = await call('/oauth/register', {
      method: 'POST',
      ...jsonBody({ client_name: 'Claude', redirect_uris: [REDIRECT, 'http://localhost:33418/callback'], token_endpoint_auth_method: 'none' }),
    });

    expect(response.status).toBe(201);
    const body = await response.json<Record<string, unknown>>();
    expect(body).toMatchObject({ client_name: 'Claude', token_endpoint_auth_method: 'none' });
    expect(body.client_secret).toBeUndefined();
  });

  it('registerClient gives a secret to a client that asks for one', async () => {
    const client = await registerClient({ token_endpoint_auth_method: 'client_secret_post' });
    expect(client.client_secret).toMatch(/^[0-9a-f]{64}$/);
  });

  it('registerClient refuses redirect URIs that could leak the code', async () => {
    for (const uri of ['http://evil.example/cb', 'javascript:alert(1)', 'https://claude.ai/cb#frag']) {
      const response = await call('/oauth/register', { method: 'POST', ...jsonBody({ redirect_uris: [uri] }) });
      expect(response.status).toBe(400);
      expect((await response.json<{ error: string }>()).error).toBe('invalid_redirect_uri');
    }
  });

  it('authorize sends the browser to the provider with its own PKCE, nonce and a state bound to a cookie', async () => {
    const client = await registerClient();
    const { challenge } = await pkce();

    const { provider, cookie } = await startSignIn(authorizationRequest(client.client_id, challenge));

    expect(provider.origin + provider.pathname).toBe('https://idp.test/authorize');
    expect(provider.searchParams.get('client_id')).toBe('mcp-test');
    expect(provider.searchParams.get('redirect_uri')).toBe('http://test/oauth/callback');
    expect(provider.searchParams.get('code_challenge')).not.toBe(challenge);
    expect(provider.searchParams.get('nonce')).toMatch(/^[0-9a-f]{32}$/);
    expect(cookie).toBe(`oauth_state=${provider.searchParams.get('state')}`);
  });

  it('authorize without PKCE goes back to the client with an error', async () => {
    const client = await registerClient();
    const query = new URLSearchParams(authorizationRequest(client.client_id, '', { code_challenge_method: 'plain' }));

    const response = await call(`/oauth/authorize?${query}`, { redirect: 'manual' });

    const target = new URL(response.headers.get('Location') ?? '');
    expect(target.origin + target.pathname).toBe(REDIRECT);
    expect(target.searchParams.get('error')).toBe('invalid_request');
    expect(target.searchParams.get('state')).toBe('client-state');
  });

  it('authorize never redirects to an unregistered URI', async () => {
    const client = await registerClient();
    const { challenge } = await pkce();
    const query = new URLSearchParams(authorizationRequest(client.client_id, challenge, { redirect_uri: 'https://evil.example/cb' }));

    const response = await call(`/oauth/authorize?${query}`, { redirect: 'manual' });

    expect(response.status).toBe(400);
    expect(response.headers.get('Location')).toBeNull();
  });

  it('authorize answers 502 when the sign-in provider is not configured', async () => {
    const client = await registerClient();
    const { challenge } = await pkce();
    const query = new URLSearchParams(authorizationRequest(client.client_id, challenge));

    const response = await call(`/oauth/authorize?${query}`, { redirect: 'manual' }, { OIDC_ISSUER: '' });

    expect(response.status).toBe(502);
  });

  it('oauthCallback shows the consent page to the signed-in user, who is registered', async () => {
    const client = await registerClient({ client_name: 'Claude Desktop' });
    const { challenge } = await pkce();
    const identity = someone();
    const { provider, cookie } = await startSignIn(authorizationRequest(client.client_id, challenge));

    const page = await providerCallback(provider, identity, cookie);

    expect(page.status).toBe(200);
    expect(page.headers.get('X-Frame-Options')).toBe('DENY');
    const html = await page.text();
    expect(html).toContain('Claude Desktop');
    expect(html).toContain(identity.email);
    expect(html).toContain('claude.ai');
    expect(consentFields(html).csrf).toMatch(/^[0-9a-f]{64}$/);
  });

  it('oauthCallback refuses a sign-in started in another browser', async () => {
    const client = await registerClient();
    const { challenge } = await pkce();
    const { provider } = await startSignIn(authorizationRequest(client.client_id, challenge));

    const page = await providerCallback(provider, someone(), 'oauth_state=another-browser');

    expect(page.status).toBe(400);
    expect((await page.json<{ error: string }>()).error).toBe('invalid_request');
  });

  it('oauthCallback refuses an email the provider did not verify', async () => {
    const client = await registerClient();
    const { challenge } = await pkce();
    const { provider, cookie } = await startSignIn(authorizationRequest(client.client_id, challenge));

    const page = await providerCallback(provider, someone({ email_verified: false }), cookie);

    expect(page.status).toBe(401);
  });

  it('oauthCallback sends a cancelled sign-in back to the client as access_denied', async () => {
    const client = await registerClient();
    const { challenge } = await pkce();
    const { provider, cookie } = await startSignIn(authorizationRequest(client.client_id, challenge));
    const query = new URLSearchParams({ error: 'access_denied', state: provider.searchParams.get('state') ?? '' });

    const response = await call(`/oauth/callback?${query}`, { headers: { Cookie: cookie }, redirect: 'manual' });

    const target = new URL(response.headers.get('Location') ?? '');
    expect(target.origin + target.pathname).toBe(REDIRECT);
    expect(target.searchParams.get('error')).toBe('access_denied');
    expect(target.searchParams.get('state')).toBe('client-state');
  });

  it('consent approves once, with a code bound to the client state', async () => {
    const client = await registerClient();
    const { challenge } = await pkce();
    const { provider, cookie } = await startSignIn(authorizationRequest(client.client_id, challenge));
    const fields = consentFields(await (await providerCallback(provider, someone(), cookie)).text());

    const response = await call('/oauth/consent', form({ ...fields, decision: 'approve' }, { Cookie: cookie }));

    expect(response.status).toBe(302);
    const target = new URL(response.headers.get('Location') ?? '');
    expect(target.origin + target.pathname).toBe(REDIRECT);
    expect(target.searchParams.get('code')).toMatch(/^[0-9a-f]{64}$/);
    expect(target.searchParams.get('state')).toBe('client-state');
    expect((await call('/oauth/consent', form({ ...fields, decision: 'approve' }, { Cookie: cookie }))).status).toBe(400);
  });

  it('consent denied sends access_denied', async () => {
    const client = await registerClient();
    const { challenge } = await pkce();
    const { provider, cookie } = await startSignIn(authorizationRequest(client.client_id, challenge));
    const fields = consentFields(await (await providerCallback(provider, someone(), cookie)).text());

    const response = await call('/oauth/consent', form({ ...fields, decision: 'deny' }, { Cookie: cookie }));

    const target = new URL(response.headers.get('Location') ?? '');
    expect(target.searchParams.get('error')).toBe('access_denied');
    expect(target.searchParams.get('code')).toBeNull();
  });

  it('consent refuses a forged form or another browser', async () => {
    const client = await registerClient();
    const { challenge } = await pkce();
    const { provider, cookie } = await startSignIn(authorizationRequest(client.client_id, challenge));
    const fields = consentFields(await (await providerCallback(provider, someone(), cookie)).text());

    expect((await call('/oauth/consent', form({ ...fields, csrf: 'a'.repeat(64), decision: 'approve' }, { Cookie: cookie }))).status).toBe(400);
    expect((await call('/oauth/consent', form({ ...fields, decision: 'approve' }))).status).toBe(400);
    expect((await call('/oauth/consent', form({ ...fields, decision: 'maybe' }, { Cookie: cookie }))).status).toBe(422);
  });

  it('token exchanges a code once, only with the right verifier', async () => {
    const client = await registerClient();
    const { verifier, challenge } = await pkce();
    const code = await authorizationCode(someone(), client.client_id, challenge);
    const exchange = (codeVerifier: string) =>
      call('/oauth/token', form({ grant_type: 'authorization_code', code, code_verifier: codeVerifier, client_id: client.client_id, redirect_uri: REDIRECT }));

    const wrong = await exchange((await pkce()).verifier);
    expect(wrong.status).toBe(400);
    expect((await wrong.json<{ error: string }>()).error).toBe('invalid_grant');

    const ok = await exchange(verifier);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Cache-Control')).toBe('no-store');
    expect(await ok.json()).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'mcp' });

    expect((await exchange(verifier)).status).toBe(400);
  });

  it('token rotates the refresh token and closes the session if an old one comes back', async () => {
    const first = await tokensFor();
    const refresh = (token: string) => call('/oauth/token', form({ grant_type: 'refresh_token', refresh_token: token, client_id: first.client_id }));

    const second = await refresh(first.refresh_token);
    expect(second.status).toBe(200);
    const renewed = await second.json<{ refresh_token: string }>();
    expect(renewed.refresh_token).not.toBe(first.refresh_token);

    expect((await refresh(first.refresh_token)).status).toBe(400);
    // Reuse of a rotated token revokes the newer one too
    expect((await refresh(renewed.refresh_token)).status).toBe(400);
  });

  it('token checks the secret of a confidential client', async () => {
    const client = await registerClient({ token_endpoint_auth_method: 'client_secret_basic' });
    const { verifier, challenge } = await pkce();
    const code = await authorizationCode(someone(), client.client_id, challenge);
    const fields = { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT };

    const wrong = await call('/oauth/token', form(fields, { Authorization: `Basic ${btoa(`${client.client_id}:wrong`)}` }));
    expect(wrong.status).toBe(401);
    expect((await wrong.json<{ error: string }>()).error).toBe('invalid_client');

    const ok = await call('/oauth/token', form(fields, { Authorization: `Basic ${btoa(`${client.client_id}:${client.client_secret}`)}` }));
    expect(ok.status).toBe(200);
  });

  it('token refuses an unknown grant type', async () => {
    const client = await registerClient();
    const response = await call('/oauth/token', form({ grant_type: 'password', client_id: client.client_id }));
    expect((await response.json<{ error: string }>()).error).toBe('unsupported_grant_type');
  });

  it('token: the same provider identity signs in as the same user, and an email registered elsewhere is linked', async () => {
    const identity = someone();
    const whoami = async (accessToken: string) => {
      const response = await call('/mcp', { method: 'POST', ...jsonBody({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami' } }, { Authorization: `Bearer ${accessToken}` }) });
      return (await response.json<{ result: { structuredContent: { id: string; email: string } } }>()).result.structuredContent;
    };

    const first = await whoami((await tokensFor(identity)).access_token);
    const again = await whoami((await tokensFor(identity)).access_token);
    expect(again.id).toBe(first.id);

    // Registered through the API's own provider (mock token), then signed in to MCP with the same email
    const registered = await (await call('/api/v1/auth/register', { method: 'POST', ...jsonBody({ name: 'Anna' }, auth('anna-subject')) })).json<{ id: string; email: string }>();
    const linked = await whoami((await tokensFor(someone({ email: registered.email }))).access_token);
    expect(linked.id).toBe(registered.id);
  });
});
