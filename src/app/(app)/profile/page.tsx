"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { BrowserProvider } from "ethers";
import { SiweMessage } from "siwe";
import { toast } from "sonner";
import { CheckCircle2, ChevronRight, Circle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState, PageHeader, SectionCard, TierBadge, verificationTier } from "@/components/page-kit";
import { fetchJson } from "@/lib/api-client";
import { formatDollars } from "@/lib/format";

interface LinkedAccount {
  provider: string;
  address: string;
}

interface UserProfile {
  name: string;
  email: string;
  image: string | null;
  role: string;
  balance: number;
  walletLocked?: boolean;
  linkedAccounts: LinkedAccount[];
  anonAadhaarVerified: boolean;
  anonAadhaarSimulated?: boolean;
  socialProofVerified: boolean;
}

const ROLE_OPTIONS = [
  { value: "borrower", label: "Borrower" },
  { value: "lender", label: "Lender" },
  { value: "both", label: "Borrower & lender" },
];

function Avatar({ name, image }: { name: string; image: string | null }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
  if (image) {
    // Plain <img>: Google avatar hosts are not configured for next/image.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={image} alt="" referrerPolicy="no-referrer" className="h-14 w-14 rounded-full object-cover" />;
  }
  return (
    <span aria-hidden="true" className="grid h-14 w-14 place-items-center rounded-full bg-emerald-400/15 text-lg font-semibold text-emerald-200">
      {initials || "?"}
    </span>
  );
}

