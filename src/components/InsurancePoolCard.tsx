"use client";

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchJson } from "@/lib/api-client";
import { formatAmount } from "@/lib/format";

interface PoolData {
  balance: number;
  balanceCents?: number;
  defaultsCovered: number;
  userContribution: number;
  userContributionCents?: number;
}

/** Shared insurance pool: covers 80% of outstanding principal on a default. */
export default function InsurancePoolCard() {
  const [pool, setPool] = useState<PoolData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchJson<PoolData>("/api/insurance-pool", "Could not load the insurance pool.")
      .then(setPool)
      .catch((e: Error) => setError(e.message));
  }, []);

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Insurance pool</p>
        <ShieldCheck className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
      </div>
      {error ? (
        <p className="mt-2 text-sm text-red-300">{error}</p>
      ) : !pool ? (
        <>
          <Skeleton className="mt-3 h-7 w-32" />
          <Skeleton className="mt-2 h-3 w-40" />
        </>
      ) : (
        <>
          <p className="mt-2 text-xl font-semibold tabular-nums tracking-tight sm:text-2xl">
            {formatAmount(pool.balanceCents, pool.balance)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Covers 80% of outstanding principal on a default · {pool.defaultsCovered}{" "}
            {pool.defaultsCovered === 1 ? "payout" : "payouts"} so far
          </p>
        </>
      )}
    </Card>
  );
}
