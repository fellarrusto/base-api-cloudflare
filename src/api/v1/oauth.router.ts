import { createRoute, z } from '@hono/zod-openapi';
import { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { AppEnv } from '../../core/types';
import { withAuditLog } from '../../middleware';
import {
  AuthorizationRequestSchema,
  ConsentFormSchema,
  OAuthCallbackSchema,
  OAuthClientRegistrationSchema,
  OAuthClientSchema,
  OAuthErrorSchema,
  OAuthMetadataSchema,
  TokenRequestSchema,
  TokenResponseSchema,
} from '../../schemas/oauth.schema';
import * as oauthService from '../../services/oauth.service';
import { consentPage } from './oauth-consent.page';
import { createRouter, errorResponses } from './openapi';

/**
 * OAuth 2.1 for MCP clients. Mounted at the root: the well-known documents
 * must be at the origin, and clients build the other URLs from them.
 */
const oauthRouter = createRouter();
const AUDIT = { metadata: { service: 'oauth' } };
const STATE_COOKIE = 'oauth_state';
const oauthError = (description: string) => ({ content: { 'application/json': { schema: OAuthErrorSchema } }, description });
const metadata = (description: string) => ({ content: { 'application/json': { schema: OAuthMetadataSchema } }, description });

function issuer(url: string): string {
  return new URL(url).origin;
}

/** Ties the sign-in to this browser: the callback and the consent must come from the one that started it. */
function rememberState(c: Context<AppEnv>, state: string): void {
  setCookie(c, STATE_COOKIE, state, {
    path: '/oauth',
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    // Lax: the provider sends the browser back with a top-level GET, which still carries the cookie
    sameSite: 'Lax',
    maxAge: 600,
  });
}

const getProtectedResourceRoute = createRoute({
  method: 'get',
  path: '/.well-known/oauth-protected-resource',
  tags: ['OAuth'],
  description: 'Protected resource metadata of the MCP endpoint (RFC 9728)',
  middleware: [withAuditLog('getProtectedResource', { enabled: false })],
  responses: { 200: metadata('Metadata') },
});

oauthRouter.openapi(getProtectedResourceRoute, async (c) => {
  return c.json(oauthService.protectedResourceMetadata(issuer(c.req.url), c.env.API_TITLE ?? 'MCP server'), 200);
});

const getMcpProtectedResourceRoute = createRoute({
  method: 'get',
  path: '/.well-known/oauth-protected-resource/mcp',
  tags: ['OAuth'],
  description: 'The same metadata, at the path-specific location clients try first',
  middleware: [withAuditLog('getMcpProtectedResource', { enabled: false })],
  responses: { 200: metadata('Metadata') },
});

oauthRouter.openapi(getMcpProtectedResourceRoute, async (c) => {
  return c.json(oauthService.protectedResourceMetadata(issuer(c.req.url), c.env.API_TITLE ?? 'MCP server'), 200);
});

const getAuthorizationServerRoute = createRoute({
  method: 'get',
  path: '/.well-known/oauth-authorization-server',
  tags: ['OAuth'],
  description: 'Authorization server metadata (RFC 8414)',
  middleware: [withAuditLog('getAuthorizationServer', { enabled: false })],
  responses: { 200: metadata('Metadata') },
});

oauthRouter.openapi(getAuthorizationServerRoute, async (c) => {
  return c.json(oauthService.authorizationServerMetadata(issuer(c.req.url)), 200);
});

const registerClientRoute = createRoute({
  method: 'post',
  path: '/oauth/register',
  tags: ['OAuth'],
  description: 'Dynamic client registration (RFC 7591). Open: a client alone grants nothing until a user signs in and approves it',
  middleware: [withAuditLog('registerOAuthClient', AUDIT)],
  request: { body: { content: { 'application/json': { schema: OAuthClientRegistrationSchema } } } },
  responses: {
    201: { content: { 'application/json': { schema: OAuthClientSchema } }, description: 'Registered client' },
    400: oauthError('Invalid client metadata'),
    ...errorResponses(422),
  },
});

oauthRouter.openapi(registerClientRoute, async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(await oauthService.registerClient(c.env.DB, c.req.valid('json'), new Date()), 201);
});

