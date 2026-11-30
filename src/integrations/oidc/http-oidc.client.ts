import { ExternalServiceError, UnauthorizedError } from '../../core/exceptions';
import { TokenPayload, TokenVerifier } from '../auth/base-token-verifier';
import { JwksTokenVerifier } from '../auth/jwks-token-verifier';
import { OidcClient, OidcIdentity } from './base-oidc.client';

const TIMEOUT_MS = 5000;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

// Per isolate, by issuer
const discoveryCache = new Map<string, { value: Discovery; expiry: number }>();

export interface OidcConfig {
  issuer: string;
  clientId: string;
  // Only for the sign-in of the MCP flow; verifying tokens does not need it
  clientSecret?: string;
}

/**
 * OpenID Connect over HTTP, configured from the provider's discovery document.
 * Signs users in for the MCP flow and verifies the id_tokens the frontend sends
 * as bearer tokens (issuer, audience = client id, signature, expiry).
 */
export class HttpOidcClient implements OidcClient, TokenVerifier {
  constructor(private config: OidcConfig) {}

  async verify(token: string): Promise<TokenPayload> {
    // A malformed token is the caller's fault: answer 401 without asking the provider
    if (token.split('.').length !== 3) throw new UnauthorizedError('Invalid token format');
    const discovery = await this.discovery();
    return await new JwksTokenVerifier({ jwksUrl: discovery.jwks_uri, issuer: discovery.issuer, audience: this.config.clientId }).verify(token);
  }

  async authorizationUrl(params: { redirectUri: string; state: string; nonce: string; codeChallenge: string }): Promise<string> {
    const { authorization_endpoint } = await this.discovery();
    const url = new URL(authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      redirect_uri: params.redirectUri,
      scope: 'openid email profile',
      state: params.state,
      nonce: params.nonce,
      code_challenge: params.codeChallenge,
      code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  async signIn(params: { code: string; redirectUri: string; codeVerifier: string; nonce: string }): Promise<OidcIdentity> {
    const discovery = await this.discovery();
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret ?? '',
    });
    const res = await this.request(discovery.token_endpoint, { method: 'POST', body, headers: { Accept: 'application/json' } });
    if (res.status === 400 || res.status === 401) throw new UnauthorizedError('The identity provider refused the sign-in code');
    if (!res.ok) throw new ExternalServiceError(`Identity provider token endpoint returned HTTP ${res.status}`);
    const { id_token } = (await res.json()) as { id_token?: string };
    if (!id_token) throw new ExternalServiceError('The identity provider returned no id_token');

    const claims = await this.verify(id_token);
    if (claims.nonce !== params.nonce) throw new UnauthorizedError('The id_token nonce does not match the sign-in');
    if (!claims.email) throw new UnauthorizedError('The identity provider gave no email: ask for the email scope');
    return {
      subject: claims.sub,
      email: claims.email,
      // Some providers (Cloudflare Access) only hand out verified emails and omit the claim
      emailVerified: claims.email_verified !== false && claims.email_verified !== 'false',
      name: typeof claims.name === 'string' ? claims.name : undefined,
    };
  }

  private async discovery(): Promise<Discovery> {
    const cached = discoveryCache.get(this.config.issuer);
    if (cached && Date.now() < cached.expiry) return cached.value;
    const res = await this.request(`${this.config.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
    if (!res.ok) throw new ExternalServiceError(`OpenID discovery returned HTTP ${res.status}`);
    const value = (await res.json()) as Discovery;
    if (!value.authorization_endpoint || !value.token_endpoint || !value.jwks_uri || !value.issuer) {
      throw new ExternalServiceError('Incomplete OpenID discovery document');
    }
    discoveryCache.set(this.config.issuer, { value, expiry: Date.now() + DISCOVERY_TTL_MS });
    return value;
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new ExternalServiceError(`Identity provider request failed: ${(e as Error).name}`);
    }
  }
}
