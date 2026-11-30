import { NotFoundError, OAuthError, UnauthorizedError } from '../core/exceptions';
import { fromBase64, pkceChallenge, randomHex, sha256Hex } from '../core/crypto';
import { logger } from '../core/logger';
import { Env } from '../core/types';
import { getOidcClient } from '../integrations/clients';
import { OAuthClientInDB, OAuthRequestInDB } from '../models/oauth.model';
import { OAuthClientRepository } from '../repositories/oauth-client.repository';
import { OAuthCodeRepository } from '../repositories/oauth-code.repository';
import { OAuthRequestRepository } from '../repositories/oauth-request.repository';
import { OAuthTokenRepository } from '../repositories/oauth-token.repository';
import {
  AuthorizationRequest,
  ConsentForm,
  ConsentPage,
  OAUTH_AUTH_METHODS,
  OAuthCallbackQuery,
  OAuthClient,
  OAuthClientRegistrationInput,
  OAuthMetadata,
  TokenRequest,
  TokenResponse,
} from '../schemas/oauth.schema';
import { User } from '../schemas/user.schema';
import * as userService from './user.service';

/**
 * OAuth 2.1 authorization server for MCP clients (Claude, ChatGPT, Cursor…):
 * dynamic client registration, authorization code with PKCE S256, rotating
 * refresh tokens. The Worker does not keep passwords: the user signs in at an
 * OpenID Connect provider (getOidcClient), then approves the client on a
 * consent page served by the Worker.
 *
 *   client → /oauth/authorize → provider sign-in → /oauth/callback → consent page
 *          → POST /oauth/consent → client redirect_uri?code=… → POST /oauth/token
 *
 * Tokens and codes are opaque random strings; only their sha256 is stored.
 */

export const SCOPE = 'mcp';
export const MCP_PATH = '/mcp';
export const CALLBACK_PATH = '/oauth/callback';

const REQUEST_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ACCESS_PREFIX = 'mat_';
const REFRESH_PREFIX = 'mrt_';

type AuthMethod = (typeof OAUTH_AUTH_METHODS)[number];

/** RFC 8414 metadata. `issuer` is the Worker's origin. */
export function authorizationServerMetadata(issuer: string): OAuthMetadata {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: [...OAUTH_AUTH_METHODS],
    scopes_supported: [SCOPE],
  };
}

/** RFC 9728 metadata of the MCP endpoint. */
export function protectedResourceMetadata(issuer: string, resourceName: string): OAuthMetadata {
  return {
    resource: `${issuer}${MCP_PATH}`,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: [SCOPE],
    resource_name: resourceName,
  };
}

/**
 * Register an MCP client. Public clients (no secret) are the norm; a client
 * asking for client_secret_post or client_secret_basic gets a secret, shown once.
 *
 * @throws OAuthError invalid_redirect_uri, invalid_client_metadata
 */
export async function registerClient(db: D1Database, input: OAuthClientRegistrationInput, now: Date): Promise<OAuthClient> {
  for (const uri of input.redirect_uris) {
    if (!isAllowedRedirect(uri)) throw new OAuthError('invalid_redirect_uri', `Redirect URI not allowed: ${uri}`);
  }
  const method = (input.token_endpoint_auth_method ?? 'none') as AuthMethod;
  if (!OAUTH_AUTH_METHODS.includes(method)) {
    throw new OAuthError('invalid_client_metadata', `Unsupported token_endpoint_auth_method: ${method}`);
  }
  if (input.grant_types?.some((g) => g !== 'authorization_code' && g !== 'refresh_token')) {
    throw new OAuthError('invalid_client_metadata', 'Only authorization_code and refresh_token grants are supported');
  }
  if (input.response_types?.some((r) => r !== 'code')) {
    throw new OAuthError('invalid_client_metadata', 'Only the code response type is supported');
  }

  const secret = method === 'none' ? undefined : randomHex(32);
  const client = await new OAuthClientRepository(db).create({
    id: crypto.randomUUID(),
    name: (input.client_name ?? '').trim() || 'MCP client',
    redirect_uris: JSON.stringify(input.redirect_uris),
    auth_method: method,
    secret_hash: secret ? await sha256Hex(secret) : null,
    created_at: now.toISOString(),
  });
  return {
    client_id: client.id,
    ...(secret ? { client_secret: secret } : {}),
    client_id_issued_at: Math.floor(now.getTime() / 1000),
    client_name: client.name,
    redirect_uris: input.redirect_uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: method,
  };
}

