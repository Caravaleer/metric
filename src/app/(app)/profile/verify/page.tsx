"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import { Check, CheckCircle2, Copy, FlaskConical, Loader2, ShieldCheck, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState, PageHeader, TierBadge, verificationTier } from "@/components/page-kit";
import { fetchJson } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const TIERS = [
  { tier: 1 as const, title: "Tier 1", requirement: "No checks", limit: "Borrow up to 1× your collateral" },
  { tier: 2 as const, title: "Tier 2", requirement: "Aadhaar check (simulated)", limit: "Borrow up to 2× your collateral" },
  { tier: 3 as const, title: "Tier 3", requirement: "Aadhaar check + 2 vouches", limit: "Borrow up to 5× your collateral" },
];

function AnonAadhaarModal({ onVerify, isLoading }: { onVerify: () => void; isLoading: boolean }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" disabled={isLoading}>
          {isLoading && <Loader2 className="animate-spin" />}
          {isLoading ? "Recording…" : "Run simulated check"}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Simulated Aadhaar check</DialogTitle>
          <DialogDescription>
            This is a simulation. A real integration would generate an Anon Aadhaar zero-knowledge proof from your
            Aadhaar QR code. Here, confirming simply records the check as simulated on your account. No personal data
            is collected.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onVerify} disabled={isLoading}>
            {isLoading && <Loader2 className="animate-spin" />}
            Record simulated check
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SocialProofModal({ userId }: { userId: string | null | undefined }) {
  const [vouchLink, setVouchLink] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined" && userId) {
      setVouchLink(`${window.location.origin}/vouch?userId=${userId}`);
    }
  }, [userId]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(vouchLink);
      setCopied(true);
      toast.success("Link copied");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy. Select the link and copy it manually.");
    }
  };

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          Get your vouch link
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ask two members to vouch for you</DialogTitle>
          <DialogDescription>
            Share this link with two other signed-in Metric users. When both have vouched, this step completes
            automatically.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="vouch-link">Your vouch link</Label>
          <div className="flex gap-2">
            <Input id="vouch-link" readOnly value={vouchLink} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
            <Button onClick={copy} variant="outline" aria-label="Copy vouch link">
              {copied ? <Check /> : <Copy />}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function StepCard({
  icon: Icon,
  title,
  description,
  done,
  doneLabel,
  action,
  badge,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  done: boolean;
  doneLabel: string;
  action: React.ReactNode;
  badge?: React.ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <span
          className={cn(
            "grid h-9 w-9 shrink-0 place-items-center rounded-lg",
            done ? "bg-emerald-400/15 text-emerald-300" : "bg-white/[0.05] text-muted-foreground"
          )}
        >
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
        <div>
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">
            {title} {badge}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="shrink-0 sm:pl-4">
        {done ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-300">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {doneLabel}
          </span>
        ) : (
          action
        )}
      </div>
    </Card>
  );
}

export default function VerificationPage() {
  const { data: session } = useSession();
  const [verifications, setVerifications] = useState<{ anonAadhaar: boolean; socialProof: boolean } | null>(null);
  const [isLoading, setIsLoading] = useState<null | "anonAadhaar" | "socialProof">(null);
  const [error, setError] = useState<string | null>(null);

  const fetchVerificationStatus = useCallback(async () => {
    if (!session) return;
    try {
      const data = await fetchJson<{ anonAadhaarVerified?: boolean; socialProofVerified?: boolean }>(
        "/api/user/profile",
        "Could not load your verification status.",
        { cache: "no-store" }
      );
      setVerifications({
        anonAadhaar: data.anonAadhaarVerified || false,
        socialProof: data.socialProofVerified || false,
      });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your verification status.");
    }
  }, [session]);

  useEffect(() => {
    fetchVerificationStatus();
  }, [fetchVerificationStatus]);

  // Refresh when the window regains focus (for example after someone vouches).
  useEffect(() => {
    const onFocus = () => fetchVerificationStatus();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [fetchVerificationStatus]);

  const handleVerification = async (type: "anonAadhaar" | "socialProof") => {
    setIsLoading(type);
    try {
      await fetchJson("/api/user/update-verification", "Verification failed on the server.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verificationType: type, value: true }),
      });
      await fetchVerificationStatus();
      toast.success(type === "anonAadhaar" ? "Simulated Aadhaar check recorded" : "Social proof recorded");
    } catch (e) {
      toast.error("Verification failed", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setIsLoading(null);
    }
  };

  const tier = verifications
    ? verificationTier({ anonAadhaarVerified: verifications.anonAadhaar, socialProofVerified: verifications.socialProof })
    : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Verification"
        description="Verification raises a borrower's limit relative to collateral, and lenders see your tier next to every request."
      />

      {error && <ErrorState message={error} onRetry={fetchVerificationStatus} />}

      <ol className="grid gap-3 sm:grid-cols-3" aria-label="Verification tiers">
        {TIERS.map((t) => {
          const current = tier === t.tier;
          return (
            <li
              key={t.tier}
              aria-current={current ? "step" : undefined}
              className={cn(
                "rounded-xl border p-4",
                current ? "border-emerald-400/60 bg-emerald-400/[0.05]" : "bg-card"
              )}
            >
              <div className="flex items-center justify-between">
                <TierBadge tier={t.tier} />
                {current && <span className="text-xs font-medium text-emerald-300">You are here</span>}
              </div>
              <p className="mt-3 text-sm font-medium">{t.requirement}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{t.limit}</p>
            </li>
          );
        })}
      </ol>

      {!verifications ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <div className="space-y-3">
          <StepCard
            icon={ShieldCheck}
            title="Aadhaar identity check"
            badge={
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-xs font-medium text-amber-200">
                <FlaskConical className="h-3 w-3" aria-hidden="true" /> Simulated
              </span>
            }
            description="Stands in for an Anon Aadhaar zero-knowledge proof. No real KYC is performed."
            done={verifications.anonAadhaar}
            doneLabel="Recorded (simulated)"
            action={
              <AnonAadhaarModal
                onVerify={() => handleVerification("anonAadhaar")}
                isLoading={isLoading === "anonAadhaar"}
              />
            }
          />
          <StepCard
            icon={Users}
            title="Social proof"
            description="Two existing members vouch for you using your personal link."
            done={verifications.socialProof}
            doneLabel="Complete"
            action={<SocialProofModal userId={session?.user?.id} />}
          />
        </div>
      )}
    </div>
  );
}
