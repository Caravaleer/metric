"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";
import { ArrowRight } from "lucide-react";
import LoginButton from "@/components/LoginButton";
import { buttonVariants } from "@/components/ui/button";

/** Landing-page primary action: Google sign-in, or a way back into the app. */
export default function HeroCta() {
  const { status } = useSession();
  if (status === "authenticated") {
    // /select-role forwards users who already have a role to their dashboard.
    return (
      <Link href="/select-role" className={buttonVariants({ size: "lg" })}>
        Open your dashboard <ArrowRight />
      </Link>
    );
  }
  return <LoginButton size="lg" disabled={status === "loading"} />;
}
