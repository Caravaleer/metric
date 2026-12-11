# Metric architecture

This document describes how Metric moves money and scores credit risk: the
money representation, transaction boundaries, the double-entry ledger, the
insurance pool, the API error and idempotency contracts, and the risk model.

## 1. Request flow

Every money-moving endpoint (`POST /api/loans/fund`, `/api/loans/repay`,
`/api/loans/default`, `/api/insurance-pool`) follows the same path:

```mermaid
sequenceDiagram
    participant C as Client
    participant R as Route handler
    participant I as idempotency_keys
    participant P as loan-operations (pure)
    participant DB as MongoDB transaction

    C->>R: POST + JSON body (+ Idempotency-Key)
    R->>R: session check (401), Zod validation (400)
    R->>I: look up (user, endpoint, key)
    alt completed with same body
        I-->>C: stored status + body, Idempotent-Replayed: true
    else same key, different body
        I-->>C: 409 idempotency_key_reused
    else new key
        R->>I: insert in_progress record (unique index = lock)
        R->>DB: startSession + withTransaction
        DB->>R: read loan + users + pool (session)
        R->>P: plan(snapshots)
        P-->>R: new balances + ledger postings, or typed error
        R->>DB: update loan, balances, pool
        R->>DB: insert balanced journal into ledger_journals
        DB-->>R: commit (or abort on any error)
        R->>I: mark completed with response
        R-->>C: 200/201 + body
    end
```

The rules live in `src/lib/loan-operations.ts` as pure functions over plain
snapshots (`UserSnapshot`, `LoanSnapshot`). The route handlers only read
documents inside the transaction, call a planner, and apply what it returns.
That split is what lets the unit tests cover self-funding, role checks, state
transitions, insufficient balances, repayment allocation and insurance payout
without a database.

## 2. Money representation

- All amounts that are stored, compared, or posted are integer cents
  (`amountCents`, `balanceCents`, `repaidAmountCents`, `totalDueCents`).
- Rates are integer basis points. Interest is
  `round_half_up(principalCents * rateBps * months / 120000)` and the
  insurance payout is `floor(outstandingCents * 8000 / 10000)`. Both use
  BigInt for the intermediate product, so large principals do not lose
  precision.
- Dollar floats exist only at the boundary. Request schemas reject amounts
  with fractions of a cent (`hasWholeCents`) and convert once with
  `dollarsToCents`, which normalises to 15 significant digits so `19.99`
  becomes `1999`, not `1998`.
- The legacy dollar fields (`balance`, `amount`, `repaidAmount`) are still
  written next to the cent fields because existing UI reads them. They are
  never read back for arithmetic when a cent field exists (`readCents`).
- Repayments are exact. The old `remainingDue + 0.01` tolerance is gone: a
  full repayment pays exactly `totalDueCents - repaidAmountCents`, and a
  partial repayment one cent above that is rejected with 422.
- Repayments are allocated principal-first (`allocateRepaymentCents`): a
  payment retires outstanding principal before any interest.
- Recovery-plan installments are split with the remainder cents on the
  earliest installments, so they always sum to the residual exactly.

## 3. Transactions

Each money-moving request runs inside `runTransaction`
(`src/lib/route-helpers.ts`), which wraps `ClientSession.withTransaction`
with `readConcern: snapshot` and `writeConcern: majority`.

- **Atomicity.** The loan update, both balance updates, the pool update and
  the ledger journal commit together or not at all. A thrown `ApiError` or
  `LedgerImbalanceError` aborts the transaction.
- **Isolation.** Reads see a single snapshot. If two transactions write the
  same document (two lenders funding the same loan, two repayments from the
  same wallet), MongoDB raises a write conflict on one of them; the driver
  retries that transaction from the start, and on retry the planner sees the
  committed state (the loan is no longer `pending`, the balance is lower) and
  returns the appropriate 409 or 422. Funding additionally filters the update
  on `status: "pending"`.
- **Operations are sequential.** The driver does not support concurrent
  operations on one session inside a transaction, so handlers await each read
  and write in turn.
- **Requirement.** Multi-document transactions need a replica set or sharded
  cluster. Atlas qualifies; a standalone local `mongod` does not, and every
  money-moving endpoint will fail on one. For local development run
  `mongod --replSet rs0` and `rs.initiate()` once.

