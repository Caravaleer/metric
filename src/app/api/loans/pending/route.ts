// src/app/api/loans/pending/route.ts
import { getServerSession } from "next-auth";
import { ObjectId } from "mongodb";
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

    const pendingLoans = await db
      .collection("loans")
      .find({ status: "pending" })
      .sort({ requestedAt: -1 })
      .toArray();

    const loanDetails = await Promise.all(
      pendingLoans.map(async (loan) => {
        if (!loan.userId || !ObjectId.isValid(String(loan.userId))) {
          return {
            ...loan,
            borrowerIdentifier: "Unknown Borrower",
            anonAadhaarVerified: false,
            socialProofVerified: false,
          };
        }

        const user = await db
          .collection("users")
          .findOne({ _id: new ObjectId(String(loan.userId)) });

        if (user) {
          return {
            ...loan,
            borrowerIdentifier: user.email || user._id.toString(),
            anonAadhaarVerified: Boolean(user.anonAadhaarVerified),
            socialProofVerified: Boolean(user.socialProofVerified),
          };
        }

        return {
          ...loan,
          borrowerIdentifier: "Borrower Not Found",
          anonAadhaarVerified: false,
          socialProofVerified: false,
        };
      })
    );

    return jsonWithRequestId(loanDetails, requestId);
  } catch (error) {
    console.error("[GET /api/loans/pending]", error);
    return errorToResponse(error, requestId);
  }
}
