import { describe, expect, it, vi } from "vitest";
import type { ClientSession, Db } from "mongodb";
import {
  buildInsurancePoolContributionPostings,
  buildLoanDefaultPostings,
  buildLoanFundingPostings,
  buildLoanRepaymentPostings,
  buildPlatformGrantPostings,
  computeTrialBalance,
  DuplicateJournalError,
  ledgerAccounts,
  LedgerImbalanceError,
  type LedgerJournalDocument,
  type LedgerPosting,
  recordLedgerJournal,
  verifyDoubleEntryBalance,
  walletBalanceFromTrialBalance,
} from "@/lib/ledger";
import { allocateRepaymentCents, calculateInsurancePayoutCents } from "@/lib/money";

function sum(postings: LedgerPosting[], direction: "DEBIT" | "CREDIT"): number {
  return postings.filter((p) => p.direction === direction).reduce((acc, p) => acc + p.amountCents, 0);
}

function journal(id: string, postings: LedgerPosting[]): LedgerJournalDocument {
  return {
    journalId: id,
    type: "LOAN_FUNDING",
    referenceId: id,
    currency: "USD",
    totalDebitsCents: sum(postings, "DEBIT"),
    totalCreditsCents: sum(postings, "CREDIT"),
    postings,
    createdAt: new Date(0),
  };
}

const L = "lender1";
const B = "borrower1";
const LOAN = "loan1";

