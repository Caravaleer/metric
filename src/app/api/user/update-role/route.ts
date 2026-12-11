// src/app/api/user/update-role/route.ts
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
import { updateRoleSchema } from "@/lib/schemas";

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

    const { data } = await parseJsonBody(request, updateRoleSchema);

    const client = await clientPromise;
    const db = client.db();

    const result = await db
      .collection("users")
      .updateOne(
        { _id: new ObjectId(session.user.id) },
        { $set: { role: data.newRole } }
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
      { success: true, role: data.newRole },
      requestId
    );
  } catch (error) {
    console.error("[POST /api/user/update-role]", error);
    return errorToResponse(error, requestId);
  }
}
