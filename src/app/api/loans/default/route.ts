// src/app/api/loans/default/route.ts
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
import { loanSnapshotFromDocument, planLoanDefault } from "@/lib/loan-operations";
import { centsToDollars } from "@/lib/money";
import { calculateRiskScore } from "@/lib/risk-engine";
import {
  balanceSet,
  loadUser,
  readInsurancePoolCents,
  requireUserId,
  runTransaction,
  writeInsurancePoolCents,
} from "@/lib/route-helpers";
import { defaultLoanSchema } from "@/lib/schemas";

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export async function POST(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const userId = await requireUserId();
    const { data } = await parseJsonBody(request, defaultLoanSchema);
    const endpoint = "POST /api/loans/default";
    const idempotencyKey = extractIdempotencyKey(request) ?? undefined;
    const idempotencyScopeKey = idempotencyKey ? buildScopeKey(userId, endpoint, idempotencyKey) : undefined;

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

          const lender =
            loan.lenderId && ObjectId.isValid(loan.lenderId)
              ? await loadUser(db, loan.lenderId, session, "lender_not_found")
              : { id: "", role: null, balanceCents: 0, walletLocked: false };
          const poolBalanceCents = await readInsurancePoolCents(db, session);

          const plan = planLoanDefault({ loan, actorId: userId, lender, poolBalanceCents });
          const now = new Date();

          await db.collection("loans").updateOne(
            { _id: loanObjectId },
            { $set: { status: "defaulted", defaultedAt: now } },
            { session }
          );
          await db.collection("users").updateOne(
            { _id: new ObjectId(userId) },
            { $set: { walletLocked: true, walletLockedAt: now } },
            { session }
          );

          if (plan.payoutCents > 0) {
            await writeInsurancePoolCents(db, plan.poolBalanceAfterCents, session);
            await db
              .collection("users")
              .updateOne({ _id: new ObjectId(lender.id) }, balanceSet(plan.lenderBalanceAfterCents), { session });
            await db.collection("transactions").insertOne(
              {
                type: "INSURANCE_PAYOUT",
                amount: centsToDollars(plan.payoutCents),
                amountCents: plan.payoutCents,
                loanId: loanObjectId,
                lenderId: lender.id,
                timestamp: now,
              },
              { session }
            );
          }

          if (plan.remainingCents > 0) {
            await db.collection("repayment_plans").insertOne(
              {
                loanId: loanObjectId,
                borrowerId: userId,
                lenderId: lender.id,
                remainingAmount: centsToDollars(plan.remainingCents),
                remainingAmountCents: plan.remainingCents,
                installments: plan.installmentsCents.map((cents, index) => ({
                  installmentNumber: index + 1,
                  amount: centsToDollars(cents),
                  amountCents: cents,
                  dueDate: new Date(now.getTime() + (index + 1) * ONE_WEEK_MS),
                  status: "pending",
                })),
                createdAt: now,
              },
              { session }
            );
          }

          // A loan whose principal is fully repaid (only interest outstanding)
          // moves no principal, so there is nothing to journal.
          const journal =
            plan.postings.length > 0
              ? await recordLedgerJournal(db, session, {
                  type: "LOAN_DEFAULT",
                  referenceId: loan.id,
                  postings: plan.postings,
                  idempotencyKey,
                  idempotencyScopeKey,
                  requestId,
                  metadata: {
                    outstandingPrincipalCents: plan.outstandingPrincipalCents,
                    payoutCents: plan.payoutCents,
                    remainingCents: plan.remainingCents,
                    poolBalanceBeforeCents: poolBalanceCents,
                  },
                })
              : null;

          return {
            payoutAmount: centsToDollars(plan.payoutCents),
            payoutAmountCents: plan.payoutCents,
            remainingAmount: centsToDollars(plan.remainingCents),
            remainingAmountCents: plan.remainingCents,
            installments: plan.installmentsCents.map(centsToDollars),
            journalId: journal?.journalId ?? null,
          };
        });

        const newScore = await calculateRiskScore(db, userId, { amount: 0, duration: 0 });
        return {
          statusCode: 200,
          body: {
            message: "Loan marked as defaulted and insurance payout processed.",
            ...result,
            newScore,
          },
        };
      },
    });
  } catch (error) {
    console.error("[POST /api/loans/default]", error);
    return errorToResponse(error, requestId);
  }
}
