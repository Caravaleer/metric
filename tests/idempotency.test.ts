import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-error";
import {
  canonicalizeJson,
  computePayloadHash,
  executeIdempotent,
  extractIdempotencyKey,
  IDEMPOTENCY_TTL_MS,
  LOCK_TIMEOUT_MS,
  type IdempotencyRecord,
  type IdempotencyStore,
} from "@/lib/idempotency";

function createInMemoryIdempotencyStore(): IdempotencyStore {
  const records = new Map<string, IdempotencyRecord>();

  return {
    async findByScopeKey(scopeKey: string) {
      return records.get(scopeKey) ?? null;
    },
    async acquireLock(record: IdempotencyRecord) {
      if (records.has(record.scopeKey)) {
        return false;
      }
      records.set(record.scopeKey, { ...record });
      return true;
    },
    async reclaimStaleLock(record: IdempotencyRecord, staleBefore: Date) {
      const existing = records.get(record.scopeKey);
      if (existing && existing.status === "in_progress" && existing.createdAt < staleBefore) {
        records.set(record.scopeKey, { ...record });
        return true;
      }
      return false;
    },
    async markCompleted(scopeKey: string, statusCode: number, responseBody: unknown) {
      const existing = records.get(scopeKey);
      if (existing) {
        records.set(scopeKey, {
          ...existing,
          status: "completed",
          statusCode,
          responseBody,
          completedAt: new Date(),
        });
      }
    },
    async releaseLock(scopeKey: string) {
      const existing = records.get(scopeKey);
      if (existing && existing.status === "in_progress") {
        records.delete(scopeKey);
      }
    },
  };
}

