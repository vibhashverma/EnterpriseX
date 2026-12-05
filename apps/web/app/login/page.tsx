'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/api';
import { loginSchema } from '@/lib/schemas';
import { Button, Field, TextInput } from '@/components/ui';
// Baked in at build time. Deployments set NEXT_PUBLIC_SHOW_DEMO_ACCOUNTS=false so no credential hint is ever shown publicly.
const SHOW_DEMO_HINT = process.env.NEXT_PUBLIC_SHOW_DEMO_ACCOUNTS !== 'false';

export default function LoginPage() {
  const { login, status } = useAuth(); const router = useRouter();
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({}); const [formError, setFormError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { if (status === 'authenticated') router.replace('/dashboard'); }, [status, router]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setFormError(null);
    const f = new FormData(e.currentTarget); const parsed = loginSchema.safeParse({ email: f.get('email'), password: f.get('password') });
    if (!parsed.success) { const fe = parsed.error.flatten().fieldErrors; setErrors({ email: fe.email?.[0], password: fe.password?.[0] }); return; }
    setErrors({}); setBusy(true);
    try { await login(parsed.data.email, parsed.data.password); router.replace('/dashboard'); }
    catch (err) { setFormError(errorMessage(err)); } finally { setBusy(false); }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4">
      <h1 className="mb-1 text-3xl font-bold text-blue-900">EnterpriseX</h1>
      <p className="mb-6 text-sm text-slate-600">Integrated Finance, Procurement, Inventory &amp; Sales ERP. Demo environment with synthetic data only.</p>
      <form onSubmit={submit} noValidate className="space-y-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm" aria-label="Sign in">
        {formError && <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">{formError}</div>}
        <Field label="Email" error={errors.email}>{(p) => <TextInput {...p} name="email" type="email" autoComplete="username" defaultValue="" />}</Field>
        <Field label="Password" error={errors.password}>{(p) => <TextInput {...p} name="password" type="password" autoComplete="current-password" />}</Field>
        <Button type="submit" busy={busy} className="w-full">Sign in</Button>
      </form>
      {SHOW_DEMO_HINT && (
        <details className="mt-4 text-xs text-slate-600"><summary className="cursor-pointer">Demo accounts (password <code>Demo#Pass123</code>)</summary>
          <ul className="mt-2 list-disc pl-5"><li>proc@acme.test — Procurement</li><li>warehouse@acme.test — Warehouse</li><li>sales@acme.test — Sales</li><li>finance@acme.test — Finance</li><li>manager@acme.test — Dept manager (limit 10,000)</li><li>director@acme.test — Director (limit 1,000,000)</li><li>admin@acme.test — Administrator</li></ul>
        </details>
      )}
    </main>
  );
}
