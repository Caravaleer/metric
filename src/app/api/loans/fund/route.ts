// src/app/api/loans/fund/route.ts
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import {
  conflictError,
  errorToResponse,
  notFoundError,
  parseJsonBody,
  resolveRequestId,
} from "@/lib/api-error";
import { buildScopeKey, extractIdempotencyKey, withIdempotentResponse } from "@/lib/idempotency";
import { ensureLedgerIndexes, recordLedgerJournal } from "@/lib/ledger";
import { loanSnapshotFromDocument, planLoanFunding } from "@/lib/loan-operations";
import { balanceSet, loadUser, requireUserId, runTransaction } from "@/lib/route-helpers";
import { fundLoanSchema } from "@/lib/schemas";

export async function POST(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const lenderId = await requireUserId();
    const { data } = await parseJsonBody(request, fundLoanSchema);
    const endpoint = "POST /api/loans/fund";
    const idempotencyKey = extractIdempotencyKey(request) ?? undefined;
    const idempotencyScopeKey = idempotencyKey ? buildScopeKey(lenderId, endpoint, idempotencyKey) : undefined;

    const client = await clientPromise;
    const db = client.db();
    await ensureLedgerIndexes(db);

    return await withIdempotentResponse({
      db,
      request,
      requestId,
      userId: lenderId,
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

          const lender = await loadUser(db, lenderId, session, "lender_not_found");
          if (!ObjectId.isValid(loan.borrowerId)) {
            throw notFoundError("borrower_not_found", "Borrower account not found.");
          }
          const borrower = await loadUser(db, loan.borrowerId, session, "borrower_not_found");

          const plan = planLoanFunding({ loan, lender, borrower });

          // The status filter turns a concurrent second funding into a 409;
          // write-conflict detection in the transaction covers the balances.
          const fundedLoan = await db.collection("loans").findOneAndUpdate(
            { _id: loanObjectId, status: "pending" },
            {
              $set: {
                status: "funded",
                lenderId,
                fundedAt: new Date(),
                amountCents: plan.principalCents,
                totalDueCents: loan.totalDueCents,
                repaidAmountCents: loan.repaidCents,
              },
            },
            { returnDocument: "after", session }
          );
          if (!fundedLoan) {
            throw conflictError("loan_not_pending", "Loan was funded by another request.", "loanId");
          }

          await db
            .collection("users")
            .updateOne({ _id: new ObjectId(lenderId) }, balanceSet(plan.lenderBalanceAfterCents), { session });
          await db
            .collection("users")
            .updateOne({ _id: new ObjectId(borrower.id) }, balanceSet(plan.borrowerBalanceAfterCents), { session });

          const journal = await recordLedgerJournal(db, session, {
            type: "LOAN_FUNDING",
            referenceId: loan.id,
            postings: plan.postings,
            idempotencyKey,
            idempotencyScopeKey,
            requestId,
            metadata: { lenderId, borrowerId: borrower.id, principalCents: plan.principalCents },
          });

          return { loan: fundedLoan, journalId: journal.journalId };
        });

        return {
          statusCode: 200,
          body: {
            message: "Loan funded successfully",
            loan: result.loan,
            journalId: result.journalId,
          },
        };
      },
    });
  } catch (error) {
    console.error("[POST /api/loans/fund]", error);
    return errorToResponse(error, requestId);
  }
}
