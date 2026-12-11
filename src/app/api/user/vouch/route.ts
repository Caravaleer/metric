// src/app/api/user/vouch/route.ts
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import {
  conflictError,
  domainError,
  errorToResponse,
  jsonWithRequestId,
  notFoundError,
  parseJsonBody,
  resolveRequestId,
} from "@/lib/api-error";
import { buildPlatformGrantPostings, recordLedgerJournal, walletAccountForRole } from "@/lib/ledger";
import { formatCents } from "@/lib/money";
import { balanceSet, loadUser, requireUserId, runTransaction } from "@/lib/route-helpers";
import { vouchUserSchema } from "@/lib/schemas";

const VOUCH_REWARD_CENTS = 5_000; // $50.00
const VOUCHES_FOR_SOCIAL_PROOF = 2;

export async function POST(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const voucherUserId = await requireUserId();
    const { data } = await parseJsonBody(request, vouchUserSchema);

    const voucherId = new ObjectId(voucherUserId);
    const voucheeId = new ObjectId(data.userIdToVouch);
    if (voucherId.equals(voucheeId)) {
      throw domainError("self_vouch_prohibited", "You cannot vouch for yourself.", "userIdToVouch");
    }

    const client = await clientPromise;
    const db = client.db();

    const voucheeStatus = await runTransaction(client, async (session) => {
      const existingVouch = await db.collection("vouches").findOne({ voucherId, voucheeId }, { session });
      if (existingVouch) {
        throw conflictError("duplicate_vouch", "You have already vouched for this person.");
      }

      const vouchee = await db.collection("users").findOne({ _id: voucheeId }, { session });
      if (!vouchee) {
        throw notFoundError("user_not_found", "User to vouch for not found.", "userIdToVouch");
      }
      const voucher = await loadUser(db, voucherUserId, session, "voucher_not_found");

      const vouchCount = (Number(vouchee.vouchCount) || 0) + 1;
      const socialProofVerified = vouchCount >= VOUCHES_FOR_SOCIAL_PROOF || vouchee.socialProofVerified === true;

      await db.collection("users").updateOne(
        { _id: voucheeId },
        { $set: { vouchCount, ...(socialProofVerified ? { socialProofVerified: true } : {}) } },
        { session }
      );

      const vouchInsert = await db
        .collection("vouches")
        .insertOne({ voucherId, voucheeId, createdAt: new Date() }, { session });

      // The reward is platform-funded, so it is journaled against platform_grants.
      await db
        .collection("users")
        .updateOne({ _id: voucherId }, balanceSet(voucher.balanceCents + VOUCH_REWARD_CENTS), { session });
      await recordLedgerJournal(db, session, {
        type: "VOUCH_REWARD",
        referenceId: vouchInsert.insertedId.toString(),
        postings: buildPlatformGrantPostings({
          walletAccount: walletAccountForRole(voucher.role, voucher.id),
          amountCents: VOUCH_REWARD_CENTS,
          memo: `Vouch reward for vouching user ${data.userIdToVouch}`,
        }),
        requestId,
        metadata: { voucherId: voucher.id, voucheeId: data.userIdToVouch },
      });

      return { socialProofVerified, vouchCount };
    });

    return jsonWithRequestId(
      {
        message: `Successfully vouched. ${formatCents(VOUCH_REWARD_CENTS)} has been added to your balance.`,
        voucheeStatus,
      },
      requestId
    );
  } catch (error) {
    console.error("[POST /api/user/vouch]", error);
    return errorToResponse(error, requestId);
  }
}
