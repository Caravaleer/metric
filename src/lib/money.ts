/**
 * Integer minor-unit (USD cents) money helpers.
 *
 * Every amount that is stored, compared, or posted to the ledger is an integer
 * number of cents. Dollar floats only exist at the API boundary (request
 * bodies, legacy documents, display fields) and are converted exactly once.
 * Rates are carried as integer basis points so that interest and insurance
 * coverage are computed with integer arithmetic (BigInt for the intermediate
 * products), never with binary floating point.
 */

export const CENTS_PER_DOLLAR = 100;
export const BASIS_POINTS_PER_UNIT = 10_000;

/** Insurance pool covers 80% of the outstanding principal of a defaulted loan. */
export const INSURANCE_COVERAGE_BPS = 8_000;

function assertSafeInteger(value: number, label: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer (received: ${value}).`);
  }
}

function assertNonNegativeSafeInteger(value: number, label: string): void {
  assertSafeInteger(value, label);
  if (value < 0) {
    throw new RangeError(`${label} must be non-negative (received: ${value}).`);
  }
}

function assertFiniteNumber(value: number, label: string): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number (received: ${value}).`);
  }
}

function toSafeNumber(value: bigint, label: string): number {
  const result = Number(value);
  assertSafeInteger(result, label);
  return result;
}

/**
 * Integer division of non-negative BigInts, rounding half up.
 */
function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  const two = BigInt(2);
  return (numerator * two + denominator) / (denominator * two);
}

/**
 * Converts a dollar amount to integer cents. The value is first normalised to
 * 15 significant digits so that binary artifacts such as
 * 19.99 * 100 = 1998.9999999999998 or 1.005 * 100 = 100.49999999999999 round
 * to the cent the caller wrote, then rounded half away from zero.
 */
export function dollarsToCents(dollars: number): number {
  assertFiniteNumber(dollars, "Dollar amount");
  if (dollars === 0) {
    return 0;
  }

  const sign = dollars < 0 ? -1 : 1;
  const scaled = Number((Math.abs(dollars) * CENTS_PER_DOLLAR).toPrecision(15));
  const cents = sign * Math.round(scaled);

  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`Converted cent amount exceeds safe integer range: ${dollars}`);
  }

  return cents === 0 ? 0 : cents;
}

/**
 * True when a dollar amount has no fractional cents (at most two decimals).
 * Request validation uses this so that `10.005` is rejected instead of being
 * silently rounded.
 */
export function hasWholeCents(dollars: number): boolean {
  if (!Number.isFinite(dollars)) {
    return false;
  }
  const scaled = Number((dollars * CENTS_PER_DOLLAR).toPrecision(15));
  return Number.isInteger(scaled);
}

/**
 * Converts integer cents to a dollar number. Only for display and legacy
 * fields; never feed the result back into arithmetic.
 */
export function centsToDollars(cents: number): number {
  assertSafeInteger(cents, "Cents amount");
  return cents === 0 ? 0 : cents / CENTS_PER_DOLLAR;
}

/**
 * Formats integer cents as a USD string without float math.
 */
export function formatCents(cents: number): string {
  assertSafeInteger(cents, "Cents amount");
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / CENTS_PER_DOLLAR);
  const fraction = String(abs % CENTS_PER_DOLLAR).padStart(2, "0");
  return `${sign}$${whole.toLocaleString("en-US")}.${fraction}`;
}

/**
 * Reads an amount from a document that may predate the cents migration.
 * Prefers the integer cents field; falls back to converting the legacy dollar
 * float. Missing or non-numeric values read as zero.
 */
export function readCents(cents: unknown, legacyDollars: unknown): number {
  if (typeof cents === "number" && Number.isSafeInteger(cents)) {
    return cents;
  }
  const dollars = Number(legacyDollars ?? 0);
  return Number.isFinite(dollars) ? dollarsToCents(dollars) : 0;
}

/**
 * Converts an annual percentage rate (7.5 meaning 7.5%) to integer basis points.
 */
export function percentToBasisPoints(ratePct: number): number {
  assertFiniteNumber(ratePct, "Interest rate");
  if (ratePct < 0) {
    throw new RangeError("Interest rate cannot be negative.");
  }
  return Math.round(Number((ratePct * 100).toPrecision(15)));
}

/**
 * Simple interest in integer cents:
 *   interest = round_half_up(principalCents * rateBps * months / (10_000 * 12))
 */
