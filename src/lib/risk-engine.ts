import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { invalidRequestError, notFoundError } from "@/lib/api-error";
import { calculateTotalDueCents, centsToDollars, readCents } from "@/lib/money";
import defaultArtifact from "@/lib/risk_model_artifact.json";

/**
 * Credit-risk inference. Pure TypeScript, no runtime dependencies: it reads
 * the parameters exported by `ml/train_risk_model.py` and reproduces that
 * script's inference math exactly.
 *
 * The model was trained on synthetic data (see ml/evaluation_report.md); its
 * scores rank borrowers by the simulated process, not by observed real-world
 * default behaviour.
 */

export type RiskFeatureName =
  | "repayment_ratio"
  | "default_count"
  | "repaid_count"
  | "active_loan_progress"
  | "debt_to_balance_ratio"
  | "active_loan_count"
  | "collateral_ratio"
  | "log_balance";

export type RiskFeatureVector = Record<RiskFeatureName, number>;
export type RiskTier = "LOW" | "MEDIUM" | "HIGH";

export interface ReasonCode {
  code: string;
  feature: RiskFeatureName;
  /** "positive" lowers predicted default risk (raises the score). */
  impact: "positive" | "negative" | "neutral";
  /** Calibrated log-odds contribution relative to the training mean (+ raises default risk). */
  contributionLogOdds: number;
  /** Score change versus the same borrower with this feature at the training mean. */
  points: number;
  description: string;
}

export interface RiskModelArtifact {
  modelVersion: string;
  algorithm: string;
  trainingData: {
    source: string;
    description: string;
    seed: number;
    totalSamples: number;
    trainSamples: number;
    holdoutSamples: number;
    defaultPrevalence: number;
    cvFolds: number;
  };
  featureNames: RiskFeatureName[];
  scaler: { means: number[]; stds: number[] };
  model: { weights: number[]; intercept: number };
  calibration: { method: string; slope: number; intercept: number };
  scoreMapping: {
    minScore: number;
    maxScore: number;
    lowRiskThreshold: number;
    mediumRiskThreshold: number;
  };
  metrics: {
    holdoutAccuracy: number;
    holdoutMajorityClassAccuracy: number;
    holdoutRocAuc: number;
    holdoutBrier: number;
    holdoutEce: number;
    [key: string]: unknown;
  };
}

export interface RiskAssessment {
  score: number;
  probabilityOfDefault: number;
  riskTier: RiskTier;
  recommendedInterestRate: number;
  modelVersion: string;
  trainingDataSource: string;
  features: RiskFeatureVector;
  reasonCodes: ReasonCode[];
}

export interface BorrowerLoanSnapshot {
  principalCents: number;
  durationMonths: number;
  interestRatePct: number;
  repaidCents: number;
  status: string;
}

export interface RiskScoreRequestData {
  amount: number;
  duration: number;
  collateral?: number;
}

const MODEL_ARTIFACT = defaultArtifact as unknown as RiskModelArtifact;

/** Below this absolute calibrated log-odds contribution a factor is reported as neutral. */
const NEUTRAL_BAND_LOG_ODDS = 0.05;

const REASON_CODE_CATALOG: Record<
  RiskFeatureName,
  { positive: { code: string; description: string }; negative: { code: string; description: string } }
