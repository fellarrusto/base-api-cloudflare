import { createRoute, z } from '@hono/zod-openapi';
import { withAuditLog, withMcpAuth } from '../../middleware';
import * as mcpService from '../../services/mcp.service';
import { createRouter, errorResponses } from './openapi';

const mcpRouter = createRouter();
const AUDIT = { metadata: { service: 'mcp' } };
const mcpSecurity = [{ Bearer: [] }];

const postMcpRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['MCP'],
  description:
    'Model Context Protocol, Streamable HTTP without sessions: JSON-RPC messages in, JSON out. ' +
    'Requires an OAuth access token from /oauth/token',
  security: mcpSecurity,
  middleware: [withAuditLog('mcp', AUDIT), withMcpAuth()],
  request: { body: { content: { 'application/json': { schema: z.unknown().openapi({ example: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }) } } } },
  responses: {
    200: { content: { 'application/json': { schema: z.unknown() } }, description: 'JSON-RPC answer' },
    202: { description: 'Only notifications: nothing to answer' },
    ...errorResponses(401, 422),
  },
});

mcpRouter.openapi(postMcpRoute, async (c) => {
  const ctx = { env: c.env, user: c.get('currentUser'), now: new Date() };
  const title = c.env.API_TITLE ?? 'MCP server';
  const server = { name: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title, version: c.env.API_VERSION ?? '0.0.0' };
  const answer = await mcpService.handle(ctx, server, c.req.valid('json'));
  if (answer === null) return c.body(null, 202);
  return c.json(answer as unknown, 200);
});

const getMcpRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['MCP'],
  description: 'No server-to-client stream: this server answers every request directly',
  security: mcpSecurity,
  middleware: [withAuditLog('mcpStream', { enabled: false }), withMcpAuth()],
  responses: {
    405: { description: 'Use POST' },
    ...errorResponses(401),
  },
});

mcpRouter.openapi(getMcpRoute, async (c) => {
  c.header('Allow', 'POST');
  return c.body(null, 405);
});

export { mcpRouter };