const authorizeRoute = createRoute({
  method: 'get',
  path: '/oauth/authorize',
  tags: ['OAuth'],
  description: 'Start of the authorization: sends the browser to the identity provider to sign in, or back to the client with an error',
  middleware: [withAuditLog('authorize', AUDIT)],
  request: { query: AuthorizationRequestSchema },
  responses: {
    302: { description: 'Redirect' },
    400: oauthError('Unknown client or redirect URI'),
    ...errorResponses(502),
  },
});

oauthRouter.openapi(authorizeRoute, async (c) => {
  const { redirectTo, state } = await oauthService.startAuthorization(c.env, issuer(c.req.url), c.req.valid('query'), new Date());
  if (state) rememberState(c, state);
  return c.redirect(redirectTo, 302);
});

const oauthCallbackRoute = createRoute({
  method: 'get',
  path: '/oauth/callback',
  tags: ['OAuth'],
  description: 'Back from the identity provider: the consent page, or back to the client if the sign-in was cancelled',
  middleware: [withAuditLog('oauthCallback', AUDIT)],
  request: { query: OAuthCallbackSchema },
  responses: {
    200: { content: { 'text/html': { schema: z.string() } }, description: 'Consent page' },
    302: { description: 'Back to the client with access_denied' },
    400: oauthError('Unknown, expired or foreign authorization'),
    ...errorResponses(401, 502),
  },
});

oauthRouter.openapi(oauthCallbackRoute, async (c) => {
  const outcome = await oauthService.completeSignIn(c.env, issuer(c.req.url), c.req.valid('query'), getCookie(c, STATE_COOKIE), new Date());
  if ('redirectTo' in outcome) return c.redirect(outcome.redirectTo, 302);
  c.header('Cache-Control', 'no-store');
  // The page must never be framed: a click on "Consenti" is the whole authorization
  c.header('X-Frame-Options', 'DENY');
  c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  return c.html(consentPage(outcome.consent, c.env.API_TITLE ?? 'questo servizio'), 200);
});

const consentRoute = createRoute({
  method: 'post',
  path: '/oauth/consent',
  tags: ['OAuth'],
  description: "The user's answer on the consent page: back to the client with a code, or with access_denied",
  middleware: [withAuditLog('oauthConsent', AUDIT)],
  request: { body: { content: { 'application/x-www-form-urlencoded': { schema: ConsentFormSchema } } } },
  responses: {
    302: { description: 'Back to the client' },
    400: oauthError('Unknown, expired, already decided or forged authorization'),
    ...errorResponses(422),
  },
});

oauthRouter.openapi(consentRoute, async (c) => {
  const target = await oauthService.decide(c.env.DB, c.req.valid('form'), getCookie(c, STATE_COOKIE), new Date());
  setCookie(c, STATE_COOKIE, '', { path: '/oauth', maxAge: 0 });
  return c.redirect(target, 302);
});

const tokenRoute = createRoute({
  method: 'post',
  path: '/oauth/token',
  tags: ['OAuth'],
  description: 'Token endpoint: authorization_code with PKCE, or refresh_token (rotated at every use)',
  middleware: [withAuditLog('oauthToken', AUDIT)],
  request: { body: { content: { 'application/x-www-form-urlencoded': { schema: TokenRequestSchema } } } },
  responses: {
    200: { content: { 'application/json': { schema: TokenResponseSchema } }, description: 'Tokens' },
    400: oauthError('Invalid grant or request'),
    401: oauthError('Invalid client'),
    ...errorResponses(422),
  },
});

oauthRouter.openapi(tokenRoute, async (c) => {
  const tokens = await oauthService.token(c.env.DB, c.req.valid('form'), c.req.header('Authorization'), new Date());
  c.header('Cache-Control', 'no-store');
  return c.json(tokens, 200);
});

export { oauthRouter };
