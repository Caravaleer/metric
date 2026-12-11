import { describe, expect, it } from "vitest";
import {
  createLoanRequestSchema,
  defaultLoanSchema,
  fundLoanSchema,
  insurancePoolContributionSchema,
  linkWalletSchema,
  repayLoanSchema,
  riskScoreRequestSchema,
  setRoleSchema,
  updateRoleSchema,
  updateVerificationSchema,
  vouchUserSchema,
} from "@/lib/schemas";

const VALID_OID = "507f1f77bcf86cd799439011";

describe("Zod request validation schemas", () => {
  it("validates loan request payloads and rejects out-of-bounds values", () => {
    expect(
      createLoanRequestSchema.parse({
        amount: 5000,
        duration: 12,
        creditScore: 720,
        interestRate: 10,
        collateral: 1000,
      })
    ).toMatchObject({ amount: 5000, duration: 12, collateral: 1000 });

    // Below $100 minimum
    expect(
      createLoanRequestSchema.safeParse({ amount: 50, duration: 12 }).success
    ).toBe(false);

    // Above $50,000 maximum
    expect(
      createLoanRequestSchema.safeParse({ amount: 50_001, duration: 12 }).success
    ).toBe(false);

    // Fractional duration
    expect(
      createLoanRequestSchema.safeParse({ amount: 1000, duration: 3.5 }).success
    ).toBe(false);
  });

  it("validates fund, repay, and default loan payloads with strict ObjectId checks", () => {
    expect(fundLoanSchema.safeParse({ loanId: VALID_OID }).success).toBe(true);
    expect(fundLoanSchema.safeParse({ loanId: "not-an-oid" }).success).toBe(false);

    expect(repayLoanSchema.safeParse({ loanId: VALID_OID }).success).toBe(true);
    expect(repayLoanSchema.safeParse({ loanId: VALID_OID, amount: 150.25 }).success).toBe(true);
    expect(repayLoanSchema.safeParse({ loanId: VALID_OID, amount: 0 }).success).toBe(false);
    expect(repayLoanSchema.safeParse({ loanId: VALID_OID, amount: -10 }).success).toBe(false);

    expect(defaultLoanSchema.safeParse({ loanId: VALID_OID }).success).toBe(true);
    expect(defaultLoanSchema.safeParse({ loanId: "1234" }).success).toBe(false);
  });

  it("validates insurance pool contributions and ML risk score requests", () => {
    expect(insurancePoolContributionSchema.safeParse({ amount: 25 }).success).toBe(true);
    expect(insurancePoolContributionSchema.safeParse({ amount: 0 }).success).toBe(false);

    expect(riskScoreRequestSchema.parse({})).toEqual({
      amount: 0,
      duration: 0,
      collateral: 0,
    });
    expect(
      riskScoreRequestSchema.safeParse({ amount: -100, duration: 6 }).success
    ).toBe(false);
  });

  it("validates user role, verification, wallet linking, and vouch payloads", () => {
    expect(setRoleSchema.safeParse({ role: "both" }).success).toBe(true);
    expect(setRoleSchema.safeParse({ role: "admin" }).success).toBe(false);

    expect(updateRoleSchema.safeParse({ newRole: "lender" }).success).toBe(true);
    expect(
      updateVerificationSchema.safeParse({
        verificationType: "anonAadhaar",
        value: true,
      }).success
    ).toBe(true);
    expect(
      updateVerificationSchema.safeParse({ verificationType: "passport" }).success
    ).toBe(false);

    expect(
      linkWalletSchema.safeParse({ message: "{}", signature: "0xabc" }).success
    ).toBe(true);
    expect(linkWalletSchema.safeParse({ message: "", signature: "0xabc" }).success).toBe(
      false
    );

    // Accepts both `userIdToVouch` and frontend `userId`
    expect(vouchUserSchema.parse({ userIdToVouch: VALID_OID })).toEqual({
      userIdToVouch: VALID_OID,
    });
    expect(vouchUserSchema.parse({ userId: VALID_OID })).toEqual({
      userIdToVouch: VALID_OID,
    });
    expect(vouchUserSchema.safeParse({}).success).toBe(false);
  });
});
