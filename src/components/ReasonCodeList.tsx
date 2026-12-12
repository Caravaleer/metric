import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ReasonCode {
  code: string;
  feature?: string;
  impact: "positive" | "negative" | "neutral";
  points: number;
  description: string;
}

/** Reason codes from the risk model, largest effect first (the API sorts them). */
export default function ReasonCodeList({
  reasons,
  limit,
  excludeFeatures = [],
}: {
  reasons: ReasonCode[];
  limit?: number;
  /** Features to hide, e.g. request-specific ones when no loan is being requested. */
  excludeFeatures?: string[];
}) {
  const shown = reasons
    .filter((r) => r.impact !== "neutral" && !excludeFeatures.includes(r.feature ?? ""))
    .slice(0, limit ?? reasons.length);
  if (shown.length === 0) {
    return <p className="text-sm text-muted-foreground">No single factor moves this score much.</p>;
  }
  return (
    <ul className="space-y-2">
      {shown.map((r) => {
        const positive = r.impact === "positive";
        const Icon = r.impact === "neutral" ? Minus : positive ? TrendingUp : TrendingDown;
        return (
          <li key={r.code} className="flex items-start gap-2.5 text-sm">
            <Icon
              className={cn("mt-0.5 h-4 w-4 shrink-0", positive ? "text-emerald-300" : "text-amber-300")}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 text-foreground/85">{r.description}</span>
            <span
              className={cn("shrink-0 tabular-nums", positive ? "text-emerald-300" : "text-amber-300")}
              aria-label={`${r.points >= 0 ? "plus" : "minus"} ${Math.abs(r.points)} points`}
            >
              {r.points > 0 ? "+" : r.points < 0 ? "−" : ""}
              {Math.abs(r.points)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
