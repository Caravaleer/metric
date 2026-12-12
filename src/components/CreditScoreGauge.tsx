"use client";

import { motion, useReducedMotion } from "framer-motion";
import { riskBand } from "@/components/page-kit";

interface CreditScoreGaugeProps {
  score: number;
  size?: number;
}

const RADIUS = 80;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** The gauge is a 270° arc open at the bottom. */
const ARC = CIRCUMFERENCE * 0.75;
const MIN_SCORE = 300;
const MAX_SCORE = 850;

function colorFor(score: number): string {
  if (score >= 750) return "#34d399"; // emerald-400
  if (score >= 600) return "#fbbf24"; // amber-400
  return "#f87171"; // red-400
}

export default function CreditScoreGauge({ score, size = 200 }: CreditScoreGaugeProps) {
  const reduceMotion = useReducedMotion();
  const clamped = Math.min(MAX_SCORE, Math.max(MIN_SCORE, score));
  const progress = (clamped - MIN_SCORE) / (MAX_SCORE - MIN_SCORE);
  const dashOffset = ARC * (1 - progress);
  const color = colorFor(score);
  const band = riskBand(score);

  return (
    <div
      role="img"
      aria-label={`Credit score ${Math.round(score)} out of ${MAX_SCORE}, ${band.label.toLowerCase()}`}
      className="relative flex items-center justify-center"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox="0 0 200 200" className="rotate-[135deg]" aria-hidden="true">
        <circle
          cx="100"
          cy="100"
          r={RADIUS}
          stroke="rgba(255,255,255,0.08)"
          strokeWidth="14"
          fill="transparent"
          strokeLinecap="round"
          strokeDasharray={`${ARC} ${CIRCUMFERENCE}`}
        />
        <motion.circle
          cx="100"
          cy="100"
          r={RADIUS}
          stroke={color}
          strokeWidth="14"
          fill="transparent"
          strokeLinecap="round"
          strokeDasharray={`${ARC} ${CIRCUMFERENCE}`}
          initial={{ strokeDashoffset: reduceMotion ? dashOffset : ARC }}
          animate={{ strokeDashoffset: dashOffset }}
          transition={{ duration: reduceMotion ? 0 : 1.2, ease: "easeOut" }}
        />
      </svg>
      <div className="absolute flex flex-col items-center" aria-hidden="true">
        <span className="text-5xl font-semibold tabular-nums tracking-tight" style={{ color }}>
          {Math.round(score)}
        </span>
        <span className="mt-1 text-xs text-muted-foreground">
          {MIN_SCORE}–{MAX_SCORE}
        </span>
      </div>
    </div>
  );
}
