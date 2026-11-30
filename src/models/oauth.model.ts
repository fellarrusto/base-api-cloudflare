import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * MCP clients registered with OAuth dynamic client registration (RFC 7591).
 * Public clients have no secret; the others keep only its hash.
 */
export const oauthClients = sqliteTable('oauth_clients', {
  id: text('id').primaryKey(), // client_id
  name: text('name').notNull(),
  redirect_uris: text('redirect_uris').notNull(), // JSON array
  auth_method: text('auth_method').notNull(), // none | client_secret_post | client_secret_basic
  secret_hash: text('secret_hash'), // sha256 hex, null for public clients
  created_at: text('created_at').notNull(),
});

export type OAuthClientInDB = typeof oauthClients.$inferSelect;

/**
 * An authorization in progress, from /oauth/authorize to the consent: the
 * client's request, the sign-in at the identity provider (PKCE verifier and
 * nonce of that leg), then the signed-in user and the hash of the consent
 * form's anti-forgery token. Ten minutes, one use.
 */
export const oauthRequests = sqliteTable(
  'oauth_requests',
  {
    state_hash: text('state_hash').primaryKey(), // sha256 hex of the state sent to the provider
    client_id: text('client_id').notNull(),
    request: text('request').notNull(), // JSON: the client's authorization request
    provider_verifier: text('provider_verifier').notNull(),
    provider_nonce: text('provider_nonce').notNull(),
    user_id: text('user_id'), // set when the provider has signed the user in
    consent_hash: text('consent_hash'), // sha256 hex of the consent form token
    expires_at: text('expires_at').notNull(),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('oauth_requests_expires_idx').on(table.expires_at)],
);

export type OAuthRequestInDB = typeof oauthRequests.$inferSelect;

/** Authorization codes: one use, ten minutes, bound to the client, the redirect and the PKCE challenge. */
export const oauthCodes = sqliteTable(
  'oauth_codes',
  {
    code_hash: text('code_hash').primaryKey(), // sha256 hex
    client_id: text('client_id').notNull(),
    user_id: text('user_id').notNull(),
    redirect_uri: text('redirect_uri').notNull(),
    code_challenge: text('code_challenge').notNull(),
    scope: text('scope').notNull(),
    resource: text('resource'),
    expires_at: text('expires_at').notNull(),
    used_at: text('used_at'),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('oauth_codes_expires_idx').on(table.expires_at)],
);

export type OAuthCodeInDB = typeof oauthCodes.$inferSelect;

/**
 * An access token and the refresh token issued with it. Only hashes are stored.
 * A refresh rotates both: the old row is revoked.
 */
export const oauthTokens = sqliteTable(
  'oauth_tokens',
  {
    id: text('id').primaryKey(),
    client_id: text('client_id').notNull(),
    user_id: text('user_id').notNull(),
    scope: text('scope').notNull(),
    access_hash: text('access_hash').notNull().unique(),
    access_expires_at: text('access_expires_at').notNull(),
    refresh_hash: text('refresh_hash').notNull().unique(),
    refresh_expires_at: text('refresh_expires_at').notNull(),
    revoked_at: text('revoked_at'),
    created_at: text('created_at').notNull(),
  },
  (table) => [index('oauth_tokens_user_idx').on(table.user_id), index('oauth_tokens_refresh_expires_idx').on(table.refresh_expires_at)],
);

export type OAuthTokenInDB = typeof oauthTokens.$inferSelect;