describe("Idempotency-Key handling", () => {
  it("produces identical SHA-256 payload hashes regardless of key ordering", () => {
    const hashA = computePayloadHash({ loanId: "abc", amount: 250, nested: { b: 2, a: 1 } });
    const hashB = computePayloadHash({ nested: { a: 1, b: 2 }, amount: 250, loanId: "abc" });
    const hashC = computePayloadHash({ loanId: "abc", amount: 251, nested: { a: 1, b: 2 } });

    expect(canonicalizeJson({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(hashA).toBe(hashB);
    expect(hashA).toHaveLength(64);
    expect(hashA).not.toBe(hashC);
  });

  it("extracts valid Idempotency-Key headers and rejects blank headers", () => {
    const reqNone = new Request("http://localhost/api/loans/fund", { method: "POST" });
    expect(extractIdempotencyKey(reqNone)).toBeNull();

    const reqValid = new Request("http://localhost/api/loans/fund", {
      method: "POST",
      headers: { "Idempotency-Key": "  key-12345  " },
    });
    expect(extractIdempotencyKey(reqValid)).toBe("key-12345");

    const reqBlank = new Request("http://localhost/api/loans/fund", {
      method: "POST",
      headers: { "Idempotency-Key": "   " },
    });
    expect(() => extractIdempotencyKey(reqBlank)).toThrow(ApiError);
  });

  it("executes once and replays cached response with replayed=true on retry", async () => {
    const store = createInMemoryIdempotencyStore();
    const execute = vi.fn().mockResolvedValue({
      statusCode: 201,
      body: { success: true, loanId: "loan_001" },
    });

    const first = await executeIdempotent({
      store,
      userId: "user_1",
      endpoint: "POST /api/loans/request",
      idempotencyKey: "idem-001",
      payload: { amount: 1000, duration: 12 },
      execute,
    });

    const second = await executeIdempotent({
      store,
      userId: "user_1",
      endpoint: "POST /api/loans/request",
      idempotencyKey: "idem-001",
      payload: { duration: 12, amount: 1000 },
      execute,
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(first).toEqual({
      statusCode: 201,
      body: { success: true, loanId: "loan_001" },
      replayed: false,
    });
    expect(second).toEqual({
      statusCode: 201,
      body: { success: true, loanId: "loan_001" },
      replayed: true,
    });
  });

  it("throws 409 Conflict when the same Idempotency-Key is reused with a different payload", async () => {
    const store = createInMemoryIdempotencyStore();

    await executeIdempotent({
      store,
      userId: "user_1",
      endpoint: "POST /api/loans/repay",
      idempotencyKey: "idem-repay-1",
      payload: { loanId: "507f1f77bcf86cd799439011", amount: 100 },
      execute: async () => ({ statusCode: 200, body: { ok: true } }),
    });

    await expect(
      executeIdempotent({
        store,
        userId: "user_1",
        endpoint: "POST /api/loans/repay",
        idempotencyKey: "idem-repay-1",
        payload: { loanId: "507f1f77bcf86cd799439011", amount: 200 },
        execute: async () => ({ statusCode: 200, body: { ok: true } }),
      })
    ).rejects.toMatchObject({
      status: 409,
      code: "idempotency_key_reused",
    });
  });

  it("releases the in-progress lock if execution throws so transient errors can be retried", async () => {
    const store = createInMemoryIdempotencyStore();
    let attempts = 0;

    await expect(
      executeIdempotent({
        store,
        userId: "user_1",
        endpoint: "POST /api/loans/fund",
        idempotencyKey: "idem-retry-after-err",
        payload: { loanId: "507f1f77bcf86cd799439011" },
        execute: async () => {
          attempts++;
          throw new Error("Transient MongoDB write conflict");
        },
      })
    ).rejects.toThrow("Transient MongoDB write conflict");

    const retry = await executeIdempotent({
      store,
      userId: "user_1",
      endpoint: "POST /api/loans/fund",
      idempotencyKey: "idem-retry-after-err",
      payload: { loanId: "507f1f77bcf86cd799439011" },
      execute: async () => {
        attempts++;
        return { statusCode: 200, body: { funded: true } };
      },
    });

    expect(attempts).toBe(2);
    expect(retry.replayed).toBe(false);
    expect(retry.body).toEqual({ funded: true });
  });

  it("does not replay across users or endpoints that share a key", async () => {
    const store = createInMemoryIdempotencyStore();
    const execute = vi.fn().mockResolvedValue({ statusCode: 200, body: { ok: true } });
    const base = { store, idempotencyKey: "shared-key", payload: { loanId: "x" }, execute };

    await executeIdempotent({ ...base, userId: "user_1", endpoint: "POST /api/loans/fund" });
    await executeIdempotent({ ...base, userId: "user_2", endpoint: "POST /api/loans/fund" });
    await executeIdempotent({ ...base, userId: "user_1", endpoint: "POST /api/loans/repay" });

    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("rejects a concurrent duplicate while the first request is in flight", async () => {
    const store = createInMemoryIdempotencyStore();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const execute = vi.fn(async () => {
      await gate;
      return { statusCode: 200, body: { funded: true } };
    });
    const args = {
      store,
      userId: "user_1",
      endpoint: "POST /api/loans/fund",
      idempotencyKey: "idem-concurrent",
      payload: { loanId: "507f1f77bcf86cd799439011" },
      execute,
    };

    const first = executeIdempotent(args);
    await expect(executeIdempotent(args)).rejects.toMatchObject({
      status: 409,
      code: "idempotency_request_in_progress",
    });
    release();
    await expect(first).resolves.toMatchObject({ replayed: false });
    await expect(executeIdempotent(args)).resolves.toMatchObject({ replayed: true, body: { funded: true } });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("reclaims a lock abandoned by a crashed request after the lock timeout", async () => {
    const store = createInMemoryIdempotencyStore();
    const started = new Date("2026-01-01T00:00:00Z");
    // Simulate a request that acquired the lock and never finished.
    await store.acquireLock({
      scopeKey: "user_1::POST /api/loans/fund::idem-crash",
      key: "idem-crash",
      userId: "user_1",
      endpoint: "POST /api/loans/fund",
      requestHash: computePayloadHash({ loanId: "a" }),
      status: "in_progress",
      createdAt: started,
      expiresAt: new Date(started.getTime() + IDEMPOTENCY_TTL_MS),
    });
    const args = {
      store,
      userId: "user_1",
      endpoint: "POST /api/loans/fund",
      idempotencyKey: "idem-crash",
      payload: { loanId: "a" },
      execute: async () => ({ statusCode: 200, body: { funded: true } }),
    };

    await expect(
      executeIdempotent({ ...args, now: () => new Date(started.getTime() + LOCK_TIMEOUT_MS - 1) })
    ).rejects.toMatchObject({ code: "idempotency_request_in_progress" });

    const reclaimed = await executeIdempotent({ ...args, now: () => new Date(started.getTime() + LOCK_TIMEOUT_MS + 1) });
    expect(reclaimed).toMatchObject({ replayed: false, body: { funded: true } });
  });

  it("runs normally without an Idempotency-Key", async () => {
    const store = createInMemoryIdempotencyStore();
    const execute = vi.fn().mockResolvedValue({ body: { ok: true } });
    const args = { store, userId: "u", endpoint: "POST /x", idempotencyKey: null, payload: {}, execute };
    await executeIdempotent(args);
    await executeIdempotent(args);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
