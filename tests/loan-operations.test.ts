import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-error";
import { computeTrialBalance, verifyDoubleEntryBalance, type LedgerJournalDocument } from "@/lib/ledger";
import {
  assertCanRequestLoan,
  loanSnapshotFromDocument,
  planLoanDefault,
  planLoanFunding,
  planLoanRepayment,
  planPoolContribution,
  userSnapshotFromDocument,
  type LoanSnapshot,
  type UserSnapshot,
} from "@/lib/loan-operations";

const LENDER: UserSnapshot = { id: "lender1", role: "lender", balanceCents: 1_000_000, walletLocked: false };
const BORROWER: UserSnapshot = { id: "borrower1", role: "borrower", balanceCents: 50_000, walletLocked: false };

function pendingLoan(overrides: Partial<LoanSnapshot> = {}): LoanSnapshot {
  return {
    id: "loan1",
    borrowerId: BORROWER.id,
    lenderId: null,
    status: "pending",
    principalCents: 100_000,
    interestRatePct: 10,
    durationMonths: 12,
    totalDueCents: 110_000,
    repaidCents: 0,
    ...overrides,
  };
}

function fundedLoan(overrides: Partial<LoanSnapshot> = {}): LoanSnapshot {
  return pendingLoan({ status: "funded", lenderId: LENDER.id, ...overrides });
}

function expectApiError(fn: () => unknown, status: number, code: string) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(status);
    expect((err as ApiError).code).toBe(code);
    return;
  }
  throw new Error(`expected ApiError ${status} ${code}`);
}

describe("planLoanFunding", () => {
  it("moves principal from lender to borrower with balanced postings", () => {
    const plan = planLoanFunding({ loan: pendingLoan(), lender: LENDER, borrower: BORROWER });
    expect(plan.lenderBalanceAfterCents).toBe(900_000);
    expect(plan.borrowerBalanceAfterCents).toBe(150_000);
    verifyDoubleEntryBalance(plan.postings);
  });

  it("forbids a user from funding their own loan, even with the 'both' role", () => {
    const self: UserSnapshot = { ...BORROWER, role: "both", balanceCents: 10_000_000 };
    expectApiError(() => planLoanFunding({ loan: pendingLoan(), lender: self, borrower: self }), 422, "self_funding_prohibited");
  });

  it("requires the lender role server-side", () => {
    const notLender: UserSnapshot = { ...LENDER, role: "borrower" };
    expectApiError(() => planLoanFunding({ loan: pendingLoan(), lender: notLender, borrower: BORROWER }), 403, "lender_role_required");
    const noRole: UserSnapshot = { ...LENDER, role: null };
    expectApiError(() => planLoanFunding({ loan: pendingLoan(), lender: noRole, borrower: BORROWER }), 403, "lender_role_required");
    const both: UserSnapshot = { ...LENDER, role: "both" };
    expect(() => planLoanFunding({ loan: pendingLoan(), lender: both, borrower: BORROWER })).not.toThrow();
  });

  it("rejects funding a loan that is not pending with 409", () => {
    expectApiError(() => planLoanFunding({ loan: fundedLoan(), lender: LENDER, borrower: BORROWER }), 409, "loan_not_pending");
  });

  it("rejects insufficient balance with 422, allowing an exact-balance fund", () => {
    const poor: UserSnapshot = { ...LENDER, balanceCents: 99_999 };
    expectApiError(() => planLoanFunding({ loan: pendingLoan(), lender: poor, borrower: BORROWER }), 422, "insufficient_balance");
    const exact: UserSnapshot = { ...LENDER, balanceCents: 100_000 };
    expect(planLoanFunding({ loan: pendingLoan(), lender: exact, borrower: BORROWER }).lenderBalanceAfterCents).toBe(0);
  });
});

describe("planLoanRepayment", () => {
  it("full repayment pays exactly the remaining balance with no tolerance", () => {
    const plan = planLoanRepayment({ loan: fundedLoan({ repaidCents: 33_333 }), actorId: BORROWER.id, borrower: { ...BORROWER, balanceCents: 1_000_000 }, lender: LENDER });
    expect(plan.repaymentCents).toBe(76_667);
    expect(plan.fullyRepaid).toBe(true);
    expect(plan.remainingAfterCents).toBe(0);
    expect(plan.principalPaidCents).toBe(66_667);
    expect(plan.interestPaidCents).toBe(10_000);
  });

  it("rejects paying one cent more than the remaining balance", () => {
    expectApiError(
      () => planLoanRepayment({ loan: fundedLoan({ repaidCents: 100_000 }), actorId: BORROWER.id, borrower: BORROWER, lender: LENDER, requestedCents: 10_001 }),
      422,
      "repayment_exceeds_balance"
    );
  });

  it("partial repayments accumulate exactly to fully repaid", () => {
    let loan = fundedLoan();
    let borrower: UserSnapshot = { ...BORROWER, balanceCents: 1_000_000 };
    let lender = LENDER;
    const journals: LedgerJournalDocument[] = [];
    for (const amount of [33_333, 33_333, 33_333, 10_001]) {
      const plan = planLoanRepayment({ loan, actorId: BORROWER.id, borrower, lender, requestedCents: amount });
      journals.push({
        journalId: `r${journals.length}`, type: "LOAN_REPAYMENT", referenceId: loan.id, currency: "USD",
        totalDebitsCents: amount * 2, totalCreditsCents: amount * 2, postings: plan.postings, createdAt: new Date(0),
      });
      loan = { ...loan, repaidCents: plan.repaidAfterCents, status: plan.fullyRepaid ? "repaid" : "funded" };
      borrower = { ...borrower, balanceCents: plan.borrowerBalanceAfterCents };
      lender = { ...lender, balanceCents: plan.lenderBalanceAfterCents };
    }
    expect(loan.status).toBe("repaid");
    expect(loan.repaidCents).toBe(110_000);
    expect(lender.balanceCents - LENDER.balanceCents).toBe(110_000);

    const trial = computeTrialBalance(journals);
    expect(trial.accounts.get("loan_principal:loan1")?.normalBalanceCents).toBe(-100_000); // closed by repayments (opened by funding)
    expect(trial.accounts.get("interest_income:lender1")?.normalBalanceCents).toBe(10_000);
  });

  it("only the borrower can repay", () => {
    expectApiError(() => planLoanRepayment({ loan: fundedLoan(), actorId: LENDER.id, borrower: LENDER, lender: LENDER }), 403, "not_loan_borrower");
  });

  it("rejects repaying a pending, repaid, or defaulted loan with 409", () => {
    for (const status of ["pending", "repaid", "defaulted"]) {
      expectApiError(() => planLoanRepayment({ loan: fundedLoan({ status }), actorId: BORROWER.id, borrower: BORROWER, lender: LENDER }), 409, "loan_not_repayable");
    }
  });

  it("rejects repayment above the borrower's balance with 422", () => {
    expectApiError(
      () => planLoanRepayment({ loan: fundedLoan(), actorId: BORROWER.id, borrower: { ...BORROWER, balanceCents: 999 }, lender: LENDER, requestedCents: 1_000 }),
      422,
      "insufficient_balance"
    );
  });
});

