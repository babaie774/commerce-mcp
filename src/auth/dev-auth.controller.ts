import { Body, Controller, Get, Headers, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { DevAuthService, OAuthError } from './dev-auth.service.js';
import { TokenService } from './token.service.js';

type Params = Record<string, string | undefined>;

/** HTTP side of the dev authorization server. Only mounted when AUTH_MODE=dev. */
@Controller()
export class DevAuthController {
  constructor(
    private readonly auth: DevAuthService,
    private readonly tokens: TokenService,
  ) {}

  /** RFC 8414 authorization server metadata. */
  @Get('.well-known/oauth-authorization-server')
  metadata() {
    return this.auth.metadata();
  }

  @Get('oauth/jwks')
  jwks() {
    return this.tokens.publicJwks;
  }

  @Post('oauth/token')
  async token(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Params | undefined,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    // Tokens must never be cached by a proxy or the browser (RFC 6749 section 5.1).
    reply.header('cache-control', 'no-store').header('pragma', 'no-cache');
    try {
      reply.code(200).send(await this.auth.token(authorization, flat(body)));
    } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      if (e.status === 401) reply.header('www-authenticate', 'Basic realm="commerce-mcp"');
      reply.code(e.status).send({ error: e.error, error_description: e.description });
    }
  }

  @Get('oauth/authorize')
  async authorize(@Query() query: Params, @Res() reply: FastifyReply): Promise<void> {
    try {
      const r = await this.auth.startAuthorization(flat(query));
      if (r.kind === 'redirect') return void reply.redirect(r.location, 302);
      page(reply, 200, consentHtml(r.requestId, r.client.id, r.scopes, r.resource));
    } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      page(reply, 400, `<h1>Sign-in error</h1><p>${esc(e.description)}</p>`);
    }
  }

  @Post('oauth/authorize')
  async decide(@Body() body: Params | undefined, @Res() reply: FastifyReply): Promise<void> {
    const b = flat(body);
    try {
      reply.redirect(await this.auth.decide(b.request_id, b.decision === 'allow'), 302);
    } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      page(reply, 400, `<h1>Sign-in error</h1><p>${esc(e.description)}</p>`);
    }
  }
}

/** Repeated form fields arrive as arrays; OAuth parameters must not repeat, so keep strings only. */
function flat(input: Params | Record<string, unknown> | undefined): Params {
  const out: Params = {};
  for (const [k, v] of Object.entries(input ?? {})) if (typeof v === 'string') out[k] = v;
  return out;
}

function page(reply: FastifyReply, status: number, inner: string) {
  reply
    .code(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-store')
    // The consent page must not be framed (clickjacking) and runs no scripts.
    .header('x-frame-options', 'DENY')
    .header(
      'content-security-policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    )
    .send(
      `<!doctype html><html><head><meta charset="utf-8"><title>commerce-mcp sign-in</title>` +
        `<style>body{font-family:system-ui;max-width:32rem;margin:3rem auto}button{padding:.5rem 1rem;margin-right:.5rem}</style>` +
        `</head><body>${inner}</body></html>`,
    );
}

function consentHtml(requestId: string, clientId: string, scopes: string[], resource: string) {
  return (
    `<h1>Allow access?</h1><p><b>${esc(clientId)}</b> wants to use <code>${esc(resource)}</code> ` +
    `as <b>dev-shopper-1</b> (dev sign-in, no password).</p><ul>` +
    scopes.map((s) => `<li><code>${esc(s)}</code></li>`).join('') +
    `</ul><form method="post" action="/oauth/authorize">` +
    `<input type="hidden" name="request_id" value="${esc(requestId)}">` +
    `<button name="decision" value="allow">Allow</button>` +
    `<button name="decision" value="deny">Deny</button></form>`
  );
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
