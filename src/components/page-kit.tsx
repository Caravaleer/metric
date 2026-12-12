/**
 * Shared page building blocks so every signed-in page uses the same spacing,
 * headings, stat cards, badges, empty, loading and error states.
 */
import type { LucideIcon } from "lucide-react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {description && <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  loading,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: LucideIcon;
  loading?: boolean;
}) {
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{label}</p>
        {Icon && <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />}
      </div>
      {loading ? (
        <Skeleton className="mt-3 h-7 w-32" />
      ) : (
        <p className="mt-2 text-xl font-semibold tabular-nums tracking-tight sm:text-2xl">{value}</p>
      )}
      {hint && !loading && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}

export function SectionCard({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn("overflow-hidden", className)}>
      <div className="flex flex-col gap-3 border-b px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
      </div>
      <div className="p-5">{children}</div>
    </Card>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-10 text-center",
        className
      )}
    >
      {Icon && (
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.05]">
          <Icon className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
        </div>
      )}
      <p className="font-medium">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-red-500/30 bg-red-500/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
        <div>
          <p className="text-sm font-medium text-red-200">Something went wrong</p>
          <p className="text-sm text-red-200/80">{message}</p>
        </div>
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry} className="self-start sm:self-auto">
          <RefreshCw /> Try again
        </Button>
      )}
    </div>
  );
}

export function Notice({
  icon: Icon,
  tone = "info",
  children,
  className,
}: {
  icon?: LucideIcon;
  tone?: "info" | "warning";
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-lg border p-4 text-sm",
        tone === "warning"
          ? "border-amber-500/30 bg-amber-500/[0.06] text-amber-100"
          : "border-sky-500/25 bg-sky-500/[0.05] text-sky-100",
        className
      )}
    >
      {Icon && (
        <Icon
          className={cn("mt-0.5 h-4 w-4 shrink-0", tone === "warning" ? "text-amber-400" : "text-sky-400")}
          aria-hidden="true"
        />
      )}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}

const pill = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap";

export type LoanStatus = "pending" | "funded" | "repaid" | "defaulted";

const STATUS_STYLES: Record<LoanStatus, { label: string; className: string }> = {
  pending: { label: "Awaiting lender", className: "border-amber-400/30 bg-amber-400/10 text-amber-200" },
  funded: { label: "Active", className: "border-sky-400/30 bg-sky-400/10 text-sky-200" },
  repaid: { label: "Repaid", className: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" },
  defaulted: { label: "Defaulted", className: "border-red-400/30 bg-red-400/10 text-red-200" },
};

export function LoanStatusBadge({ status }: { status: string }) {
  const style = STATUS_STYLES[status as LoanStatus] ?? {
    label: status || "Unknown",
    className: "border-white/15 bg-white/5 text-muted-foreground",
  };
  return <span className={cn(pill, style.className)}>{style.label}</span>;
}

/** Risk band from the 300–850 score, using the model's 750 / 600 thresholds. */
export function riskBand(score: number): { label: string; className: string } {
  if (score >= 750) return { label: "Low risk", className: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" };
  if (score >= 600) return { label: "Medium risk", className: "border-amber-400/30 bg-amber-400/10 text-amber-200" };
  return { label: "High risk", className: "border-red-400/30 bg-red-400/10 text-red-200" };
}

export function RiskBadge({ score }: { score: number }) {
  const band = riskBand(score);
  return (
    <span className={cn(pill, band.className)}>
      <span className="tabular-nums">{Math.round(score)}</span>
      <span aria-hidden="true">·</span>
      {band.label}
    </span>
  );
}

/** Verification tier: 1 = none, 2 = Aadhaar (simulated), 3 = Aadhaar + two vouches. */
export function verificationTier(v: { anonAadhaarVerified?: boolean; socialProofVerified?: boolean }): 1 | 2 | 3 {
  if (v.anonAadhaarVerified && v.socialProofVerified) return 3;
  if (v.anonAadhaarVerified) return 2;
  return 1;
}

export function TierBadge({ tier }: { tier: 1 | 2 | 3 }) {
  const className =
    tier === 3
      ? "border-violet-400/30 bg-violet-400/10 text-violet-200"
      : tier === 2
        ? "border-sky-400/30 bg-sky-400/10 text-sky-200"
        : "border-white/15 bg-white/5 text-muted-foreground";
  return <span className={cn(pill, className)}>Tier {tier}</span>;
}
