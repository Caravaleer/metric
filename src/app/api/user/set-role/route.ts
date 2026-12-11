// src/app/api/user/set-role/route.ts
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import {
  conflictError,
  errorToResponse,
  jsonWithRequestId,
  notFoundError,
  parseJsonBody,
  resolveRequestId,
} from "@/lib/api-error";
import {
  buildPlatformGrantPostings,
  buildPlatformPoolSeedPostings,
  recordLedgerJournal,
  walletAccountForRole,
} from "@/lib/ledger";
import { centsToDollars, readCents } from "@/lib/money";
import {
  readInsurancePoolCents,
  requireUserId,
  runTransaction,
  writeInsurancePoolCents,
} from "@/lib/route-helpers";
import { setRoleSchema } from "@/lib/schemas";

/** Demo wallet balance granted once at onboarding. */
const ONBOARDING_GRANT_CENTS = 1_000_000; // $10,000.00
/** Platform-funded seed added to the insurance pool for each onboarded user. */
const ONBOARDING_POOL_SEED_CENTS = 2_500; // $25.00

/**
 * One-time onboarding: sets the role and grants the demo balance. Repeat calls
 * are rejected with 409 so the grant cannot be claimed twice; role changes
 * after onboarding go through /api/user/update-role.
 */
export async function POST(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const userId = await requireUserId();
    const { data } = await parseJsonBody(request, setRoleSchema);

    const client = await clientPromise;
    const db = client.db();

    const result = await runTransaction(client, async (session) => {
      const userObjectId = new ObjectId(userId);
      const user = await db.collection("users").findOne({ _id: userObjectId }, { session });
      if (!user) {
        throw notFoundError("user_not_found", "User not found.");
      }
      if (user.hasOnboarded === true || user.onboardingGrantJournalId || typeof user.role === "string") {
        throw conflictError(
          "already_onboarded",
          "Role is already set. Use the profile page to change it."
        );
      }

      const balanceAfterCents = readCents(user.balanceCents, user.balance) + ONBOARDING_GRANT_CENTS;
      const poolAfterCents = (await readInsurancePoolCents(db, session)) + ONBOARDING_POOL_SEED_CENTS;

      const grantJournal = await recordLedgerJournal(db, session, {
        type: "ONBOARDING_GRANT",
        referenceId: userId,
        postings: buildPlatformGrantPostings({
          walletAccount: walletAccountForRole(data.role, userId),
          amountCents: ONBOARDING_GRANT_CENTS,
          memo: `Onboarding grant for user ${userId}`,
        }),
        requestId,
        metadata: { role: data.role },
      });

      const seedJournal = await recordLedgerJournal(db, session, {
        type: "INSURANCE_POOL_CONTRIBUTION",
        referenceId: userId,
        postings: buildPlatformPoolSeedPostings({ userId, amountCents: ONBOARDING_POOL_SEED_CENTS }),
        requestId,
        metadata: { userId, source: "onboarding_seed" },
      });

      await db.collection("users").updateOne(
        { _id: userObjectId },
        {
          $set: {
            role: data.role,
            hasOnboarded: true,
            balanceCents: balanceAfterCents,
            balance: centsToDollars(balanceAfterCents),
            onboardingGrantJournalId: grantJournal.journalId,
          },
        },
        { session }
      );
      await writeInsurancePoolCents(db, poolAfterCents, session);
      await db.collection("transactions").insertOne(
        {
          type: "INITIAL_CONTRIBUTION",
          amount: centsToDollars(ONBOARDING_POOL_SEED_CENTS),
          amountCents: ONBOARDING_POOL_SEED_CENTS,
          userId,
          journalId: seedJournal.journalId,
          timestamp: new Date(),
        },
        { session }
      );

      return { journalId: grantJournal.journalId };
    });

    return jsonWithRequestId({ success: true, role: data.role, journalId: result.journalId }, requestId);
  } catch (error) {
    console.error("[POST /api/user/set-role]", error);
    return errorToResponse(error, requestId);
  }
}
