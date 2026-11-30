import { UnauthorizedError } from '../core/exceptions';
import { logger } from '../core/logger';
import { Env } from '../core/types';
import { getTokenVerifier } from '../integrations/clients';
import { User } from '../schemas/user.schema';
import * as userService from './user.service';

const MOCK_TOKEN_PREFIX = 'mock:';

/** Who the token belongs to, according to the identity provider. */
export interface Identity {
  subject: string;
  email: string;
}

/**
 * Resolve the user behind a bearer token: an id_token of the identity
 * provider (Cloudflare Access). Who may sign in is decided by the provider's
 * policy, so the first sign-in creates the user with the "user" role; roles
 * are then managed with PATCH /users/{id}.
 *
 * With AUTH_MOCK_ENABLED=true, "mock:<user_id>:<role1>,<role2>" tokens return a
 * synthetic user with those roles, without touching the database.
 *
 * @throws UnauthorizedError invalid token, no email or an email the provider did not verify
 */
export async function authenticate(env: Env, token: string): Promise<User> {
  if (isMockToken(env, token)) {
    return mockUser(token);
  }
  const claims = await getTokenVerifier(env).verify(token);
  if (!claims.email) throw new UnauthorizedError('The token has no email claim');
  // Cloudflare Access only hands out verified emails and may omit the claim
  if (claims.email_verified === false || claims.email_verified === 'false') {
    throw new UnauthorizedError('The identity provider has not verified this email');
  }
  const name = typeof claims.name === 'string' && claims.name ? claims.name : claims.email;
  return await userService.findOrCreateForSignIn(env.DB, { subject: claims.sub, email: claims.email }, name);
}

function isMockToken(env: Env, token: string): boolean {
  if (env.AUTH_MOCK_ENABLED !== 'true' || !token.startsWith(MOCK_TOKEN_PREFIX)) return false;
  logger.warn('Mock bearer token accepted: AUTH_MOCK_ENABLED must never be set in production');
  return true;
}

function parseMockToken(token: string): { userId: string; roles: string[] } {
  const [userId, roles = ''] = token.slice(MOCK_TOKEN_PREFIX.length).split(':');
  if (!userId) throw new UnauthorizedError('Invalid mock token, expected mock:<user_id>:<role1>,<role2>');
  return { userId, roles: roles.split(',').map((r) => r.trim()).filter(Boolean) };
}

function mockUser(token: string): User {
  const { userId, roles } = parseMockToken(token);
  const now = new Date().toISOString();
  return {
    id: userId,
    subject: userId,
    email: `${userId}@mock.local`,
    name: userId,
    roles,
    active_services: [],
    created_at: now,
    updated_at: now,
  };
}
