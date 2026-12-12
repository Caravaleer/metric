"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { signOut, useSession } from "next-auth/react";
import { LogOut, Menu, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import LoginButton from "@/components/LoginButton";
import { cn } from "@/lib/utils";
import { GITHUB_URL } from "@/lib/links";


interface NavItem {
  href: string;
  label: string;
}

const BORROWER_NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/dashboard/request", label: "Request loan" },
  { href: "/repayments", label: "Repayments" },
];

const LENDER_NAV: NavItem[] = [
  { href: "/lender-dashboard", label: "Marketplace" },
  { href: "/lender-dashboard/portfolio", label: "Portfolio" },
];

const ACCOUNT_NAV: NavItem[] = [
  { href: "/profile/verify", label: "Verification" },
  { href: "/profile", label: "Profile" },
];

function navForRole(role: string | null | undefined): NavItem[] {
  if (role === "borrower") return [...BORROWER_NAV, ...ACCOUNT_NAV];
  if (role === "lender") return [...LENDER_NAV, ...ACCOUNT_NAV];
  if (role === "both") return [...BORROWER_NAV, ...LENDER_NAV, ...ACCOUNT_NAV];
  return [{ href: "/select-role", label: "Choose a role" }];
}

/** The most specific nav item matching the current path is the active one. */
function activeHref(items: NavItem[], pathname: string): string | null {
  const matches = items.filter((i) => pathname === i.href || pathname.startsWith(`${i.href}/`));
  matches.sort((a, b) => b.href.length - a.href.length);
  return matches[0]?.href ?? null;
}

const ROLE_LABEL: Record<string, string> = { borrower: "Borrower", lender: "Lender", both: "Borrower & lender" };

export function Logo() {
  return (
    <Link
      href="/"
      className="flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span aria-hidden="true" className="grid h-7 w-7 place-items-center rounded-md bg-emerald-400 text-sm font-bold text-black">
        M
      </span>
      <span className="text-lg font-semibold tracking-tight text-foreground">Metric</span>
    </Link>
  );
}

export default function Header() {
  const { data: session, status } = useSession();
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);

  useEffect(() => setOpen(false), [pathname]);

  const role = session?.user?.role ?? null;
  const items = session ? navForRole(role) : [];
  const current = activeHref(items, pathname);
  const displayName = session?.user?.name || session?.user?.email || "Signed in";

  return (
    <header className="fixed inset-x-0 top-0 z-40 border-b bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/65">
      <nav aria-label="Main" className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-6">
          <Logo />
          {session && (
            <ul className="hidden items-center gap-1 lg:flex">
              {items.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={current === item.href ? "page" : undefined}
                    className={cn(
                      "rounded-md px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      current === item.href
                        ? "bg-white/[0.07] text-foreground"
                        : "text-muted-foreground hover:bg-white/[0.04] hover:text-foreground"
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center gap-2">
          {status === "loading" ? (
            <Skeleton className="h-9 w-28" />
          ) : session ? (
            <>
              <div className="hidden text-right leading-tight xl:block">
                <p className="max-w-[12rem] truncate text-sm">{displayName}</p>
                {role && <p className="text-xs text-muted-foreground">{ROLE_LABEL[role] ?? role}</p>}
              </div>
              <Button
                variant="outline"
                size="sm"
                className="hidden lg:inline-flex"
                onClick={() => signOut({ callbackUrl: "/" })}
              >
                <LogOut /> Sign out
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="lg:hidden"
                aria-expanded={open}
                aria-controls="mobile-nav"
                aria-label={open ? "Close menu" : "Open menu"}
                onClick={() => setOpen((o) => !o)}
              >
                {open ? <X className="!size-5" /> : <Menu className="!size-5" />}
              </Button>
            </>
          ) : (
            <>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer"
                className="hidden rounded-md px-3 py-2 text-sm text-muted-foreground hover:text-foreground sm:inline-block"
              >
                GitHub
              </a>
              <LoginButton size="sm" label="Sign in" />
            </>
          )}
        </div>
      </nav>

      {session && open && (
        <div id="mobile-nav" className="border-t bg-background lg:hidden">
          <div className="mx-auto max-w-6xl px-4 py-3 sm:px-6">
            <div className="mb-2 px-3 py-2">
              <p className="truncate text-sm">{displayName}</p>
              {role && <p className="text-xs text-muted-foreground">{ROLE_LABEL[role] ?? role}</p>}
            </div>
            <ul className="space-y-1">
              {items.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={current === item.href ? "page" : undefined}
                    className={cn(
                      "block rounded-md px-3 py-2.5 text-sm",
                      current === item.href
                        ? "bg-white/[0.07] text-foreground"
                        : "text-muted-foreground hover:bg-white/[0.04]"
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
            <Button variant="outline" className="mt-3 w-full" onClick={() => signOut({ callbackUrl: "/" })}>
              <LogOut /> Sign out
            </Button>
          </div>
        </div>
      )}
    </header>
  );
}
