"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, FileText, Landmark, Lock, ShieldCheck, Wallet } from "lucide-react";
import CreditScoreGauge from "@/components/CreditScoreGauge";
import ReasonCodeList, { type ReasonCode } from "@/components/ReasonCodeList";
import {
  EmptyState,
  ErrorState,
  ListSkeleton,
  LoanStatusBadge,
  Notice,
  PageHeader,
  SectionCard,
  StatCard,
  riskBand,
  verificationTier,
} from "@/components/page-kit";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchJson } from "@/lib/api-client";
import {
  formatAmount,
  formatDate,
  formatDollars,
  formatMonths,
  formatPercent,
  loanRepaidCents,
  loanTotalDueCents,
  type LoanAmounts,
} from "@/lib/format";
import { formatCents } from "@/lib/money";

interface Loan extends LoanAmounts {
  _id: string;
  status: "pending" | "funded" | "repaid" | "defaulted";
  requestedAt: string;
}

interface UserProfile {
  balance: number;
  walletLocked?: boolean;
  anonAadhaarVerified?: boolean;
  socialProofVerified?: boolean;
}

interface RiskAssessment {
  score: number;
  riskTier: string;
  recommendedInterestRate: number;
  reasonCodes?: ReasonCode[];
}

export default function BorrowerDashboardPage() {
  const [loans, setLoans] = useState<Loan[] | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [risk, setRisk] = useState<RiskAssessment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [loansData, profileData, riskData] = await Promise.all([
        fetchJson<Loan[]>("/api/loans/my-loans", "Could not load your loans."),
        fetchJson<UserProfile>("/api/user/profile", "Could not load your profile."),
        fetchJson<RiskAssessment>("/api/ml/risk-score", "Could not load your credit score."),
      ]);
      setLoans(loansData);
      setProfile(profileData);
      setRisk(riskData);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your dashboard.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const activeLoans = (loans ?? []).filter((l) => l.status === "funded");
  const outstandingCents = activeLoans.reduce(
    (sum, l) => sum + Math.max(0, loanTotalDueCents(l) - loanRepaidCents(l)),
    0
  );
  const repaidCount = (loans ?? []).filter((l) => l.status === "repaid").length;
  const tier = profile ? verificationTier(profile) : 1;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description="Your demo wallet, your loans, and the credit score lenders see."
        actions={
          <Link href="/dashboard/request" className={buttonVariants()}>
            Request a loan <ArrowRight />
          </Link>
        }
      />

      {error && <ErrorState message={error} onRetry={fetchData} />}

      {profile?.walletLocked && (
        <Notice icon={Lock} tone="warning">
          <p className="font-medium">Your wallet is locked after a default.</p>
          <p className="mt-0.5 text-amber-100/80">
            New loan requests are blocked until the repayment plan for the defaulted loan is settled.
          </p>
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1">
        <StatCard
          label="Wallet balance"
          icon={Wallet}
          loading={isLoading}
          value={profile ? formatDollars(profile.balance) : "—"}
          hint="Demo funds"
        />
        <StatCard
          label="Outstanding"
          icon={Landmark}
          loading={isLoading}
          value={loans ? formatCents(outstandingCents) : "—"}
          hint={loans ? `${activeLoans.length} active ${activeLoans.length === 1 ? "loan" : "loans"}, incl. interest` : undefined}
        />
        <StatCard
          label="Loans repaid"
          icon={CheckCircle2}
          loading={isLoading}
          value={loans ? repaidCount : "—"}
          hint={loans ? `of ${loans.length} requested` : undefined}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <SectionCard title="Credit score" description="Updated after every repayment or default.">
          {isLoading ? (
            <div className="flex flex-col items-center gap-4">
              <Skeleton className="h-[180px] w-[180px] rounded-full" />
              <Skeleton className="h-4 w-40" />
            </div>
          ) : risk ? (
            <div className="flex flex-col items-center">
              <CreditScoreGauge score={risk.score} size={180} />
              <p className="-mt-4 text-sm text-muted-foreground">
                {riskBand(risk.score).label} · {formatPercent(risk.recommendedInterestRate)} APR on new loans
              </p>
              {risk.reasonCodes && risk.reasonCodes.length > 0 && (
                <div className="mt-5 w-full">
                  <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Biggest factors
                  </p>
                  <ReasonCodeList
                    reasons={risk.reasonCodes}
                    limit={3}
                    excludeFeatures={["debt_to_balance_ratio", "collateral_ratio"]}
                  />
                </div>
              )}
              <p className="mt-4 w-full text-xs text-muted-foreground">
                From a model trained on synthetic data. It is a demo score, not a credit bureau score.
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Your score could not be loaded.</p>
          )}
        </SectionCard>

        <div className="space-y-6">
          {!isLoading && profile && tier < 3 && !profile.walletLocked && (
            <Notice icon={ShieldCheck}>
              <p className="font-medium">You are verification tier {tier} of 3.</p>
              <p className="mt-0.5 text-sky-100/80">
                Your borrowing limit is your collateral × {tier === 1 ? "1" : "2"}.{" "}
                <Link href="/profile/verify" className="underline underline-offset-2">
                  Complete verification
                </Link>{" "}
                to raise it to × {tier === 1 ? "2" : "5"}.
              </p>
            </Notice>
          )}

          <SectionCard
            title="Your loans"
            description="Most recent first."
            actions={
              loans && loans.length > 0 ? (
                <Link href="/repayments" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Manage repayments
                </Link>
              ) : undefined
            }
          >
            {isLoading ? (
              <ListSkeleton rows={3} />
            ) : !loans ? (
              <p className="text-sm text-muted-foreground">Your loans could not be loaded.</p>
            ) : loans.length === 0 ? (
              <EmptyState
                icon={FileText}
                title="No loans yet"
                description="Request your first loan to get a rate based on your credit score. Lenders will see it in the marketplace."
                action={
                  <Link href="/dashboard/request" className={buttonVariants({ size: "sm" })}>
                    Request a loan
                  </Link>
                }
              />
            ) : (
              <ul className="divide-y">
                {loans.slice(0, 5).map((loan) => (
                  <li key={loan._id} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="font-medium tabular-nums">{formatAmount(loan.amountCents, loan.amount)}</p>
                      <p className="text-sm text-muted-foreground">
                        {formatPercent(loan.interestRate)} · {formatMonths(loan.duration)} · requested{" "}
                        {formatDate(loan.requestedAt)}
                      </p>
                    </div>
                    <LoanStatusBadge status={loan.status} />
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>
      </div>
    </div>
  );
}