/**
 * /oauth/authorize: check the client's request and send the browser to the
 * provider's sign-in. `state` also goes in a cookie (see the router): the
 * callback must come back to the browser that started the authorization.
 *
 * @throws OAuthError unknown client or redirect URI: there is nowhere safe to redirect
 * @throws ExternalServiceError sign-in not configured, or the provider is down
 */
export async function startAuthorization(env: Env, issuer: string, request: AuthorizationRequest, now: Date): Promise<{ redirectTo: string; state?: string }> {
  const client = await checkedClient(env.DB, request);
  const problem = requestProblem(request, issuer);
  if (problem) return { redirectTo: errorRedirect(request, problem.error, problem.description) };

  const state = randomHex(32);
  const verifier = randomHex(32);
  const nonce = randomHex(16);
  await new OAuthRequestRepository(env.DB).create({
    state_hash: await sha256Hex(state),
    client_id: client.id,
    request: JSON.stringify(request),
    provider_verifier: verifier,
    provider_nonce: nonce,
    user_id: null,
    consent_hash: null,
    expires_at: new Date(now.getTime() + REQUEST_TTL_MS).toISOString(),
    created_at: now.toISOString(),
  });
  const redirectTo = await getOidcClient(env).authorizationUrl({
    redirectUri: `${issuer}${CALLBACK_PATH}`,
    state,
    nonce,
    codeChallenge: await pkceChallenge(verifier),
  });
  return { redirectTo, state };
}

/**
 * /oauth/callback: the provider signed the user in (or not). On success the
 * user is found or created and the consent page is due; a refusal at the
 * provider goes back to the client as access_denied.
 *
 * @throws OAuthError unknown or expired authorization, or another browser
 * @throws UnauthorizedError invalid sign-in, or an email the provider did not verify
 */
export async function completeSignIn(
  env: Env,
  issuer: string,
  query: OAuthCallbackQuery,
  cookieState: string | undefined,
  now: Date,
): Promise<{ redirectTo: string } | { consent: ConsentPage }> {
  const { row, request, stateHash } = await pendingRequest(env.DB, query.state, cookieState, now);
  if (query.error || !query.code) {
    await new OAuthRequestRepository(env.DB).delete(stateHash);
    return { redirectTo: errorRedirect(request, 'access_denied', query.error_description || 'Sign-in cancelled') };
  }

  const identity = await getOidcClient(env).signIn({
    code: query.code,
    redirectUri: `${issuer}${CALLBACK_PATH}`,
    codeVerifier: row.provider_verifier,
    nonce: row.provider_nonce,
  });
  if (!identity.emailVerified) throw new UnauthorizedError('The identity provider has not verified this email');
  const user = await userService.findOrCreateForSignIn(env.DB, identity, identity.name || identity.email);
  logger.info('MCP sign-in', { user_id: user.id, client_id: row.client_id });

  const csrf = randomHex(32);
  await new OAuthRequestRepository(env.DB).setSignedIn(stateHash, user.id, await sha256Hex(csrf));
  const client = await checkedClient(env.DB, request);
  return {
    consent: {
      client_name: client.name,
      redirect_host: new URL(request.redirect_uri!).host,
      user_email: user.email,
      state: query.state!,
      csrf,
    },
  };
}

/**
 * POST /oauth/consent: the signed-in user's answer. Approve: a one-time code
 * bound to the user, the client, the redirect URI and the PKCE challenge.
 * Deny: access_denied.
 *
 * @throws OAuthError unknown, expired or already decided authorization, forged form
 */
export async function decide(db: D1Database, form: ConsentForm, cookieState: string | undefined, now: Date): Promise<string> {
  const { row, request, stateHash } = await pendingRequest(db, form.state, cookieState, now);
  if (!row.user_id || !row.consent_hash || (await sha256Hex(form.csrf)) !== row.consent_hash) {
    throw new OAuthError('invalid_request', 'Invalid consent form: start the sign-in again');
  }
  if (!(await new OAuthRequestRepository(db).delete(stateHash))) {
    throw new OAuthError('invalid_request', 'This authorization was already decided');
  }
  if (form.decision !== 'approve') return errorRedirect(request, 'access_denied', 'The user denied access');

  const code = randomHex(32);
  await new OAuthCodeRepository(db).create({
    code_hash: await sha256Hex(code),
    client_id: row.client_id,
    user_id: row.user_id,
    redirect_uri: request.redirect_uri!,
    code_challenge: request.code_challenge!,
    scope: SCOPE,
    resource: request.resource ?? null,
    expires_at: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
    used_at: null,
    created_at: now.toISOString(),
  });
  const target = new URL(request.redirect_uri!);
  target.searchParams.set('code', code);
  if (request.state !== undefined) target.searchParams.set('state', request.state);
  return target.toString();
}

