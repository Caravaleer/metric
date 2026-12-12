"use client";

import { useEffect, useState } from "react";
import { useForm, SubmitHandler, Controller, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, Calculator, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Skeleton } from "@/components/ui/skeleton";
import ReasonCodeList, { type ReasonCode } from "@/components/ReasonCodeList";
import {
  EmptyState,
  ErrorState,
  PageHeader,
  RiskBadge,
  SectionCard,
  TierBadge,
  verificationTier,
} from "@/components/page-kit";
import { fetchJson } from "@/lib/api-client";
import { formatDollars, formatMonths, formatPercent } from "@/lib/format";
import { calculateTotalDueCents, dollarsToCents, formatCents } from "@/lib/money";

const formSchema = z.object({
  amount: z.coerce
    .number()
    .min(100, "Amount must be at least $100.")
    .max(50000, "Amount cannot exceed $50,000."),
  durationValue: z.coerce.number().min(1, "Duration is required."),
  durationUnit: z.enum(["days", "months", "years"]),
  collateral: z.coerce.number().optional(),
});

type FormValues = z.infer<typeof formSchema>;

interface RiskAssessment {
  score: number;
  riskTier: string;
  recommendedInterestRate: number;
  reasonCodes?: ReasonCode[];
}

interface LoanTerms {
  creditScore: number;
  interestRate: number;
  maxLoanCap: number;
  totalRepaymentCents: number;
  durationInMonths: number;
  amount: number;
  collateral: number;
  reasonCodes: ReasonCode[];
  /** Form values the terms were computed for; edits after that make them stale. */
  key: string;
}

interface UserProfile {
  balance: number;
  walletLocked?: boolean;
  anonAadhaarVerified: boolean;
  socialProofVerified: boolean;
}

/** Borrowing limit multiplier on collateral for each verification tier. */
const TIER_MULTIPLIER: Record<1 | 2 | 3, number> = { 1: 1, 2: 2, 3: 5 };

function toMonths(value: number, unit: FormValues["durationUnit"]): number {
  if (unit === "years") return value * 12;
  if (unit === "days") return Math.ceil(value / 30);
  return value;
}

function valuesKey(v: Partial<FormValues>): string {
  return JSON.stringify([Number(v.amount), Number(v.durationValue), v.durationUnit, Number(v.collateral || 0)]);
}

