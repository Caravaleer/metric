/**
 * Pure decision logic for the money-moving loan operations.
 *
 * Each `plan*` function takes plain snapshots of the documents read inside the
 * transaction, enforces the domain rules (roles, ownership, state, balances),
 * and returns the new balances plus the ledger postings to write. They do no
 * I/O, so the rules are unit-tested without MongoDB; the route handlers only
 * read snapshots, call a planner, and apply its result in one transaction.
 */
import {
  conflictError,
  domainError,
  forbiddenError,
  internalError,
} from "@/lib/api-error";
import {
  buildInsurancePoolContributionPostings,
  buildLoanDefaultPostings,
  buildLoanFundingPostings,
  buildLoanRepaymentPostings,
  walletAccountForRole,
  type LedgerPosting,
} from "@/lib/ledger";
import {
  allocateRepaymentCents,
  calculateInsurancePayoutCents,
  calculateTotalDueCents,
  outstandingPrincipalCents,
  readCents,
  splitInstallmentsCents,
} from "@/lib/money";
import { canBorrow, canLend } from "@/lib/schemas";

export const DEFAULT_RECOVERY_INSTALLMENTS = 4;

export interface UserSnapshot {
  id: string;
  role: string | null;
  balanceCents: number;
  walletLocked: boolean;
}

export interface LoanSnapshot {
  id: string;
  borrowerId: string;
  lenderId: string | null;
  status: string;
  principalCents: number;
  interestRatePct: number;
  durationMonths: number;
  totalDueCents: number;
  repaidCents: number;
}

type MongoLikeDocument = Record<string, unknown> & { _id?: unknown };

export function userSnapshotFromDocument(doc: MongoLikeDocument): UserSnapshot {
  return {
    id: String(doc._id),
    role: typeof doc.role === "string" ? doc.role : null,
    balanceCents: readCents(doc.balanceCents, doc.balance),
    walletLocked: doc.walletLocked === true,
  };
}

export function loanSnapshotFromDocument(doc: MongoLikeDocument): LoanSnapshot {
  const principalCents = readCents(doc.amountCents, doc.amount);
  const interestRatePct = Number(doc.interestRate ?? 0);
  const durationMonths = Number(doc.duration ?? 0);
  const totalDueCents =
    typeof doc.totalDueCents === "number" && Number.isSafeInteger(doc.totalDueCents)
      ? doc.totalDueCents
      : calculateTotalDueCents(principalCents, interestRatePct, durationMonths);

  return {
    id: String(doc._id),
    borrowerId: String(doc.userId ?? ""),
    lenderId: doc.lenderId ? String(doc.lenderId) : null,
    status: String(doc.status ?? ""),
    principalCents,
    interestRatePct,
    durationMonths,
    totalDueCents,
    repaidCents: readCents(doc.repaidAmountCents, doc.repaidAmount),
  };
}

export interface FundingPlan {
  principalCents: number;
  lenderBalanceAfterCents: number;
  borrowerBalanceAfterCents: number;
  postings: LedgerPosting[];
}

export function planLoanFunding(params: {
  loan: LoanSnapshot;
  lender: UserSnapshot;
  borrower: UserSnapshot;
}): FundingPlan {
  const { loan, lender, borrower } = params;

  if (!canLend(lender.role)) {
    throw forbiddenError("lender_role_required", "Only users with the lender role can fund loans.");
  }
  if (lender.id === loan.borrowerId) {
    throw domainError("self_funding_prohibited", "You cannot fund your own loan request.", "loanId");
  }
  if (borrower.id !== loan.borrowerId) {
    throw internalError("borrower_mismatch", "Loan borrower does not match the loaded account.");
  }
  if (loan.status !== "pending") {
    throw conflictError("loan_not_pending", "Loan is already funded or no longer open for funding.", "loanId");
  }
  if (loan.principalCents <= 0) {
    throw internalError("invalid_loan_principal", "Loan has no principal to fund.");
  }
  if (lender.balanceCents < loan.principalCents) {
    throw domainError("insufficient_balance", "Insufficient balance to fund this loan.");
  }

  return {
    principalCents: loan.principalCents,
    lenderBalanceAfterCents: lender.balanceCents - loan.principalCents,
    borrowerBalanceAfterCents: borrower.balanceCents + loan.principalCents,
    postings: buildLoanFundingPostings({
      loanId: loan.id,
      lenderId: lender.id,
      borrowerId: borrower.id,
      principalCents: loan.principalCents,
    }),
  };
}

export interface RepaymentPlan {
  repaymentCents: number;
  principalPaidCents: number;
  interestPaidCents: number;
  repaidAfterCents: number;
  remainingAfterCents: number;
  fullyRepaid: boolean;
  borrowerBalanceAfterCents: number;
  lenderBalanceAfterCents: number;
  postings: LedgerPosting[];
}

/**
 * Partial or full repayment. Without `requestedCents` the borrower pays
 * exactly the remaining balance; an amount above the remaining balance is
 * rejected rather than tolerated with a rounding allowance.
 */
