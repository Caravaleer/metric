import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ApiError,
  conflictError,
  domainError,
  errorToResponse,
  forbiddenError,
  notFoundError,
  parseJsonBody,
  resolveRequestId,
  unauthorizedError,
} from "@/lib/api-error";
import { readApiErrorMessage } from "@/lib/api-client";
import { DuplicateJournalError, LedgerImbalanceError } from "@/lib/ledger";
import { createLoanRequestSchema, insurancePoolContributionSchema, repayLoanSchema } from "@/lib/schemas";

describe("error envelope", () => {
  it("serialises as { error: { type, code, message, param, request_id } } with the right status", async () => {
    const cases: Array<[ApiError, number, string]> = [
      [unauthorizedError(), 401, "authentication_error"],
      [forbiddenError("lender_role_required", "nope"), 403, "permission_error"],
      [notFoundError("loan_not_found", "missing", "loanId"), 404, "invalid_request_error"],
      [conflictError("loan_not_pending", "taken", "loanId"), 409, "conflict_error"],
      [domainError("self_funding_prohibited", "no", "loanId"), 422, "domain_error"],
    ];
    for (const [err, status, type] of cases) {
      const res = errorToResponse(err, "req_test");
      expect(res.status).toBe(status);
      expect(res.headers.get("X-Request-Id")).toBe("req_test");
      const body = await res.json();
      expect(body).toEqual({
        error: { type, code: err.code, message: err.message, param: err.param, request_id: "req_test" },
      });
    }
  });

  it("hides internal details of unexpected errors behind a 500", async () => {
    const res = errorToResponse(new Error("connection string mongodb://secret"), "req_x");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.code).toBe("internal_server_error");
    expect(JSON.stringify(body)).not.toContain("secret");

    const ledger = errorToResponse(new LedgerImbalanceError("bad"), "req_y");
    expect(ledger.status).toBe(500);
    expect((await ledger.json()).error.code).toBe("ledger_imbalance");

    const duplicate = errorToResponse(new DuplicateJournalError("u::POST /x::k"), "req_z");
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).error).toMatchObject({ type: "idempotency_error", code: "idempotency_key_already_applied" });
  });

  it("turns invalid JSON and schema failures into 400s naming the field", async () => {
    const schema = z.object({ loanId: z.string().min(1) });
    const badJson = new Request("http://x", { method: "POST", body: "{not json" });
    await expect(parseJsonBody(badJson, schema)).rejects.toMatchObject({ status: 400, code: "invalid_json" });

    const badField = new Request("http://x", { method: "POST", body: JSON.stringify({ loanId: "" }) });
    await expect(parseJsonBody(badField, schema)).rejects.toMatchObject({
      status: 400,
      code: "validation_failed",
      param: "loanId",
    });
  });

  it("propagates safe request ids and replaces unsafe ones", () => {
    expect(resolveRequestId(new Request("http://x", { headers: { "X-Request-Id": "abc-123" } }))).toBe("abc-123");
    expect(resolveRequestId(new Request("http://x", { headers: { "X-Request-Id": "<script>" } }))).toMatch(/^req_/);
  });

  it("client helper reads the message from the envelope", () => {
    expect(readApiErrorMessage({ error: { message: "Insufficient balance" } }, "fallback")).toBe("Insufficient balance");
    expect(readApiErrorMessage({ error: "legacy string" }, "fallback")).toBe("legacy string");
    expect(readApiErrorMessage(null, "fallback")).toBe("fallback");
  });
});

describe("money fields reject fractional cents", () => {
  const loanId = "507f1f77bcf86cd799439011";
  it("rejects sub-cent precision in repayment, contribution and loan amounts", () => {
    expect(repayLoanSchema.safeParse({ loanId, amount: 10.005 }).success).toBe(false);
    expect(repayLoanSchema.safeParse({ loanId, amount: 10.01 }).success).toBe(true);
    expect(insurancePoolContributionSchema.safeParse({ amount: 25.001 }).success).toBe(false);
    expect(createLoanRequestSchema.safeParse({ amount: 1000.123, duration: 12 }).success).toBe(false);
  });
});
