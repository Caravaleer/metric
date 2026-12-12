"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import { Check, Info, Landmark, Loader2, Users, Wallet } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/page-kit";
import { fetchJson } from "@/lib/api-client";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

type Role = "borrower" | "lender" | "both";

const DEMO_BALANCE = formatCents(1_000_000);
const POOL_SEED = formatCents(2_500);

const ROLES: { value: Role; title: string; icon: LucideIcon; summary: string; points: string[] }[] = [
  {
    value: "borrower",
    title: "Borrower",
    icon: Landmark,
    summary: "Request loans and repay them.",
    points: [
      "Get a 300–850 credit score with the reasons behind it",
      "See your rate and total due before you submit",
      "Stake collateral to raise your borrowing limit",
    ],
  },
  {
    value: "lender",
    title: "Lender",
    icon: Wallet,
    summary: "Fund other people's loan requests.",
    points: [
      "Browse open requests by score, rate and tier",
      "Fund a request from your demo balance",
      "Earn simple interest as borrowers repay",
    ],
  },
  {
    value: "both",
    title: "Both",
    icon: Users,
    summary: "Try both sides of the marketplace.",
    points: [
      "Everything a borrower and a lender can do",
      "You cannot fund your own requests",
      "Best for exploring the whole demo",
    ],
  },
];

export default function SelectRolePage() {
  const router = useRouter();
  const { data: session, update } = useSession();
  const [selectedRole, setSelectedRole] = useState<Role | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const firstName = session?.user?.name?.split(" ")[0];

  const handleRoleSelection = async () => {
    if (!selectedRole) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await fetchJson("/api/user/set-role", "Could not save your role. Please try again.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: selectedRole }),
      });

      // Refresh the session token so the new role is visible to the middleware.
      await update({ role: selectedRole });

      toast.success("You're all set", {
        description: `${DEMO_BALANCE} in demo funds is now in your wallet.`,
      });
      router.push(selectedRole === "lender" ? "/lender-dashboard" : "/dashboard");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save your role. Please try again.");
      setIsSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl">
      <p className="text-sm font-medium text-emerald-300">Account setup</p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
        {firstName ? `Welcome, ${firstName}. ` : "Welcome. "}How do you want to use Metric?
      </h1>
      <p className="mt-2 max-w-2xl text-muted-foreground">
        Pick a role to open the matching dashboard. You can change it later from your profile.
      </p>

      <div className="mt-6 flex items-start gap-3 rounded-xl border bg-card p-4 text-sm sm:p-5">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
        <div className="space-y-1 text-muted-foreground">
          <p className="font-medium text-foreground">About the demo balance</p>
          <p>
            When you continue, your wallet is credited once with <strong className="text-foreground">{DEMO_BALANCE}</strong>{" "}
            in demo funds, recorded as a ledger journal like every other money movement. Metric also adds a{" "}
            {POOL_SEED} platform-funded contribution to the shared insurance pool. It is not real money and cannot be
            withdrawn.
          </p>
        </div>
      </div>

      <fieldset className="mt-6">
        <legend className="sr-only">Choose a role</legend>
        <div className="grid gap-4 md:grid-cols-3">
          {ROLES.map(({ value, title, icon: Icon, summary, points }) => {
            const selected = selectedRole === value;
            return (
              <label
                key={value}
                className={cn(
                  "relative flex cursor-pointer flex-col rounded-xl border bg-card p-5 transition-colors",
                  "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                  selected ? "border-emerald-400/70 bg-emerald-400/[0.04]" : "hover:border-white/20"
                )}
              >
                <input
                  type="radio"
                  name="role"
                  value={value}
                  checked={selected}
                  onChange={() => setSelectedRole(value)}
                  className="sr-only"
                />
                <div className="flex items-center justify-between">
                  <span className="grid h-9 w-9 place-items-center rounded-lg bg-white/[0.05]">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "grid h-5 w-5 place-items-center rounded-full border",
                      selected ? "border-emerald-400 bg-emerald-400 text-black" : "border-white/25"
                    )}
                  >
                    {selected && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                  </span>
                </div>
                <span className="mt-4 font-semibold">{title}</span>
                <span className="mt-1 text-sm text-muted-foreground">{summary}</span>
                <ul className="mt-4 space-y-2 text-sm text-foreground/80">
                  {points.map((p) => (
                    <li key={p} className="flex gap-2">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300/80" aria-hidden="true" />
                      {p}
                    </li>
                  ))}
                </ul>
              </label>
            );
          })}
        </div>
      </fieldset>

      {error && (
        <div className="mt-6">
          <ErrorState message={error} />
        </div>
      )}

      <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end">
        {!selectedRole && <p className="text-sm text-muted-foreground">Select a role to continue.</p>}
        <Button size="lg" onClick={handleRoleSelection} disabled={!selectedRole || isSubmitting}>
          {isSubmitting && <Loader2 className="animate-spin" />}
          {isSubmitting ? "Setting up your account…" : "Continue"}
        </Button>
      </div>
    </div>
  );
}
