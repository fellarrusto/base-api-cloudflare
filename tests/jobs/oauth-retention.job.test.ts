import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../../src/index';
import { OAuthCodeRepository } from '../../src/repositories/oauth-code.repository';
import { OAuthRequestRepository } from '../../src/repositories/oauth-request.repository';

const MINUTE_MS = 60_000;

// The API cannot create expired codes and authorizations: arrange them through the repositories
function code(hash: string, expiresInMinutes: number) {
  const now = Date.now();
  return {
    code_hash: hash,
    client_id: 'client',
    user_id: 'user',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: 'x'.repeat(43),
    scope: 'mcp',
    resource: null,
    expires_at: new Date(now + expiresInMinutes * MINUTE_MS).toISOString(),
    used_at: null,
    created_at: new Date(now).toISOString(),
  };
}

describe('oauth retention job', () => {
  it('deletes expired codes and authorizations and keeps the live ones', async () => {
    const codes = new OAuthCodeRepository(env.DB);
    const requests = new OAuthRequestRepository(env.DB);
    const [expired, live] = [crypto.randomUUID(), crypto.randomUUID()];
    await codes.create(code(expired, -5));
    await codes.create(code(live, 5));
    await requests.create({
      state_hash: expired,
      client_id: 'client',
      request: '{}',
      provider_verifier: 'v',
      provider_nonce: 'n',
      user_id: null,
      consent_hash: null,
      expires_at: new Date(Date.now() - MINUTE_MS).toISOString(),
      created_at: new Date(Date.now() - 20 * MINUTE_MS).toISOString(),
    });

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: '0 3 * * *', scheduledTime: Date.now() }), env, ctx);
    await waitOnExecutionContext(ctx);

    expect(await codes.findByHash(expired)).toBeNull();
    expect(await codes.findByHash(live)).not.toBeNull();
    expect(await requests.findByStateHash(expired)).toBeNull();
  });
});
