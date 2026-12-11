import { getServerSession } from "next-auth";
import { ObjectId, type ClientSession, type Db, type MongoClient } from "mongodb";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { invalidRequestError, notFoundError, unauthorizedError } from "@/lib/api-error";
import { centsToDollars, readCents } from "@/lib/money";
import {
  userSnapshotFromDocument,
  type UserSnapshot,
} from "@/lib/loan-operations";

export const INSURANCE_POOL_DOC_ID = "insurancePool";

/**
 * Returns the signed-in user's id, or throws 401. Rejects ids that are not
 * ObjectIds (400) so later `new ObjectId(...)` calls cannot throw.
 */
export async function requireUserId(): Promise<string> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) {
    throw unauthorizedError();
  }
  if (!ObjectId.isValid(userId)) {
    throw invalidRequestError("invalid_user_id", "Authenticated user id is invalid.");
  }
  return userId;
}

/**
 * `$set` for a balance change: `balanceCents` is authoritative, `balance` is
 * a dollar copy kept for existing UI reads.
 */
export function balanceSet(balanceCents: number) {
  return { $set: { balanceCents, balance: centsToDollars(balanceCents) } };
}

export async function loadUser(
  db: Db,
  userId: string,
  session: ClientSession | undefined,
  notFoundCode = "user_not_found"
): Promise<UserSnapshot> {
  const doc = await db.collection("users").findOne({ _id: new ObjectId(userId) }, { session });
  if (!doc) {
    throw notFoundError(notFoundCode, "User account not found.");
  }
  return userSnapshotFromDocument(doc);
}

export async function readInsurancePoolCents(db: Db, session?: ClientSession): Promise<number> {
  const pool = await db
    .collection("platform_meta")
    .findOne({ docId: INSURANCE_POOL_DOC_ID }, { session });
  return readCents(pool?.balanceCents, pool?.balance);
}

export async function writeInsurancePoolCents(
  db: Db,
  balanceCents: number,
  session: ClientSession
): Promise<void> {
  await db.collection("platform_meta").updateOne(
    { docId: INSURANCE_POOL_DOC_ID },
    { $set: { docId: INSURANCE_POOL_DOC_ID, balanceCents, balance: centsToDollars(balanceCents) } },
    { upsert: true, session }
  );
}

/**
 * Runs `fn` in a MongoDB transaction (requires a replica set or Atlas).
 * The driver retries `fn` on transient errors, so `fn` must only touch the
 * database through the provided session. Operations inside are awaited one at
 * a time; the driver does not support concurrent operations in a transaction.
 */
export async function runTransaction<T>(
  client: MongoClient,
  fn: (session: ClientSession) => Promise<T>
): Promise<T> {
  const session = client.startSession();
  try {
    return await session.withTransaction(() => fn(session), {
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });
  } finally {
    await session.endSession();
  }
}
