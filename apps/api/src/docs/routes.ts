import type { Express } from 'express';

export interface RouteInfo { method: string; path: string }

const TAIL = '\\/?(?=\\/|$)';   // the suffix Express appends to every mount-path regexp

/** Enumerate every route actually mounted on the Express app (the source of truth for API documentation). */
export function listRoutes(app: Express): RouteInfo[] {
  const out: RouteInfo[] = [];
  const mount = (layer: any): string => String(layer.regexp.source).replace('^', '').replace(TAIL, '').split('\\/').join('/');
  const walk = (stack: any[], prefix: string) => {
    for (const l of stack) {
      if (l.route) {
        for (const m of Object.keys(l.route.methods)) out.push({ method: m.toUpperCase(), path: (prefix + l.route.path).replace(/\/+$/, '') || '/' });
      } else if (l.name === 'router' && l.handle?.stack) walk(l.handle.stack, prefix + mount(l));
    }
  };
  walk((app as any)._router.stack, '');
  return out.sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method));
}