/**
 * The token endpoint: authorization_code (with PKCE) or refresh_token.
 * `basicAuth` is the Authorization header, for client_secret_basic clients.
 *
 * @throws OAuthError invalid_client, invalid_grant, invalid_request, unsupported_grant_type
 */
export async function token(db: D1Database, form: TokenRequest, basicAuth: string | undefined, now: Date): Promise<TokenResponse> {
  const client = await authenticateClient(db, form, basicAuth);
  if (form.grant_type === 'authorization_code') return await exchangeCode(db, client, form, now);
  if (form.grant_type === 'refresh_token') return await refresh(db, client, form, now);
  throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
}

/**
 * The user behind an MCP access token.
 *
 * @throws UnauthorizedError unknown, expired or revoked token, or the user is gone
 */
export async function authenticateAccessToken(db: D1Database, accessToken: string, now: Date): Promise<User> {
  if (!accessToken.startsWith(ACCESS_PREFIX)) throw new UnauthorizedError('Invalid access token');
  const row = await new OAuthTokenRepository(db).findByAccessHash(await sha256Hex(accessToken));
  if (!row || row.revoked_at || row.access_expires_at <= now.toISOString()) {
    throw new UnauthorizedError('Invalid or expired access token');
  }
  try {
    return await userService.getById(db, row.user_id);
  } catch (e) {
    if (e instanceof NotFoundError) throw new UnauthorizedError('User not registered');
    throw e;
  }
}

/** Delete authorizations, codes and tokens that cannot be used any more. Returns how many rows went. */
export async function prune(db: D1Database, now: Date): Promise<number> {
  const cutoff = now.toISOString();
  const requests = await new OAuthRequestRepository(db).deleteExpiredBefore(cutoff);
  const codes = await new OAuthCodeRepository(db).deleteExpiredBefore(cutoff);
  const tokens = await new OAuthTokenRepository(db).deleteExpiredBefore(cutoff);
  return requests + codes + tokens;
}

/**
 * The authorization in progress for a state, only in the browser that started
 * it (the cookie set by /oauth/authorize).
 *
 * @throws OAuthError
 */
async function pendingRequest(
  db: D1Database,
  state: string | undefined,
  cookieState: string | undefined,
  now: Date,
): Promise<{ row: OAuthRequestInDB; request: AuthorizationRequest; stateHash: string }> {
  if (!state || state !== cookieState) {
    throw new OAuthError('invalid_request', 'This sign-in was started in another browser or has expired: start it again from the client');
  }
  const stateHash = await sha256Hex(state);
  const row = await new OAuthRequestRepository(db).findByStateHash(stateHash);
  if (!row || row.expires_at <= now.toISOString()) {
    throw new OAuthError('invalid_request', 'This sign-in has expired: start it again from the client');
  }
  return { row, request: JSON.parse(row.request) as AuthorizationRequest, stateHash };
}

async function exchangeCode(db: D1Database, client: OAuthClientInDB, form: TokenRequest, now: Date): Promise<TokenResponse> {
  if (!form.code || !form.code_verifier) throw new OAuthError('invalid_request', 'code and code_verifier are required');
  const codes = new OAuthCodeRepository(db);
  const hash = await sha256Hex(form.code);
  const code = await codes.findByHash(hash);
  if (!code || code.client_id !== client.id || code.expires_at <= now.toISOString()) {
    throw new OAuthError('invalid_grant', 'Invalid or expired authorization code');
  }
  if (form.redirect_uri !== undefined && form.redirect_uri !== code.redirect_uri) {
    throw new OAuthError('invalid_grant', 'redirect_uri does not match the authorization request');
  }
  if ((await pkceChallenge(form.code_verifier)) !== code.code_challenge) {
    throw new OAuthError('invalid_grant', 'PKCE verification failed');
  }
  if (!(await codes.markUsed(hash, now.toISOString()))) {
    throw new OAuthError('invalid_grant', 'Authorization code already used');
  }
  return await issue(db, client.id, code.user_id, code.scope, now);
}

async function refresh(db: D1Database, client: OAuthClientInDB, form: TokenRequest, now: Date): Promise<TokenResponse> {
  if (!form.refresh_token?.startsWith(REFRESH_PREFIX)) throw new OAuthError('invalid_request', 'refresh_token is required');
  const tokens = new OAuthTokenRepository(db);
  const row = await tokens.findByRefreshHash(await sha256Hex(form.refresh_token));
  if (!row || row.client_id !== client.id || row.refresh_expires_at <= now.toISOString()) {
    throw new OAuthError('invalid_grant', 'Invalid or expired refresh token');
  }
  if (row.revoked_at || !(await tokens.revoke(row.id, now.toISOString()))) {
    // A rotated refresh token used again: someone else may hold it. Close every session of this client
    await tokens.revokeAllFor(row.user_id, row.client_id, now.toISOString());
    throw new OAuthError('invalid_grant', 'Refresh token already used');
  }
  return await issue(db, client.id, row.user_id, row.scope, now);
}