describe("double-entry ledger", () => {
  describe("verifyDoubleEntryBalance", () => {
    it("accepts a balanced journal", () => {
      expect(
        verifyDoubleEntryBalance([
          { account: ledgerAccounts.lenderWallet(L), direction: "DEBIT", amountCents: 50_000, currency: "USD" },
          { account: ledgerAccounts.borrowerWallet(B), direction: "CREDIT", amountCents: 50_000, currency: "USD" },
        ])
      ).toEqual({ totalDebitsCents: 50_000, totalCreditsCents: 50_000 });
    });

    it("rejects a journal whose debits and credits differ by one cent", () => {
      expect(() =>
        verifyDoubleEntryBalance([
          { account: ledgerAccounts.lenderWallet(L), direction: "DEBIT", amountCents: 50_000, currency: "USD" },
          { account: ledgerAccounts.borrowerWallet(B), direction: "CREDIT", amountCents: 49_999, currency: "USD" },
        ])
      ).toThrow(LedgerImbalanceError);
    });

    it("rejects malformed postings", () => {
      const ok = { account: ledgerAccounts.borrowerWallet(B), direction: "CREDIT" as const, amountCents: 100, currency: "USD" as const };
      const bad: Array<Partial<LedgerPosting>> = [
        { account: ledgerAccounts.lenderWallet(L), direction: "DEBIT", amountCents: 0, currency: "USD" },
        { account: ledgerAccounts.lenderWallet(L), direction: "DEBIT", amountCents: -100, currency: "USD" },
        { account: ledgerAccounts.lenderWallet(L), direction: "DEBIT", amountCents: 100.5, currency: "USD" },
        { account: "", direction: "DEBIT", amountCents: 100, currency: "USD" },
        { account: "savings:abc", direction: "DEBIT", amountCents: 100, currency: "USD" },
        { account: "lender_wallet:", direction: "DEBIT", amountCents: 100, currency: "USD" },
        { account: ledgerAccounts.lenderWallet(L), direction: "SIDEWAYS" as never, amountCents: 100, currency: "USD" },
        { account: ledgerAccounts.lenderWallet(L), direction: "DEBIT", amountCents: 100, currency: "EUR" as never },
      ];
      expect(() => verifyDoubleEntryBalance([])).toThrow(LedgerImbalanceError);
      expect(() => verifyDoubleEntryBalance([ok])).toThrow(LedgerImbalanceError);
      for (const p of bad) {
        expect(() => verifyDoubleEntryBalance([p as LedgerPosting, ok])).toThrow(LedgerImbalanceError);
      }
    });
  });

  describe("posting builders always balance", () => {
    it("funding moves cash lender -> borrower and opens the principal", () => {
      const postings = buildLoanFundingPostings({ loanId: LOAN, lenderId: L, borrowerId: B, principalCents: 250_000 });
      expect(verifyDoubleEntryBalance(postings).totalDebitsCents).toBe(500_000);
      expect(postings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ account: "lender_wallet:lender1", direction: "DEBIT", amountCents: 250_000 }),
          expect.objectContaining({ account: "borrower_wallet:borrower1", direction: "CREDIT", amountCents: 250_000 }),
          expect.objectContaining({ account: "loan_principal:loan1", direction: "DEBIT", amountCents: 250_000 }),
        ])
      );
    });

    it("repayment splits principal and interest_income", () => {
      const postings = buildLoanRepaymentPostings({
        loanId: LOAN, lenderId: L, borrowerId: B, principalPaidCents: 60_000, interestPaidCents: 5_000,
      });
      expect(verifyDoubleEntryBalance(postings).totalDebitsCents).toBe(130_000);
      expect(postings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ account: "loan_principal:loan1", direction: "CREDIT", amountCents: 60_000 }),
          expect.objectContaining({ account: "interest_income:lender1", direction: "CREDIT", amountCents: 5_000 }),
        ])
      );
    });

    it("interest-only and principal-only repayments omit the empty legs", () => {
      expect(buildLoanRepaymentPostings({ loanId: LOAN, lenderId: L, borrowerId: B, principalPaidCents: 0, interestPaidCents: 10 })).toHaveLength(4);
      expect(buildLoanRepaymentPostings({ loanId: LOAN, lenderId: L, borrowerId: B, principalPaidCents: 10, interestPaidCents: 0 })).toHaveLength(4);
    });

    it("default balances for full, partial, and zero pool coverage", () => {
      for (const [payout, remaining] of [[80_000, 20_000], [30_000, 70_000], [0, 100_000], [80_000, 0]]) {
        const postings = buildLoanDefaultPostings({ loanId: LOAN, lenderId: L, payoutCents: payout, remainingCents: remaining });
        const totals = verifyDoubleEntryBalance(postings);
        expect(totals.totalDebitsCents).toBe(2 * payout + remaining);
      }
      expect(buildLoanDefaultPostings({ loanId: LOAN, lenderId: L, payoutCents: 0, remainingCents: 0 })).toEqual([]);
    });

    it("pool contributions and platform grants balance", () => {
      verifyDoubleEntryBalance(buildInsurancePoolContributionPostings({ userId: L, amountCents: 2_500 }));
      verifyDoubleEntryBalance(
        buildPlatformGrantPostings({ walletAccount: ledgerAccounts.lenderWallet(L), amountCents: 1_000_000, memo: "grant" })
      );
    });
  });

  describe("trial balance over a full loan lifecycle", () => {
    it("keeps sum(debits) === sum(credits) and reconciles every account", () => {
      const journals: LedgerJournalDocument[] = [];
      journals.push(journal("grant-L", buildPlatformGrantPostings({ walletAccount: ledgerAccounts.lenderWallet(L), amountCents: 1_000_000, memo: "grant" })));
      journals.push(journal("grant-B", buildPlatformGrantPostings({ walletAccount: ledgerAccounts.borrowerWallet(B), amountCents: 1_000_000, memo: "grant" })));
      journals.push(journal("pool", buildInsurancePoolContributionPostings({ userId: L, amountCents: 50_000 })));
      journals.push(journal("fund", buildLoanFundingPostings({ loanId: LOAN, lenderId: L, borrowerId: B, principalCents: 100_000 })));

      // Two partial repayments: $400 then $300 against $1,000 principal.
      let repaid = 0;
      for (const [i, payment] of [40_000, 30_000].entries()) {
        const split = allocateRepaymentCents(payment, 100_000, repaid);
        journals.push(journal(`repay-${i}`, buildLoanRepaymentPostings({ loanId: LOAN, lenderId: L, borrowerId: B, ...split })));
        repaid += payment;
      }

      // Default on the remaining $300 of principal: pool pays 80% = $240.
      const outstanding = 100_000 - repaid;
      const payout = calculateInsurancePayoutCents(outstanding, 50_000);
      journals.push(journal("default", buildLoanDefaultPostings({ loanId: LOAN, lenderId: L, payoutCents: payout, remainingCents: outstanding - payout })));

      const trial = computeTrialBalance(journals);
      expect(trial.totalDebitsCents).toBe(trial.totalCreditsCents);

      const bal = (account: string) => trial.accounts.get(account)?.normalBalanceCents ?? 0;
      expect(payout).toBe(24_000);
      expect(bal(ledgerAccounts.loanPrincipal(LOAN))).toBe(0);
      expect(bal(ledgerAccounts.defaultRecovery(LOAN))).toBe(6_000);
      expect(bal(ledgerAccounts.borrowerPrincipalDue(LOAN))).toBe(6_000);
      expect(bal(ledgerAccounts.insurancePool())).toBe(50_000 - 24_000);
      // lender: 10,000 - 500 pool - 1,000 funded + 700 repaid + 240 insurance
      expect(walletBalanceFromTrialBalance(trial, L)).toBe(1_000_000 - 50_000 - 100_000 + 70_000 + 24_000);
      // borrower: 10,000 + 1,000 proceeds - 700 repaid
      expect(walletBalanceFromTrialBalance(trial, B)).toBe(1_000_000 + 100_000 - 70_000);
      // Conservation: cash in wallets + pool equals what the platform granted.
      expect(
        walletBalanceFromTrialBalance(trial, L) + walletBalanceFromTrialBalance(trial, B) + bal(ledgerAccounts.insurancePool())
      ).toBe(bal(ledgerAccounts.platformGrants()));
    });

    it("flags a journal whose stored totals were tampered with", () => {
      const tampered = journal("fund", buildLoanFundingPostings({ loanId: LOAN, lenderId: L, borrowerId: B, principalCents: 100 }));
      tampered.totalCreditsCents = 150;
      expect(() => computeTrialBalance([tampered])).toThrow(LedgerImbalanceError);
    });

    it("flags an unbalanced journal anywhere in the ledger", () => {
      const good = journal("ok", buildLoanFundingPostings({ loanId: LOAN, lenderId: L, borrowerId: B, principalCents: 100 }));
      const bad = journal("bad", [
        { account: ledgerAccounts.lenderWallet(L), direction: "DEBIT", amountCents: 100, currency: "USD" },
        { account: ledgerAccounts.borrowerWallet(B), direction: "CREDIT", amountCents: 99, currency: "USD" },
      ]);
      expect(() => computeTrialBalance([good, bad])).toThrow(LedgerImbalanceError);
    });
  });

  describe("recordLedgerJournal", () => {
    it("does not write an unbalanced journal", async () => {
      const insertOne = vi.fn();
      const db = { collection: vi.fn(() => ({ insertOne })) } as unknown as Db;
      await expect(
        recordLedgerJournal(db, {} as ClientSession, {
          type: "LOAN_FUNDING",
          referenceId: "loan_bad",
          postings: [
            { account: ledgerAccounts.lenderWallet("a"), direction: "DEBIT", amountCents: 500, currency: "USD" },
            { account: ledgerAccounts.borrowerWallet("b"), direction: "CREDIT", amountCents: 400, currency: "USD" },
          ],
        })
      ).rejects.toThrow(LedgerImbalanceError);
      expect(insertOne).not.toHaveBeenCalled();
    });

    it("inserts the journal with the caller's transaction session", async () => {
      const insertOne = vi.fn().mockResolvedValue({ acknowledged: true });
      const collection = vi.fn(() => ({ insertOne }));
      const session = { id: "tx_session_1" } as unknown as ClientSession;

      const written = await recordLedgerJournal({ collection } as unknown as Db, session, {
        type: "INSURANCE_POOL_CONTRIBUTION",
        referenceId: "tx_1",
        requestId: "req_abc",
        postings: buildInsurancePoolContributionPostings({ userId: "u1", amountCents: 2_500 }),
      });

      expect(collection).toHaveBeenCalledWith("ledger_journals");
      expect(insertOne).toHaveBeenCalledWith(written, { session });
      expect(written.journalId).toMatch(/^jnl_[0-9a-f]{32}$/);
      expect(written.totalDebitsCents).toBe(2_500);
      expect(written.totalCreditsCents).toBe(2_500);
    });
  
    it("refuses to journal the same idempotency scope twice", async () => {
      const insertOne = vi.fn().mockRejectedValue(Object.assign(new Error("E11000 duplicate key"), { code: 11000 }));
      const db = { collection: vi.fn(() => ({ insertOne })) } as unknown as Db;
      await expect(
        recordLedgerJournal(db, {} as ClientSession, {
          type: "LOAN_REPAYMENT",
          referenceId: LOAN,
          idempotencyKey: "k1",
          idempotencyScopeKey: "borrower1::POST /api/loans/repay::k1",
          postings: buildLoanRepaymentPostings({ loanId: LOAN, lenderId: L, borrowerId: B, principalPaidCents: 100, interestPaidCents: 0 }),
        })
      ).rejects.toBeInstanceOf(DuplicateJournalError);
    });
  });
});
