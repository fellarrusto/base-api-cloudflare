import { z } from '@hono/zod-openapi';

export const OAUTH_AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'] as const;

/** Server metadata documents (RFC 8414, RFC 9728). */
export const OAuthMetadataSchema = z.record(z.unknown());

export type OAuthMetadata = z.infer<typeof OAuthMetadataSchema>;

/** Dynamic client registration request (RFC 7591). Unknown fields are ignored. */
export const OAuthClientRegistrationSchema = z
  .object({
    redirect_uris: z.array(z.string().min(1).max(500)).min(1).max(10).openapi({ example: ['https://claude.ai/api/mcp/auth_callback'] }),
    client_name: z.string().max(200).optional().openapi({ example: 'Claude' }),
    token_endpoint_auth_method: z.string().optional().openapi({ example: 'none' }),
    grant_types: z.array(z.string()).optional(),
    response_types: z.array(z.string()).optional(),
  })
  .passthrough();

export type OAuthClientRegistrationInput = z.infer<typeof OAuthClientRegistrationSchema>;

export const OAuthClientSchema = z.object({
  client_id: z.string(),
  client_secret: z.string().optional().openapi({ description: 'Only for confidential clients, shown once' }),
  client_id_issued_at: z.number().int(),
  client_name: z.string(),
  redirect_uris: z.array(z.string()),
  grant_types: z.array(z.string()),
  response_types: z.array(z.string()),
  token_endpoint_auth_method: z.enum(OAUTH_AUTH_METHODS),
});

export type OAuthClient = z.infer<typeof OAuthClientSchema>;

/**
 * The parameters of an authorization request. Optional here: the service checks
 * them, so that errors follow the OAuth rules (redirect back when it is safe).
 */
export const AuthorizationRequestSchema = z.object({
  response_type: z.string().optional(),
  client_id: z.string().optional(),
  redirect_uri: z.string().optional(),
  code_challenge: z.string().optional(),
  code_challenge_method: z.string().optional(),
  state: z.string().optional(),
  scope: z.string().optional(),
  resource: z.string().optional(),
});

export type AuthorizationRequest = z.infer<typeof AuthorizationRequestSchema>;

/** What the identity provider sends back to /oauth/callback. */
export const OAuthCallbackSchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

export type OAuthCallbackQuery = z.infer<typeof OAuthCallbackSchema>;

/** The consent form posted by the page that /oauth/callback shows. */
export const ConsentFormSchema = z.object({
  state: z.string().min(1),
  csrf: z.string().min(1),
  decision: z.enum(['approve', 'deny']),
});

export type ConsentForm = z.infer<typeof ConsentFormSchema>;

/** What the consent page shows before the user decides. */
export interface ConsentPage {
  client_name: string;
  redirect_host: string;
  user_email: string;
  state: string;
  csrf: string;
}

/** Token request (application/x-www-form-urlencoded). The service checks the fields. */
export const TokenRequestSchema = z.object({
  grant_type: z.string().optional(),
  code: z.string().optional(),
  redirect_uri: z.string().optional(),
  code_verifier: z.string().optional(),
  refresh_token: z.string().optional(),
  client_id: z.string().optional(),
  client_secret: z.string().optional(),
  resource: z.string().optional(),
});

export type TokenRequest = z.infer<typeof TokenRequestSchema>;

export const TokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.literal('Bearer'),
  expires_in: z.number().int(),
  refresh_token: z.string(),
  scope: z.string(),
});

export type TokenResponse = z.infer<typeof TokenResponseSchema>;

export const OAuthErrorSchema = z.object({
  error: z.string().openapi({ example: 'invalid_grant' }),
  error_description: z.string(),
});