> = {
  repayment_ratio: {
    positive: { code: "HIGH_REPAYMENT_RATIO", description: "Most closed loans were repaid in full." },
    negative: { code: "LOW_REPAYMENT_RATIO", description: "A low share of closed loans was repaid in full." },
  },
  default_count: {
    positive: { code: "NO_PRIOR_DEFAULTS", description: "No prior defaults on the platform." },
    negative: { code: "PRIOR_DEFAULTS", description: "One or more prior loans defaulted." },
  },
  repaid_count: {
    positive: { code: "REPAID_LOAN_HISTORY", description: "Several loans repaid in full." },
    negative: { code: "FEW_REPAID_LOANS", description: "Few loans repaid in full so far." },
  },
  active_loan_progress: {
    positive: { code: "ACTIVE_LOANS_ON_TRACK", description: "Good repayment progress on active loans." },
    negative: { code: "ACTIVE_LOANS_BEHIND", description: "Little repayment progress on active loans." },
  },
  debt_to_balance_ratio: {
    positive: { code: "LOW_DEBT_TO_BALANCE", description: "Requested amount is small relative to wallet balance." },
    negative: { code: "HIGH_DEBT_TO_BALANCE", description: "Requested amount is large relative to wallet balance." },
  },
  active_loan_count: {
    positive: { code: "FEW_ACTIVE_LOANS", description: "Few loans currently outstanding." },
    negative: { code: "MANY_ACTIVE_LOANS", description: "Several loans currently outstanding." },
  },
  collateral_ratio: {
    positive: { code: "COLLATERALIZED", description: "Collateral covers a meaningful share of the principal." },
    negative: { code: "LITTLE_COLLATERAL", description: "Little or no collateral relative to the principal." },
  },
  log_balance: {
    positive: { code: "HEALTHY_BALANCE", description: "Wallet balance provides a buffer for repayments." },
    negative: { code: "LOW_BALANCE", description: "Low wallet balance relative to other borrowers." },
  },
};