function StatusRow({ done, label, detail }: { done: boolean; label: string; detail: string }) {
  return (
    <li className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      {done ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
      ) : (
        <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      <div className="min-w-0">
        <p className="text-sm font-medium">
          {label} <span className="sr-only">{done ? "(done)" : "(not done)"}</span>
        </p>
        <p className="text-sm text-muted-foreground">{detail}</p>
      </div>
    </li>
  );
}

export default function ProfilePage() {
  const { data: session, update } = useSession();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLinking, setIsLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [isUpdatingRole, setIsUpdatingRole] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [selectedRole, setSelectedRole] = useState<string>("");

  const fetchProfile = useCallback(async () => {
    if (!session) return;
    setError(null);
    try {
      const data = await fetchJson<UserProfile>("/api/user/profile", "Could not load your profile.");
      setProfile(data);
      setSelectedRole(data.role);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your profile.");
    }
  }, [session]);

  useEffect(() => {
    fetchProfile();
  }, [fetchProfile]);

  const handleLinkWallet = async () => {
    setIsLinking(true);
    setLinkError(null);
    try {
      if (!window.ethereum) throw new Error("No browser wallet found. Install MetaMask or a similar wallet to link one.");

      const provider = new BrowserProvider(window.ethereum);
      await provider.send("eth_requestAccounts", []);
      const signer = await provider.getSigner();
      const address = await signer.getAddress();
      const { chainId } = await provider.getNetwork();

      const message = new SiweMessage({
        domain: window.location.host,
        address,
        statement: "Link this wallet to your Metric account.",
        uri: window.location.origin,
        version: "1",
        chainId: Number(chainId),
        nonce: new Date().getTime().toString(),
      });

      const signature = await signer.signMessage(message.prepareMessage());

      await fetchJson("/api/user/link-wallet", "Could not link the wallet.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: JSON.stringify(message), signature }),
      });

      toast.success("Wallet linked");
      fetchProfile();
    } catch (e: any) {
      if (e?.code !== 4001 && e?.code !== "ACTION_REJECTED") {
        setLinkError(e?.message ?? "Could not link the wallet.");
      }
    } finally {
      setIsLinking(false);
    }
  };

  const handleUpdateRole = async () => {
    if (!selectedRole || selectedRole === profile?.role) return;
    setIsUpdatingRole(true);
    setRoleError(null);
    try {
      await fetchJson("/api/user/update-role", "Could not update your role.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newRole: selectedRole }),
      });
      await update({ role: selectedRole });
      await fetchProfile();
      toast.success("Role updated", { description: "The navigation now shows the pages for your new role." });
    } catch (e) {
      setRoleError(e instanceof Error ? e.message : "Could not update your role.");
    } finally {
      setIsUpdatingRole(false);
    }
  };

  const wallet = profile?.linkedAccounts?.find((acc) => acc.provider === "credentials");

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Profile" description="Your account, verification status and role." />

      {error && <ErrorState message={error} onRetry={fetchProfile} />}

      <SectionCard title="Account">
        {!profile ? (
          <div className="flex items-center gap-4">
            <Skeleton className="h-14 w-14 rounded-full" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-56" />
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-4">
              <Avatar name={profile.name || profile.email || "User"} image={profile.image} />
              <div className="min-w-0">
                <p className="truncate font-semibold">{profile.name || "Metric user"}</p>
                <p className="truncate text-sm text-muted-foreground">{profile.email}</p>
              </div>
            </div>
            <div className="sm:text-right">
              <p className="text-sm text-muted-foreground">Wallet balance</p>
              <p className="text-xl font-semibold tabular-nums">{formatDollars(profile.balance)}</p>
              {profile.walletLocked && <p className="text-xs text-amber-300">Locked after a default</p>}
            </div>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="Verification"
        description="Higher tiers raise a borrower's limit and are shown to lenders."
        actions={
          profile ? (
            <div className="flex items-center gap-3">
              <TierBadge tier={verificationTier(profile)} />
              <Link href="/profile/verify" className="inline-flex items-center text-sm text-sky-300 hover:underline">
                Manage <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          ) : undefined
        }
      >
        {!profile ? (
          <Skeleton className="h-16 w-full" />
        ) : (
          <ul className="divide-y">
            <StatusRow
              done={profile.anonAadhaarVerified}
              label="Aadhaar identity check (simulated)"
              detail={profile.anonAadhaarVerified ? "Recorded. This demo does not perform real KYC." : "Not started."}
            />
            <StatusRow
              done={profile.socialProofVerified}
              label="Social proof"
              detail={profile.socialProofVerified ? "Two members have vouched for you." : "Needs vouches from two members."}
            />
          </ul>
        )}
      </SectionCard>

      <SectionCard title="Role" description="Controls which dashboards you can use. Your balance and loans stay the same.">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Select value={selectedRole} onValueChange={setSelectedRole} disabled={!profile}>
            <SelectTrigger className="sm:w-56" aria-label="Role">
              <SelectValue placeholder="Select a role" />
            </SelectTrigger>
            <SelectContent>
              {ROLE_OPTIONS.map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {r.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button onClick={handleUpdateRole} disabled={!profile || isUpdatingRole || selectedRole === profile?.role}>
            {isUpdatingRole && <Loader2 className="animate-spin" />}
            {isUpdatingRole ? "Saving…" : "Save role"}
          </Button>
        </div>
        {roleError && (
          <p role="alert" className="mt-3 text-sm text-red-300">
            {roleError}
          </p>
        )}
      </SectionCard>

      <SectionCard title="Sign-in methods">
        {!profile ? (
          <Skeleton className="h-10 w-full" />
        ) : (
          <div className="space-y-4">
            <ul className="space-y-2 text-sm">
              {(profile.linkedAccounts ?? []).map((acc) => (
                <li key={`${acc.provider}-${acc.address}`} className="flex items-center justify-between gap-3 rounded-lg border bg-white/[0.02] px-3 py-2.5">
                  <span className="font-medium">{acc.provider === "google" ? "Google" : "Ethereum wallet"}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {acc.provider === "google" ? profile.email : acc.address}
                  </span>
                </li>
              ))}
            </ul>
            {!wallet && (
              <div className="rounded-lg border border-dashed p-4">
                <p className="text-sm font-medium">Optional: link an Ethereum wallet</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Proves you control an address by signing a message (Sign-In with Ethereum). Nothing in the demo
                  requires it, and no on-chain transaction is made.
                </p>
                <Button variant="outline" size="sm" className="mt-3" onClick={handleLinkWallet} disabled={isLinking}>
                  {isLinking && <Loader2 className="animate-spin" />}
                  {isLinking ? "Waiting for your wallet…" : "Link a wallet"}
                </Button>
                {linkError && (
                  <p role="alert" className="mt-2 text-sm text-red-300">
                    {linkError}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
