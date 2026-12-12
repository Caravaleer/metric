/**
 * Display helpers for the UI. Browser-safe: they only use the pure helpers in
 * `money.ts`, so every amount on screen goes through the same integer-cents
 * formatting as the server.
 */
import {
  calculateInterestCents,
  calculateTotalDueCents,
  dollarsToCents,
  formatCents,
  readCents,
} from "@/lib/money";

/** Formats a dollar number from an API response, e.g. 1234.5 -> "$1,234.50". */
export function formatDollars(dollars: number | null | undefined): string {
  const value = Number(dollars ?? 0);
  return formatCents(Number.isFinite(value) ? dollarsToCents(value) : 0);
}

/** Formats an amount that may be stored as cents, legacy dollars, or both. */
export function formatAmount(cents: unknown, legacyDollars?: unknown): string {
  return formatCents(readCents(cents, legacyDollars));
}

export function formatPercent(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  return `${Number.isInteger(n) ? n : n.toFixed(2)}%`;
}

export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

export function formatMonths(months: number | null | undefined): string {
  const n = Number(months ?? 0);
  return `${n} ${n === 1 ? "month" : "months"}`;
}

/** Loan fields as returned by the loan list endpoints. */
export interface LoanAmounts {
  amount?: number;
  amountCents?: number;
  duration?: number;
  interestRate?: number;
  totalDueCents?: number;
  repaidAmount?: number;
  repaidAmountCents?: number;
}

export function loanPrincipalCents(loan: LoanAmounts): number {
  return readCents(loan.amountCents, loan.amount);
}

/** Total due, preferring the stored value, as the server does. */
export function loanTotalDueCents(loan: LoanAmounts): number {
  if (typeof loan.totalDueCents === "number" && Number.isSafeInteger(loan.totalDueCents)) {
    return loan.totalDueCents;
  }
  return calculateTotalDueCents(
    loanPrincipalCents(loan),
    Number(loan.interestRate ?? 0),
    Math.max(0, Math.trunc(Number(loan.duration ?? 0)))
  );
}

export function loanRepaidCents(loan: LoanAmounts): number {
  return readCents(loan.repaidAmountCents, loan.repaidAmount);
}

/** Simple interest the lender earns if the loan is repaid in full. */
export function loanInterestCents(loan: LoanAmounts): number {
  return calculateInterestCents(
    loanPrincipalCents(loan),
    Number(loan.interestRate ?? 0),
    Math.max(0, Math.trunc(Number(loan.duration ?? 0)))
  );
}
