// Connector factories: the only place that knows which provider is active.
// Services get connectors from here and never call fetch() directly.
import { ExternalServiceError } from '../core/exceptions';
import { Env } from '../core/types';
import { TokenVerifier } from './auth/base-token-verifier';
import { JwksTokenVerifier } from './auth/jwks-token-verifier';
import { OidcClient } from './oidc/base-oidc.client';
import { HttpOidcClient } from './oidc/http-oidc.client';

export function getTokenVerifier(env: Env): TokenVerifier {
  return new JwksTokenVerifier({
    jwksUrl: env.AUTH_JWKS_URL,
    issuer: env.AUTH_ISSUER,
    audience: env.AUTH_AUDIENCE,
  });
}

/** The identity provider of the MCP sign-in. @throws ExternalServiceError not configured */
export function getOidcClient(env: Env): OidcClient {
  if (!env.OIDC_ISSUER || !env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET) {
    throw new ExternalServiceError('MCP sign-in is not configured: set OIDC_ISSUER, OIDC_CLIENT_ID and the OIDC_CLIENT_SECRET secret');
  }
  return new HttpOidcClient({ issuer: env.OIDC_ISSUER, clientId: env.OIDC_CLIENT_ID, clientSecret: env.OIDC_CLIENT_SECRET });
}
