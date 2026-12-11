import crypto from "crypto";
import type { Collection, Db } from "mongodb";
import type { NextResponse } from "next/server";
import { ApiError, jsonWithRequestId } from "@/lib/api-error";
import { idempotencyKeyHeaderSchema } from "@/lib/schemas";

/**
 * `Idempotency-Key` support for mutating endpoints (`idempotency_keys` collection).
 *
 *   - Keys are scoped per (userId, endpoint, key), so two users or two routes
 *     never collide.
 *   - The request body is hashed (SHA-256 over canonical JSON). Reusing a key
 *     with a different body is a 409 `idempotency_key_reused`.
 *   - The first request inserts an `in_progress` record; the unique index on
 *     `scopeKey` makes that insert the lock. A concurrent duplicate gets a 409
 *     `idempotency_request_in_progress`.
 *   - A successful response is stored and replayed byte-for-byte (same status
 *     and body) with `Idempotent-Replayed: true`.
 *   - If the handler throws, the lock is released so the client can retry
 *     after fixing the problem. Error responses are not cached.
 *   - An `in_progress` lock older than LOCK_TIMEOUT_MS is treated as abandoned
 *     (process crashed mid-request) and can be reclaimed.
 *   - Records expire after 24 hours through a TTL index on `expiresAt`.
 */

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const LOCK_TIMEOUT_MS = 60 * 1000;

export interface IdempotencyRecord {
  scopeKey: string;
  key: string;
  userId: string;
  endpoint: string;
  requestHash: string;
  status: "in_progress" | "completed";
  statusCode?: number;
  responseBody?: unknown;
  createdAt: Date;
  completedAt?: Date;
  expiresAt: Date;
}

/**
 * Storage port so the protocol can be tested without MongoDB.
 */
export interface IdempotencyStore {
  findByScopeKey(scopeKey: string): Promise<IdempotencyRecord | null>;
  /** Inserts the record; returns false if a record with the same scopeKey already exists. */
  acquireLock(record: IdempotencyRecord): Promise<boolean>;
  /** Atomically replaces an `in_progress` record created before `staleBefore`; returns false if none matched. */
  reclaimStaleLock(record: IdempotencyRecord, staleBefore: Date): Promise<boolean>;
  markCompleted(scopeKey: string, statusCode: number, responseBody: unknown): Promise<void>;
  releaseLock(scopeKey: string): Promise<void>;
}

/**
 * Deterministic JSON: object keys sorted recursively, undefined members dropped.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalizeJson(record[k])}`);
  return `{${entries.join(",")}}`;
}

export function computePayloadHash(payload: unknown): string {
  return crypto.createHash("sha256").update(canonicalizeJson(payload)).digest("hex");
}

/**
 * Reads and validates the optional `Idempotency-Key` header.
 */
export function extractIdempotencyKey(request: Request): string | null {
  const raw = request.headers.get("idempotency-key");
  if (raw === null) {
    return null;
  }
  const parsed = idempotencyKeyHeaderSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError({
      status: 400,
      type: "invalid_request_error",
      code: "invalid_idempotency_key",
      message: parsed.error.issues[0]?.message ?? "Invalid Idempotency-Key header.",
      param: "Idempotency-Key",
    });
  }
  return parsed.data;
}

export function buildScopeKey(userId: string, endpoint: string, key: string): string {
  return `${userId}::${endpoint}::${key}`;
}

// Keyed by namespace: `db.collection()` returns a new object per call.
const indexesEnsured = new Set<string>();

async function ensureIdempotencyIndexes(collection: Collection<IdempotencyRecord>): Promise<void> {
  if (indexesEnsured.has(collection.namespace)) {
    return;
  }
  await collection.createIndex({ scopeKey: 1 }, { unique: true, name: "scopeKey_unique" });
  await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "expiresAt_ttl" });
  indexesEnsured.add(collection.namespace);
}

/**
 * MongoDB implementation. The unique index on `scopeKey` is what turns the
 * insert into a lock; it is created on first use.
 */
export function createMongoIdempotencyStore(db: Db): IdempotencyStore {
  const collection = db.collection<IdempotencyRecord>("idempotency_keys");

  return {
    async findByScopeKey(scopeKey) {
      await ensureIdempotencyIndexes(collection);
      return collection.findOne({ scopeKey }, { projection: { _id: 0 } });
    },

    async acquireLock(record) {
      await ensureIdempotencyIndexes(collection);
      try {
        await collection.insertOne({ ...record });
        return true;
      } catch (err: unknown) {
        if ((err as { code?: number })?.code === 11000) {
          return false;
        }
        throw err;
      }
    },

    async reclaimStaleLock(record, staleBefore) {
      const result = await collection.replaceOne(
        { scopeKey: record.scopeKey, status: "in_progress", createdAt: { $lt: staleBefore } },
        { ...record }
      );
      return result.modifiedCount === 1;
    },

    async markCompleted(scopeKey, statusCode, responseBody) {
      await collection.updateOne(
        { scopeKey },
        { $set: { status: "completed", statusCode, responseBody, completedAt: new Date() } }
      );
    },

    async releaseLock(scopeKey) {
      await collection.deleteOne({ scopeKey, status: "in_progress" });
    },
  };
}

