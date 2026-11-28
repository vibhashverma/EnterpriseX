# State machines and posting rules

Generated from `apps/api/src/docs/catalog.ts` by `npm run docs:api`. Do not edit by hand.

## Requisition

```mermaid
stateDiagram-v2
  draft --> submitted: submit (creates approval request)
  submitted --> approved: approve (limit, scope, SoD)
  submitted --> rejected: reject (final)
  approved --> converted: convert to draft PO
```

| From | To | Trigger |
|---|---|---|
| draft | submitted | submit (creates approval request) |
| submitted | approved | approve (limit, scope, SoD) |
| submitted | rejected | reject (final) |
| approved | converted | convert to draft PO |

## Purchase order

```mermaid
stateDiagram-v2
  draft --> pending_approval: submit
  pending_approval --> approved: approve (within limit)
  pending_approval --> draft: reject
  approved --> partially_received: receipt (partial)
  approved --> received: receipt (full)
  partially_received --> received: receipt (remaining)
  partially_received --> approved: receipt reversal
  received --> approved: receipt reversal
```

| From | To | Trigger |
|---|---|---|
| draft | pending_approval | submit |
| pending_approval | approved | approve (within limit) |
| pending_approval | draft | reject |
| approved | partially_received | receipt (partial) |
| approved | received | receipt (full) |
| partially_received | received | receipt (remaining) |
| partially_received | approved | receipt reversal |
| received | approved | receipt reversal |

## Goods receipt

```mermaid
stateDiagram-v2
  posted --> reversed: reverse (only if not invoiced)
```

| From | To | Trigger |
|---|---|---|
| posted | reversed | reverse (only if not invoiced) |

## Vendor invoice

```mermaid
stateDiagram-v2
  [*] --> posted: three-way match passes
  [*] --> match_exception: match fails
  posted --> partially_paid: payment < balance
  posted --> paid: payment = balance
  partially_paid --> paid: final payment
  posted --> reversed: reverse (unpaid only)
  paid --> posted: payment reversal (compensation)
```

| From | To | Trigger |
|---|---|---|
| ∅ | posted | three-way match passes |
| ∅ | match_exception | match fails |
| posted | partially_paid | payment < balance |
| posted | paid | payment = balance |
| partially_paid | paid | final payment |
| posted | reversed | reverse (unpaid only) |
| paid | posted | payment reversal (compensation) |

## Vendor payment

```mermaid
stateDiagram-v2
  posted --> reversed: reverse (compensation)
```

| From | To | Trigger |
|---|---|---|
| posted | reversed | reverse (compensation) |

## Sales order

```mermaid
stateDiagram-v2
  draft --> confirmed: confirm + reserve
  draft --> cancelled: cancel
  confirmed --> cancelled: cancel (releases reservations)
  confirmed --> partially_shipped: ship (partial)
  confirmed --> shipped: ship (full)
  partially_shipped --> shipped: ship (remaining)
  shipped --> invoiced: invoice (all shipped quantity)
```

| From | To | Trigger |
|---|---|---|
| draft | confirmed | confirm + reserve |
| draft | cancelled | cancel |
| confirmed | cancelled | cancel (releases reservations) |
| confirmed | partially_shipped | ship (partial) |
| confirmed | shipped | ship (full) |
| partially_shipped | shipped | ship (remaining) |
| shipped | invoiced | invoice (all shipped quantity) |

## Customer invoice

```mermaid
stateDiagram-v2
  posted --> partially_paid: receipt < balance
  posted --> paid: receipt = balance
  partially_paid --> paid: final receipt
```

| From | To | Trigger |
|---|---|---|
| posted | partially_paid | receipt < balance |
| posted | paid | receipt = balance |
| partially_paid | paid | final receipt |

## Stock adjustment

```mermaid
stateDiagram-v2
  pending --> posted: approve (different person, needs stock)
  pending --> rejected: reject
```

| From | To | Trigger |
|---|---|---|
| pending | posted | approve (different person, needs stock) |
| pending | rejected | reject |

## Financial period

```mermaid
stateDiagram-v2
  open --> closed: close (no draft entries)
  closed --> open: reopen (reason, audited)
```

| From | To | Trigger |
|---|---|---|
| open | closed | close (no draft entries) |
| closed | open | reopen (reason, audited) |

## Approval request

```mermaid
stateDiagram-v2
  pending --> approved: approve (limit, scope, SoD)
  pending --> rejected: reject
```

| From | To | Trigger |
|---|---|---|
| pending | approved | approve (limit, scope, SoD) |
| pending | rejected | reject |

## Purchase-to-pay workflow

```mermaid
stateDiagram-v2
  running --> completed: all steps done
  running --> compensating: business failure
  compensating --> compensated: all done steps reversed
  running --> stuck: retries exhausted / post-payment failure
  compensating --> stuck: compensation failed
  stuck --> running: admin resume
  stuck --> compensating: admin resume
```

| From | To | Trigger |
|---|---|---|
| running | completed | all steps done |
| running | compensating | business failure |
| compensating | compensated | all done steps reversed |
| running | stuck | retries exhausted / post-payment failure |
| compensating | stuck | compensation failed |
| stuck | running | admin resume |
| stuck | compensating | admin resume |

## Posting rules (journal effects)

| Business event | Debit | Credit |
|---|---|---|
| Goods receipt | Inventory (1200) | GRNI (2100) |
| Vendor invoice (matched) | GRNI (2100) at PO price; Input tax (1300); Purchase price variance (5100) if invoice price is higher | Accounts payable (2000); PPV credit if invoice price is lower |
| Vendor payment | Accounts payable (2000) | Bank (1000) |
| Shipment | Cost of goods sold (5000) at weighted-average cost | Inventory (1200) |
| Customer invoice | Accounts receivable (1100) | Sales revenue (4000); Output tax (2200) |
| Customer receipt | Bank (1000) | Accounts receivable (1100) |
| Stock adjustment — loss | Inventory adjustments (5200) | Inventory (1200) |
| Stock adjustment — gain | Inventory (1200) | Inventory adjustments (5200) |
| Any reversal | Credit side of the original | Debit side of the original |