## 4. Double-entry ledger

### Chart of accounts

Account ids are `<type>:<owner>`. Normal balance is the side that increases
the account.

| Account type | Normal | Owner | Meaning |
| --- | --- | --- | --- |
| `lender_wallet` | credit | user | Cash held for a user acting as lender |
| `borrower_wallet` | credit | user | Cash held for a user acting as borrower |
| `loan_principal` | debit | loan | Principal the borrower still owes the lender |
| `borrower_principal_due` | credit | loan | The borrower's side of that obligation |
| `interest_income` | credit | lender | Interest earned |
| `interest_expense` | debit | borrower | Interest paid |
| `insurance_pool` | credit | platform | Default-insurance reserve |
| `default_recovery` | debit | loan | Uninsured principal moved to a recovery plan |
| `platform_grants` | debit | platform | Cash the platform credits to users (onboarding grant, vouch reward, pool seed) |

Wallets are liabilities of the platform: a credit increases what the platform
holds for the user. A user has one cash balance (`users.balanceCents`); the
wallet type records which role the user acted in for that journal, and the
user's balance according to the ledger is the sum of both wallet accounts
(`walletBalanceFromTrialBalance`).

`loan_principal` / `borrower_principal_due` and `interest_expense` /
`interest_income` are memo pairs. They record the loan contract and earned
interest alongside the cash legs without changing total cash, so the
outstanding principal of any loan can be read straight from the ledger.

### Journals

| Event | Postings (amounts in cents) |
| --- | --- |
| Fund P | Dr `lender_wallet` P, Cr `borrower_wallet` P, Dr `loan_principal` P, Cr `borrower_principal_due` P |
| Repay R = p + i | Dr `borrower_wallet` R, Cr `lender_wallet` R, Dr `borrower_principal_due` p, Cr `loan_principal` p, Dr `interest_expense` i, Cr `interest_income` i |
| Default, payout X, residual U | Dr `insurance_pool` X, Cr `lender_wallet` X, Dr `borrower_principal_due` X, Cr `loan_principal` X, Dr `default_recovery` U, Cr `loan_principal` U |
| Pool contribution C | Dr wallet C, Cr `insurance_pool` C |
| Onboarding grant G | Dr `platform_grants` G, Cr wallet G (plus a $25 `platform_grants` -> `insurance_pool` seed) |
| Vouch reward V | Dr `platform_grants` V, Cr wallet V |

Zero-amount legs are omitted. After a default, `loan_principal` for the loan
is zero, `default_recovery` and `borrower_principal_due` both equal the
residual the borrower still owes under the recovery plan.

### Invariants and verification

- `verifyDoubleEntryBalance` runs before every insert: at least two postings,
  known account types, positive integer amounts, USD only, and
  sum(debits) == sum(credits). Failure throws `LedgerImbalanceError`, which
  aborts the transaction and surfaces as a 500 `ledger_imbalance`.
- `computeTrialBalance` re-verifies every journal, checks that the stored
  totals match the postings, builds per-account balances, and asserts the
  ledger-wide sum(debits) == sum(credits). `verifyLedgerCollection(db)` runs
  it over the whole collection; it is meant for an operator check or a
  scheduled job.
- Conservation: across all journals, wallet balances plus the insurance pool
  equal `platform_grants`. Money only enters through platform grants, and
  every other journal moves it between accounts. The ledger test walks a full
  grant, contribution, funding, two partial repayments and a default and
  checks this.
- Immutability: `recordLedgerJournal` is the only code path that writes
  `ledger_journals`, and it only inserts. Corrections are new journals. In
  production the application's database user should also be denied `update`
  and `remove` on that collection so the guarantee does not rest on code
  review alone.

### Reconciliation with cached balances

`users.balanceCents` and the pool document are caches updated in the same
transaction as the journal, so for any account created after the ledger was
introduced the cached balance equals the ledger balance. Accounts that hold a
balance from before the ledger existed need a one-off opening-balance journal
(Dr `platform_grants`, Cr wallet) before the two can be reconciled; that
migration is not included.

## 5. Insurance pool

