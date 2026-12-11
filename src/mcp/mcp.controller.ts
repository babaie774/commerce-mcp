import { Controller, Delete, Get, Logger, Post, Req, Res } from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { authenticate, challenge } from '../auth/bearer.js';
import { RateLimitService, rateLimitMessage } from '../auth/rate-limit.js';
import { checkToolScopes } from '../auth/scopes.js';
import { TokenService, type AuthInfo } from '../auth/token.service.js';
import { McpServerFactory } from './mcp-server.factory.js';

@Controller('mcp')
export class McpController {
  private readonly logger = new Logger(McpController.name);

  constructor(
    private readonly factory: McpServerFactory,
    private readonly tokens: TokenService,
    private readonly limits: RateLimitService,
  ) {}

  @Post()
  async handle(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const started = performance.now();
    const resource = this.tokens.resources.mcp;

    // 1. Who is calling? No valid token -> 401 + where to get one (MCP auth spec, RFC 9728).
    const result = await authenticate(req, this.tokens, resource);
    if (!result.ok) {
      reply
        .code(401)
        .header('www-authenticate', result.wwwAuthenticate)
        .send(rpcError(-32001, result.message));
      return;
    }
    // 2. Too many requests from this token owner? -> 429 + Retry-After. Counted after the token
    //    check (an unknown caller has no budget to spend) and before any tool code runs.
    const limit = await this.limits.hit(result.auth);
    if (!limit.allowed) {
      reply
        .code(429)
        .header('retry-after', String(limit.retryAfterSeconds))
        .send(rpcError(-32029, rateLimitMessage(limit)));
      return;
    }
    // 3. May they call this tool? Missing scope -> 403 insufficient_scope with the scope to ask for
    //    (MCP "step-up" authorization). Checked before any tool code runs.
    const scopes = checkToolScopes(req.body, result.auth.scopes);
    if (!scopes.ok) {
      const scope = scopes.missing.join(' ');
      reply
        .code(403)
        .header('www-authenticate', challenge(resource, { error: 'insufficient_scope', scope }))
        .send(rpcError(-32003, `This token lacks scope: ${scope}`));
      return;
    }
    // The SDK passes req.auth to tool handlers as extra.authInfo.
    (req.raw as typeof req.raw & { auth?: AuthInfo }).auth = result.auth;

    const server = this.factory.create(result.auth);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless mode
      enableJsonResponse: true,
    });
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    // We write to the raw Node response from here, so Fastify must not send its own reply.
    reply.hijack();
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (err) {
      this.logger.error(`MCP request failed: ${(err as Error).message}`);
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal error' },
            id: null,
          }),
        );
      }
    } finally {
      const body = req.body as { method?: string; params?: { name?: string } } | undefined;
      this.logger.log(
        JSON.stringify({
          event: 'mcp_request',
          method: body?.method,
          tool: body?.params?.name,
          client: result.auth.clientId,
          ms: Math.round(performance.now() - started),
        }),
      );
    }
  }

  /** Stateless server: no SSE stream (GET) and no sessions to delete (DELETE). */
  @Get()
  @Delete()
  notAllowed(@Res() reply: FastifyReply): void {
    reply
      .code(405)
      .header('allow', 'POST')
      .send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  }
}

const rpcError = (code: number, message: string) => ({
  jsonrpc: '2.0',
  error: { code, message },
  id: null,
});
