import { describe, expect, it } from "vitest";
import {
  allocateRepaymentCents,
  calculateInsurancePayoutCents,
  calculateInterestCents,
  calculateTotalDueCents,
  centsToDollars,
  dollarsToCents,
  formatCents,
  hasWholeCents,
  outstandingPrincipalCents,
  percentToBasisPoints,
  readCents,
  splitInstallmentsCents,
} from "@/lib/money";

describe("money (integer cents)", () => {
  describe("dollarsToCents & centsToDollars", () => {
    it("defeats classic IEEE-754 floating-point drift", () => {
      expect(dollarsToCents(0.1 + 0.2)).toBe(30);
      expect(dollarsToCents(19.99)).toBe(1999);
      expect(dollarsToCents(1.005)).toBe(101);
      expect(dollarsToCents(35.855)).toBe(3586);
      expect(dollarsToCents(0)).toBe(0);
      expect(dollarsToCents(-0)).toBe(0);
      expect(dollarsToCents(-12.34)).toBe(-1234);
    });

    it("round-trips exact cent amounts cleanly", () => {
      for (const cents of [0, 1, 99, 100, 1999, 123456, 5000000]) {
        expect(dollarsToCents(centsToDollars(cents))).toBe(cents);
      }
    });

    it("rejects non-finite numbers and non-integer cent values", () => {
      expect(() => dollarsToCents(Number.NaN)).toThrow(RangeError);
      expect(() => dollarsToCents(Number.POSITIVE_INFINITY)).toThrow(RangeError);
      expect(() => centsToDollars(12.5)).toThrow(RangeError);
      expect(() => centsToDollars(Number.NaN)).toThrow(RangeError);
    });
  });

  describe("calculateInterestCents & calculateTotalDueCents", () => {
    it("computes exact simple interest and total due in cents", () => {
      // $1,000 at 10% APR for 6 months = $50.00 interest -> $1,050.00 due
      expect(calculateInterestCents(100_000, 10, 6)).toBe(5_000);
      expect(calculateTotalDueCents(100_000, 10, 6)).toBe(105_000);

      // $100 at 10% APR for 1 month = $0.8333... -> 83 cents -> $100.83 due
      expect(calculateInterestCents(10_000, 10, 1)).toBe(83);
      expect(calculateTotalDueCents(10_000, 10, 1)).toBe(10_083);

      // Zero rate or duration produces zero interest
      expect(calculateTotalDueCents(50_000, 0, 12)).toBe(50_000);
      expect(calculateTotalDueCents(50_000, 12, 0)).toBe(50_000);
    });

    it("rejects negative or non-integer principal", () => {
      expect(() => calculateTotalDueCents(-100, 10, 12)).toThrow(RangeError);
      expect(() => calculateTotalDueCents(100.5, 10, 12)).toThrow(RangeError);
      expect(() => calculateTotalDueCents(100, -5, 12)).toThrow(RangeError);
    });
  });

  describe("splitInstallmentsCents", () => {
    it("deterministically distributes remainders so 4 installments always sum to exact total", () => {
      expect(splitInstallmentsCents(100, 4)).toEqual([25, 25, 25, 25]);
      expect(splitInstallmentsCents(101, 4)).toEqual([26, 25, 25, 25]);
      expect(splitInstallmentsCents(102, 4)).toEqual([26, 26, 25, 25]);
      expect(splitInstallmentsCents(103, 4)).toEqual([26, 26, 26, 25]);
      expect(splitInstallmentsCents(1, 4)).toEqual([1, 0, 0, 0]);
      expect(splitInstallmentsCents(0, 4)).toEqual([0, 0, 0, 0]);
    });

    it("preserves exact conservation and max-min <= 1 across arbitrary totals", () => {
      for (let total = 0; total <= 500; total++) {
        const parts = splitInstallmentsCents(total, 4);
        expect(parts).toHaveLength(4);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
      }
    });

    it("rejects invalid installment counts or negative totals", () => {
      expect(() => splitInstallmentsCents(100, 0)).toThrow(RangeError);
      expect(() => splitInstallmentsCents(-1, 4)).toThrow(RangeError);
      expect(() => splitInstallmentsCents(100, 2.5)).toThrow(RangeError);
    });
  });

  describe("allocateRepaymentCents & calculateInsurancePayoutCents", () => {
    it("allocates repayments principal-first and then interest revenue", () => {
      // Partial principal payment
      expect(allocateRepaymentCents(40_000, 100_000, 0)).toEqual({
        principalPaidCents: 40_000,
        interestPaidCents: 0,
      });

      // Payment straddling remaining principal + interest
      expect(allocateRepaymentCents(65_000, 100_000, 40_000)).toEqual({
        principalPaidCents: 60_000,
        interestPaidCents: 5_000,
      });

      // Pure interest payment after principal is extinguished
      expect(allocateRepaymentCents(2_500, 100_000, 100_000)).toEqual({
        principalPaidCents: 0,
        interestPaidCents: 2_500,
      });
    });

    it("pays 80% of outstanding principal, capped at the pool balance", () => {
      expect(calculateInsurancePayoutCents(100_000, 500_000)).toBe(80_000);
      expect(calculateInsurancePayoutCents(100_000, 30_000)).toBe(30_000);
      expect(calculateInsurancePayoutCents(100_000, 0)).toBe(0);
      expect(calculateInsurancePayoutCents(0, 500_000)).toBe(0);
    });

    it("rounds the 80% payout down to the cent so the pool never over-pays", () => {
      // 80% of $0.01 is 0.8 cents -> 0; 80% of $123.45 is 9876 cents exactly
      expect(calculateInsurancePayoutCents(1, 1_000)).toBe(0);
      expect(calculateInsurancePayoutCents(12_345, 1_000_000)).toBe(9_876);
      // 80% of 12,347 cents is 9,877.6 -> 9,877
      expect(calculateInsurancePayoutCents(12_347, 1_000_000)).toBe(9_877);
      // payout + uninsured remainder always reconstructs the outstanding principal
      for (const principal of [1, 7, 99, 12_347, 5_000_000]) {
        const payout = calculateInsurancePayoutCents(principal, Number.MAX_SAFE_INTEGER);
        expect(payout).toBeLessThanOrEqual(principal);
        expect(payout + (principal - payout)).toBe(principal);
      }
    });

    it("rejects coverage above 100% or fractional basis points", () => {
      expect(() => calculateInsurancePayoutCents(100, 100, 10_001)).toThrow(RangeError);
      expect(() => calculateInsurancePayoutCents(100, 100, 0.8)).toThrow(RangeError);
    });

    it("computes outstanding principal under the principal-first waterfall", () => {
      expect(outstandingPrincipalCents(100_000, 0)).toBe(100_000);
      expect(outstandingPrincipalCents(100_000, 40_000)).toBe(60_000);
      // repaid more than principal (interest paid too) -> nothing outstanding
      expect(outstandingPrincipalCents(100_000, 104_000)).toBe(0);
    });
  });

  describe("partial and full repayment do not drift", () => {
    it("many small partial repayments sum exactly to the amount due", () => {
      const totalDue = calculateTotalDueCents(dollarsToCents(1_000), 7.5, 12); // $1,075.00
      expect(totalDue).toBe(107_500);

      let repaid = 0;
      let principalPaid = 0;
      let interestPaid = 0;
      // 0.1 dollars at a time, the classic float-accumulation failure case
      const step = dollarsToCents(0.1);
      while (repaid < totalDue) {
        const payment = Math.min(step, totalDue - repaid);
        const split = allocateRepaymentCents(payment, 100_000, repaid);
        principalPaid += split.principalPaidCents;
        interestPaid += split.interestPaidCents;
        repaid += payment;
      }
      expect(repaid).toBe(totalDue);
      expect(principalPaid).toBe(100_000);
      expect(interestPaid).toBe(7_500);
    });

    it("float accumulation would drift where integer cents do not", () => {
      let floatSum = 0;
      for (let i = 0; i < 10; i++) floatSum += 0.1;
      expect(floatSum).not.toBe(1);
      expect(dollarsToCents(floatSum)).toBe(100);
    });
  });

  describe("rates, parsing and formatting", () => {
    it("converts percentages to integer basis points", () => {
      expect(percentToBasisPoints(5)).toBe(500);
      expect(percentToBasisPoints(7.25)).toBe(725);
      expect(percentToBasisPoints(0.07 * 100)).toBe(700);
      expect(() => percentToBasisPoints(-1)).toThrow(RangeError);
    });

    it("handles fractional rates and half-up rounding of interest", () => {
      // $333.33 at 7.25% for 5 months = 1006.9 cents -> 1007
      expect(calculateInterestCents(33_333, 7.25, 5)).toBe(1_007);
      // exactly half a cent rounds up: 2 cents at 3% for 100 months = 0.5 cents -> 1
      expect(calculateInterestCents(2, 3, 100)).toBe(1);
    });

    it("stays exact for large principals where float products lose precision", () => {
      // $50,000,000 at 12.34% for 60 months
      expect(calculateInterestCents(5_000_000_000, 12.34, 60)).toBe(3_085_000_000);
    });

    it("rejects amounts with fractional cents at the boundary", () => {
      expect(hasWholeCents(10)).toBe(true);
      expect(hasWholeCents(19.99)).toBe(true);
      expect(hasWholeCents(0.1 + 0.2)).toBe(true);
      expect(hasWholeCents(10.005)).toBe(false);
      expect(hasWholeCents(Number.NaN)).toBe(false);
    });

    it("reads legacy dollar fields when the cents field is missing", () => {
      expect(readCents(1999, 0)).toBe(1999);
      expect(readCents(undefined, 19.99)).toBe(1999);
      expect(readCents(undefined, undefined)).toBe(0);
      expect(readCents(12.5, 3)).toBe(300);
      expect(readCents(undefined, "abc")).toBe(0);
    });

    it("formats cents without float math", () => {
      expect(formatCents(0)).toBe("$0.00");
      expect(formatCents(5)).toBe("$0.05");
      expect(formatCents(123_456_789)).toBe("$1,234,567.89");
      expect(formatCents(-1_050)).toBe("-$10.50");
    });
  });
});