export interface IdempotentExecutionResult<T> {
  statusCode: number;
  body: T;
  replayed: boolean;
}

/**
 * Runs `execute` at most once per (userId, endpoint, idempotencyKey).
 * Without a key, `execute` simply runs.
 */
export async function executeIdempotent<T>(params: {
  store: IdempotencyStore;
  userId: string;
  endpoint: string;
  idempotencyKey: string | null;
  payload: unknown;
  execute: () => Promise<{ statusCode?: number; body: T }>;
  now?: () => Date;
}): Promise<IdempotentExecutionResult<T>> {
  const { store, userId, endpoint, idempotencyKey, payload, execute } = params;
  const now = params.now ?? (() => new Date());

  if (!idempotencyKey) {
    const result = await execute();
    return { statusCode: result.statusCode ?? 200, body: result.body, replayed: false };
  }

  const scopeKey = buildScopeKey(userId, endpoint, idempotencyKey);
  const requestHash = computePayloadHash(payload);

  const newRecord = (): IdempotencyRecord => {
    const createdAt = now();
    return {
      scopeKey,
      key: idempotencyKey,
      userId,
      endpoint,
      requestHash,
      status: "in_progress",
      createdAt,
      expiresAt: new Date(createdAt.getTime() + IDEMPOTENCY_TTL_MS),
    };
  };

  const inProgressError = () =>
    new ApiError({
      status: 409,
      type: "idempotency_error",
      code: "idempotency_request_in_progress",
      message: "A request with this Idempotency-Key is still being processed. Retry shortly.",
      param: "Idempotency-Key",
    });

  // Returns a replay result, throws a conflict, or returns null when the
  // existing record is an abandoned lock that was reclaimed by this request.
  const resolveExisting = async (
    existing: IdempotencyRecord
  ): Promise<IdempotentExecutionResult<T> | null> => {
    if (existing.requestHash !== requestHash) {
      throw new ApiError({
        status: 409,
        type: "idempotency_error",
        code: "idempotency_key_reused",
        message: "This Idempotency-Key was already used with a different request body.",
        param: "Idempotency-Key",
      });
    }

    if (existing.status === "in_progress") {
      const staleBefore = new Date(now().getTime() - LOCK_TIMEOUT_MS);
      if (existing.createdAt < staleBefore && (await store.reclaimStaleLock(newRecord(), staleBefore))) {
        return null;
      }
      throw inProgressError();
    }

    return {
      statusCode: existing.statusCode ?? 200,
      body: existing.responseBody as T,
      replayed: true,
    };
  };

  const existing = await store.findByScopeKey(scopeKey);
  let lockHeld = false;
  if (existing) {
    const resolved = await resolveExisting(existing);
    if (resolved) {
      return resolved;
    }
    lockHeld = true;
  }

  if (!lockHeld && !(await store.acquireLock(newRecord()))) {
    const raced = await store.findByScopeKey(scopeKey);
    if (!raced) {
      throw inProgressError();
    }
    const resolved = await resolveExisting(raced);
    if (resolved) {
      return resolved;
    }
  }

  try {
    const result = await execute();
    const statusCode = result.statusCode ?? 200;
    await store.markCompleted(scopeKey, statusCode, result.body);
    return { statusCode, body: result.body, replayed: false };
  } catch (err) {
    await store.releaseLock(scopeKey);
    throw err;
  }
}

/**
 * Wires `executeIdempotent` to a Next.js JSON response.
 */
export async function withIdempotentResponse<T>(params: {
  db: Db;
  request: Request;
  requestId: string;
  userId: string;
  endpoint: string;
  payload: unknown;
  execute: () => Promise<{ statusCode?: number; body: T }>;
}): Promise<NextResponse<T>> {
  const result = await executeIdempotent<T>({
    store: createMongoIdempotencyStore(params.db),
    userId: params.userId,
    endpoint: params.endpoint,
    idempotencyKey: extractIdempotencyKey(params.request),
    payload: params.payload,
    execute: params.execute,
  });

  return jsonWithRequestId(result.body, params.requestId, {
    status: result.statusCode,
    headers: result.replayed ? { "Idempotent-Replayed": "true" } : undefined,
  });
}
