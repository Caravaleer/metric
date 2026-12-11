// src/app/api/loans/my-loans/route.ts
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import clientPromise from "@/lib/mongodb";
import {
  errorToResponse,
  jsonWithRequestId,
  resolveRequestId,
  unauthorizedError,
} from "@/lib/api-error";

export async function GET(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      throw unauthorizedError();
    }

    const client = await clientPromise;
    const db = client.db();

    const userLoans = await db
      .collection("loans")
      .find({ userId: session.user.id })
      .sort({ requestedAt: -1 })
      .toArray();

    return jsonWithRequestId(userLoans, requestId);
  } catch (error) {
    console.error("[GET /api/loans/my-loans]", error);
    return errorToResponse(error, requestId);
  }
}