- **Coverage.** On default the pool pays the lender
  `min(floor(80% of outstanding principal), pool balance)`. Outstanding
  principal is principal minus what has already been repaid under the
  principal-first allocation, so a half-repaid loan is insured on the unpaid
  half only. Unpaid interest is not insured.
- **Solvency.** The payout is capped at the pool balance, so the pool can
  never go negative; `planLoanDefault` computes the new pool balance from the
  value read inside the transaction, and concurrent defaults conflict on the
  pool document and are serialised by the transaction retry.
- **Residual.** Whatever the pool did not pay (20% when fully funded, more
  when it is short) becomes a recovery plan of four weekly installments owed
  by the borrower, and the borrower's wallet is locked against new loan
  requests.
- **Funding.** The pool is funded by a $25 platform seed per onboarded user
  and by voluntary contributions from wallets. Both are journaled.
- **Known limits.** Payouts are first-come, first-served: when defaults are
  correlated, early defaults can drain the pool and later lenders receive
  less than 80%. There is no reserve-ratio control. A natural next step is
  to monitor `pool balance / outstanding principal of funded loans` (both
  available from the ledger) and to stop funding new loans, or price
  insurance into the interest rate, when it falls below a target.
- **Not yet implemented.** Recovery-plan installments are recorded but there
  is no endpoint to pay them, so `default_recovery` balances are not yet
  settled.

## 6. API contracts

### Errors