function sigmoid(z: number): number {
  const clamped = Math.max(-500, Math.min(500, z));
  return 1 / (1 + Math.exp(-clamped));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finiteNonNegative(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

export function getLoadedModelArtifact(): RiskModelArtifact {
  return MODEL_ARTIFACT;
}

/**
 * Computes the model features from wallet balance, loan history, and the
 * pending request. Must match the feature definitions in
 * `ml/train_risk_model.py`.
 */
export function extractBorrowerFeatures(params: {
  balanceCents: number;
  loans: readonly BorrowerLoanSnapshot[];
  requestData: RiskScoreRequestData;
}): RiskFeatureVector {
  const balance = centsToDollars(Math.max(0, Math.trunc(finiteNonNegative(params.balanceCents))));
  const requestedAmount = finiteNonNegative(params.requestData.amount);
  const collateral = finiteNonNegative(params.requestData.collateral ?? 0);

  const repaidCount = params.loans.filter((l) => l.status === "repaid").length;
  const defaultCount = params.loans.filter((l) => l.status === "defaulted").length;
  const activeLoans = params.loans.filter((l) => l.status === "funded");
  const closedCount = repaidCount + defaultCount;

  // Thin-file borrowers get the same neutral defaults the training data uses.
  const repaymentRatio = closedCount > 0 ? repaidCount / closedCount : 0.75;

  let activeLoanProgress = 0.5;
  let activeOutstandingCents = 0;
  if (activeLoans.length > 0) {
    let progressSum = 0;
    for (const loan of activeLoans) {
      const totalDueCents = calculateTotalDueCents(
        loan.principalCents,
        loan.interestRatePct,
        loan.durationMonths
      );
      progressSum += totalDueCents > 0 ? clamp(loan.repaidCents / totalDueCents, 0, 1) : 0;
      activeOutstandingCents += Math.max(0, loan.principalCents - loan.repaidCents);
    }
    activeLoanProgress = progressSum / activeLoans.length;
  }

  // Without a pending request, leverage is measured on outstanding principal.
  const exposure = requestedAmount > 0 ? requestedAmount : centsToDollars(activeOutstandingCents);

  return {
    repayment_ratio: repaymentRatio,
    default_count: defaultCount,
    repaid_count: repaidCount,
    active_loan_progress: activeLoanProgress,
    debt_to_balance_ratio: clamp(exposure / (balance + 1), 0, 5),
    active_loan_count: activeLoans.length,
    collateral_ratio: requestedAmount > 0 ? clamp(collateral / requestedAmount, 0, 1) : 0,
    log_balance: Math.log1p(balance),
  };
}

function scoreFromProbability(p: number, artifact: RiskModelArtifact): number {
  const { minScore, maxScore } = artifact.scoreMapping;
  return Math.round(clamp(maxScore - (maxScore - minScore) * p, minScore, maxScore));
}

/**
 *   z_i             = (x_i - mean_i) / std_i
 *   rawLogit        = intercept + sum(w_i * z_i)
 *   P(default)      = sigmoid(platt_slope * rawLogit + platt_intercept)
 *   score           = clamp(round(850 - 550 * P(default)), 300, 850)
 */
export function scoreBorrowerFeatures(
  features: RiskFeatureVector,
  artifact: RiskModelArtifact = MODEL_ARTIFACT
): RiskAssessment {
  const { featureNames, scaler, model, calibration, scoreMapping } = artifact;

  const contributions = featureNames.map((name, i) => {
    const std = scaler.stds[i] === 0 ? 1 : scaler.stds[i];
    return model.weights[i] * ((features[name] - scaler.means[i]) / std);
  });
  const rawLogit = contributions.reduce((sum, c) => sum + c, model.intercept);
  const calibratedLogit = calibration.slope * rawLogit + calibration.intercept;
  const probabilityOfDefault = sigmoid(calibratedLogit);
  const score = scoreFromProbability(probabilityOfDefault, artifact);

  const reasonCodes: ReasonCode[] = featureNames.map((name, i) => {
    const contributionLogOdds = calibration.slope * contributions[i];
    const scoreAtMean = scoreFromProbability(sigmoid(calibratedLogit - contributionLogOdds), artifact);
    let impact: ReasonCode["impact"] = "neutral";
    if (contributionLogOdds <= -NEUTRAL_BAND_LOG_ODDS) impact = "positive";
    else if (contributionLogOdds >= NEUTRAL_BAND_LOG_ODDS) impact = "negative";
    const entry = impact === "negative" ? REASON_CODE_CATALOG[name].negative : REASON_CODE_CATALOG[name].positive;
    return {
      code: entry.code,
      feature: name,
      impact,
      contributionLogOdds: Number(contributionLogOdds.toFixed(4)),
      points: score - scoreAtMean,
      description: entry.description,
    };
  });
  reasonCodes.sort((a, b) => Math.abs(b.contributionLogOdds) - Math.abs(a.contributionLogOdds));

  let riskTier: RiskTier = "HIGH";
  let recommendedInterestRate = 15;
  if (score >= scoreMapping.lowRiskThreshold) {
    riskTier = "LOW";
    recommendedInterestRate = 5;
  } else if (score >= scoreMapping.mediumRiskThreshold) {
    riskTier = "MEDIUM";
    recommendedInterestRate = 10;
  }

  return {
    score,
    probabilityOfDefault: Number(probabilityOfDefault.toFixed(6)),
    riskTier,
    recommendedInterestRate,
    modelVersion: artifact.modelVersion,
    trainingDataSource: artifact.trainingData.source,
    features,
    reasonCodes,
  };
}

/**
 * Loads the borrower's wallet and loan history and scores them.
 */
export async function evaluateUserCreditRisk(
  db: Db,
  userId: string,
  requestData: RiskScoreRequestData
): Promise<RiskAssessment> {
  if (!ObjectId.isValid(userId)) {
    throw invalidRequestError("invalid_user_id", "Invalid user id for credit scoring.", "userId");
  }

  const user = await db.collection("users").findOne({ _id: new ObjectId(userId) });
  if (!user) {
    throw notFoundError("user_not_found", "User not found for credit scoring.");
  }
  const loans = await db.collection("loans").find({ userId }).toArray();

  const features = extractBorrowerFeatures({
    balanceCents: readCents(user.balanceCents, user.balance),
    loans: loans.map((loan) => ({
      principalCents: readCents(loan.amountCents, loan.amount),
      durationMonths: Math.max(0, Math.trunc(finiteNonNegative(loan.duration))),
      interestRatePct: finiteNonNegative(loan.interestRate),
      repaidCents: readCents(loan.repaidAmountCents, loan.repaidAmount),
      status: String(loan.status ?? ""),
    })),
    requestData,
  });

  return scoreBorrowerFeatures(features);
}

/**
 * Numeric score only; used after repayments and defaults.
 */
export async function calculateRiskScore(
  db: Db,
  userId: string,
  requestData: RiskScoreRequestData
): Promise<number> {
  return (await evaluateUserCreditRisk(db, userId, requestData)).score;
}
