import { MiddlewareHandler } from 'hono';
import { AppEnv } from '../core/types';
import * as oauthService from '../services/oauth.service';
import { getBearerToken } from './auth.middleware';

/**
 * Require an OAuth access token issued to an MCP client (not a token of the
 * identity provider: those go through withAuth). A 401 tells the client where
 * the protected resource metadata is (RFC 9728), so it can discover the
 * authorization server and sign the user in.
 */
export function withMcpAuth(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const origin = new URL(c.req.url).origin;
    c.set('authChallenge', `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${oauthService.MCP_PATH}"`);
    c.set('currentUser', await oauthService.authenticateAccessToken(c.env.DB, getBearerToken(c), new Date()));
    await next();
  };
}