export function calculateInterestCents(
  principalCents: number,
  annualInterestRatePct: number,
  durationMonths: number
): number {
  assertNonNegativeSafeInteger(principalCents, "Principal cents");
  assertNonNegativeSafeInteger(durationMonths, "Duration in months");
  const rateBps = percentToBasisPoints(annualInterestRatePct);

  if (principalCents === 0 || rateBps === 0 || durationMonths === 0) {
    return 0;
  }

  const numerator = BigInt(principalCents) * BigInt(rateBps) * BigInt(durationMonths);
  const denominator = BigInt(BASIS_POINTS_PER_UNIT * 12);
  return toSafeNumber(divideRoundHalfUp(numerator, denominator), "Interest cents");
}

/**
 * Total amount due (principal + simple interest) in integer cents.
 */
export function calculateTotalDueCents(
  principalCents: number,
  annualInterestRatePct: number,
  durationMonths: number
): number {
  const interestCents = calculateInterestCents(
    principalCents,
    annualInterestRatePct,
    durationMonths
  );
  const totalDueCents = principalCents + interestCents;
  assertSafeInteger(totalDueCents, "Total due cents");
  return totalDueCents;
}

/**
 * Splits a non-negative cent total into `installmentCount` installments. The
 * remainder cents go to the earliest installments, so:
 *   - sum(result) === totalCents
 *   - max(result) - min(result) <= 1
 */
export function splitInstallmentsCents(
  totalCents: number,
  installmentCount: number
): number[] {
  assertNonNegativeSafeInteger(totalCents, "Total cents");
  assertSafeInteger(installmentCount, "Installment count");
  if (installmentCount < 1) {
    throw new RangeError("Installment count must be at least 1.");
  }

  const base = Math.floor(totalCents / installmentCount);
  const remainder = totalCents % installmentCount;

  const installments: number[] = new Array(installmentCount);
  for (let i = 0; i < installmentCount; i++) {
    installments[i] = i < remainder ? base + 1 : base;
  }
  return installments;
}

/**
 * Splits a repayment into principal and interest using a principal-first
 * waterfall. `alreadyRepaidCents` is the cumulative amount repaid before this
 * payment.
 */
export function allocateRepaymentCents(
  repaymentCents: number,
  principalCents: number,
  alreadyRepaidCents: number
): { principalPaidCents: number; interestPaidCents: number } {
  assertNonNegativeSafeInteger(repaymentCents, "Repayment cents");
  assertNonNegativeSafeInteger(principalCents, "Principal cents");
  assertNonNegativeSafeInteger(alreadyRepaidCents, "Already repaid cents");

  const principalRemainingCents = Math.max(0, principalCents - alreadyRepaidCents);
  const principalPaidCents = Math.min(repaymentCents, principalRemainingCents);
  const interestPaidCents = repaymentCents - principalPaidCents;

  return { principalPaidCents, interestPaidCents };
}

/**
 * Outstanding principal given the cumulative amount repaid under the
 * principal-first waterfall.
 */
export function outstandingPrincipalCents(
  principalCents: number,
  alreadyRepaidCents: number
): number {
  assertNonNegativeSafeInteger(principalCents, "Principal cents");
  assertNonNegativeSafeInteger(alreadyRepaidCents, "Already repaid cents");
  return Math.max(0, principalCents - alreadyRepaidCents);
}

/**
 * Insurance payout for a defaulted loan:
 *   min(floor(outstandingPrincipal * coverageBps / 10_000), poolBalance)
 * Rounds down so the pool never pays more than the covered share.
 */
export function calculateInsurancePayoutCents(
  outstandingPrincipal: number,
  poolBalanceCents: number,
  coverageBps: number = INSURANCE_COVERAGE_BPS
): number {
  assertNonNegativeSafeInteger(outstandingPrincipal, "Outstanding principal cents");
  assertNonNegativeSafeInteger(poolBalanceCents, "Pool balance cents");
  assertNonNegativeSafeInteger(coverageBps, "Coverage basis points");
  if (coverageBps > BASIS_POINTS_PER_UNIT) {
    throw new RangeError("Coverage cannot exceed 10,000 basis points (100%).");
  }

  const targetCents = toSafeNumber(
    (BigInt(outstandingPrincipal) * BigInt(coverageBps)) / BigInt(BASIS_POINTS_PER_UNIT),
    "Insurance payout cents"
  );
  return Math.min(targetCents, poolBalanceCents);
}
