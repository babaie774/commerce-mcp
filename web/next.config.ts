import path from 'node:path';
import type { NextConfig } from 'next';

// The chat panel runs the same agent loop as `npm run agent` (../src/agent). That code is
// NodeNext ESM (imports end in .js but the files are .ts), so we build with webpack and its
// extensionAlias; Turbopack does not map .js to .ts yet.
const repoRoot = path.join(import.meta.dirname, '..');

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: repoRoot,
  poweredByHeader: false,
  experimental: { externalDir: true },
  webpack(cfg) {
    cfg.resolve.extensionAlias = { '.js': ['.ts', '.tsx', '.js'] };
    return cfg;
  },
};

export default config;
