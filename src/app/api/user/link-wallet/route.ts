// src/app/api/user/link-wallet/route.ts
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
import { SiweMessage } from "siwe";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import clientPromise from "@/lib/mongodb";
import {
  ApiError,
  errorToResponse,
  jsonWithRequestId,
  parseJsonBody,
  resolveRequestId,
  unauthorizedError,
} from "@/lib/api-error";
import { linkWalletSchema } from "@/lib/schemas";

export async function POST(request: Request) {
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

    const { data } = await parseJsonBody(request, linkWalletSchema);

    let parsedSiwePayload: Record<string, unknown>;
    try {
      parsedSiwePayload = JSON.parse(data.message);
    } catch {
      throw new ApiError({
        status: 400,
        type: "invalid_request_error",
        code: "invalid_siwe_message",
        message: "SIWE message must be valid JSON.",
        param: "message",
      });
    }

    const siweMessage = new SiweMessage(parsedSiwePayload);
    const nextAuthUrl = new URL(
      process.env.NEXTAUTH_URL || "http://localhost:3000"
    );
    const verifyResult = await siweMessage.verify({
      signature: data.signature,
      domain: nextAuthUrl.host,
    });

    if (!verifyResult.success) {
      throw new ApiError({
        status: 401,
        type: "authentication_error",
        code: "siwe_verification_failed",
        message: "Signature verification failed.",
        param: "signature",
      });
    }

    const walletAddress = siweMessage.address;
    const client = await clientPromise;
    const db = client.db();

    const existingAccount = await db.collection("accounts").findOne({
      provider: "credentials",
      providerAccountId: walletAddress,
    });

    if (existingAccount) {
      throw new ApiError({
        status: 409,
        type: "conflict_error",
        code: "wallet_already_linked",
        message: "This wallet is already linked to another account.",
      });
    }

    await db.collection("accounts").insertOne({
      userId: new ObjectId(session.user.id),
      type: "credentials",
      provider: "credentials",
      providerAccountId: walletAddress,
    });

    return jsonWithRequestId({ success: true, walletAddress }, requestId);
  } catch (error) {
    console.error("[POST /api/user/link-wallet]", error);
    return errorToResponse(error, requestId);
  }
}
