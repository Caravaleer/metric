import { describe, expect, it } from "vitest";
import artifactJson from "@/lib/risk_model_artifact.json";
import {
  extractBorrowerFeatures,
  getLoadedModelArtifact,
  scoreBorrowerFeatures,
  type BorrowerLoanSnapshot,
  type RiskFeatureName,
  type RiskFeatureVector,
} from "@/lib/risk-engine";

const artifact = getLoadedModelArtifact();

// Direction each feature should move the score when it increases.
const SCORE_DIRECTION: Record<RiskFeatureName, 1 | -1> = {
  repayment_ratio: 1,
  default_count: -1,
  repaid_count: 1,
  active_loan_progress: 1,
  debt_to_balance_ratio: -1,
  active_loan_count: -1,
  collateral_ratio: 1,
  log_balance: 1,
};

const BASE: RiskFeatureVector = {
  repayment_ratio: 0.75,
  default_count: 0,
  repaid_count: 1,
  active_loan_progress: 0.5,
  debt_to_balance_ratio: 1,
  active_loan_count: 1,
  collateral_ratio: 0.2,
  log_balance: Math.log1p(2_000),
};

const loan = (status: string, principalCents: number, repaidCents = 0): BorrowerLoanSnapshot => ({
  principalCents,
  durationMonths: 12,
  interestRatePct: 10,
  repaidCents,
  status,
});

