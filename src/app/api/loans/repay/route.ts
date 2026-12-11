// src/app/api/loans/repay/route.ts
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import {
  errorToResponse,
  notFoundError,
  parseJsonBody,
  resolveRequestId,
} from "@/lib/api-error";
import { buildScopeKey, extractIdempotencyKey, withIdempotentResponse } from "@/lib/idempotency";
import { ensureLedgerIndexes, recordLedgerJournal } from "@/lib/ledger";
import { loanSnapshotFromDocument, planLoanRepayment } from "@/lib/loan-operations";
import { centsToDollars, dollarsToCents } from "@/lib/money";
import { calculateRiskScore } from "@/lib/risk-engine";
import { balanceSet, loadUser, requireUserId, runTransaction } from "@/lib/route-helpers";
import { repayLoanSchema } from "@/lib/schemas";

export async function POST(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const userId = await requireUserId();
    const { data } = await parseJsonBody(request, repayLoanSchema);
    const endpoint = "POST /api/loans/repay";
    const idempotencyKey = extractIdempotencyKey(request) ?? undefined;
    const idempotencyScopeKey = idempotencyKey ? buildScopeKey(userId, endpoint, idempotencyKey) : undefined;
    const requestedCents = data.amount !== undefined ? dollarsToCents(data.amount) : undefined;

    const client = await clientPromise;
    const db = client.db();
    await ensureLedgerIndexes(db);

    return await withIdempotentResponse({
      db,
      request,
      requestId,
      userId,
      endpoint,
      payload: data,
      execute: async () => {
        const result = await runTransaction(client, async (session) => {
          const loanObjectId = new ObjectId(data.loanId);
          const loanDoc = await db.collection("loans").findOne({ _id: loanObjectId }, { session });
          if (!loanDoc) {
            throw notFoundError("loan_not_found", "Loan not found.", "loanId");
          }
          const loan = loanSnapshotFromDocument(loanDoc);

          const borrower = await loadUser(db, userId, session, "borrower_not_found");
          const lender =
            loan.lenderId && ObjectId.isValid(loan.lenderId)
              ? await loadUser(db, loan.lenderId, session, "lender_not_found")
              : { id: "", role: null, balanceCents: 0, walletLocked: false };

          const plan = planLoanRepayment({ loan, actorId: userId, borrower, lender, requestedCents });

          await db
            .collection("users")
            .updateOne({ _id: new ObjectId(borrower.id) }, balanceSet(plan.borrowerBalanceAfterCents), { session });
          await db
            .collection("users")
            .updateOne({ _id: new ObjectId(lender.id) }, balanceSet(plan.lenderBalanceAfterCents), { session });

          const nextStatus = plan.fullyRepaid ? "repaid" : "funded";
          await db.collection("loans").updateOne(
            { _id: loanObjectId },
            {
              $set: {
                repaidAmountCents: plan.repaidAfterCents,
                repaidAmount: centsToDollars(plan.repaidAfterCents),
                totalDueCents: loan.totalDueCents,
                amountCents: loan.principalCents,
                status: nextStatus,
                ...(plan.fullyRepaid ? { repaidAt: new Date() } : {}),
              },
            },
            { session }
          );

          const journal = await recordLedgerJournal(db, session, {
            type: "LOAN_REPAYMENT",
            referenceId: loan.id,
            postings: plan.postings,
            idempotencyKey,
            idempotencyScopeKey,
            requestId,
            metadata: {
              repaymentCents: plan.repaymentCents,
              principalPaidCents: plan.principalPaidCents,
              interestPaidCents: plan.interestPaidCents,
              remainingAfterCents: plan.remainingAfterCents,
            },
          });

          return {
            message: "Repayment successful",
            status: nextStatus,
            repaidAmount: centsToDollars(plan.repaymentCents),
            repaidAmountCents: plan.repaymentCents,
            remainingDue: centsToDollars(plan.remainingAfterCents),
            remainingDueCents: plan.remainingAfterCents,
            journalId: journal.journalId,
          };
        });

        const newScore = await calculateRiskScore(db, userId, { amount: 0, duration: 0 });
        return { statusCode: 200, body: { ...result, newScore } };
      },
    });
  } catch (error) {
    console.error("[POST /api/loans/repay]", error);
    return errorToResponse(error, requestId);
  }
}