Every error response has the shape (modelled on Stripe's API conventions):

```json
{
  "error": {
    "type": "domain_error",
    "code": "self_funding_prohibited",
    "message": "You cannot fund your own loan request.",
    "param": "loanId",
    "request_id": "req_4b1f..."
  }
}
```

| Status | Type | Examples |
| --- | --- | --- |
| 400 | `invalid_request_error` | `invalid_json`, `validation_failed`, `invalid_idempotency_key` |
| 401 | `authentication_error` | `unauthorized`, `siwe_verification_failed` |
| 403 | `permission_error` | `lender_role_required`, `borrower_role_required`, `not_loan_borrower`, `wallet_locked` |
| 404 | `invalid_request_error` | `loan_not_found`, `user_not_found` |
| 409 | `conflict_error`, `idempotency_error` | `loan_not_pending`, `loan_not_repayable`, `already_onboarded`, `idempotency_key_reused`, `idempotency_request_in_progress`, `idempotency_key_already_applied` |
| 422 | `domain_error` | `self_funding_prohibited`, `insufficient_balance`, `repayment_exceeds_balance` |
| 500 | `api_error` | `internal_server_error`, `ledger_imbalance` |

Unexpected errors are logged server-side and returned as a generic 500 so
that driver messages and connection strings never reach the client. Every
response carries `X-Request-Id`, which is also stored on the journal.

Role checks are made against the role stored in `users`, read inside the
transaction, not against the role in the session JWT, which can be stale.

### Idempotency

Clients may send `Idempotency-Key` (1-255 characters) on the money-moving
endpoints and on loan requests.

- Keys are scoped to (user, endpoint, key).
- The request body is hashed as canonical JSON (keys sorted), so the same
  body with fields in a different order matches.
- The first request inserts an `in_progress` record; a unique index on the
  scope makes the insert the lock. A concurrent duplicate gets 409
  `idempotency_request_in_progress`.
- Successful responses are stored and replayed with the original status and
  `Idempotent-Replayed: true`. Error responses are not stored: the lock is
  released so the client can correct the request and retry with the same key.
- Records expire after 24 hours (TTL index). An `in_progress` record older
  than 60 seconds is treated as abandoned and can be reclaimed.
- The idempotency record is written outside the money transaction, so a
  crash after commit but before the record is marked completed would leave a
  stale lock. A second guard covers that case: each journal stores
  `idempotencyScopeKey` (user, endpoint, key) under a unique partial index on
  `ledger_journals`. If the handler re-runs after the lock times out, its
  journal insert hits the index, the transaction aborts without moving money,
  and the client gets 409 `idempotency_key_already_applied`. The original
  response body is not available in that case.

## 7. Credit-risk model

### Training data

There is no real loan history, so the model is trained on **synthetic data**
produced by `simulate_borrowers` in `ml/train_risk_model.py`. Each simulated
borrower has a latent creditworthiness that the model never sees; loan
history, wallet balance and repayment progress are generated from it, and
the outcome of a new loan depends on it plus leverage, active loans and
collateral. The simulation parameters were fixed before training and were not
tuned toward any metric. Every number below describes this simulation, not
real borrowers.

### Pipeline

1. 5,000 simulated borrowers, seed 42; stratified 80/20 train/holdout split.
2. Sign-constrained feature selection on the training split: a feature whose
   fitted weight contradicts its expected direction is dropped, because its
   reason code would otherwise point the wrong way. In the current run this
   removed `repaid_count` (fitted weight +0.008).
3. 5-fold stratified cross-validation on the training split, scaler fit
   inside each fold.
4. Platt scaling fit on the out-of-fold logits, so calibration is learned on
   predictions the model did not train on.
5. Final scaler and model fit on the whole training split; holdout scored
   with the same arithmetic the TypeScript engine uses.

### Results (holdout, synthetic)

| Metric | Value |
| --- | --- |
| Accuracy at 0.5 | 78.6% |
| Majority-class baseline | 77.1% |
| ROC-AUC | 0.715 |
| Brier score (prevalence-only baseline) | 0.155 (0.177) |
| Expected calibration error | 0.030 |

Default prevalence in the simulation is about 23%, so accuracy is dominated
by the majority class and is a weak measure here; ROC-AUC, the Brier score
against the prevalence-only baseline, and the calibration table in
`ml/evaluation_report.md` say more. Recall at the 0.5 threshold is low (17%):
the application does not classify at 0.5, it prices on the calibrated
probability.

### Inference

`src/lib/risk-engine.ts` loads `src/lib/risk_model_artifact.json` and
computes, with no runtime dependencies:

```
z_i        = (x_i - mean_i) / std_i
logit      = intercept + sum(w_i * z_i)
P(default) = sigmoid(slope * logit + offset)        (Platt)
score      = clamp(round(850 - 550 * P(default)), 300, 850)
tier/rate  = LOW 5% if score >= 750, MEDIUM 10% if >= 600, else HIGH 15%
```

Feature definitions match the training script exactly, including the
thin-file defaults (repayment ratio 0.75 with no closed loans, progress 0.5
with no active loans). The loan request endpoint sets the interest rate from
this score server-side; a client-supplied rate is ignored.

### Reason codes

For each feature the engine reports its calibrated log-odds contribution
relative to the training mean and `points`, the score change against the
same borrower with that feature at the training mean. Codes are sorted by
influence. Because every weight has its expected sign (enforced in training
and asserted in the tests), a negative code always corresponds to a feature
value that is worse than average. The tests also check that the score is
monotone in each feature.

### Fairness

- The features describe platform behaviour and liquidity only. No protected
  attribute (race, sex, age, religion, national origin, marital status) is
  collected or used.
- That does not rule out disparate impact. Wallet balance in particular
  tracks income and wealth, which correlate with protected attributes.
- The synthetic data has no demographic fields, so disparate impact cannot be
  measured yet. With real data, before the score is used for decisions:
  compare approval rates across groups (adverse impact ratio, flagging
  ratios below 0.8), check calibration within each group, and compare
  true-positive rates (equal opportunity). Re-run these whenever the model is
  retrained.
- Reason codes give a borrower the main factors behind their score, which is
  the information an adverse-action notice needs.

### Reproducing

```bash
pip install -r ml/requirements.txt
python ml/train_risk_model.py
```

The run is deterministic for a given numpy and scikit-learn version; it
rewrites the artifact and `ml/evaluation_report.md`. The versions used are
recorded in both.

## 8. Other known gaps

- Anon Aadhaar is simulated: there is no zero-knowledge proof for the server
  to check yet. `POST /api/user/update-verification`
  (`src/lib/verification.ts`) therefore only records a verification flagged
  `anonAadhaarSimulated`, and only outside production or when
  `ALLOW_SIMULATED_KYC=true`. Social proof cannot be self-granted at all; it is
  set only by the vouch endpoint after two vouches. The real fix is to verify
  the Anon Aadhaar proof server-side before setting the flag.
- Onboarding (`/api/user/set-role`) grants a $10,000 demo balance once per
  user; it returns 409 on repeat calls. Users who onboarded before this
  change have no grant journal (see section 4, reconciliation).
