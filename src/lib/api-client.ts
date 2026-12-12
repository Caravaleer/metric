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
 * Fetches JSON and throws an `Error` carrying the API's `error.message` (or
 * `fallback`) when the response is not OK, so pages can show it as-is.
 */
export async function fetchJson<T>(input: string, fallback: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch {
    throw new Error("Could not reach the server. Check your connection and try again.");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(readApiErrorMessage(body, fallback));
  }
  return body as T;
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
