import { logger } from '../core/logger';
import * as mcpTools from './mcp-tools.service';
import { ToolContext } from './mcp-tools.service';

/**
 * Model Context Protocol over Streamable HTTP, stateless: every POST carries
 * JSON-RPC messages and gets a JSON answer, no session and no server stream.
 * The caller is already authenticated (OAuth access token, withMcpAuth).
 * The tools and the instructions live in mcp-tools.service.ts.
 */

// Newest first: the first one is offered when the client asks for an unknown version
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

type JsonRpcId = string | number | null;

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface ServerInfo {
  name: string;
  title: string;
  version: string;
}

/** Answer one JSON-RPC message or a batch. Null when nothing is due (only notifications or responses). */
export async function handle(ctx: ToolContext, server: ServerInfo, payload: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) return failure(null, -32600, 'Empty batch');
    const answers = (await Promise.all(payload.map((message) => handleOne(ctx, server, message)))).filter((a) => a !== null);
    return answers.length > 0 ? (answers as JsonRpcResponse[]) : null;
  }
  return await handleOne(ctx, server, payload);
}

async function handleOne(ctx: ToolContext, server: ServerInfo, message: unknown): Promise<JsonRpcResponse | null> {
  if (!message || typeof message !== 'object') return failure(null, -32600, 'Invalid request');
  const m = message as Record<string, unknown>;
  const id = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null;
  if (typeof m.method !== 'string') {
    // A response to a server request: this server never sends any, so nothing to do
    return 'result' in m || 'error' in m ? null : failure(id, -32600, 'Invalid request');
  }
  if (!('id' in m)) return null; // notification: notifications/initialized, cancelled…
  const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>;

  switch (m.method) {
    case 'initialize': {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      return success(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: server,
        instructions: mcpTools.INSTRUCTIONS,
      });
    }
    case 'ping':
      return success(id, {});
    case 'tools/list':
      return success(id, { tools: mcpTools.definitions() });
    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name : '';
      if (!mcpTools.exists(name)) return failure(id, -32602, `Unknown tool: ${name}`);
      logger.info('MCP tool call', { tool: name, user_id: ctx.user.id });
      const { result, error } = await mcpTools.run(ctx, name, params.arguments);
      // A tool failure is a result the model reads and acts on, not a protocol error
      if (error !== undefined) return success(id, { content: [{ type: 'text', text: error }], isError: true });
      return success(id, {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      });
    }
    default:
      return failure(id, -32601, `Method not found: ${m.method}`);
  }
}

function success(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function failure(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}