export function planLoanRepayment(params: {
  loan: LoanSnapshot;
  actorId: string;
  borrower: UserSnapshot;
  lender: UserSnapshot;
  requestedCents?: number;
}): RepaymentPlan {
  const { loan, actorId, borrower, lender, requestedCents } = params;

  if (actorId !== loan.borrowerId || borrower.id !== loan.borrowerId) {
    throw forbiddenError("not_loan_borrower", "Only the borrower can repay this loan.");
  }
  if (loan.status !== "funded") {
    throw conflictError("loan_not_repayable", "Loan is not in a repayable state.", "loanId");
  }
  if (!loan.lenderId || lender.id !== loan.lenderId) {
    throw internalError("invalid_lender_reference", "Loan does not reference a valid lender.");
  }

  const remainingCents = Math.max(0, loan.totalDueCents - loan.repaidCents);
  if (remainingCents === 0) {
    throw conflictError("loan_already_repaid", "This loan has already been fully repaid.", "loanId");
  }

  const repaymentCents = requestedCents ?? remainingCents;
  if (!Number.isSafeInteger(repaymentCents) || repaymentCents <= 0) {
    throw domainError("invalid_repayment_amount", "Repayment amount must be at least $0.01.", "amount");
  }
  if (repaymentCents > remainingCents) {
    throw domainError(
      "repayment_exceeds_balance",
      "Repayment amount exceeds the remaining balance.",
      "amount"
    );
  }
  if (borrower.balanceCents < repaymentCents) {
    throw domainError("insufficient_balance", "Insufficient balance for this repayment.");
  }

  const { principalPaidCents, interestPaidCents } = allocateRepaymentCents(
    repaymentCents,
    loan.principalCents,
    loan.repaidCents
  );
  const repaidAfterCents = loan.repaidCents + repaymentCents;
  const remainingAfterCents = loan.totalDueCents - repaidAfterCents;

  return {
    repaymentCents,
    principalPaidCents,
    interestPaidCents,
    repaidAfterCents,
    remainingAfterCents,
    fullyRepaid: remainingAfterCents === 0,
    borrowerBalanceAfterCents: borrower.balanceCents - repaymentCents,
    lenderBalanceAfterCents: lender.balanceCents + repaymentCents,
    postings: buildLoanRepaymentPostings({
      loanId: loan.id,
      lenderId: loan.lenderId,
      borrowerId: loan.borrowerId,
      principalPaidCents,
      interestPaidCents,
    }),
  };
}

export interface DefaultPlan {
  outstandingPrincipalCents: number;
  payoutCents: number;
  remainingCents: number;
  installmentsCents: number[];
  poolBalanceAfterCents: number;
  lenderBalanceAfterCents: number;
  postings: LedgerPosting[];
}

/**
 * Default: the insurance pool pays the lender 80% of the outstanding
 * principal, capped at the pool balance so the pool can never go negative.
 * Whatever the pool did not cover becomes a 4-installment recovery plan owed
 * by the borrower. Unpaid interest is not insured.
 */
export function planLoanDefault(params: {
  loan: LoanSnapshot;
  actorId: string;
  lender: UserSnapshot;
  poolBalanceCents: number;
}): DefaultPlan {
  const { loan, actorId, lender, poolBalanceCents } = params;

  if (actorId !== loan.borrowerId) {
    throw forbiddenError("not_loan_borrower", "Only the borrower can mark this loan as defaulted.");
  }
  if (loan.status !== "funded") {
    throw conflictError("loan_not_defaultable", "Loan is not in a state that can be defaulted.", "loanId");
  }
  if (!loan.lenderId || lender.id !== loan.lenderId) {
    throw internalError("invalid_lender_reference", "Loan does not reference a valid lender.");
  }

  const outstanding = outstandingPrincipalCents(loan.principalCents, loan.repaidCents);
  const payoutCents = calculateInsurancePayoutCents(outstanding, Math.max(0, poolBalanceCents));
  const remainingCents = outstanding - payoutCents;

  return {
    outstandingPrincipalCents: outstanding,
    payoutCents,
    remainingCents,
    installmentsCents:
      remainingCents > 0 ? splitInstallmentsCents(remainingCents, DEFAULT_RECOVERY_INSTALLMENTS) : [],
    poolBalanceAfterCents: poolBalanceCents - payoutCents,
    lenderBalanceAfterCents: lender.balanceCents + payoutCents,
    postings: buildLoanDefaultPostings({
      loanId: loan.id,
      lenderId: loan.lenderId,
      payoutCents,
      remainingCents,
    }),
  };
}

export interface ContributionPlan {
  userBalanceAfterCents: number;
  poolBalanceAfterCents: number;
  postings: LedgerPosting[];
}

export function planPoolContribution(params: {
  user: UserSnapshot;
  amountCents: number;
  poolBalanceCents: number;
}): ContributionPlan {
  const { user, amountCents, poolBalanceCents } = params;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw domainError("invalid_amount", "Contribution must be a positive amount.", "amount");
  }
  if (user.balanceCents < amountCents) {
    throw domainError(
      "insufficient_balance",
      "Insufficient wallet balance for this contribution.",
      "amount"
    );
  }
  return {
    userBalanceAfterCents: user.balanceCents - amountCents,
    poolBalanceAfterCents: poolBalanceCents + amountCents,
    postings: buildInsurancePoolContributionPostings({
      userId: user.id,
      walletAccount: walletAccountForRole(user.role, user.id),
      amountCents,
      memo: "Insurance pool contribution",
    }),
  };
}

/**
 * Loan requests are limited to users who can borrow and whose wallet is not
 * locked by an unresolved default.
 */
export function assertCanRequestLoan(user: UserSnapshot): void {
  if (!canBorrow(user.role)) {
    throw forbiddenError("borrower_role_required", "Only users with the borrower role can request loans.");
  }
  if (user.walletLocked) {
    throw forbiddenError(
      "wallet_locked",
      "Your wallet is locked because of an unresolved default. Complete your repayment plan before requesting a new loan."
    );
  }
}
