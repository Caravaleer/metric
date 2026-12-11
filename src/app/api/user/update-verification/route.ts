// src/app/api/user/update-verification/route.ts
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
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
import { updateVerificationSchema } from "@/lib/schemas";
import { planVerificationUpdate } from "@/lib/verification";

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

    const { data } = await parseJsonBody(request, updateVerificationSchema);
    const update = planVerificationUpdate(data.verificationType, data.value ?? true);

    const client = await clientPromise;
    const db = client.db();

    const result = await db
      .collection("users")
      .updateOne(
        { _id: new ObjectId(session.user.id) },
        { $set: update }
      );

    if (result.matchedCount === 0) {
      throw new ApiError({
        status: 404,
        type: "invalid_request_error",
        code: "user_not_found",
        message: "User not found.",
      });
    }

    return jsonWithRequestId(
      { message: "Verification status updated.", ...update },
      requestId
    );
  } catch (error) {
    console.error("[POST /api/user/update-verification]", error);
    return errorToResponse(error, requestId);
  }
}
