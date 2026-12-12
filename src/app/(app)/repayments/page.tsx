"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { FileText, Loader2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, ListSkeleton, LoanStatusBadge, PageHeader } from "@/components/page-kit";
import { fetchJson } from "@/lib/api-client";
import {
  formatAmount,
  formatDate,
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
  fundedAt?: string;
  repaidAt?: string;
  defaultedAt?: string;
}

interface ActionResult {
  newScore?: number;
}

function DefaultDialog({ onConfirm, disabled }: { onConfirm: () => void; disabled: boolean }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="text-red-300 hover:bg-red-500/10 hover:text-red-200" disabled={disabled}>
          Simulate default
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Simulate a default on this loan?</DialogTitle>
          <DialogDescription>
            This demonstrates the default path. The loan is marked defaulted, your wallet is locked for new loan
            requests, your credit score drops, and the insurance pool pays the lender up to 80% of the outstanding
            principal. It cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button variant="destructive" onClick={onConfirm}>
              Mark as defaulted
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function RepaymentsPage() {
  const [loans, setLoans] = useState<Loan[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [repaymentAmounts, setRepaymentAmounts] = useState<Record<string, string>>({});
  const [activeLoanId, setActiveLoanId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const fetchUserLoans = useCallback(async () => {
    setError(null);
    try {
      setLoans(await fetchJson<Loan[]>("/api/loans/my-loans", "Could not load your loans."));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your loans.");
    }
  }, []);

  useEffect(() => {
    fetchUserLoans();
  }, [fetchUserLoans]);

  const runAction = async (loanId: string, run: () => Promise<void>) => {
    setActiveLoanId(loanId);
    setRowErrors((prev) => ({ ...prev, [loanId]: "" }));
    try {
      await run();
      await fetchUserLoans();
    } catch (e) {
      setRowErrors((prev) => ({ ...prev, [loanId]: e instanceof Error ? e.message : "Something went wrong." }));
    } finally {
      setActiveLoanId(null);
    }
  };

  const handleRepayment = (loanId: string, amount?: number) =>
    runAction(loanId, async () => {
      const result = await fetchJson<ActionResult>("/api/loans/repay", "The repayment did not go through.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loanId, amount }),
      });
      toast.success("Repayment recorded", {
        description:
          result.newScore !== undefined ? `Your credit score is now ${result.newScore}.` : undefined,
      });
      setRepaymentAmounts((prev) => ({ ...prev, [loanId]: "" }));
    });

  const handleDefault = (loanId: string) =>
    runAction(loanId, async () => {
      const result = await fetchJson<ActionResult>("/api/loans/default", "The default could not be processed.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loanId }),
      });
      toast.warning("Loan marked as defaulted", {
        description: `Your wallet is locked for new requests${
          result.newScore !== undefined ? ` and your score is now ${result.newScore}` : ""
        }.`,
      });
    });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Repayments"
        description="Repay active loans in full or in part. Payments go to the lender, principal first, then interest."
      />

      {error && <ErrorState message={error} onRetry={fetchUserLoans} />}

      {loans === null && !error ? (
        <ListSkeleton rows={3} />
      ) : loans && loans.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No loans to repay"
          description="Once a lender funds one of your requests, it shows up here with its repayment progress."
          action={
            <Link href="/dashboard/request" className={buttonVariants({ size: "sm" })}>
              Request a loan
            </Link>
          }
        />
      ) : (
        <ul className="space-y-4">
          {(loans ?? []).map((loan) => {
            const totalDueCents = loanTotalDueCents(loan);
            const repaidCents = loanRepaidCents(loan);
            const remainingCents = Math.max(0, totalDueCents - repaidCents);
            const progress = totalDueCents > 0 ? Math.min(100, (repaidCents / totalDueCents) * 100) : 0;
            const busy = activeLoanId === loan._id;
            const inputId = `repay-${loan._id}`;
            const typed = repaymentAmounts[loan._id] ?? "";
            const typedAmount = Number.parseFloat(typed);

            return (
              <li key={loan._id}>
                <Card className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-lg font-semibold tabular-nums">{formatAmount(loan.amountCents, loan.amount)}</p>
                      <p className="text-sm text-muted-foreground">
                        {formatPercent(loan.interestRate)} APR · {formatMonths(loan.duration)} · requested{" "}
                        {formatDate(loan.requestedAt)}
                      </p>
                    </div>
                    <LoanStatusBadge status={loan.status} />
                  </div>

                  {loan.status === "pending" ? (
                    <p className="mt-4 text-sm text-muted-foreground">
                      Waiting for a lender. Repayment opens once the loan is funded. Total due will be{" "}
                      <span className="tabular-nums text-foreground">{formatCents(totalDueCents)}</span>.
                    </p>
                  ) : (
                    <div className="mt-4">
                      <div className="mb-1.5 flex justify-between text-sm">
                        <span className="text-muted-foreground">
                          Repaid <span className="tabular-nums text-foreground">{formatCents(repaidCents)}</span> of{" "}
                          <span className="tabular-nums">{formatCents(totalDueCents)}</span>
                        </span>
                        <span className="tabular-nums text-muted-foreground">{Math.floor(progress)}%</span>
                      </div>
                      <Progress value={progress} aria-label={`${Math.floor(progress)}% repaid`} />
                    </div>
                  )}

                  {loan.status === "funded" && (
                    <div className="mt-5 flex flex-col gap-3 border-t pt-4 md:flex-row md:items-end md:justify-between">
                      <form
                        className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-end"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (typedAmount > 0) handleRepayment(loan._id, typedAmount);
                        }}
                      >
                        <div className="space-y-1.5 sm:w-44">
                          <Label htmlFor={inputId}>Partial payment</Label>
                          <div className="relative">
                            <span
                              className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-muted-foreground"
                              aria-hidden="true"
                            >
                              $
                            </span>
                            <Input
                              id={inputId}
                              type="number"
                              inputMode="decimal"
                              min={0.01}
                              step={0.01}
                              placeholder="0.00"
                              className="pl-7"
                              value={typed}
                              onChange={(e) => setRepaymentAmounts((prev) => ({ ...prev, [loan._id]: e.target.value }))}
                            />
                          </div>
                        </div>
                        <Button type="submit" variant="outline" disabled={busy || !(typedAmount > 0)}>
                          Pay amount
                        </Button>
                      </form>
                      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
                        <DefaultDialog onConfirm={() => handleDefault(loan._id)} disabled={busy} />
                        <Button className="w-full sm:w-auto" onClick={() => handleRepayment(loan._id)} disabled={busy}>
                          {busy && <Loader2 className="animate-spin" />}
                          Pay remaining {formatCents(remainingCents)}
                        </Button>
                      </div>
                    </div>
                  )}

                  {loan.status === "defaulted" && (
                    <p className="mt-3 text-sm text-red-200/80">
                      Defaulted {formatDate(loan.defaultedAt)}. The insurance pool covered part of the lender&apos;s
                      outstanding principal.
                    </p>
                  )}
                  {loan.status === "repaid" && loan.repaidAt && (
                    <p className="mt-3 text-sm text-muted-foreground">Repaid in full on {formatDate(loan.repaidAt)}.</p>
                  )}

                  {rowErrors[loan._id] && (
                    <p role="alert" className="mt-3 text-sm text-red-300">
                      {rowErrors[loan._id]}
                    </p>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
