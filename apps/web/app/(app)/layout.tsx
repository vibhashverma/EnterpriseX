'use client';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { ROLE_LABEL, canOpen, visibleNav } from '@/lib/nav';
import { Button, EmptyState, Loading } from '@/components/ui';

export default function AppShell({ children }: { children: ReactNode }) {
  const { status, me, logout } = useAuth(); const router = useRouter(); const path = usePathname(); const [open, setOpen] = useState(false);
  useEffect(() => { if (status === 'anonymous') router.replace('/login'); }, [status, router]);
  useEffect(() => setOpen(false), [path]);
  if (status !== 'authenticated' || !me) return <Loading label="Checking your session…" />;

  const nav = visibleNav(me.permissions);
  const roles = [...new Set(me.scopes.map((s) => ROLE_LABEL[s.role] ?? s.role))].join(', ');
  const allowed = canOpen(path, me.permissions);

  return (
    <div className="min-h-screen md:grid md:grid-cols-[14rem_1fr]">
      <a href="#main" className="skip-link">Skip to main content</a>
      <aside className="border-b border-slate-200 bg-blue-950 text-white md:min-h-screen md:border-b-0">
        <div className="flex items-center justify-between px-4 py-3">
          <Link href="/dashboard" className="text-lg font-bold">EnterpriseX</Link>
          <button className="rounded border border-blue-300 px-2 py-1 text-sm md:hidden" aria-expanded={open} aria-controls="main-nav" onClick={() => setOpen(!open)}>Menu</button>
        </div>
        <nav id="main-nav" aria-label="Main" className={`${open ? 'block' : 'hidden'} px-2 pb-3 md:block`}>
          <ul className="space-y-1">
            {nav.map((n) => {
              const active = path === n.href || path.startsWith(n.href + '/');
              return <li key={n.href}><Link href={n.href} aria-current={active ? 'page' : undefined} className={`block rounded px-3 py-2 text-sm ${active ? 'bg-blue-700 font-semibold' : 'hover:bg-blue-900'}`}>{n.label}</Link></li>;
            })}
          </ul>
        </nav>
      </aside>
      <div className="flex min-w-0 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
          <div className="text-sm"><span className="font-medium">{me.name}</span> <span className="text-slate-500">· {roles}</span></div>
          <Button variant="secondary" onClick={() => logout().then(() => router.replace('/login'))}>Sign out</Button>
        </header>
        <main id="main" className="min-w-0 flex-1 p-4 md:p-6" tabIndex={-1}>
          {allowed ? children : <EmptyState title="You do not have access to this module" hint="Ask an administrator if you need it. (The server enforces this too.)" />}
        </main>
      </div>
    </div>
  );
}
