// src/app/api/ml/risk-score/route.ts
import clientPromise from "@/lib/mongodb";
import {
  errorToResponse,
  jsonWithRequestId,
  parseJsonBody,
  resolveRequestId,
} from "@/lib/api-error";
import { evaluateUserCreditRisk } from "@/lib/risk-engine";
import { requireUserId } from "@/lib/route-helpers";
import { riskScoreRequestSchema } from "@/lib/schemas";

// Score for a specific loan request (amount, duration, collateral).
export async function POST(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const userId = await requireUserId();
    const { data } = await parseJsonBody(request, riskScoreRequestSchema);

    const client = await clientPromise;
    const assessment = await evaluateUserCreditRisk(client.db(), userId, {
      amount: data.amount,
      duration: data.duration,
      collateral: data.collateral,
    });

    return jsonWithRequestId(assessment, requestId);
  } catch (error) {
    console.error("[POST /api/ml/risk-score]", error);
    return errorToResponse(error, requestId);
  }
}

// General score for the dashboard (no pending request).
export async function GET(request: Request) {
  const requestId = resolveRequestId(request);

  try {
    const userId = await requireUserId();
    const client = await clientPromise;
    const assessment = await evaluateUserCreditRisk(client.db(), userId, {
      amount: 0,
      duration: 0,
      collateral: 0,
    });

    return jsonWithRequestId(assessment, requestId);
  } catch (error) {
    console.error("[GET /api/ml/risk-score]", error);
    return errorToResponse(error, requestId);
  }
}
