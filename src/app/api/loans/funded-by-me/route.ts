// src/app/api/loans/funded-by-me/route.ts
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

    const fundedLoans = await db
      .collection("loans")
      .find({ lenderId: session.user.id })
      .sort({ fundedAt: -1 })
      .toArray();

    return jsonWithRequestId(fundedLoans, requestId);
  } catch (error) {
    console.error("[GET /api/loans/funded-by-me]", error);
    return errorToResponse(error, requestId);
  }
}