describe("planLoanDefault", () => {
  it("pays 80% of outstanding principal from the pool and puts the rest on a 4-installment plan", () => {
    const plan = planLoanDefault({ loan: fundedLoan(), actorId: BORROWER.id, lender: LENDER, poolBalanceCents: 500_000 });
    expect(plan.payoutCents).toBe(80_000);
    expect(plan.remainingCents).toBe(20_000);
    expect(plan.installmentsCents).toEqual([5_000, 5_000, 5_000, 5_000]);
    expect(plan.poolBalanceAfterCents).toBe(420_000);
    expect(plan.lenderBalanceAfterCents).toBe(LENDER.balanceCents + 80_000);
    verifyDoubleEntryBalance(plan.postings);
  });

  it("insures only principal not already repaid", () => {
    const plan = planLoanDefault({ loan: fundedLoan({ repaidCents: 60_000 }), actorId: BORROWER.id, lender: LENDER, poolBalanceCents: 500_000 });
    expect(plan.outstandingPrincipalCents).toBe(40_000);
    expect(plan.payoutCents).toBe(32_000);
    expect(plan.remainingCents).toBe(8_000);
  });

  it("never drives the pool negative when it is underfunded", () => {
    const plan = planLoanDefault({ loan: fundedLoan(), actorId: BORROWER.id, lender: LENDER, poolBalanceCents: 12_345 });
    expect(plan.payoutCents).toBe(12_345);
    expect(plan.poolBalanceAfterCents).toBe(0);
    expect(plan.remainingCents).toBe(100_000 - 12_345);
    expect(plan.installmentsCents.reduce((a, b) => a + b, 0)).toBe(plan.remainingCents);
  });

  it("produces no postings when principal is fully repaid", () => {
    const plan = planLoanDefault({ loan: fundedLoan({ repaidCents: 105_000 }), actorId: BORROWER.id, lender: LENDER, poolBalanceCents: 500_000 });
    expect(plan.payoutCents).toBe(0);
    expect(plan.postings).toEqual([]);
  });

  it("only the borrower can default their loan, and only while funded", () => {
    expectApiError(() => planLoanDefault({ loan: fundedLoan(), actorId: LENDER.id, lender: LENDER, poolBalanceCents: 0 }), 403, "not_loan_borrower");
    expectApiError(() => planLoanDefault({ loan: pendingLoan(), actorId: BORROWER.id, lender: LENDER, poolBalanceCents: 0 }), 409, "loan_not_defaultable");
  });
});

describe("planPoolContribution and loan request rules", () => {
  it("debits the contributor's wallet into the pool", () => {
    const plan = planPoolContribution({ user: BORROWER, amountCents: 2_500, poolBalanceCents: 10_000 });
    expect(plan.userBalanceAfterCents).toBe(47_500);
    expect(plan.poolBalanceAfterCents).toBe(12_500);
    expect(plan.postings[0].account).toBe("borrower_wallet:borrower1");
    expectApiError(() => planPoolContribution({ user: BORROWER, amountCents: 50_001, poolBalanceCents: 0 }), 422, "insufficient_balance");
  });

  it("only borrowers with unlocked wallets can request loans", () => {
    expect(() => assertCanRequestLoan(BORROWER)).not.toThrow();
    expectApiError(() => assertCanRequestLoan(LENDER), 403, "borrower_role_required");
    expectApiError(() => assertCanRequestLoan({ ...BORROWER, walletLocked: true }), 403, "wallet_locked");
  });
});

describe("document snapshots", () => {
  it("reads legacy dollar-only documents into integer cents", () => {
    const loan = loanSnapshotFromDocument({
      _id: "abc", userId: "u1", status: "funded", amount: 1000.1, interestRate: 10, duration: 12, repaidAmount: 0.3,
    });
    expect(loan.principalCents).toBe(100_010);
    expect(loan.totalDueCents).toBe(110_011);
    expect(loan.repaidCents).toBe(30);

    const user = userSnapshotFromDocument({ _id: "u1", role: "lender", balance: 10.1 });
    expect(user.balanceCents).toBe(1_010);
    expect(user.walletLocked).toBe(false);
  });
});