describe("risk model artifact", () => {
  it("is labelled as trained on synthetic data and is internally consistent", () => {
    expect(artifact.trainingData.source).toBe("synthetic");
    const n = artifact.featureNames.length;
    expect(n).toBeGreaterThan(0);
    expect(artifact.scaler.means).toHaveLength(n);
    expect(artifact.scaler.stds).toHaveLength(n);
    expect(artifact.model.weights).toHaveLength(n);
    for (const std of artifact.scaler.stds) expect(std).toBeGreaterThan(0);
    for (const name of artifact.featureNames) expect(SCORE_DIRECTION).toHaveProperty(name);
  });

  it("reports metrics that are valid probabilities (values are whatever training produced)", () => {
    const m = artifact.metrics;
    for (const value of [m.holdoutAccuracy, m.holdoutMajorityClassAccuracy, m.holdoutRocAuc, m.holdoutBrier, m.holdoutEce]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    expect(artifactJson.metrics.holdoutAccuracy).toBe(m.holdoutAccuracy);
  });

  it("every weight has the sign its reason code assumes", () => {
    artifact.featureNames.forEach((name, i) => {
      // A positive weight raises P(default), i.e. lowers the score.
      expect(Math.sign(artifact.model.weights[i])).toBe(-SCORE_DIRECTION[name]);
    });
  });
});

describe("score monotonicity", () => {
  for (const name of Object.keys(SCORE_DIRECTION) as RiskFeatureName[]) {
    it(`score never moves against expectation as ${name} increases`, () => {
      const steps: Record<RiskFeatureName, number[]> = {
        repayment_ratio: [0, 0.25, 0.5, 0.75, 1],
        default_count: [0, 1, 2, 3, 5],
        repaid_count: [0, 1, 2, 5, 10],
        active_loan_progress: [0, 0.25, 0.5, 0.75, 1],
        debt_to_balance_ratio: [0, 0.5, 1, 2, 5],
        active_loan_count: [0, 1, 2, 4, 6],
        collateral_ratio: [0, 0.25, 0.5, 0.75, 1],
        log_balance: [Math.log1p(0), Math.log1p(100), Math.log1p(1_000), Math.log1p(10_000), Math.log1p(100_000)],
      };
      const results = steps[name].map((v) => scoreBorrowerFeatures({ ...BASE, [name]: v }));
      for (let i = 1; i < results.length; i++) {
        const delta = (results[i].score - results[i - 1].score) * SCORE_DIRECTION[name];
        expect(delta).toBeGreaterThanOrEqual(0);
        const pDelta = (results[i - 1].probabilityOfDefault - results[i].probabilityOfDefault) * SCORE_DIRECTION[name];
        expect(pDelta).toBeGreaterThanOrEqual(0);
      }
    });
  }

  it("each additional default lowers the score of an otherwise identical borrower", () => {
    const scores = [0, 1, 2, 3].map((defaults) =>
      scoreBorrowerFeatures(
        extractBorrowerFeatures({
          balanceCents: 500_000,
          loans: [
            loan("repaid", 100_000, 110_000),
            loan("repaid", 100_000, 110_000),
            ...Array.from({ length: defaults }, () => loan("defaulted", 100_000)),
          ],
          requestData: { amount: 1_000, duration: 12, collateral: 0 },
        })
      ).score
    );
    for (let i = 1; i < scores.length; i++) expect(scores[i]).toBeLessThan(scores[i - 1]);
  });

  it("collateral on the same request raises the score", () => {
    const score = (collateral: number) =>
      scoreBorrowerFeatures(
        extractBorrowerFeatures({ balanceCents: 500_000, loans: [], requestData: { amount: 5_000, duration: 12, collateral } })
      ).score;
    expect(score(5_000)).toBeGreaterThan(score(0));
  });
});

describe("scoring output", () => {
  it("stays within 300-850, is deterministic, and maps tiers to rates", () => {
    const extremes: RiskFeatureVector[] = [
      { ...BASE, default_count: 50, repayment_ratio: 0, debt_to_balance_ratio: 5, active_loan_count: 50, log_balance: 0 },
      { ...BASE, default_count: 0, repayment_ratio: 1, debt_to_balance_ratio: 0, collateral_ratio: 1, log_balance: 20 },
    ];
    for (const features of extremes) {
      const a = scoreBorrowerFeatures(features);
      expect(a).toEqual(scoreBorrowerFeatures(features));
      expect(a.score).toBeGreaterThanOrEqual(300);
      expect(a.score).toBeLessThanOrEqual(850);
      expect(a.score).toBe(Math.round(850 - 550 * a.probabilityOfDefault));
      const expectedRate = a.score >= 750 ? 5 : a.score >= 600 ? 10 : 15;
      expect(a.recommendedInterestRate).toBe(expectedRate);
    }
  });

  it("emits one reason code per model feature, sorted by influence, with consistent signs", () => {
    const a = scoreBorrowerFeatures({ ...BASE, default_count: 2, collateral_ratio: 1 });
    expect(a.reasonCodes).toHaveLength(artifact.featureNames.length);
    for (let i = 1; i < a.reasonCodes.length; i++) {
      expect(Math.abs(a.reasonCodes[i - 1].contributionLogOdds)).toBeGreaterThanOrEqual(
        Math.abs(a.reasonCodes[i].contributionLogOdds)
      );
    }
    for (const rc of a.reasonCodes) {
      if (rc.impact === "negative") {
        expect(rc.contributionLogOdds).toBeGreaterThan(0);
        expect(rc.points).toBeLessThanOrEqual(0);
      }
      if (rc.impact === "positive") {
        expect(rc.contributionLogOdds).toBeLessThan(0);
        expect(rc.points).toBeGreaterThanOrEqual(0);
      }
    }
    expect(a.reasonCodes.find((r) => r.feature === "default_count")?.code).toBe("PRIOR_DEFAULTS");
    expect(a.reasonCodes.find((r) => r.feature === "collateral_ratio")?.code).toBe("COLLATERALIZED");
  });
});

describe("feature extraction", () => {
  it("uses neutral defaults for a thin-file borrower", () => {
    const f = extractBorrowerFeatures({ balanceCents: 0, loans: [], requestData: { amount: 0, duration: 0 } });
    expect(f).toMatchObject({
      repayment_ratio: 0.75,
      default_count: 0,
      repaid_count: 0,
      active_loan_progress: 0.5,
      debt_to_balance_ratio: 0,
      active_loan_count: 0,
      collateral_ratio: 0,
      log_balance: 0,
    });
  });

  it("derives ratios from loan history and the pending request", () => {
    const f = extractBorrowerFeatures({
      balanceCents: 99_900, // $999
      loans: [loan("repaid", 100_000, 110_000), loan("defaulted", 50_000), loan("funded", 100_000, 55_000)],
      requestData: { amount: 2_000, duration: 6, collateral: 500 },
    });
    expect(f.repayment_ratio).toBe(0.5);
    expect(f.default_count).toBe(1);
    expect(f.repaid_count).toBe(1);
    expect(f.active_loan_count).toBe(1);
    expect(f.active_loan_progress).toBeCloseTo(0.5, 10); // 55,000 / 110,000 due
    expect(f.debt_to_balance_ratio).toBeCloseTo(2, 10); // 2,000 / (999 + 1)
    expect(f.collateral_ratio).toBe(0.25);
    expect(f.log_balance).toBeCloseTo(Math.log1p(999), 10);
  });
});
