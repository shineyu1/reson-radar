/**
 * Standard Brain-Agnostic Local MCP Server (JSON-RPC 2.0 over stdio + protected loopback HTTP).
 * Exposes all `@reson/tools` Web3 tools + `intel.db` read/FTS5/write-gate + task-board + skills tools.
 * ZERO Mastra or Hermes framework code — any MCP-capable brain plugs straight in.
 */

import crypto from 'node:crypto';
import http from 'node:http';
import readline from 'node:readline';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_ALPHARADAR_TOOL_SCOPES,
  IntelWriteGate,
  ScopedToolRegistry,
  ToolScopeDeniedError,
  errResult,
  isValidToolPermissionScope,
  type FetchFn,
  type RpcCircuitBreaker,
  type SourceHealthGate,
  type ToolPermissionScope,
  type ToolResult,
  type XFetcher,
} from '@reson/tools';
import { buildWeb3ToolDefinitions, type McpToolDefinition } from './web3-tool-defs.js';
import { buildIntelAndGovernanceToolDefinitions } from './intel-tool-defs.js';
import { buildTeamToolDefinitions } from './team-tool-def.js';

export const MCP_PROTOCOL_VERSION = '2024-11-05';

export interface McpServerOptions {
  intelDb: DatabaseSync;
  governanceDir: string;
  writeGate?: IntelWriteGate;
  xFetcher?: XFetcher;
  fetchFn?: FetchFn;
  rpcCircuitBreaker?: RpcCircuitBreaker;
  sourceHealthGate?: SourceHealthGate;
  serverName?: string;
  serverVersion?: string;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function timingSafeBearerMatch(headerVal: string | undefined, expectedToken: string): boolean {
  if (!headerVal || !expectedToken) return false;
  const prefix = 'Bearer ';
  if (!headerVal.startsWith(prefix)) return false;
  const provided = Buffer.from(headerVal.slice(prefix.length), 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

export class AlphaRadarMcpServer {
  readonly serverName: string;
  readonly serverVersion: string;
  readonly writeGate: IntelWriteGate;
  readonly registry = new ScopedToolRegistry();
  private readonly tools = new Map<string, McpToolDefinition & { scope: ToolPermissionScope }>();

  constructor(opts: McpServerOptions) {
    this.serverName = opts.serverName || 'alpharadar-mcp-server';
    this.serverVersion = opts.serverVersion || '1.0.0';
    this.writeGate = opts.writeGate || new IntelWriteGate(opts.intelDb);

    const web3Defs = buildWeb3ToolDefinitions({
      intelDb: opts.intelDb,
      xFetcher: opts.xFetcher,
      fetchFn: opts.fetchFn,
      rpcCircuitBreaker: opts.rpcCircuitBreaker,
      sourceHealthGate: opts.sourceHealthGate,
    });
    const intelDefs = buildIntelAndGovernanceToolDefinitions({
      intelDb: opts.intelDb,
      writeGate: this.writeGate,
      governanceDir: opts.governanceDir,
    });
    const teamDefs = buildTeamToolDefinitions({
      intelDb: opts.intelDb,
      xFetcher: opts.xFetcher,
    });

    for (const def of [...web3Defs, ...intelDefs, ...teamDefs]) {
      const scope: ToolPermissionScope =
        def.scope ?? DEFAULT_ALPHARADAR_TOOL_SCOPES[def.name] ?? 'owner_admin';
      this.tools.set(def.name, { ...def, scope });
      this.registry.register({
        name: def.name,
        scope,
        description: def.description,
        readOnly: scope === 'public_readonly',
      });
    }
  }

  listTools(): Array<{
    name: string;
    description: string;
    scope: ToolPermissionScope;
    inputSchema: Record<string, unknown>;
  }> {
    return Array.from(this.tools.values()).map((t) => ({
      name: t.name,
      description: t.description,
      scope: t.scope,
      inputSchema: t.inputSchema,
    }));
  }

  listToolsForScope(scope: ToolPermissionScope): Array<{
    name: string;
    description: string;
    scope: ToolPermissionScope;
    inputSchema: Record<string, unknown>;
  }> {
    const allowedNames = new Set(this.registry.listByScope(scope).map((m) => m.name));
    return this.listTools().filter((t) => allowedNames.has(t.name));
  }

  getToolScope(name: string): ToolPermissionScope | undefined {
    return this.registry.getMetadata(name)?.scope;
  }

  hasTool(name: string): boolean {
    return this.tools.has(name);
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    opts?: { callerScope?: ToolPermissionScope }
  ): Promise<ToolResult<unknown>> {
    const def = this.tools.get(name);
    if (!def) {
      return errResult('TOOL_NOT_FOUND', `Unknown MCP tool "${name}"`);
    }
    if (opts?.callerScope !== undefined) {
      try {
        this.registry.assertScopeAllowed(name, opts.callerScope);
      } catch (err) {
        if (err instanceof ToolScopeDeniedError) {
          return errResult(err.code, err.message);
        }
        return errResult('TOOL_SCOPE_DENIED', String((err as Error)?.message || err));
      }
    }
    try {
      return await def.handler(args || {});
    } catch (err) {
      return errResult('TOOL_EXECUTION_ERROR', String((err as Error)?.message || err));
    }
  }

  async handleJsonRpc(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: req?.id ?? null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const isNotification = req.id === undefined;
    const id = req.id ?? null;

    if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
      return null;
    }

    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: this.serverName, version: this.serverVersion },
        },
      };
    }

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (req.method === 'tools/list') {
      const requestedScope = req.params?.scope;
      const tools = isValidToolPermissionScope(requestedScope)
        ? this.listToolsForScope(requestedScope)
        : this.listTools();
      return {
        jsonrpc: '2.0',
        id,
        result: { tools },
      };
    }

    if (req.method === 'tools/call') {
      const toolName = String(req.params?.name || '').trim();
      const toolArgs = (req.params?.arguments && typeof req.params.arguments === 'object'
        ? req.params.arguments
        : {}) as Record<string, unknown>;
      const callerScope = isValidToolPermissionScope(req.params?.scope) ? req.params.scope : undefined;

      if (!toolName) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing params.name for tools/call' },
        };
      }

      const result = await this.callTool(toolName, toolArgs, callerScope ? { callerScope } : undefined);
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          isError: !result.ok,
          structuredContent: result,
        },
      };
    }

    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  /**
   * Standard MCP stdio transport (newline-delimited JSON-RPC 2.0).
   */
  startStdio(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout
  ): readline.Interface {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    rl.on('line', async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: JsonRpcRequest;
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequest;
      } catch {
        const parseErr: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        };
        output.write(`${JSON.stringify(parseErr)}\n`);
        return;
      }
      const resp = await this.handleJsonRpc(parsed);
      if (resp) {
        output.write(`${JSON.stringify(resp)}\n`);
      }
    });
    return rl;
  }

  /**
   * Protected loopback-only HTTP MCP endpoint (`127.0.0.1` ONLY + mandatory Bearer authToken).
   */
  createLoopbackHttpServer(opts: { authToken: string }): http.Server {
    const token = String(opts.authToken || '').trim();
    if (!token) {
      throw new Error('MCP_HTTP_FAIL_CLOSED: authToken is required for loopback HTTP MCP server');
    }

    return http.createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/mcp') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error_code: 'NOT_FOUND' }));
        return;
      }
      if (!timingSafeBearerMatch(req.headers.authorization, token)) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error_code: 'UNAUTHORIZED' }));
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      req.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes <= 1_048_576) chunks.push(chunk);
      });
      req.on('end', async () => {
        if (totalBytes > 1_048_576) {
          res.writeHead(413, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large' } }));
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRpcRequest;
          const resp = await this.handleJsonRpc(parsed);
          res.writeHead(resp ? 200 : 204, { 'content-type': 'application/json' });
          res.end(resp ? JSON.stringify(resp) : '');
        } catch {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        }
      });
    });
  }
}

export function createAlphaRadarMcpServer(opts: McpServerOptions): AlphaRadarMcpServer {
  return new AlphaRadarMcpServer(opts);
}
