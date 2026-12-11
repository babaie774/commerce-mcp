import { z } from 'zod';

const url = z.url({ protocol: /^https?$/ }).transform((u) => u.replace(/\/+$/, ''));

const Env = z.object({
  API_URL: url.default('http://localhost:3000'),
  API_PUBLIC_URL: url.optional(),
  AGENT_CLIENT_ID: z.string().min(1).default('demo-agent'),
  AGENT_CLIENT_SECRET: z.string().min(1).default('dev-agent-secret-change-me'),
  APPROVER_CLIENT_ID: z.string().min(1).default('demo-approver'),
  APPROVER_CLIENT_SECRET: z.string().min(1).default('dev-approver-secret-change-me'),
});

export interface WebEnv {
  /** Where this server reaches the API. */
  apiUrl: string;
  /** The API's PUBLIC_BASE_URL: issuer and token audiences are built from it. */
  apiPublicUrl: string;
  agent: { clientId: string; clientSecret: string };
  approver: { clientId: string; clientSecret: string };
}

/** Server-side settings. Read once per process; never sent to the browser. */
export function loadWebEnv(source: Record<string, string | undefined> = process.env): WebEnv {
  const parsed = Env.safeParse(
    Object.fromEntries(Object.entries(source).filter(([, v]) => v !== '')),
  );
  if (!parsed.success) throw new Error(`Bad web config: ${z.prettifyError(parsed.error)}`);
  const e = parsed.data;
  return {
    apiUrl: e.API_URL,
    apiPublicUrl: e.API_PUBLIC_URL ?? e.API_URL,
    agent: { clientId: e.AGENT_CLIENT_ID, clientSecret: e.AGENT_CLIENT_SECRET },
    approver: { clientId: e.APPROVER_CLIENT_ID, clientSecret: e.APPROVER_CLIENT_SECRET },
  };
}
