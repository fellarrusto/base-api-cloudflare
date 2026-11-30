import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { auth, call, jsonBody } from '../helpers';
import { installProvider, someone, tokensFor } from '../oidc-helpers';

beforeAll(installProvider);
afterAll(() => vi.restoreAllMocks());

function rpc(token: string, message: unknown): Promise<Response> {
  return call('/mcp', { method: 'POST', ...jsonBody(message, { Authorization: `Bearer ${token}` }) });
}

async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ isError?: boolean; content: { text: string }[]; structuredContent?: any }> {
  const response = await rpc(token, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } });
  expect(response.status).toBe(200);
  return (await response.json<{ result: any }>()).result;
}

describe('mcp router', () => {
  it('postMcp answers initialize with the negotiated version, the tools capability and the instructions', async () => {
    const { access_token } = await tokensFor();

    const response = await rpc(access_token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } });

    expect(response.status).toBe(200);
    const { result } = await response.json<{ result: Record<string, any> }>();
    expect(result.protocolVersion).toBe('2025-03-26');
    expect(result.capabilities.tools).toBeDefined();
    expect(result.serverInfo).toMatchObject({ name: 'base-api', title: 'Base API' });
    expect(result.instructions).toContain('whoami');
  });

  it('postMcp accepts notifications with 202 and no body', async () => {
    const { access_token } = await tokensFor();
    expect((await rpc(access_token, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
  });

  it('postMcp lists the tools with their input schema', async () => {
    const { access_token } = await tokensFor();

    const body = await (await rpc(access_token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json<{ result: { tools: { name: string; inputSchema: object }[] } }>();

    expect(body.result.tools.map((t) => t.name)).toEqual(['whoami', 'search_audit_logs']);
    expect(body.result.tools[1].inputSchema).toMatchObject({ required: ['start_date', 'end_date'] });
  });

  it('postMcp runs a tool as the signed-in user', async () => {
    const identity = someone();
    const { access_token } = await tokensFor(identity);

    const result = await tool(access_token, 'whoami');

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ email: identity.email, name: identity.name, roles: ['user'] });
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  });

  it('postMcp reports a missing role and invalid arguments as tool errors the model can read', async () => {
    const { access_token } = await tokensFor();

    const denied = await tool(access_token, 'search_audit_logs', { start_date: '2026-01-01', end_date: '2026-01-31' });
    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toContain('admin');

    const invalid = await tool(access_token, 'search_audit_logs', { start_date: 'ieri' });
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0].text).toContain('Invalid arguments');
  });

  it('postMcp lets an admin search the audit log', async () => {
    const identity = someone();
    const { access_token } = await tokensFor(identity);
    const me = (await tool(access_token, 'whoami')).structuredContent as { id: string };
    await call(`/api/v1/users/${me.id}`, { method: 'PATCH', ...jsonBody({ roles: ['admin', 'user'] }, auth('platform-admin', 'admin')) });
    const today = new Date().toISOString().slice(0, 10);

    const result = await tool(access_token, 'search_audit_logs', { start_date: today, end_date: today, limit: 5 });

    expect(result.isError).toBeUndefined();
    expect(Array.isArray(result.structuredContent.logs)).toBe(true);
  });

  it('postMcp answers unknown methods and tools with JSON-RPC errors', async () => {
    const { access_token } = await tokensFor();
    const unknownMethod = await (await rpc(access_token, { jsonrpc: '2.0', id: 3, method: 'resources/list' })).json<{ error: { code: number } }>();
    expect(unknownMethod.error.code).toBe(-32601);
    const unknownTool = await (await rpc(access_token, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope' } })).json<{ error: { code: number } }>();
    expect(unknownTool.error.code).toBe(-32602);
  });

  it('postMcp without a token points to the protected resource metadata', async () => {
    const response = await call('/mcp', { method: 'POST', ...jsonBody({ jsonrpc: '2.0', id: 1, method: 'ping' }) });

    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe('Bearer resource_metadata="http://test/.well-known/oauth-protected-resource/mcp"');
  });

  it('postMcp refuses a token of the API provider: only OAuth access tokens open /mcp', async () => {
    const response = await call('/mcp', { method: 'POST', ...jsonBody({ jsonrpc: '2.0', id: 1, method: 'ping' }, auth('alice', 'admin')) });
    expect(response.status).toBe(401);
  });

  it('getMcp has no server stream: 405', async () => {
    const { access_token } = await tokensFor();
    const response = await call('/mcp', { headers: { Authorization: `Bearer ${access_token}` } });
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST');
  });
});
