'use client';
import { useState } from 'react';
import { useAuth } from '@/lib/auth';
import { post, useAction, useApi } from '@/lib/hooks';
import { fmtMoney } from '@/lib/format';
import { Button, Card, DataTable, Field, QueryView, TextInput } from '@/components/ui';

interface Row { id: string; doc_type: string; doc_id: string; doc_number: string; amount: string; requested_by: string }

export default function ApprovalsPage() {
  const { me } = useAuth(); const q = useApi<{ data: Row[] }>(['appr'], '/procurement/approvals'); const [comment, setComment] = useState('');
  const decide = useAction(({ id, decision }: { id: string; decision: 'approved' | 'rejected' }) => post(`/procurement/approvals/${id}/decide`, { decision, ...(comment ? { comment } : {}) }),
    { success: 'Decision recorded', invalidate: [['appr'], ['po']] });
  const limits = me?.scopes.filter((s) => s.approvalLimit).map((s) => Number(s.approvalLimit)) ?? [];
  const limit = limits.length ? String(Math.max(...limits)) : null;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Approvals inbox</h1>
      <p className="text-sm text-slate-600">{limit ? <>Your approval limit is <strong>{fmtMoney(limit)}</strong>. Documents above it must be escalated to a higher approver. You can never approve your own submissions.</> : 'You do not hold an approval limit.'}</p>
      <Card title="Pending documents">
        <div className="mb-3 max-w-md"><Field label="Comment (optional, recorded in the audit trail)">{(p) => <TextInput {...p} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} />}</Field></div>
        <QueryView q={q} empty={(d) => d.data.length === 0}>
          {(d) => <DataTable caption="Pending approvals" rows={d.data} cols={[
            { key: 'doc_number', header: 'Document' }, { key: 'doc_type', header: 'Type', render: (r) => r.doc_type.replace(/_/g, ' ') },
            { key: 'amount', header: 'Amount', numeric: true, render: (r) => fmtMoney(r.amount) },
            { key: 'actions', header: 'Decision', render: (r) => <div className="flex gap-2"><Button onClick={() => decide.mutate({ id: r.id, decision: 'approved' })} disabled={decide.isPending} aria-label={`Approve ${r.doc_number}`}>Approve</Button><Button variant="danger" onClick={() => decide.mutate({ id: r.id, decision: 'rejected' })} disabled={decide.isPending} aria-label={`Reject ${r.doc_number}`}>Reject</Button></div> },
          ]} />}
        </QueryView>
      </Card>
    </div>
  );
}
