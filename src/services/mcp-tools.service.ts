import { z } from 'zod';
import { AppError } from '../core/exceptions';
import { Env } from '../core/types';
import { AuditLogQuerySchema } from '../schemas/audit-log.schema';
import { User } from '../schemas/user.schema';
import * as auditLogService from './audit-log.service';

/**
 * The tools this Worker offers to MCP clients. A tool is a thin adapter, like a
 * router: it validates its arguments, checks what the user may do, calls a
 * service and returns plain JSON. Replace the two examples with the project's
 * own tools; the protocol (mcp.service.ts) and the OAuth flow stay as they are.
 */

/** Sent to the client at initialize: how to use the tools, in a few lines. */
export const INSTRUCTIONS = `Example MCP server of the base API.
whoami tells who you are signed in as and with which roles. Platform admins can read the audit log with search_audit_logs.`;

export interface ToolContext {
  env: Env;
  user: User;
  now: Date;
}

/** A failure the model should read and act on: becomes a tool result with isError. */
export class ToolError extends Error {
  override name = 'ToolError';
}

interface Tool {
  name: string;
  title: string;
  description: string;
  // JSON Schema shown to the client; `args` validates the same shape on the way in
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  args: z.ZodTypeAny;
  run(ctx: ToolContext, args: any): Promise<unknown>;
}

const TOOLS: Tool[] = [
  {
    name: 'whoami',
    title: 'Who am I',
    description: 'The signed-in user: id, email, name and roles.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    args: z.object({}).passthrough(),
    async run(ctx) {
      const { id, email, name, roles } = ctx.user;
      return { id, email, name, roles };
    },
  },
  {
    name: 'search_audit_logs',
    title: 'Search the audit log',
    description: 'Calls to the API between two dates (YYYY-MM-DD, UTC, both included), newest first. Platform admins only.',
    inputSchema: {
      type: 'object',
      properties: {
        start_date: { type: 'string', description: 'First day, YYYY-MM-DD' },
        end_date: { type: 'string', description: 'Last day, YYYY-MM-DD' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max results, default 50' },
      },
      required: ['start_date', 'end_date'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    args: AuditLogQuerySchema.extend({ limit: z.number().int().min(1).max(200).default(50) }),
    async run(ctx, args) {
      requireRole(ctx, 'admin');
      return { logs: await auditLogService.getByDateRange(ctx.env.DB, args) };
    },
  },
];

/** The tool list for tools/list. */
export function definitions(): Record<string, unknown>[] {
  return TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }));
}

export function exists(name: string): boolean {
  return TOOLS.some((t) => t.name === name);
}

/**
 * Run a tool. Expected failures (invalid arguments, missing role, a business
 * rule) come back as `{ error }`: the model reads them and fixes the call.
 * Anything else is a bug and propagates.
 */
export async function run(ctx: ToolContext, name: string, args: unknown): Promise<{ result?: unknown; error?: string }> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { error: `Unknown tool: ${name}` };
  const parsed = tool.args.safeParse(args ?? {});
  if (!parsed.success) {
    return { error: 'Invalid arguments: ' + parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') };
  }
  try {
    return { result: await tool.run(ctx, parsed.data) };
  } catch (e) {
    if (e instanceof ToolError || e instanceof AppError) return { error: e.message };
    throw e;
  }
}

/** @throws ToolError the user has none of the roles */
function requireRole(ctx: ToolContext, ...roles: string[]): void {
  if (!ctx.user.roles.some((role) => roles.includes(role))) {
    throw new ToolError(`This tool requires the role ${roles.join(' or ')}.`);
  }
}
