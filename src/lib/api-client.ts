/**
 * Browser-safe helpers for reading API responses. Kept separate from
 * `api-error.ts`, which depends on server-only modules.
 */

/**
 * Extracts the human-readable message from an `{ error: { message } }`
 * envelope, falling back to `fallback` for any other shape.
 */
export function readApiErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "error" in body) {
    const error = (body as { error: unknown }).error;
    if (typeof error === "string" && error.length > 0) {
      return error;
    }
    if (error && typeof error === "object" && "message" in error) {
      const message = (error as { message: unknown }).message;
      if (typeof message === "string" && message.length > 0) {
        return message;
      }
    }
  }
  return fallback;
}

/**
 * A fresh key for the `Idempotency-Key` header. Generate one per user action
 * and reuse it if the same action is retried.
 */
export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
