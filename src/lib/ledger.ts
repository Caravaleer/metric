import crypto from "crypto";
import type { ClientSession, Db } from "mongodb";

/**
 * Append-only double-entry ledger.
 *
 * Every money movement is recorded as one journal in `ledger_journals`. A
 * journal holds two or more postings; each posting moves a positive integer
 * number of cents in one direction (DEBIT or CREDIT) on one account. A journal
 * is only written if sum(DEBIT) === sum(CREDIT), and it is written inside the
 * same MongoDB transaction as the balance and loan updates it explains, so the
 * cached balances on `users` / `platform_meta` and the ledger commit or abort
 * together. Journals are never updated or deleted; corrections are new
 * journals.
 *
 * Chart of accounts. Account ids have the form `<type>:<ownerId>`.
 *
 *   type                     normal   owner     meaning
 *   lender_wallet            CREDIT   userId    spendable cash held for a user acting as lender
 *   borrower_wallet          CREDIT   userId    spendable cash held for a user acting as borrower
 *   loan_principal           DEBIT    loanId    principal the borrower still owes the lender
 *   borrower_principal_due   CREDIT   loanId    the borrower's side of the same obligation
 *   interest_income          CREDIT   userId    interest earned by a lender
 *   interest_expense         DEBIT    userId    interest paid by a borrower
 *   insurance_pool           CREDIT   platform  default-insurance reserve
 *   default_recovery         DEBIT    loanId    uninsured principal moved to a recovery plan
 *   platform_grants          DEBIT    platform  cash the platform credits to users
 *                                               (onboarding grant, vouch reward)
 *
 * Wallets are platform liabilities (credit increases the user's balance). A
 * user has a single cash balance (`users.balanceCents`); the wallet account
 * type records the role the user acted in for that journal, and the user's
 * balance is the net of both wallet types (see `walletBalanceFromJournals`).
 *
 * `loan_principal` / `borrower_principal_due` and `interest_expense` /
 * `interest_income` are paired memo accounts: they track the loan contract
 * and earned interest alongside the wallet cash movement without changing the
 * platform's cash position.
 */

export type PostingDirection = "DEBIT" | "CREDIT";

export type LedgerAccountType =
  | "lender_wallet"
  | "borrower_wallet"
  | "loan_principal"
  | "borrower_principal_due"
  | "interest_income"
  | "interest_expense"
  | "insurance_pool"
  | "default_recovery"
  | "platform_grants";

export const ACCOUNT_NORMAL_BALANCE: Record<LedgerAccountType, PostingDirection> = {
  lender_wallet: "CREDIT",
  borrower_wallet: "CREDIT",
  loan_principal: "DEBIT",
  borrower_principal_due: "CREDIT",
  interest_income: "CREDIT",
  interest_expense: "DEBIT",
  insurance_pool: "CREDIT",
  default_recovery: "DEBIT",
  platform_grants: "DEBIT",
};

export type LedgerJournalType =
  | "LOAN_FUNDING"
  | "LOAN_REPAYMENT"
  | "LOAN_DEFAULT"
  | "INSURANCE_POOL_CONTRIBUTION"
  | "ONBOARDING_GRANT"
  | "VOUCH_REWARD";

export interface LedgerPosting {
  account: string;
  direction: PostingDirection;
  amountCents: number;
  currency: "USD";
  memo?: string;
}

export interface LedgerJournalDocument {
  journalId: string;
  type: LedgerJournalType;
  referenceId: string;
  currency: "USD";
  totalDebitsCents: number;
  totalCreditsCents: number;
  postings: LedgerPosting[];
  idempotencyKey?: string;
  /** `<userId>::<endpoint>::<key>`; unique across journals, so a request is journaled at most once. */
  idempotencyScopeKey?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

export interface RecordLedgerJournalInput {
  type: LedgerJournalType;
  referenceId: string;
  postings: LedgerPosting[];
  idempotencyKey?: string;
  idempotencyScopeKey?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Raised when a journal for the same idempotency scope already exists, i.e. a
 * retried request whose first attempt already committed.
 */
export class DuplicateJournalError extends Error {
  public readonly code = "idempotency_key_already_applied";
  constructor(public readonly idempotencyScopeKey: string) {
    super(`A journal already exists for idempotency scope ${idempotencyScopeKey}.`);
    this.name = "DuplicateJournalError";
  }
}

export class LedgerImbalanceError extends Error {
  public readonly code = "ledger_imbalance";
  public readonly totalDebitsCents: number;
  public readonly totalCreditsCents: number;

