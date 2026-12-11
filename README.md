<div align="center">
  <img width="177" height="75" alt="Metric logo" src="https://github.com/user-attachments/assets/3c0a2e88-1815-4542-9f7a-0735cceeaa5e" />
</div>

# Metric

Metric is a peer-to-peer lending platform. Borrowers request loans, lenders
fund them from a wallet balance, borrowers repay in full or in parts, and a
community insurance pool covers 80% of the outstanding principal when a loan
defaults.

Built with Next.js 15 (App Router), TypeScript, MongoDB, NextAuth.js (Google
OAuth and Sign-In with Ethereum), Zod, and Vitest. The credit-risk model is
trained in Python with scikit-learn and served from TypeScript.

## How money is handled

- **Integer cents.** Every stored or compared amount is an integer number of
  cents (`src/lib/money.ts`). Interest and insurance coverage use integer
  basis points with BigInt intermediates. Request amounts with fractions of a
  cent are rejected, not rounded.
- **Double-entry ledger.** Funding, repayment, default, pool contributions and
  platform grants each write one balanced journal to `ledger_journals`
  (`src/lib/ledger.ts`). A journal is only written if sum(debits) equals
  sum(credits), and it is written in the same MongoDB transaction as the
  balance updates, so both commit or neither does. `computeTrialBalance`
  re-verifies the whole ledger.
- **Domain rules in pure functions.** `src/lib/loan-operations.ts` decides
  every money movement (role checks, self-funding, loan state, balances,
  insurance payout) without touching the database, which is what the unit
  tests exercise.
- **Idempotency.** Mutating loan and pool endpoints accept an
  `Idempotency-Key` header. A retry with the same key and body replays the
  stored response; the same key with a different body returns 409.
- **Typed errors.** Failures return
  `{ "error": { "type", "code", "message", "param", "request_id" } }` with
  400, 401, 403, 404, 409 or 422 as appropriate instead of a generic 500.

Design details, including the chart of accounts and insurance-pool solvency,
are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Credit-risk model

`ml/train_risk_model.py` trains a Platt-calibrated logistic regression and
exports its parameters to `src/lib/risk_model_artifact.json`.
`src/lib/risk-engine.ts` reproduces the inference in TypeScript and returns a
300-850 score, a risk tier, and reason codes that show how much each feature
moved the score.

**The model is trained on synthetic data.** There is no real loan history to
train on, so the script simulates borrowers from documented assumptions.
On its held-out synthetic test set it reaches 78.6% accuracy against a 77.1%
majority-class baseline and a ROC-AUC of 0.715. Those figures describe the
simulation, not real borrowers. See
[`ml/evaluation_report.md`](ml/evaluation_report.md) for the full results and
limitations.

## Running locally

Prerequisites:

- Node.js 20 or newer
- MongoDB running as a replica set (Atlas, or a local `mongod --replSet rs0`
  after `rs.initiate()`). Multi-document transactions do not work on a
  standalone `mongod`.
- Google OAuth client credentials
- Python 3.10+ with `numpy` and `scikit-learn`, only if you want to retrain
  the model

```bash
git clone https://github.com/Caravaleer/metric.git
cd metric
npm install
cp .env.example .env.local   # then fill in the values
npm run dev
```

The app runs at http://localhost:3000.

Environment variables (see `.env.example`):

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | Replica-set connection string |
| `NEXTAUTH_URL` | Public base URL, e.g. `http://localhost:3000` |
| `NEXTAUTH_SECRET` | Session signing secret (`openssl rand -base64 32`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth provider |

## Checks

```bash
npm run typecheck          # tsc --noEmit
npm run lint               # eslint
npm test                   # vitest run
npm run build              # next build
npm run train:risk-model   # python ml/train_risk_model.py
```

The same typecheck, lint, test and build steps run in CI
(`.github/workflows/ci.yml`) on pushes and pull requests.

## Project layout

```text
src/app/api/            Route handlers (loans, insurance pool, users, risk score)
src/lib/money.ts        Integer-cent arithmetic
src/lib/ledger.ts       Chart of accounts, posting builders, balance verification
src/lib/loan-operations.ts  Pure domain rules for fund / repay / default / contribute
src/lib/idempotency.ts  Idempotency-Key protocol and MongoDB store
src/lib/api-error.ts    Error envelope and HTTP status mapping
src/lib/risk-engine.ts  Feature extraction and model inference
ml/                     Training pipeline and evaluation report
tests/                  Vitest unit tests
docs/ARCHITECTURE.md    Design notes
```
