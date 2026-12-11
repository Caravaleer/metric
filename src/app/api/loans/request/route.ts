// src/app/api/loans/request/route.ts
import clientPromise from "@/lib/mongodb";
import {
  errorToResponse,
  internalError,
  parseJsonBody,
  resolveRequestId,
} from "@/lib/api-error";
import { withIdempotentResponse } from "@/lib/idempotency";
import { assertCanRequestLoan } from "@/lib/loan-operations";
import { calculateTotalDueCents, centsToDollars, dollarsToCents } from "@/lib/money";
import { evaluateUserCreditRisk } from "@/lib/risk-engine";
import { loadUser, requireUserId } from "@/lib/route-helpers";
import { createLoanRequestSchema } from "@/lib/schemas";

export async function POST(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const userId = await requireUserId();
    const { data } = await parseJsonBody(request, createLoanRequestSchema);
    const client = await clientPromise;
    const db = client.db();

    return await withIdempotentResponse({
      db,
      request,
      requestId,
      userId,
      endpoint: "POST /api/loans/request",
      payload: data,
      execute: async () => {
        const user = await loadUser(db, userId, undefined, "borrower_not_found");
        assertCanRequestLoan(user);

        // Score and rate are computed server-side. `creditScore` and
        // `interestRate` in the request body are accepted for backwards
        // compatibility but not trusted.
        const risk = await evaluateUserCreditRisk(db, userId, {
          amount: data.amount,
          duration: data.duration,
          collateral: data.collateral,
        });

        const amountCents = dollarsToCents(data.amount);
        const collateralCents = dollarsToCents(data.collateral);
        const interestRate = risk.recommendedInterestRate;
        const totalDueCents = calculateTotalDueCents(amountCents, interestRate, data.duration);

        const insertResult = await db.collection("loans").insertOne({
          userId,
          amount: centsToDollars(amountCents),
          amountCents,
          duration: data.duration,
          creditScore: risk.score,
          interestRate,
          collateral: centsToDollars(collateralCents),
          collateralCents,
          totalDueCents,
          status: "pending",
          repaidAmount: 0,
          repaidAmountCents: 0,
          riskTier: risk.riskTier,
          probabilityOfDefault: risk.probabilityOfDefault,
          modelVersion: risk.modelVersion,
          requestedAt: new Date(),
        });
        if (!insertResult.acknowledged) {
          throw internalError("database_write_failed", "Loan insert was not acknowledged.");
        }

        return {
          statusCode: 201,
          body: {
            success: true,
            loanId: insertResult.insertedId.toString(),
            creditScore: risk.score,
            interestRate,
            riskTier: risk.riskTier,
            totalDueCents,
          },
        };
      },
    });
  } catch (error) {
    console.error("[POST /api/loans/request]", error);
    return errorToResponse(error, requestId);
  }
}