async function issue(db: D1Database, clientId: string, userId: string, scope: string, now: Date): Promise<TokenResponse> {
  const accessToken = ACCESS_PREFIX + randomHex(32);
  const refreshToken = REFRESH_PREFIX + randomHex(32);
  await new OAuthTokenRepository(db).create({
    id: crypto.randomUUID(),
    client_id: clientId,
    user_id: userId,
    scope,
    access_hash: await sha256Hex(accessToken),
    access_expires_at: new Date(now.getTime() + ACCESS_TTL_S * 1000).toISOString(),
    refresh_hash: await sha256Hex(refreshToken),
    refresh_expires_at: new Date(now.getTime() + REFRESH_TTL_MS).toISOString(),
    revoked_at: null,
    created_at: now.toISOString(),
  });
  return { access_token: accessToken, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refreshToken, scope };
}

/** @throws OAuthError invalid_client */
async function authenticateClient(db: D1Database, form: TokenRequest, basicAuth: string | undefined): Promise<OAuthClientInDB> {
  let clientId = form.client_id;
  let secret = form.client_secret;
  if (basicAuth?.startsWith('Basic ')) {
    try {
      const [id, pass] = new TextDecoder().decode(fromBase64(basicAuth.slice(6))).split(':');
      clientId = decodeURIComponent(id);
      secret = decodeURIComponent(pass ?? '');
    } catch {
      throw new OAuthError('invalid_client', 'Malformed Basic authorization', 401);
    }
  }
  const client = clientId ? await new OAuthClientRepository(db).findById(clientId) : null;
  if (!client) throw new OAuthError('invalid_client', 'Unknown client', 401);
  if (client.secret_hash && (!secret || (await sha256Hex(secret)) !== client.secret_hash)) {
    throw new OAuthError('invalid_client', 'Invalid client credentials', 401);
  }
  return client;
}

/**
 * The client and its redirect URI must be known before anything is sent to the
 * redirect URI: an unknown one is answered here, never redirected to.
 *
 * @throws OAuthError
 */
async function checkedClient(db: D1Database, request: AuthorizationRequest): Promise<OAuthClientInDB> {
  const client = request.client_id ? await new OAuthClientRepository(db).findById(request.client_id) : null;
  if (!client) throw new OAuthError('invalid_client', 'Unknown client: register it first');
  const registered = JSON.parse(client.redirect_uris) as string[];
  if (!request.redirect_uri || !registered.some((uri) => sameRedirect(uri, request.redirect_uri!))) {
    throw new OAuthError('invalid_request', 'redirect_uri is not registered for this client');
  }
  return client;
}

/** The problems that can be reported to the client through its redirect URI. */
function requestProblem(request: AuthorizationRequest, issuer: string): { error: string; description: string } | null {
  if (request.response_type !== 'code') return { error: 'unsupported_response_type', description: 'response_type must be code' };
  if (!request.code_challenge || request.code_challenge_method !== 'S256') {
    return { error: 'invalid_request', description: 'PKCE with code_challenge_method S256 is required' };
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(request.code_challenge)) return { error: 'invalid_request', description: 'Malformed code_challenge' };
  if (request.scope && !request.scope.split(' ').every((s) => s === SCOPE)) {
    return { error: 'invalid_scope', description: `The only scope is ${SCOPE}` };
  }
  if (request.resource && !request.resource.startsWith(issuer)) {
    return { error: 'invalid_target', description: 'Unknown resource' };
  }
  return null;
}

function errorRedirect(request: AuthorizationRequest, error: string, description: string): string {
  const target = new URL(request.redirect_uri!);
  target.searchParams.set('error', error);
  target.searchParams.set('error_description', description);
  if (request.state !== undefined) target.searchParams.set('state', request.state);
  return target.toString();
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** https, http only on this machine (native clients), or an app's own scheme. */
function isAllowedRedirect(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return LOOPBACK.has(url.hostname);
  return !['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:'].includes(url.protocol);
}

/** Exact match; on loopback the port may change between runs (RFC 8252 §7.3). */
function sameRedirect(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  try {
    const a = new URL(registered);
    const b = new URL(requested);
    return a.protocol === 'http:' && LOOPBACK.has(a.hostname) && a.hostname === b.hostname && a.protocol === b.protocol
      && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}
