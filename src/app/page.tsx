import { ArrowUpRight, BookOpen, Check, Github, KeyRound, Landmark, Scale, Sigma, Wallet } from "lucide-react";
import HeroCta from "@/components/HeroCta";
import { DESIGN_DOC_URL, GITHUB_URL } from "@/lib/links";
import { buttonVariants } from "@/components/ui/button";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

const EXAMPLE_PRINCIPAL_CENTS = 500_000;

const EXAMPLE_POSTINGS = [
  { account: "lender_wallet:ravi", side: "Debit" },
  { account: "borrower_wallet:asha", side: "Credit" },
  { account: "loan_principal:6f1c", side: "Debit" },
  { account: "borrower_principal_due:6f1c", side: "Credit" },
] as const;

const EXAMPLE_REASONS = [
  { sign: "+", text: "No prior defaults on the platform", tone: "text-emerald-300" },
  { sign: "+", text: "Collateral covers a meaningful share of the principal", tone: "text-emerald-300" },
  { sign: "−", text: "Few loans repaid in full so far", tone: "text-amber-300" },
];

function ExternalLink({
  href,
  children,
  className,
}: {
  href: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className}>
      {children}
    </a>
  );
}

function LedgerExample() {
  const amount = formatCents(EXAMPLE_PRINCIPAL_CENTS);
  return (
    <figure className="rounded-xl border bg-card/80 shadow-2xl shadow-black/40">
      <div className="flex items-center justify-between border-b px-4 py-3">
        <p className="font-mono text-xs text-muted-foreground">journal · LOAN_FUNDING</p>
        <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-xs text-emerald-200">
          balanced
        </span>
      </div>
      <table className="w-full table-fixed text-sm">
        <caption className="sr-only">Example ledger postings for funding a {amount} loan</caption>
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
            <th scope="col" className="px-4 pb-1 pt-3 font-medium">Account</th>
            <th scope="col" className="w-12 pb-1 pt-3 font-medium">Side</th>
            <th scope="col" className="w-28 px-4 pb-1 pt-3 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody className="font-mono text-[0.8rem]">
          {EXAMPLE_POSTINGS.map((p) => (
            <tr key={p.account} className="border-t border-white/[0.04]">
              <td className="break-all px-4 py-2 text-foreground/90">{p.account}</td>
              <td className={cn("py-2", p.side === "Debit" ? "text-sky-300" : "text-emerald-300")}>
                {p.side === "Debit" ? "Dr" : "Cr"}
              </td>
              <td className="px-4 py-2 text-right tabular-nums">{amount}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t text-xs text-muted-foreground">
            <td colSpan={3} className="px-4 py-2.5">
              Debits {formatCents(EXAMPLE_PRINCIPAL_CENTS * 2)} = Credits {formatCents(EXAMPLE_PRINCIPAL_CENTS * 2)}
            </td>
          </tr>
        </tfoot>
      </table>
      <div className="border-t px-4 py-4">
        <div className="flex items-baseline justify-between">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Credit score</p>
          <p className="text-xs text-muted-foreground">300–850</p>
        </div>
        <div className="mt-1 flex items-baseline gap-2">
          <p className="text-3xl font-semibold tabular-nums">712</p>
          <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-xs text-amber-200">
            Medium risk · 10% APR
          </span>
        </div>
        <ul className="mt-3 space-y-1.5 text-sm">
          {EXAMPLE_REASONS.map((r) => (
            <li key={r.text} className="flex gap-2">
              <span aria-hidden="true" className={cn("w-3 font-mono", r.tone)}>
                {r.sign}
              </span>
              <span className="text-foreground/80">{r.text}</span>
            </li>
          ))}
        </ul>
      </div>
      <figcaption className="border-t px-4 py-2 text-xs text-muted-foreground">
        Illustrative example of what the app records and shows.
      </figcaption>
    </figure>
  );
}

const ENGINEERING = [
  {
    icon: Scale,
    title: "Double-entry ledger",
    body: "Funding, repayment, default and insurance payouts each write one journal whose debits equal its credits, inside a MongoDB transaction. Amounts are integer cents; interest uses integer basis points.",
  },
  {
    icon: KeyRound,
    title: "Idempotent money operations",
    body: "Money-moving endpoints accept an Idempotency-Key. A retry returns the stored response instead of moving money twice; reusing a key with a different body is rejected with 409.",
  },
  {
    icon: Sigma,
    title: "Explainable credit score",
    body: "A calibrated logistic regression maps eight features to a 300–850 score, with reason codes showing which factors raised or lowered it. Trained on synthetic data: 78.6% holdout accuracy, ROC-AUC 0.72.",
  },
];

const LIMITATIONS = [
  "The risk model is trained on 5,000 synthetic borrowers, not real loan data.",
  "Aadhaar verification is a labelled simulation. There is no real KYC.",
  "Balances are demo money. Nothing is paid out or charged.",
];

export default function HomePage() {
  return (
    <div className="relative overflow-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[640px] [background-image:radial-gradient(700px_380px_at_15%_0%,rgba(52,211,153,.12),transparent_60%),radial-gradient(600px_380px_at_90%_20%,rgba(99,102,241,.10),transparent_60%)]"
      />

      {/* Hero: what it is, who it is for, and how to try it. */}
      <section className="relative mx-auto grid max-w-6xl items-center gap-10 px-4 pb-16 pt-10 sm:px-6 lg:min-h-[calc(100vh-4rem)] lg:grid-cols-[1.1fr_0.9fr] lg:gap-12 lg:py-12">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full border bg-white/[0.03] px-3 py-1 text-xs text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
            Portfolio project · demo money only
          </p>
          <h1 className="mt-5 text-4xl font-semibold leading-[1.1] tracking-tight sm:text-5xl">
            Peer-to-peer lending on a double-entry ledger.
          </h1>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg">
            Metric connects borrowers and lenders. Every transfer is a balanced ledger journal, every money-moving
            request is idempotent, and every borrower gets an explainable 300–850 credit score.
          </p>

          <dl className="mt-7 grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border bg-white/[0.02] p-4">
              <dt className="flex items-center gap-2 text-sm font-medium">
                <Landmark className="h-4 w-4 text-emerald-300" aria-hidden="true" /> For borrowers
              </dt>
              <dd className="mt-1 text-sm text-muted-foreground">
                Request a loan, see your score, rate and total due before you submit, then repay in full or in part.
              </dd>
            </div>
            <div className="rounded-lg border bg-white/[0.02] p-4">
              <dt className="flex items-center gap-2 text-sm font-medium">
                <Wallet className="h-4 w-4 text-sky-300" aria-hidden="true" /> For lenders
              </dt>
              <dd className="mt-1 text-sm text-muted-foreground">
                Browse open requests by score, rate and verification tier, fund them, and track expected interest.
              </dd>
            </div>
          </dl>

          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
            <HeroCta />
            <ExternalLink href={DESIGN_DOC_URL} className={buttonVariants({ variant: "outline", size: "lg" })}>
              <BookOpen /> Read the design doc
            </ExternalLink>
            <ExternalLink
              href={GITHUB_URL}
              className={cn(buttonVariants({ variant: "ghost", size: "lg" }), "text-muted-foreground")}
            >
              <Github /> Source on GitHub
            </ExternalLink>
          </div>
          <p className="mt-4 text-sm text-muted-foreground">
            New accounts get a one-time {formatCents(1_000_000)} demo balance. You choose borrower, lender or both after
            signing in.
          </p>
        </div>

        <LedgerExample />
      </section>

      {/* Under the hood */}
      <section aria-labelledby="engineering" className="relative border-t">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <h2 id="engineering" className="text-2xl font-semibold tracking-tight">
            What is under the hood
          </h2>
          <p className="mt-2 max-w-2xl text-muted-foreground">
            The design doc covers each of these in detail: transaction boundaries, posting rules, the idempotency
            contract, and how the model was trained and evaluated.
          </p>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {ENGINEERING.map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-xl border bg-card p-6">
                <Icon className="h-5 w-5 text-emerald-300" aria-hidden="true" />
                <h3 className="mt-4 font-semibold">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
              </div>
            ))}
          </div>

          <div className="mt-6 rounded-xl border bg-card p-6">
            <h3 className="font-semibold">Limitations, stated plainly</h3>
            <ul className="mt-3 grid gap-2 text-sm text-muted-foreground md:grid-cols-3">
              {LIMITATIONS.map((item) => (
                <li key={item} className="flex gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <footer className="border-t">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>Metric · Next.js, MongoDB, NextAuth</p>
          <div className="flex gap-5">
            <ExternalLink href={GITHUB_URL} className="inline-flex items-center gap-1 hover:text-foreground">
              GitHub <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </ExternalLink>
            <ExternalLink href={DESIGN_DOC_URL} className="inline-flex items-center gap-1 hover:text-foreground">
              Design doc <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </ExternalLink>
          </div>
        </div>
      </footer>
    </div>
  );
}
