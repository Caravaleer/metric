"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import { Inbox, Landmark, Loader2, RefreshCw, SearchX, TrendingUp, Wallet } from "lucide-react";
import InsurancePoolCard from "@/components/InsurancePoolCard";
import {
  EmptyState,
  ErrorState,
  ListSkeleton,
  LoanStatusBadge,
  PageHeader,
  RiskBadge,
  SectionCard,
  StatCard,
  TierBadge,
  verificationTier,
} from "@/components/page-kit";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchJson } from "@/lib/api-client";
import {
  formatAmount,
  formatDate,
  formatDollars,
  formatMonths,
  formatPercent,
  loanInterestCents,
  loanPrincipalCents,
  type LoanAmounts,
} from "@/lib/format";
import { dollarsToCents, formatCents } from "@/lib/money";

interface Loan extends LoanAmounts {
  _id: string;
  userId?: string;
  creditScore: number;
  borrowerIdentifier?: string;
  status: "pending" | "funded" | "repaid" | "defaulted";
  anonAadhaarVerified?: boolean;
  socialProofVerified?: boolean;
  requestedAt?: string;
  fundedAt?: string;
}

interface UserProfile {
  balance: number;
}

const EMPTY_FILTERS = { score: "", rate: "", amount: "" };

export default function LenderDashboard() {
  const { data: session } = useSession();
  const [pendingLoans, setPendingLoans] = useState<Loan[]>([]);
  const [fundedLoans, setFundedLoans] = useState<Loan[]>([]);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fundingLoanId, setFundingLoanId] = useState<string | null>(null);
  const [fundError, setFundError] = useState<{ loanId: string; message: string } | null>(null);
  const [filters, setFilters] = useState(EMPTY_FILTERS);

  const fetchData = useCallback(async (showSkeleton = true) => {
    if (showSkeleton) setIsLoading(true);
    setError(null);
    try {
      const [pendingData, fundedData, profileData] = await Promise.all([
        fetchJson<Loan[]>("/api/loans/pending", "Could not load open loan requests."),
        fetchJson<Loan[]>("/api/loans/funded-by-me", "Could not load the loans you funded."),
        fetchJson<UserProfile>("/api/user/profile", "Could not load your profile."),
      ]);
      setPendingLoans(pendingData);
      setFundedLoans(fundedData);
      setProfile(profileData);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the marketplace.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleFundLoan = async (loan: Loan) => {
    setFundingLoanId(loan._id);
    setFundError(null);
    try {
      await fetchJson("/api/loans/fund", "Funding failed.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loanId: loan._id }),
      });
      toast.success("Loan funded", {
        description: `${formatAmount(loan.amountCents, loan.amount)} moved from your wallet to the borrower.`,
      });
      await fetchData(false);
    } catch (e) {
      setFundError({ loanId: loan._id, message: e instanceof Error ? e.message : "Funding failed." });
    } finally {
      setFundingLoanId(null);
    }
  };

  const filteredLoans = useMemo(() => {
    return pendingLoans.filter(
      (loan) =>
        (filters.score === "" || loan.creditScore >= Number(filters.score)) &&
        (filters.rate === "" || Number(loan.interestRate) >= Number(filters.rate)) &&
        (filters.amount === "" || Number(loan.amount) <= Number(filters.amount))
    );
  }, [pendingLoans, filters]);

  const hasFilters = filters.score !== "" || filters.rate !== "" || filters.amount !== "";
  const fundedPrincipalCents = fundedLoans.reduce((sum, l) => sum + loanPrincipalCents(l), 0);
  const expectedInterestCents = fundedLoans
    .filter((l) => l.status !== "defaulted")
    .reduce((sum, l) => sum + loanInterestCents(l), 0);
  const avgRate =
    fundedPrincipalCents > 0
      ? fundedLoans.reduce((sum, l) => sum + loanPrincipalCents(l) * Number(l.interestRate ?? 0), 0) /
        fundedPrincipalCents
      : 0;
  const balanceCents = profile ? dollarsToCents(Number(profile.balance) || 0) : 0;
  const myId = session?.user?.id;

  const fundButton = (loan: Loan, className?: string) => {
    const own = Boolean(myId && loan.userId === myId);
    const tooBig = profile !== null && loanPrincipalCents(loan) > balanceCents;
    const busy = fundingLoanId === loan._id;
    if (own) {
      return (
        <span className="text-xs text-muted-foreground" title="You cannot fund your own request">
          Your request
        </span>
      );
    }
    return (
      <Button
        size="sm"
        className={className}
        onClick={() => handleFundLoan(loan)}
        disabled={busy || fundingLoanId !== null || tooBig}
        title={tooBig ? "Not enough balance in your wallet" : undefined}
        aria-label={`Fund ${formatAmount(loan.amountCents, loan.amount)} loan for ${loan.borrowerIdentifier ?? "borrower"}`}
      >
        {busy && <Loader2 className="animate-spin" />}
        {busy ? "Funding…" : tooBig ? "Not enough balance" : "Fund"}
      </Button>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Marketplace"
        description="Open loan requests from borrowers. Funding moves the principal from your wallet to theirs in one ledger journal."
        actions={
          <Button onClick={() => fetchData()} variant="outline" size="sm" disabled={isLoading}>
            <RefreshCw className={isLoading ? "animate-spin" : undefined} /> Refresh
          </Button>
        }
      />

      {error && <ErrorState message={error} onRetry={() => fetchData()} />}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard
          label="Wallet balance"
          icon={Wallet}
          loading={isLoading}
          value={profile ? formatDollars(profile.balance) : "—"}
          hint="Available to lend"
        />
        <StatCard
          label="Funded principal"
          icon={Landmark}
          loading={isLoading}
          value={formatCents(fundedPrincipalCents)}
          hint={`${fundedLoans.length} ${fundedLoans.length === 1 ? "loan" : "loans"}`}
        />
        <StatCard
          label="Expected interest"
          icon={TrendingUp}
          loading={isLoading}
          value={formatCents(expectedInterestCents)}
          hint={fundedLoans.length > 0 ? `Avg ${formatPercent(Number(avgRate.toFixed(2)))} APR, if repaid in full` : "Fund a loan to start earning"}
        />
        <InsurancePoolCard />
      </div>

      <SectionCard
        title="Open requests"
        description={
          isLoading
            ? "Loading…"
            : `${filteredLoans.length} of ${pendingLoans.length} ${pendingLoans.length === 1 ? "request" : "requests"} shown`
        }
      >
        <form
          className="mb-5 grid gap-3 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto] sm:items-end"
          onSubmit={(e) => e.preventDefault()}
          aria-label="Filter requests"
        >
          <div className="space-y-1.5">
            <Label htmlFor="f-score">Min score</Label>
            <Input
              id="f-score"
              type="number"
              inputMode="numeric"
              placeholder="e.g. 650"
              value={filters.score}
              onChange={(e) => setFilters({ ...filters, score: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="f-rate">Min rate (% APR)</Label>
            <Input
              id="f-rate"
              type="number"
              inputMode="decimal"
              placeholder="e.g. 10"
              value={filters.rate}
              onChange={(e) => setFilters({ ...filters, rate: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="f-amount">Max amount ($)</Label>
            <Input
              id="f-amount"
              type="number"
              inputMode="decimal"
              placeholder="e.g. 5000"
              value={filters.amount}
              onChange={(e) => setFilters({ ...filters, amount: e.target.value })}
            />
          </div>
          <Button type="button" variant="ghost" disabled={!hasFilters} onClick={() => setFilters(EMPTY_FILTERS)}>
            Clear
          </Button>
        </form>

        {fundError && (
          <div className="mb-4">
            <ErrorState message={fundError.message} />
          </div>
        )}

        {isLoading ? (
          <ListSkeleton rows={3} />
        ) : error ? (
          <p className="text-sm text-muted-foreground">Open requests could not be loaded.</p>
        ) : pendingLoans.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title="No open requests right now"
            description="New loan requests from borrowers appear here. Check back later or refresh."
          />
        ) : filteredLoans.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title="No requests match these filters"
            action={
              <Button size="sm" variant="outline" onClick={() => setFilters(EMPTY_FILTERS)}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <>
            {/* Desktop: table */}
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Borrower</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Term</TableHead>
                    <TableHead className="text-right">Rate</TableHead>
                    <TableHead>Credit score</TableHead>
                    <TableHead>Verification</TableHead>
                    <TableHead className="text-right">
                      <span className="sr-only">Action</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredLoans.map((loan) => (
                    <TableRow key={loan._id}>
                      <TableCell className="max-w-[200px]">
                        <p className="truncate">{loan.borrowerIdentifier}</p>
                        <p className="text-xs text-muted-foreground">{formatDate(loan.requestedAt)}</p>
                      </TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {formatAmount(loan.amountCents, loan.amount)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{formatMonths(loan.duration)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatPercent(loan.interestRate)}</TableCell>
                      <TableCell>
                        <RiskBadge score={loan.creditScore} />
                      </TableCell>
                      <TableCell>
                        <TierBadge tier={verificationTier(loan)} />
                      </TableCell>
                      <TableCell className="text-right">{fundButton(loan)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* Mobile: cards */}
            <ul className="space-y-3 md:hidden">
              {filteredLoans.map((loan) => (
                <li key={loan._id} className="rounded-lg border bg-white/[0.02] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-lg font-semibold tabular-nums">{formatAmount(loan.amountCents, loan.amount)}</p>
                      <p className="truncate text-sm text-muted-foreground">{loan.borrowerIdentifier}</p>
                    </div>
                    <p className="shrink-0 text-right text-sm">
                      <span className="tabular-nums">{formatPercent(loan.interestRate)}</span> APR
                      <br />
                      <span className="text-muted-foreground">{formatMonths(loan.duration)}</span>
                    </p>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <RiskBadge score={loan.creditScore} />
                    <TierBadge tier={verificationTier(loan)} />
                  </div>
                  <div className="mt-3">{fundButton(loan, "w-full")}</div>
                </li>
              ))}
            </ul>
          </>
        )}
      </SectionCard>

      <SectionCard
        title="Recently funded"
        description="Your latest loans. The portfolio page has the full history."
        actions={
          <Link href="/lender-dashboard/portfolio" className={buttonVariants({ variant: "outline", size: "sm" })}>
            View portfolio
          </Link>
        }
      >
        {isLoading ? (
          <ListSkeleton rows={2} />
        ) : error ? (
          <p className="text-sm text-muted-foreground">Your funded loans could not be loaded.</p>
        ) : fundedLoans.length === 0 ? (
          <EmptyState
            icon={Landmark}
            title="You have not funded any loans yet"
            description="Pick a request above and select Fund. It will show up here and in your portfolio."
          />
        ) : (
          <ul className="divide-y">
            {fundedLoans.slice(0, 3).map((loan) => (
              <li key={loan._id} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="font-medium tabular-nums">
                    {formatAmount(loan.amountCents, loan.amount)}
                    <span className="ml-2 text-sm font-normal text-muted-foreground">
                      {formatPercent(loan.interestRate)} · {formatMonths(loan.duration)}
                    </span>
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Funded {formatDate(loan.fundedAt)} · earns {formatCents(loanInterestCents(loan))}
                  </p>
                </div>
                <LoanStatusBadge status={loan.status} />
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
