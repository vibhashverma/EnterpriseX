import type { NextConfig } from 'next';
import { join } from 'node:path';

// The browser only ever talks to this origin; /api/* is proxied to the Express API. That keeps the refresh cookie
// (Path=/api/v1/auth) first-party and valid, and avoids CORS entirely.
const API = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4310';

const config: NextConfig = {
  poweredByHeader: false,
  output: 'standalone',
  outputFileTracingRoot: join(__dirname, '../../'),   // monorepo: trace dependencies from the workspace root
  async rewrites() { return [{ source: '/api/:path*', destination: `${API}/api/:path*` }]; },
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    ] }];
  },
};
export default config;
