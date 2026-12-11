import { z } from "zod";
import { hasWholeCents } from "@/lib/money";

/**
 * Zod request schemas for the API routes. Money fields are accepted in dollars
 * at the boundary, must not carry fractions of a cent, and are converted to
 * integer cents by the handlers.
 */

const WHOLE_CENTS_MESSAGE = "Amount cannot include fractions of a cent.";

export const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

export const objectIdSchema = z
  .string()
  .trim()
  .regex(OBJECT_ID_REGEX, "Must be a valid 24-character hex ObjectId.");

export const userRoleSchema = z.enum(["borrower", "lender", "both"]);
export type UserRole = z.infer<typeof userRoleSchema>;

export function canLend(role: unknown): boolean {
  return role === "lender" || role === "both";
}

export function canBorrow(role: unknown): boolean {
  return role === "borrower" || role === "both";
}

export const createLoanRequestSchema = z.object({
  amount: z.coerce
    .number()
    .finite("Loan amount must be a finite number.")
    .min(100, "Loan amount must be at least $100.")
    .max(50000, "Loan amount cannot exceed $50,000.")
    .refine(hasWholeCents, WHOLE_CENTS_MESSAGE),
  duration: z.coerce
    .number()
    .int("Loan duration must be a whole number of months.")
    .min(1, "Loan duration must be at least 1 month.")
    .max(60, "Loan duration cannot exceed 60 months."),
  creditScore: z.coerce.number().finite().min(300).max(850).optional(),
  interestRate: z.coerce.number().finite().min(0).max(100).optional(),
  collateral: z.coerce
    .number()
    .finite("Collateral must be a finite number.")
    .min(0, "Collateral cannot be negative.")
    .max(500000, "Collateral cannot exceed $500,000.")
    .refine(hasWholeCents, WHOLE_CENTS_MESSAGE)
    .optional()
    .default(0),
});

export const fundLoanSchema = z.object({
  loanId: objectIdSchema,
});

export const repayLoanSchema = z.object({
  loanId: objectIdSchema,
  amount: z
    .number()
    .finite("Repayment amount must be a finite number.")
    .positive("Repayment amount must be greater than $0.")
    .max(1_000_000, "Repayment amount exceeds maximum single transaction limit.")
    .refine(hasWholeCents, WHOLE_CENTS_MESSAGE)
    .optional(),
});

export const defaultLoanSchema = z.object({
  loanId: objectIdSchema,
});

export const insurancePoolContributionSchema = z.object({
  amount: z.coerce
    .number()
    .finite("Contribution amount must be a finite number.")
    .min(1, "Contribution amount must be at least $1.")
    .max(100_000, "Contribution amount cannot exceed $100,000.")
    .refine(hasWholeCents, WHOLE_CENTS_MESSAGE),
});

export const riskScoreRequestSchema = z.object({
  amount: z.coerce
    .number()
    .finite("Amount must be a finite number.")
    .min(0, "Amount cannot be negative.")
    .max(500_000, "Amount cannot exceed $500,000.")
    .default(0),
  duration: z.coerce
    .number()
    .finite("Duration must be a finite number.")
    .min(0, "Duration cannot be negative.")
    .max(120, "Duration cannot exceed 120 months.")
    .default(0),
  collateral: z.coerce
    .number()
    .finite("Collateral must be a finite number.")
    .min(0, "Collateral cannot be negative.")
    .max(500_000, "Collateral cannot exceed $500,000.")
    .optional()
    .default(0),
});

export const setRoleSchema = z.object({
  role: userRoleSchema,
});

export const updateRoleSchema = z.object({
  newRole: userRoleSchema,
});

export const updateVerificationSchema = z.object({
  verificationType: z.enum(["anonAadhaar", "socialProof"]),
  value: z.boolean().optional(),
});

export const linkWalletSchema = z.object({
  message: z.string().trim().min(1, "SIWE message is required.").max(10_000),
  signature: z.string().trim().min(1, "Wallet signature is required.").max(1_000),
});

export const vouchUserSchema = z
  .object({
    userIdToVouch: objectIdSchema.optional(),
    userId: objectIdSchema.optional(),
  })
  .refine((value) => Boolean(value.userIdToVouch || value.userId), {
    message: "A valid target user ID is required.",
    path: ["userIdToVouch"],
  })
  .transform((value) => ({
    userIdToVouch: (value.userIdToVouch ?? value.userId) as string,
  }));

export const idempotencyKeyHeaderSchema = z
  .string()
  .trim()
  .min(1, "Idempotency-Key header cannot be empty.")
  .max(255, "Idempotency-Key header cannot exceed 255 characters.");

export type CreateLoanRequestInput = z.infer<typeof createLoanRequestSchema>;
export type FundLoanInput = z.infer<typeof fundLoanSchema>;
export type RepayLoanInput = z.infer<typeof repayLoanSchema>;
export type DefaultLoanInput = z.infer<typeof defaultLoanSchema>;
export type InsurancePoolContributionInput = z.infer<typeof insurancePoolContributionSchema>;
export type RiskScoreRequestInput = z.infer<typeof riskScoreRequestSchema>;
export type SetRoleInput = z.infer<typeof setRoleSchema>;
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;
export type UpdateVerificationInput = z.infer<typeof updateVerificationSchema>;
export type LinkWalletInput = z.infer<typeof linkWalletSchema>;
export type VouchUserInput = z.infer<typeof vouchUserSchema>;