export default function RequestLoanPage() {
  const router = useRouter();
  const [terms, setTerms] = useState<LoanTerms | null>(null);
  const [isCheckingTerms, setIsCheckingTerms] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadProfile = () => {
    setProfileError(null);
    fetchJson<UserProfile>("/api/user/profile", "Could not load your wallet balance.")
      .then(setUserProfile)
      .catch((e: Error) => setProfileError(e.message));
  };
  useEffect(loadProfile, []);

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { amount: 5000, durationValue: 6, durationUnit: "months", collateral: 0 },
  });
  const watched = useWatch({ control: form.control });

  const tier = userProfile ? verificationTier(userProfile) : 1;
  const multiplier = TIER_MULTIPLIER[tier];
  const balance = userProfile?.balance ?? 0;
  const liveCollateral = Number(watched.collateral || 0);
  const liveLimit = liveCollateral * multiplier;
  const termsStale = terms !== null && terms.key !== valuesKey(watched);

  const handleCheckTerms: SubmitHandler<FormValues> = async (values) => {
    setIsCheckingTerms(true);
    setActionError(null);
    setTerms(null);
    const durationInMonths = toMonths(values.durationValue, values.durationUnit);
    try {
      const risk = await fetchJson<RiskAssessment>("/api/ml/risk-score", "Could not calculate your credit score.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: values.amount, duration: durationInMonths, collateral: values.collateral }),
      });
      const collateral = values.collateral || 0;
      // The server prices the loan with the model's recommended rate.
      const interestRate = risk.recommendedInterestRate;
      setTerms({
        creditScore: risk.score,
        interestRate,
        maxLoanCap: collateral * multiplier,
        totalRepaymentCents: calculateTotalDueCents(dollarsToCents(values.amount), interestRate, durationInMonths),
        durationInMonths,
        amount: values.amount,
        collateral,
        reasonCodes: risk.reasonCodes ?? [],
        key: valuesKey(values),
      });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not check your terms.");
    } finally {
      setIsCheckingTerms(false);
    }
  };

  const handleFinalSubmit = async (loanTerms: LoanTerms) => {
    setIsSubmitting(true);
    setActionError(null);
    try {
      if (loanTerms.collateral > balance) {
        throw new Error("Your collateral is larger than your wallet balance. Lower it and check terms again.");
      }
      await fetchJson("/api/loans/request", "The loan request could not be created.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: Number(loanTerms.amount),
          duration: loanTerms.durationInMonths,
          creditScore: Number(loanTerms.creditScore),
          interestRate: Number(loanTerms.interestRate),
          collateral: Number(loanTerms.collateral) || 0,
        }),
      });
      toast.success("Loan request submitted", {
        description: `${formatDollars(loanTerms.amount)} is now waiting for a lender in the marketplace.`,
      });
      router.push("/dashboard");
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "The loan request could not be created.");
      setIsSubmitting(false);
    }
  };

  const overCap = terms !== null && terms.amount > terms.maxLoanCap;
  const canSubmit = terms !== null && !termsStale && !overCap && !isSubmitting && !userProfile?.walletLocked;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Request a loan"
        description="Check your terms first: the score and rate come from the same model the server uses when it records your request."
      />

      {profileError && <ErrorState message={profileError} onRetry={loadProfile} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard title="Loan details">
          <Form {...form}>
            <form onSubmit={form.handleSubmit(handleCheckTerms)} className="space-y-6" noValidate>
              <FormField
                control={form.control}
                name="amount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Amount</FormLabel>
                    <FormControl>
                      <div className="relative">
                        <span
                          className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-muted-foreground"
                          aria-hidden="true"
                        >
                          $
                        </span>
                        <Input type="number" inputMode="decimal" min={100} max={50000} className="pl-7" {...field} />
                      </div>
                    </FormControl>
                    <FormDescription>Between $100 and $50,000.</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid grid-cols-[1fr_auto] items-start gap-2">
                <FormField
                  control={form.control}
                  name="durationValue"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Term</FormLabel>
                      <FormControl>
                        <Input type="number" inputMode="numeric" min={1} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <Controller
                  control={form.control}
                  name="durationUnit"
                  render={({ field }) => (
                    <div className="space-y-2">
                      <span className="block text-sm font-medium opacity-0" aria-hidden="true">
                        Unit
                      </span>
                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                        <SelectTrigger className="w-[120px]" aria-label="Term unit">
                          <SelectValue placeholder="Unit" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="days">Days</SelectItem>
                          <SelectItem value="months">Months</SelectItem>
                          <SelectItem value="years">Years</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="collateral"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex items-baseline justify-between gap-2">
                      <FormLabel>Collateral</FormLabel>
                      <span className="text-sm tabular-nums">{formatDollars(field.value || 0)}</span>
                    </div>
                    <FormControl>
                      {userProfile ? (
                        <Slider
                          aria-label="Collateral"
                          value={[field.value || 0]}
                          onValueChange={(vals) => field.onChange(vals[0])}
                          min={0}
                          max={balance}
                          step={50}
                          className="py-2"
                        />
                      ) : (
                        <Skeleton className="my-2 h-5 w-full" />
                      )}
                    </FormControl>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <FormDescription>
                        Up to {formatDollars(balance)} from your wallet. Limit: collateral × {multiplier} ={" "}
                        <span className="text-foreground">{formatDollars(liveLimit)}</span>.
                      </FormDescription>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!userProfile}
                        onClick={() =>
                          form.setValue(
                            "collateral",
                            Math.min(balance, Math.ceil(Number(watched.amount || 0) / multiplier / 50) * 50),
                            { shouldDirty: true }
                          )
                        }
                      >
                        Cover this amount
                      </Button>
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="flex items-center justify-between gap-2 rounded-lg border bg-white/[0.02] px-3 py-2.5 text-sm">
                <span className="text-muted-foreground">Your verification tier</span>
                <span className="flex items-center gap-2">
                  <TierBadge tier={tier} />
                  {tier < 3 && (
                    <Link href="/profile/verify" className="text-sky-300 underline-offset-2 hover:underline">
                      Raise it
                    </Link>
                  )}
                </span>
              </div>

              <Button type="submit" disabled={isCheckingTerms} className="w-full" variant={terms && !termsStale ? "outline" : "default"}>
                {isCheckingTerms && <Loader2 className="animate-spin" />}
                {isCheckingTerms ? "Scoring…" : terms ? "Check terms again" : "Check terms"}
              </Button>
            </form>
          </Form>
        </SectionCard>

        <SectionCard title="Your terms" description={terms ? "Review, then submit to the marketplace." : undefined}>
          {isCheckingTerms ? (
            <div className="space-y-3">
              <Skeleton className="h-8 w-40" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : !terms ? (
            <EmptyState
              icon={Calculator}
              title="No terms yet"
              description="Fill in the details and select Check terms to see your score, rate and total repayment."
              className="h-full"
            />
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                <RiskBadge score={terms.creditScore} />
              </div>
              <dl className="grid grid-cols-2 gap-4 rounded-lg border bg-white/[0.02] p-4 text-sm">
                <div>
                  <dt className="text-muted-foreground">Amount</dt>
                  <dd className="mt-0.5 text-lg font-semibold tabular-nums">{formatDollars(terms.amount)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Interest rate</dt>
                  <dd className="mt-0.5 text-lg font-semibold tabular-nums">{formatPercent(terms.interestRate)} APR</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Term</dt>
                  <dd className="mt-0.5 tabular-nums">{formatMonths(terms.durationInMonths)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Total to repay</dt>
                  <dd className="mt-0.5 tabular-nums">{formatCents(terms.totalRepaymentCents)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Collateral</dt>
                  <dd className="mt-0.5 tabular-nums">{formatDollars(terms.collateral)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Your limit</dt>
                  <dd className="mt-0.5 tabular-nums">{formatDollars(terms.maxLoanCap)}</dd>
                </div>
              </dl>

              {terms.reasonCodes.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    What drives this score
                  </p>
                  <ReasonCodeList reasons={terms.reasonCodes} limit={4} />
                </div>
              )}

              {termsStale ? (
                <p className="flex items-start gap-2 text-sm text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  You changed the details. Check terms again before submitting.
                </p>
              ) : overCap ? (
                <p className="flex items-start gap-2 text-sm text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {formatDollars(terms.amount)} is above your limit of {formatDollars(terms.maxLoanCap)}. Add
                    collateral or{" "}
                    <Link href="/profile/verify" className="underline underline-offset-2">
                      raise your verification tier
                    </Link>
                    .
                  </span>
                </p>
              ) : null}

              <Button onClick={() => handleFinalSubmit(terms)} disabled={!canSubmit} className="w-full">
                {isSubmitting && <Loader2 className="animate-spin" />}
                {isSubmitting ? "Submitting…" : "Submit loan request"}
              </Button>
            </div>
          )}
          {actionError && (
            <div className="mt-4">
              <ErrorState message={actionError} />
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
