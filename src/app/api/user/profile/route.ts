// src/app/api/user/profile/route.ts
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import clientPromise from "@/lib/mongodb";
import {
  ApiError,
  errorToResponse,
  jsonWithRequestId,
  resolveRequestId,
  unauthorizedError,
} from "@/lib/api-error";
import { centsToDollars, dollarsToCents } from "@/lib/money";

export async function GET(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      throw unauthorizedError();
    }
    if (!ObjectId.isValid(session.user.id)) {
      throw new ApiError({
        status: 400,
        type: "invalid_request_error",
        code: "invalid_user_id",
        message: "Authenticated user ID is invalid.",
      });
    }

    const client = await clientPromise;
    const db = client.db();
    const userObjectId = new ObjectId(session.user.id);

    const user = await db.collection("users").findOne({ _id: userObjectId });
    if (!user) {
      throw new ApiError({
        status: 404,
        type: "invalid_request_error",
        code: "user_not_found",
        message: "User not found.",
      });
    }

    const accounts = await db
      .collection("accounts")
      .find({ userId: userObjectId })
      .toArray();

    const linkedAccounts = accounts.map((acc) => ({
      provider: acc.provider,
      address: acc.providerAccountId,
    }));

    const balanceCents =
      typeof user.balanceCents === "number"
        ? user.balanceCents
        : dollarsToCents(Number(user.balance || 0));

    return jsonWithRequestId(
      {
        name: user.name,
        email: user.email,
        image: user.image,
        role: user.role,
        balance: centsToDollars(balanceCents),
        walletLocked: Boolean(user.walletLocked),
        anonAadhaarVerified: Boolean(user.anonAadhaarVerified),
        anonAadhaarSimulated: Boolean(user.anonAadhaarSimulated),
        socialProofVerified: Boolean(user.socialProofVerified),
        linkedAccounts,
      },
      requestId
    );
  } catch (error) {
    console.error("[GET /api/user/profile]", error);
    return errorToResponse(error, requestId);
  }
}
