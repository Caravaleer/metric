// src/app/api/insurance-pool/route.ts
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import clientPromise from "@/lib/mongodb";
import {
  errorToResponse,
  jsonWithRequestId,
  parseJsonBody,
  resolveRequestId,
} from "@/lib/api-error";
import { buildScopeKey, extractIdempotencyKey, withIdempotentResponse } from "@/lib/idempotency";
import { ensureLedgerIndexes, recordLedgerJournal } from "@/lib/ledger";
import { planPoolContribution } from "@/lib/loan-operations";
import { centsToDollars, dollarsToCents, readCents } from "@/lib/money";
import {
  balanceSet,
  loadUser,
  readInsurancePoolCents,
  requireUserId,
  runTransaction,
  writeInsurancePoolCents,
} from "@/lib/route-helpers";
import { insurancePoolContributionSchema } from "@/lib/schemas";

export async function GET(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const session = await getServerSession(authOptions);
    const client = await clientPromise;
    const db = client.db();

    const balanceCents = await readInsurancePoolCents(db);
    const defaultsCovered = await db
      .collection("transactions")
      .countDocuments({ type: "INSURANCE_PAYOUT" });

    let userContributionCents = 0;
    if (session?.user?.id) {
      const contributions = await db
        .collection("transactions")
        .find({
          userId: session.user.id,
          type: { $in: ["INITIAL_CONTRIBUTION", "POOL_CONTRIBUTION"] },
        })
        .toArray();
      userContributionCents = contributions.reduce(
        (acc, entry) => acc + readCents(entry.amountCents, entry.amount),
        0
      );
    }

    return jsonWithRequestId(
      {
        balance: centsToDollars(balanceCents),
        balanceCents,
        defaultsCovered,
        userContribution: centsToDollars(userContributionCents),
        userContributionCents,
      },
      requestId
    );
  } catch (error) {
    console.error("[GET /api/insurance-pool]", error);
    return errorToResponse(error, requestId);
  }
}

export async function POST(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const userId = await requireUserId();
    const { data } = await parseJsonBody(request, insurancePoolContributionSchema);
    const endpoint = "POST /api/insurance-pool";
    const idempotencyKey = extractIdempotencyKey(request) ?? undefined;
    const idempotencyScopeKey = idempotencyKey ? buildScopeKey(userId, endpoint, idempotencyKey) : undefined;
    const amountCents = dollarsToCents(data.amount);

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
          const user = await loadUser(db, userId, session);
          const poolBalanceCents = await readInsurancePoolCents(db, session);
          const plan = planPoolContribution({ user, amountCents, poolBalanceCents });

          await db
            .collection("users")
            .updateOne({ _id: new ObjectId(userId) }, balanceSet(plan.userBalanceAfterCents), { session });
          await writeInsurancePoolCents(db, plan.poolBalanceAfterCents, session);

          const txInsert = await db.collection("transactions").insertOne(
            {
              type: "POOL_CONTRIBUTION",
              amount: centsToDollars(amountCents),
              amountCents,
              userId,
              timestamp: new Date(),
            },
            { session }
          );

          const journal = await recordLedgerJournal(db, session, {
            type: "INSURANCE_POOL_CONTRIBUTION",
            referenceId: txInsert.insertedId.toString(),
            postings: plan.postings,
            idempotencyKey,
            idempotencyScopeKey,
            requestId,
            metadata: { userId, amountCents, poolBalanceAfterCents: plan.poolBalanceAfterCents },
          });

          return {
            amount: centsToDollars(amountCents),
            amountCents,
            balance: centsToDollars(plan.poolBalanceAfterCents),
            balanceCents: plan.poolBalanceAfterCents,
            journalId: journal.journalId,
          };
        });

        return {
          statusCode: 201,
          body: { message: "Contribution added to insurance pool.", ...result },
        };
      },
    });
  } catch (error) {
    console.error("[POST /api/insurance-pool]", error);
    return errorToResponse(error, requestId);
  }
}
