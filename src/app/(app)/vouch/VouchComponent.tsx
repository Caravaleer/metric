"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { CheckCircle2, Link2Off, Loader2, Users } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/page-kit";
import { fetchJson } from "@/lib/api-client";

export function VouchSkeleton() {
  return (
    <Card className="mx-auto max-w-md p-6">
      <Skeleton className="mx-auto h-10 w-10 rounded-full" />
      <Skeleton className="mx-auto mt-4 h-5 w-48" />
      <Skeleton className="mx-auto mt-2 h-4 w-64" />
      <Skeleton className="mt-6 h-10 w-full" />
    </Card>
  );
}

export default function VouchComponent() {
  const { data: session, status } = useSession();
  const searchParams = useSearchParams();
  const userIdToVouch = searchParams.get("userId");
  const [isVouching, setIsVouching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);

  const shortId = userIdToVouch ? `member ${userIdToVouch.slice(-6)}` : "";
  const isSelf = Boolean(session?.user?.id && session.user.id === userIdToVouch);

  const handleVouch = async () => {
    setIsVouching(true);
    setError(null);
    try {
      const data = await fetchJson<{ message?: string }>("/api/user/vouch", "Could not record your vouch.", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: userIdToVouch }),
      });
      setDoneMessage(data.message ?? "Your vouch was recorded.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record your vouch.");
    } finally {
      setIsVouching(false);
    }
  };

  if (!userIdToVouch) {
    return (
      <EmptyState
        icon={Link2Off}
        title="This vouch link is incomplete"
        description="It is missing the member it is for. Ask them to copy the link again from their Verification page."
        className="mx-auto max-w-md"
      />
    );
  }

  if (status === "loading") return <VouchSkeleton />;

  return (
    <Card className="mx-auto max-w-md p-6 text-center">
      <span className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-white/[0.05]">
        <Users className="h-5 w-5" aria-hidden="true" />
      </span>
      <h1 className="mt-4 text-xl font-semibold tracking-tight">Vouch for a member</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Vouching says you know this person. Two vouches complete their social-proof step, which raises their
        borrowing limit.
      </p>

      {doneMessage ? (
        <div className="mt-6 space-y-4">
          <p className="inline-flex items-center gap-2 text-sm font-medium text-emerald-300">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> {doneMessage}
          </p>
          <div>
            <Link href="/profile" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Back to your profile
            </Link>
          </div>
        </div>
      ) : isSelf ? (
        <p className="mt-6 rounded-lg border bg-white/[0.02] p-3 text-sm text-muted-foreground">
          This is your own link. Share it with two other members instead.
        </p>
      ) : (
        <>
          <Button onClick={handleVouch} disabled={isVouching} className="mt-6 w-full">
            {isVouching && <Loader2 className="animate-spin" />}
            {isVouching ? "Recording…" : `Vouch for ${shortId}`}
          </Button>
          {error && (
            <div className="mt-4 text-left">
              <ErrorState message={error} />
            </div>
          )}
        </>
      )}
    </Card>
  );
}
