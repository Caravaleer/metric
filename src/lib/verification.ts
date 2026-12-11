import { forbiddenError } from "@/lib/api-error";

export type VerificationType = "anonAadhaar" | "socialProof";

/**
 * Anon Aadhaar is not integrated yet: the verify page has no zero-knowledge
 * proof to submit, so the server cannot check one. Until it is, the self-serve
 * flow is a labelled simulation, available in development or when an operator
 * explicitly opts in for a demo deployment.
 */
export function simulatedKycEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ALLOW_SIMULATED_KYC === "true" || env.NODE_ENV !== "production";
}

/**
 * Decide the profile update for a user-initiated verification request.
 *
 * Verification raises a borrower's loan tier, so a user must never be able to
 * grant it to themselves by calling the API directly:
 * - socialProof is earned only through vouches (see /api/user/vouch).
 * - anonAadhaar is allowed only as an explicitly flagged simulation.
 * Withdrawing one's own verification is always allowed.
 */
export function planVerificationUpdate(
  type: VerificationType,
  value: boolean,
  env: Record<string, string | undefined> = process.env
): Record<string, boolean> {
  if (!value) {
    return type === "anonAadhaar"
      ? { anonAadhaarVerified: false, anonAadhaarSimulated: false }
      : { socialProofVerified: false };
  }

  if (type === "socialProof") {
    throw forbiddenError(
      "verification_not_self_service",
      "Social proof is granted automatically once enough verified users vouch for you.",
      "verificationType"
    );
  }

  if (!simulatedKycEnabled(env)) {
    throw forbiddenError(
      "kyc_provider_not_configured",
      "Identity verification is not available on this deployment.",
      "verificationType"
    );
  }

  return { anonAadhaarVerified: true, anonAadhaarSimulated: true };
}
