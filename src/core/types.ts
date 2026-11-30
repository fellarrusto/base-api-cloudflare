import { User } from '../schemas/user.schema';

export type Env = {
  DB: D1Database;
  LOG_LEVEL: string;
  API_VERSION: string;
  API_TITLE: string;
  SWAGGER_ENABLED: string;
  // Comma-separated browser origins allowed to call the API; empty = CORS disabled, "*" = any origin
  CORS_ORIGINS: string;
  // "true" accepts "mock:<user_id>:<role1>,<role2>" bearer tokens. Local testing only (.dev.vars)
  AUTH_MOCK_ENABLED?: string;
  // Days audit logs are kept, deleted by the daily cron; "0" = keep forever
  AUDIT_LOG_RETENTION_DAYS: string;
  // OpenID Connect provider that signs every user in: Cloudflare Access for SaaS (see "Setup di Cloudflare
  // Access" in AGENTS.md). OIDC_ISSUER: discovery at <issuer>/.well-known/openid-configuration.
  // The API accepts its id_tokens issued to OIDC_CLIENT_ID; the MCP sign-in also needs the secret
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
  OIDC_CLIENT_SECRET: string;
  EXAMPLE_SECRET: string;
};

export type AppVariables = {
  currentUser: User;
  // WWW-Authenticate value of a 401: the MCP endpoint points clients to its OAuth metadata
  authChallenge?: string;
};

export type AppEnv = { Bindings: Env; Variables: AppVariables };