  constructor(message: string, totalDebitsCents = 0, totalCreditsCents = 0) {
    super(message);
    this.name = "LedgerImbalanceError";
    this.totalDebitsCents = totalDebitsCents;
    this.totalCreditsCents = totalCreditsCents;
  }
}

export const PLATFORM_OWNER = "platform";

export const ledgerAccounts = {
  lenderWallet: (userId: string): string => `lender_wallet:${userId}`,
  borrowerWallet: (userId: string): string => `borrower_wallet:${userId}`,
  loanPrincipal: (loanId: string): string => `loan_principal:${loanId}`,
  borrowerPrincipalDue: (loanId: string): string => `borrower_principal_due:${loanId}`,
  interestIncome: (lenderId: string): string => `interest_income:${lenderId}`,
  interestExpense: (borrowerId: string): string => `interest_expense:${borrowerId}`,
  insurancePool: (): string => `insurance_pool:${PLATFORM_OWNER}`,
  defaultRecovery: (loanId: string): string => `default_recovery:${loanId}`,
  platformGrants: (): string => `platform_grants:${PLATFORM_OWNER}`,
} as const;

/**
 * Picks the wallet account type for role-neutral events (onboarding grant,
 * pool contribution, vouch reward) from the user's configured role.
 */
export function walletAccountForRole(role: unknown, userId: string): string {
  return role === "borrower"
    ? ledgerAccounts.borrowerWallet(userId)
    : ledgerAccounts.lenderWallet(userId);
}

export function parseAccount(account: string): { type: LedgerAccountType; ownerId: string } {
  const separator = account.indexOf(":");
  const type = (separator === -1 ? account : account.slice(0, separator)) as LedgerAccountType;
  if (!(type in ACCOUNT_NORMAL_BALANCE)) {
    throw new LedgerImbalanceError(`Unknown ledger account type in "${account}".`);
  }
  const ownerId = separator === -1 ? "" : account.slice(separator + 1);
  if (ownerId.length === 0) {
    throw new LedgerImbalanceError(`Ledger account "${account}" is missing an owner id.`);
  }
  return { type, ownerId };
}

function posting(
  account: string,
  direction: PostingDirection,
  amountCents: number,
  memo: string
): LedgerPosting {
  return { account, direction, amountCents, currency: "USD", memo };
}

/**
 * Checks a single journal: at least two postings, known accounts, positive
 * integer amounts, USD only, and sum(DEBIT) === sum(CREDIT) > 0. Throws
 * `LedgerImbalanceError`, which aborts the enclosing transaction.
 */
export function verifyDoubleEntryBalance(
  postings: readonly LedgerPosting[]
): { totalDebitsCents: number; totalCreditsCents: number } {
  if (!Array.isArray(postings) || postings.length < 2) {
    throw new LedgerImbalanceError(
      "A double-entry journal requires at least two postings."
    );
  }

  let totalDebitsCents = 0;
  let totalCreditsCents = 0;

  for (let i = 0; i < postings.length; i++) {
    const p = postings[i];
    if (!p || typeof p.account !== "string" || p.account.trim().length === 0) {
      throw new LedgerImbalanceError(`Posting ${i} has an invalid account identifier.`);
    }
    parseAccount(p.account);
    if (p.direction !== "DEBIT" && p.direction !== "CREDIT") {
      throw new LedgerImbalanceError(
        `Posting ${i} has invalid direction: ${String(p.direction)}`
      );
    }
    if (p.currency !== "USD") {
      throw new LedgerImbalanceError(
        `Posting ${i} has unsupported currency: ${String(p.currency)}`
      );
    }
    if (!Number.isSafeInteger(p.amountCents) || p.amountCents <= 0) {
      throw new LedgerImbalanceError(
        `Posting ${i} must have a positive integer amountCents (received: ${p.amountCents}).`
      );
    }

    if (p.direction === "DEBIT") {
      totalDebitsCents += p.amountCents;
    } else {
      totalCreditsCents += p.amountCents;
    }

    if (!Number.isSafeInteger(totalDebitsCents) || !Number.isSafeInteger(totalCreditsCents)) {
      throw new LedgerImbalanceError(
        "Journal totals exceeded the safe integer range.",
        totalDebitsCents,
        totalCreditsCents
      );
    }
  }

  if (totalDebitsCents !== totalCreditsCents) {
    throw new LedgerImbalanceError(
      `Unbalanced journal: sum(DEBIT)=${totalDebitsCents} !== sum(CREDIT)=${totalCreditsCents}.`,
      totalDebitsCents,
      totalCreditsCents
    );
  }

  return { totalDebitsCents, totalCreditsCents };
}

/**
 * Funding: lender cash moves to the borrower, and the loan contract is opened
 * on the memo pair.
 */
export function buildLoanFundingPostings(params: {
  loanId: string;
  lenderId: string;
  borrowerId: string;
  principalCents: number;
}): LedgerPosting[] {
  const { loanId, lenderId, borrowerId, principalCents } = params;
  return [
    posting(ledgerAccounts.lenderWallet(lenderId), "DEBIT", principalCents, `Fund loan ${loanId}`),
    posting(ledgerAccounts.borrowerWallet(borrowerId), "CREDIT", principalCents, `Proceeds of loan ${loanId}`),
    posting(ledgerAccounts.loanPrincipal(loanId), "DEBIT", principalCents, `Open principal of loan ${loanId}`),
    posting(ledgerAccounts.borrowerPrincipalDue(loanId), "CREDIT", principalCents, `Borrower obligation on loan ${loanId}`),
  ];
}

/**
 * Repayment: borrower cash moves to the lender; the principal part closes the
 * loan memo pair and the interest part is recognised as income/expense.
 */
export function buildLoanRepaymentPostings(params: {
  loanId: string;
  lenderId: string;
  borrowerId: string;
  principalPaidCents: number;
  interestPaidCents: number;
}): LedgerPosting[] {
  const { loanId, lenderId, borrowerId, principalPaidCents, interestPaidCents } = params;
  const totalCents = principalPaidCents + interestPaidCents;

  const postings: LedgerPosting[] = [
    posting(ledgerAccounts.borrowerWallet(borrowerId), "DEBIT", totalCents, `Repay loan ${loanId}`),
    posting(ledgerAccounts.lenderWallet(lenderId), "CREDIT", totalCents, `Repayment received on loan ${loanId}`),
  ];

  if (principalPaidCents > 0) {
    postings.push(
      posting(ledgerAccounts.borrowerPrincipalDue(loanId), "DEBIT", principalPaidCents, `Principal repaid on loan ${loanId}`),
      posting(ledgerAccounts.loanPrincipal(loanId), "CREDIT", principalPaidCents, `Principal recovered on loan ${loanId}`)
    );
  }

  if (interestPaidCents > 0) {
    postings.push(
      posting(ledgerAccounts.interestExpense(borrowerId), "DEBIT", interestPaidCents, `Interest paid on loan ${loanId}`),
      posting(ledgerAccounts.interestIncome(lenderId), "CREDIT", interestPaidCents, `Interest earned on loan ${loanId}`)
    );
  }

  return postings;
}

/**
 * Default: the insurance pool pays the lender `payoutCents` and that share of
 * the obligation is closed; the uninsured `remainingCents` is moved from the
 * loan into a recovery plan that the borrower still owes.
 * Returns an empty array when nothing is outstanding.
 */
export function buildLoanDefaultPostings(params: {
  loanId: string;
  lenderId: string;
  payoutCents: number;
  remainingCents: number;
}): LedgerPosting[] {
  const { loanId, lenderId, payoutCents, remainingCents } = params;
  const postings: LedgerPosting[] = [];

  if (payoutCents > 0) {
    postings.push(
      posting(ledgerAccounts.insurancePool(), "DEBIT", payoutCents, `Insurance claim on loan ${loanId}`),
      posting(ledgerAccounts.lenderWallet(lenderId), "CREDIT", payoutCents, `Insurance payout on loan ${loanId}`),
      posting(ledgerAccounts.borrowerPrincipalDue(loanId), "DEBIT", payoutCents, `Insured principal closed on loan ${loanId}`),
      posting(ledgerAccounts.loanPrincipal(loanId), "CREDIT", payoutCents, `Insured principal settled on loan ${loanId}`)
    );
  }

  if (remainingCents > 0) {
    postings.push(
      posting(ledgerAccounts.defaultRecovery(loanId), "DEBIT", remainingCents, `Uninsured principal moved to recovery plan for loan ${loanId}`),
      posting(ledgerAccounts.loanPrincipal(loanId), "CREDIT", remainingCents, `Close defaulted principal of loan ${loanId}`)
    );
  }

  return postings;
}

export function buildInsurancePoolContributionPostings(params: {
  userId: string;
  walletAccount?: string;
  amountCents: number;
  memo?: string;
}): LedgerPosting[] {
  const { userId, amountCents, memo } = params;
  const wallet = params.walletAccount ?? ledgerAccounts.lenderWallet(userId);
  return [
    posting(wallet, "DEBIT", amountCents, memo ?? "Insurance pool contribution"),
    posting(ledgerAccounts.insurancePool(), "CREDIT", amountCents, memo ?? `Contribution from user ${userId}`),
  ];
}

/**
 * Platform-funded credit to a user wallet (onboarding grant or vouch reward).
 */
export function buildPlatformGrantPostings(params: {
  walletAccount: string;
  amountCents: number;
  memo: string;
}): LedgerPosting[] {
  return [
    posting(ledgerAccounts.platformGrants(), "DEBIT", params.amountCents, params.memo),
    posting(params.walletAccount, "CREDIT", params.amountCents, params.memo),
  ];
}

/**
 * Platform-funded seed of the insurance pool made on a user's behalf at
 * onboarding (does not touch the user's wallet).
 */
export function buildPlatformPoolSeedPostings(params: {
  userId: string;
  amountCents: number;
}): LedgerPosting[] {
  const memo = `Onboarding pool seed for user ${params.userId}`;
  return [
    posting(ledgerAccounts.platformGrants(), "DEBIT", params.amountCents, memo),
    posting(ledgerAccounts.insurancePool(), "CREDIT", params.amountCents, memo),
  ];
}

export interface AccountBalance {
  account: string;
  debitsCents: number;
  creditsCents: number;
  /** Balance on the account's normal side (positive when it holds value in its normal direction). */
  normalBalanceCents: number;
}

export interface TrialBalance {
  journalCount: number;
  totalDebitsCents: number;
  totalCreditsCents: number;
  accounts: Map<string, AccountBalance>;
}

/**
 * Re-verifies every journal and builds a trial balance. Throws
 * `LedgerImbalanceError` if any journal is unbalanced, if a journal's stored
 * totals disagree with its postings, or if the ledger as a whole does not
 * satisfy sum(debits) === sum(credits).
 */
export function computeTrialBalance(
  journals: Iterable<Pick<LedgerJournalDocument, "journalId" | "postings" | "totalDebitsCents" | "totalCreditsCents">>
): TrialBalance {
  const accounts = new Map<string, AccountBalance>();
  let totalDebitsCents = 0;
  let totalCreditsCents = 0;
  let journalCount = 0;

  for (const journal of journals) {
    const totals = verifyDoubleEntryBalance(journal.postings);
    if (
      totals.totalDebitsCents !== journal.totalDebitsCents ||
      totals.totalCreditsCents !== journal.totalCreditsCents
    ) {
      throw new LedgerImbalanceError(
        `Journal ${journal.journalId} stored totals do not match its postings.`,
        totals.totalDebitsCents,
        totals.totalCreditsCents
      );
    }

    for (const p of journal.postings) {
      const { type } = parseAccount(p.account);
      const entry =
        accounts.get(p.account) ??
        { account: p.account, debitsCents: 0, creditsCents: 0, normalBalanceCents: 0 };
      if (p.direction === "DEBIT") {
        entry.debitsCents += p.amountCents;
      } else {
        entry.creditsCents += p.amountCents;
      }
      entry.normalBalanceCents =
        ACCOUNT_NORMAL_BALANCE[type] === "DEBIT"
          ? entry.debitsCents - entry.creditsCents
          : entry.creditsCents - entry.debitsCents;
      accounts.set(p.account, entry);
    }

    totalDebitsCents += totals.totalDebitsCents;
    totalCreditsCents += totals.totalCreditsCents;
    journalCount += 1;
  }

  if (totalDebitsCents !== totalCreditsCents) {
    throw new LedgerImbalanceError(
      `Ledger out of balance: sum(DEBIT)=${totalDebitsCents} !== sum(CREDIT)=${totalCreditsCents}.`,
      totalDebitsCents,
      totalCreditsCents
    );
  }

  return { journalCount, totalDebitsCents, totalCreditsCents, accounts };
}

/**
 * A user's cash balance according to the ledger: the net credit balance of
 * both of their wallet accounts.
 */
export function walletBalanceFromTrialBalance(trial: TrialBalance, userId: string): number {
  const lender = trial.accounts.get(ledgerAccounts.lenderWallet(userId))?.normalBalanceCents ?? 0;
  const borrower = trial.accounts.get(ledgerAccounts.borrowerWallet(userId))?.normalBalanceCents ?? 0;
  return lender + borrower;
}

/**
 * Validates and appends a journal to `ledger_journals` inside the caller's
 * transaction session. This is the only write path to the collection.
 */
export async function recordLedgerJournal(
  db: Db,
  session: ClientSession,
  input: RecordLedgerJournalInput
): Promise<LedgerJournalDocument> {
  const { totalDebitsCents, totalCreditsCents } = verifyDoubleEntryBalance(input.postings);

  const journal: LedgerJournalDocument = {
    journalId: `jnl_${crypto.randomUUID().replace(/-/g, "")}`,
    type: input.type,
    referenceId: input.referenceId,
    currency: "USD",
    totalDebitsCents,
    totalCreditsCents,
    postings: input.postings.map((p) => ({ ...p })),
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    ...(input.idempotencyScopeKey ? { idempotencyScopeKey: input.idempotencyScopeKey } : {}),
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
    createdAt: new Date(),
  };

  try {
    await db.collection("ledger_journals").insertOne(journal, { session });
  } catch (err) {
    if ((err as { code?: number })?.code === 11000 && input.idempotencyScopeKey) {
      throw new DuplicateJournalError(input.idempotencyScopeKey);
    }
    throw err;
  }

  return journal;
}

// Keyed by database name: `client.db()` returns a new Db object per call.
const ledgerIndexesEnsured = new Set<string>();

/**
 * Creates the `ledger_journals` indexes. Called before starting a transaction
 * (index builds cannot run inside one). The unique partial index on
 * `idempotencyScopeKey` guarantees a retried request cannot be journaled twice
 * even if its idempotency record was lost.
 */
export async function ensureLedgerIndexes(db: Db): Promise<void> {
  if (ledgerIndexesEnsured.has(db.databaseName)) {
    return;
  }
  const collection = db.collection("ledger_journals");
  await collection.createIndex({ journalId: 1 }, { unique: true, name: "journalId_unique" });
  await collection.createIndex({ referenceId: 1, createdAt: 1 }, { name: "referenceId_createdAt" });
  await collection.createIndex(
    { idempotencyScopeKey: 1 },
    {
      unique: true,
      name: "idempotencyScopeKey_unique",
      partialFilterExpression: { idempotencyScopeKey: { $exists: true } },
    }
  );
  ledgerIndexesEnsured.add(db.databaseName);
}

/**
 * Streams the whole `ledger_journals` collection through `computeTrialBalance`.
 * Intended for an operator check or scheduled job; it reads every journal.
 */
export async function verifyLedgerCollection(db: Db): Promise<TrialBalance> {
  const cursor = db
    .collection<LedgerJournalDocument>("ledger_journals")
    .find({}, { projection: { _id: 0, journalId: 1, postings: 1, totalDebitsCents: 1, totalCreditsCents: 1 } });
  const journals: LedgerJournalDocument[] = [];
  for await (const journal of cursor) {
    journals.push(journal as LedgerJournalDocument);
  }
  return computeTrialBalance(journals);
}
