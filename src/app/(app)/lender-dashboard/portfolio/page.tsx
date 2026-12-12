"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Briefcase, CheckCircle2, Landmark, TrendingUp } from "lucide-react";
import {
  EmptyState,
  ErrorState,
  ListSkeleton,
  LoanStatusBadge,
  PageHeader,
  SectionCard,
  StatCard,
} from "@/components/page-kit";
import { buttonVariants } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchJson } from "@/lib/api-client";
import {
  formatAmount,
  formatDate,
  formatMonths,
  formatPercent,
  loanInterestCents,
  loanPrincipalCents,
  loanRepaidCents,
  loanTotalDueCents,
} from "@/lib/format";
import { formatCents } from "@/lib/money";
import type { Loan } from "@/types/types";

type PortfolioLoan = Loan & { amountCents?: number; repaidAmountCents?: number; totalDueCents?: number };

function repaidShare(loan: PortfolioLoan): number {
  const due = loanTotalDueCents(loan);
  return due > 0 ? Math.min(100, (loanRepaidCents(loan) / due) * 100) : 0;
}

export default function LenderPortfolioPage() {
  const [loans, setLoans] = useState<PortfolioLoan[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchFundedLoans = useCallback(async () => {
    setError(null);
    try {
      setLoans(await fetchJson<PortfolioLoan[]>("/api/loans/funded-by-me", "Could not load the loans you funded."));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your portfolio.");
    }
  }, []);

  useEffect(() => {
    fetchFundedLoans();
  }, [fetchFundedLoans]);

  const list = loans ?? [];
  const loading = loans === null && !error;
  const principalCents = list.reduce((s, l) => s + loanPrincipalCents(l), 0);
  const collectedCents = list.reduce((s, l) => s + loanRepaidCents(l), 0);
  const expectedInterestCents = list
    .filter((l) => l.status !== "defaulted")
    .reduce((s, l) => s + loanInterestCents(l), 0);

  return (
    <div className="space-y-6">
      <PageHeader title="Portfolio" description="Every loan you have funded, with repayments received so far." />

      {error && <ErrorState message={error} onRetry={fetchFundedLoans} />}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1">
        <StatCard label="Principal lent" icon={Landmark} loading={loading} value={formatCents(principalCents)} />
        <StatCard
          label="Repayments received"
          icon={CheckCircle2}
          loading={loading}
          value={formatCents(collectedCents)}
        />
        <StatCard
          label="Expected interest"
          icon={TrendingUp}
          loading={loading}
          value={formatCents(expectedInterestCents)}
          hint="Excludes defaulted loans"
        />
      </div>

      <SectionCard title="Funded loans" description={loading ? "Loading…" : `${list.length} total`}>
        {loading ? (
          <ListSkeleton rows={3} />
        ) : loans === null ? (
          <p className="text-sm text-muted-foreground">Your portfolio could not be loaded.</p>
        ) : list.length === 0 ? (
          <EmptyState
            icon={Briefcase}
            title="Your portfolio is empty"
            description="Loans you fund from the marketplace show up here with their repayment progress."
            action={
              <Link href="/lender-dashboard" className={buttonVariants({ size: "sm" })}>
                Browse open requests
              </Link>
            }
          />
        ) : (
          <>
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Funded</TableHead>
                    <TableHead>Borrower</TableHead>
                    <TableHead className="text-right">Principal</TableHead>
                    <TableHead className="text-right">Rate</TableHead>
                    <TableHead>Term</TableHead>
                    <TableHead className="text-right">Interest</TableHead>
                    <TableHead className="w-44">Repaid</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.map((loan) => (
                    <TableRow key={loan._id}>
                      <TableCell className="whitespace-nowrap">{formatDate(loan.fundedAt)}</TableCell>
                      <TableCell className="max-w-[160px] truncate text-muted-foreground">
                        {loan.borrowerIdentifier ?? `Borrower ${String(loan.userId).slice(-6)}`}
                      </TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {formatAmount(loan.amountCents, loan.amount)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatPercent(loan.interestRate)}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatMonths(loan.duration)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCents(loanInterestCents(loan))}</TableCell>
                      <TableCell>
                        <Progress value={repaidShare(loan)} aria-label={`${Math.floor(repaidShare(loan))}% repaid`} />
                        <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                          {formatCents(loanRepaidCents(loan))} of {formatCents(loanTotalDueCents(loan))}
                        </p>
                      </TableCell>
                      <TableCell>
                        <LoanStatusBadge status={loan.status} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <ul className="space-y-3 md:hidden">
              {list.map((loan) => (
                <li key={loan._id} className="rounded-lg border bg-white/[0.02] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-lg font-semibold tabular-nums">{formatAmount(loan.amountCents, loan.amount)}</p>
                      <p className="text-sm text-muted-foreground">
                        {formatPercent(loan.interestRate)} APR · {formatMonths(loan.duration)} · funded{" "}
                        {formatDate(loan.fundedAt)}
                      </p>
                    </div>
                    <LoanStatusBadge status={loan.status} />
                  </div>
                  <div className="mt-3">
                    <Progress value={repaidShare(loan)} aria-label={`${Math.floor(repaidShare(loan))}% repaid`} />
                    <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                      Repaid {formatCents(loanRepaidCents(loan))} of {formatCents(loanTotalDueCents(loan))} · interest{" "}
                      {formatCents(loanInterestCents(loan))}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </SectionCard>
    </div>
  );
}
