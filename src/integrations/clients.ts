// Connector factories: the only place that knows which provider is active.
// Services get connectors from here and never call fetch() directly.
import { ExternalServiceError } from '../core/exceptions';
import { Env } from '../core/types';
import { TokenVerifier } from './auth/base-token-verifier';
import { OidcClient } from './oidc/base-oidc.client';
import { HttpOidcClient } from './oidc/http-oidc.client';

/**
 * Verifies the bearer tokens of the API: id_tokens of the OpenID Connect
 * provider (Cloudflare Access for SaaS), issued to OIDC_CLIENT_ID.
 *
 * @throws ExternalServiceError not configured
 */
export function getTokenVerifier(env: Env): TokenVerifier {
  if (!env.OIDC_ISSUER || !env.OIDC_CLIENT_ID) {
    throw new ExternalServiceError('Sign-in is not configured: set OIDC_ISSUER and OIDC_CLIENT_ID');
  }
  return new HttpOidcClient({ issuer: env.OIDC_ISSUER, clientId: env.OIDC_CLIENT_ID });
}

/** The sign-in of the MCP authorization flow. @throws ExternalServiceError not configured */
export function getOidcClient(env: Env): OidcClient {
  if (!env.OIDC_ISSUER || !env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) {
    throw new ExternalServiceError('MCP sign-in is not configured: set OIDC_ISSUER, OIDC_CLIENT_ID and the OIDC_CLIENT_SECRET secret');
  }
  return new HttpOidcClient({ issuer: env.OIDC_ISSUER, clientId: env.OIDC_CLIENT_ID, clientSecret: env.OIDC_CLIENT_SECRET });
}
