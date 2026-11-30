import { expect, vi } from 'vitest';
import { pkceChallenge, toBase64Url } from '../../src/core/crypto';
import { call, jsonBody, uniqueId } from './helpers';

/**
 * A fake OpenID Connect provider at OIDC_ISSUER (https://idp.test, see
 * vitest.config.mts) and the whole MCP authorization flow against it.
 * Real RS256 id_tokens, signed by a key made here; fetch is stubbed only for
 * the provider's URLs.
 */

const ISSUER = 'https://idp.test';
const CLIENT_ID = 'mcp-test';
const KID = 'idp-key';
export const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

export interface ProviderIdentity {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
}

interface PendingCode {
  identity: ProviderIdentity;
  nonce: string;
  challenge: string;
}

const codes = new Map<string, PendingCode>();
let signingKey: CryptoKey | undefined;

/** Install the fake provider. Call in beforeAll; vi.restoreAllMocks() in afterAll. */
export async function installProvider(): Promise<void> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  signingKey = pair.privateKey;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` });
    }
    if (url === `${ISSUER}/jwks`) return Response.json({ keys: [{ ...jwk, kid: KID }] }, { headers: { 'cache-control': 'max-age=600' } });
    if (url === `${ISSUER}/token`) return await tokenEndpoint(new URLSearchParams(String(init?.body ?? '')));
    return realFetch(input, init);
  });
}

async function tokenEndpoint(form: URLSearchParams): Promise<Response> {
  const pending = codes.get(form.get('code') ?? '');
  codes.delete(form.get('code') ?? '');
  const verifier = form.get('code_verifier') ?? '';
  if (!pending || form.get('client_secret') !== 'idp-secret' || (await pkceChallenge(verifier)) !== pending.challenge) {
    return Response.json({ error: 'invalid_grant' }, { status: 400 });
  }
  return Response.json({ id_token: await idToken({ ...pending.identity, nonce: pending.nonce }), token_type: 'Bearer' });
}

/** An id_token of the provider for `identity`, as the frontend would send it to the API. */
export async function apiToken(identity: ProviderIdentity): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await idToken({ ...identity })}` };
}

/** Sign `identity` in to the API (GET /auth/me): the first time creates the user. */
export async function signInToApi(identity: ProviderIdentity = someone()): Promise<{ id: string; email: string; name: string; roles: string[] }> {
  const response = await call('/api/v1/auth/me', { headers: await apiToken(identity) });
  expect(response.status).toBe(200);
  return await response.json();
}

async function idToken(claims: Record<string, unknown>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => toBase64Url(new TextEncoder().encode(JSON.stringify(value)));
  const header = encode({ alg: 'RS256', kid: KID });
  const payload = encode({ iss: ISSUER, aud: CLIENT_ID, iat: now, exp: now + 600, ...claims });
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey!, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${toBase64Url(signature)}`;
}

export function someone(overrides: Partial<ProviderIdentity> = {}): ProviderIdentity {
  const id = uniqueId('idp');
  return { sub: id, email: `${id}@example.com`, email_verified: true, name: 'Mario Rossi', ...overrides };
}

export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  return { verifier, challenge: await pkceChallenge(verifier) };
}

export async function registerClient(body: Record<string, unknown> = {}): Promise<{ client_id: string; client_secret?: string }> {
  const response = await call('/oauth/register', { method: 'POST', ...jsonBody({ client_name: 'Claude', redirect_uris: [REDIRECT], ...body }) });
  expect(response.status).toBe(201);
  return await response.json();
}

export function authorizationRequest(clientId: string, challenge: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'client-state',
    scope: 'mcp',
    ...extra,
  };
}

export function form(fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit {
  return { method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, redirect: 'manual' };
}

/** /oauth/authorize: where the provider was asked to sign in, and the browser cookie. */
export async function startSignIn(request: Record<string, string>): Promise<{ provider: URL; cookie: string }> {
  const response = await call(`/oauth/authorize?${new URLSearchParams(request)}`, { redirect: 'manual' });
  expect(response.status).toBe(302);
  return { provider: new URL(response.headers.get('Location') ?? ''), cookie: (response.headers.get('Set-Cookie') ?? '').split(';')[0] };
}

/** The provider signs `identity` in and sends the browser back to /oauth/callback. */
export async function providerCallback(provider: URL, identity: ProviderIdentity, cookie: string): Promise<Response> {
  const code = uniqueId('idp-code');
  codes.set(code, { identity, nonce: provider.searchParams.get('nonce') ?? '', challenge: provider.searchParams.get('code_challenge') ?? '' });
  const query = new URLSearchParams({ code, state: provider.searchParams.get('state') ?? '' });
  return await call(`/oauth/callback?${query}`, { headers: { Cookie: cookie }, redirect: 'manual' });
}

/** The hidden fields of the consent page. */
export function consentFields(html: string): { state: string; csrf: string } {
  const field = (name: string) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1] ?? '';
  return { state: field('state'), csrf: field('csrf') };
}

/** The whole flow up to the code sent back to the client. */
export async function authorizationCode(identity: ProviderIdentity, clientId: string, challenge: string): Promise<string> {
  const { provider, cookie } = await startSignIn(authorizationRequest(clientId, challenge));
  const page = await providerCallback(provider, identity, cookie);
  expect(page.status).toBe(200);
  const consent = await call('/oauth/consent', form({ ...consentFields(await page.text()), decision: 'approve' }, { Cookie: cookie }));
  expect(consent.status).toBe(302);
  return new URL(consent.headers.get('Location') ?? '').searchParams.get('code') ?? '';
}

/** Sign `identity` in to MCP through the whole flow: client registration, sign-in, consent, exchange. */
export async function tokensFor(identity: ProviderIdentity = someone()): Promise<{ access_token: string; refresh_token: string; client_id: string }> {
  const client = await registerClient();
  const { verifier, challenge } = await pkce();
  const code = await authorizationCode(identity, client.client_id, challenge);
  const response = await call('/oauth/token', form({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT }));
  expect(response.status).toBe(200);
  return { ...(await response.json<{ access_token: string; refresh_token: string }>()), client_id: client.client_id };
}
