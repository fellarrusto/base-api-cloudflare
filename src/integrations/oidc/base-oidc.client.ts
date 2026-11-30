/** A user as the OpenID Connect provider vouches for them, from a verified id_token. */
export interface OidcIdentity {
  subject: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

/**
 * Provider-agnostic contract of the sign-in used by the MCP authorization
 * (authorization code flow with PKCE): Cloudflare Access for SaaS, Google,
 * Auth0, Keycloak… anything with OpenID Connect discovery.
 */
export interface OidcClient {
  /** Where to send the browser to sign in. */
  authorizationUrl(params: { redirectUri: string; state: string; nonce: string; codeChallenge: string }): Promise<string>;

  /**
   * Exchange the code the provider sent back and verify its id_token
   * (signature, issuer, audience, expiry, nonce).
   *
   * @throws UnauthorizedError the code or the id_token is not valid
   * @throws ExternalServiceError the provider did not answer
   */
  signIn(params: { code: string; redirectUri: string; codeVerifier: string; nonce: string }): Promise<OidcIdentity>;
}
