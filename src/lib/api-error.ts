import crypto from "crypto";
import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { DuplicateJournalError, LedgerImbalanceError } from "@/lib/ledger";

/**
 * Typed API errors. Every failure leaves the API as
 *
 *   { "error": { "type", "code", "message", "param", "request_id" } }
 *
 * with an HTTP status that matches the failure class:
 *   400 malformed or invalid input            invalid_request_error
 *   401 not signed in                          authentication_error
 *   403 signed in but not allowed              permission_error
 *   404 referenced resource does not exist     invalid_request_error
 *   409 state conflict / idempotency conflict  conflict_error | idempotency_error
 *   422 valid input that breaks a domain rule  domain_error
 *   500 unexpected server failure              api_error
 */

export type ApiErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "conflict_error"
  | "idempotency_error"
  | "domain_error"
  | "api_error";

export interface ApiErrorBody {
  type: ApiErrorType;
  code: string;
  message: string;
  param: string | null;
  request_id: string;
}

export interface ApiErrorEnvelope {
  error: ApiErrorBody;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly type: ApiErrorType;
  public readonly code: string;
  public readonly param: string | null;

  constructor(options: {
    status: number;
    type: ApiErrorType;
    code: string;
    message: string;
    param?: string | null;
  }) {
    super(options.message);
    this.name = "ApiError";
    this.status = options.status;
    this.type = options.type;
    this.code = options.code;
    this.param = options.param ?? null;
  }
}

export function unauthorizedError(message = "Authentication required."): ApiError {
  return new ApiError({ status: 401, type: "authentication_error", code: "unauthorized", message });
}

export function forbiddenError(code: string, message: string, param?: string): ApiError {
  return new ApiError({ status: 403, type: "permission_error", code, message, param });
}

export function notFoundError(code: string, message: string, param?: string): ApiError {
  return new ApiError({ status: 404, type: "invalid_request_error", code, message, param });
}

export function conflictError(code: string, message: string, param?: string): ApiError {
  return new ApiError({ status: 409, type: "conflict_error", code, message, param });
}

export function domainError(code: string, message: string, param?: string): ApiError {
  return new ApiError({ status: 422, type: "domain_error", code, message, param });
}

export function invalidRequestError(code: string, message: string, param?: string): ApiError {
  return new ApiError({ status: 400, type: "invalid_request_error", code, message, param });
}

export function internalError(code: string, message: string): ApiError {
  return new ApiError({ status: 500, type: "api_error", code, message });
}

const SAFE_REQUEST_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

/**
 * Propagates a well-formed client `X-Request-Id` or generates one.
 */
export function resolveRequestId(request?: Request): string {
  const incoming = request?.headers.get("x-request-id")?.trim();
  if (incoming && SAFE_REQUEST_ID_RE.test(incoming)) {
    return incoming;
  }
  return `req_${crypto.randomUUID().replace(/-/g, "")}`;
}

/**
 * JSON response stamped with `X-Request-Id` and any extra headers.
 */
export function jsonWithRequestId<T>(
  data: T,
  requestId: string,
  options?: { status?: number; headers?: Record<string, string> }
): NextResponse<T> {
  const headers = new Headers(options?.headers);
  headers.set("X-Request-Id", requestId);
  return NextResponse.json(data, {
    status: options?.status ?? 200,
    headers,
  });
}

/**
 * Converts a Zod validation failure into a 400 with the first failing field as `param`.
 */
export function fromZodError(err: ZodError): ApiError {
  const primaryIssue = err.issues[0];
  const param =
    primaryIssue && primaryIssue.path.length > 0 ? primaryIssue.path.join(".") : null;
  const message = primaryIssue
    ? param
      ? `${param}: ${primaryIssue.message}`
      : primaryIssue.message
    : "Invalid request payload.";

  return new ApiError({
    status: 400,
    type: "invalid_request_error",
    code: "validation_failed",
    message,
    param,
  });
}

/**
 * Parses the JSON body and validates it against a Zod schema.
 */
export async function parseJsonBody<T>(
  request: Request,
  schema: ZodType<T, any, any>
): Promise<{ data: T; rawBody: unknown }> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    throw invalidRequestError("invalid_json", "Request body must be valid JSON.");
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    throw fromZodError(parsed.error);
  }

  return { data: parsed.data, rawBody };
}

/**
 * Maps any thrown value to an `ApiError`. Unknown errors become a generic 500
 * so internal details are not leaked to clients.
 */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) {
    return err;
  }
  if (err instanceof ZodError) {
    return fromZodError(err);
  }
  if (err instanceof DuplicateJournalError) {
    return new ApiError({
      status: 409,
      type: "idempotency_error",
      code: err.code,
      message: "This Idempotency-Key was already applied; the original request completed.",
      param: "Idempotency-Key",
    });
  }
  if (err instanceof LedgerImbalanceError) {
    return internalError(err.code, "Ledger integrity check failed; the transaction was aborted.");
  }
  return internalError("internal_server_error", "An unexpected internal error occurred.");
}

export function buildErrorEnvelope(apiError: ApiError, requestId: string): ApiErrorEnvelope {
  return {
    error: {
      type: apiError.type,
      code: apiError.code,
      message: apiError.message,
      param: apiError.param,
      request_id: requestId,
    },
  };
}

export function errorToResponse(
  err: unknown,
  requestId: string
): NextResponse<ApiErrorEnvelope> {
  const apiError = toApiError(err);
  return jsonWithRequestId(buildErrorEnvelope(apiError, requestId), requestId, {
    status: apiError.status,
  });
}
