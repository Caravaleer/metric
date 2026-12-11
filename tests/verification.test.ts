import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-error";
import { planVerificationUpdate, simulatedKycEnabled } from "@/lib/verification";

const dev = { NODE_ENV: "development" };
const prod = { NODE_ENV: "production" };

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof ApiError ? `${err.status}:${err.code}` : "non-api-error";
  }
  return undefined;
}

describe("planVerificationUpdate", () => {
  it("never lets a user grant themselves social proof", () => {
    expect(codeOf(() => planVerificationUpdate("socialProof", true, dev))).toBe(
      "403:verification_not_self_service"
    );
    expect(codeOf(() => planVerificationUpdate("socialProof", true, prod))).toBe(
      "403:verification_not_self_service"
    );
  });

  it("records simulated Aadhaar verification as simulated outside production", () => {
    expect(planVerificationUpdate("anonAadhaar", true, dev)).toEqual({
      anonAadhaarVerified: true,
      anonAadhaarSimulated: true,
    });
  });

  it("refuses simulated Aadhaar verification in production unless explicitly enabled", () => {
    expect(codeOf(() => planVerificationUpdate("anonAadhaar", true, prod))).toBe(
      "403:kyc_provider_not_configured"
    );
    expect(simulatedKycEnabled({ ...prod, ALLOW_SIMULATED_KYC: "true" })).toBe(true);
    expect(simulatedKycEnabled({ ...prod, ALLOW_SIMULATED_KYC: "1" })).toBe(false);
  });

  it("always allows withdrawing one's own verification", () => {
    expect(planVerificationUpdate("socialProof", false, prod)).toEqual({ socialProofVerified: false });
    expect(planVerificationUpdate("anonAadhaar", false, prod)).toEqual({
      anonAadhaarVerified: false,
      anonAadhaarSimulated: false,
    });
  });
});
