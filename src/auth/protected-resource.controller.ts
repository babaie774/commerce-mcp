import { Controller, Get, Inject } from '@nestjs/common';
import { ENV, Env } from '../config/env.js';
import { MCP_SCOPES, SCOPES } from './scopes.js';
import { TokenService } from './token.service.js';

/**
 * RFC 9728 protected resource metadata. An MCP client that gets a 401 reads this to learn
 * which authorization server to use and which scopes exist. The path-suffixed URL
 * (/.well-known/oauth-protected-resource/mcp) is what the MCP spec tries first.
 */
@Controller('.well-known/oauth-protected-resource')
export class ProtectedResourceController {
  constructor(
    private readonly tokens: TokenService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get()
  root() {
    return this.mcp();
  }

  @Get('mcp')
  mcp() {
    return this.doc(this.tokens.resources.mcp, MCP_SCOPES, 'commerce-mcp MCP server');
  }

  @Get('api')
  api() {
    return this.doc(
      this.tokens.resources.api,
      [...MCP_SCOPES.filter((s) => s !== SCOPES.catalogRead), SCOPES.ordersApprove],
      'commerce-mcp store API',
    );
  }

  private doc(resource: string, scopes: readonly string[], name: string) {
    return {
      resource,
      authorization_servers: [this.tokens.issuer],
      scopes_supported: scopes,
      bearer_methods_supported: ['header'],
      resource_name: name,
      resource_documentation: `${this.env.PUBLIC_BASE_URL}/docs`,
    };
  }
}
