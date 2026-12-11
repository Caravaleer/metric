#!/usr/bin/env python3
"""
Metric credit-risk model: training and evaluation pipeline.

IMPORTANT: the training data is SYNTHETIC. Metric has no production loan
history, so this script simulates borrowers from a documented generative model
(see `simulate_borrowers`). The metrics it reports describe how well a
logistic regression recovers that simulated process; they say nothing about
performance on real borrowers.

Pipeline
  1. Simulate N_BORROWERS borrowers with a fixed seed.
  2. Compute the same 8 features that `src/lib/risk-engine.ts` computes at
     inference time.
  3. Stratified 80/20 train/holdout split. The holdout is not used for any
     fitting or model selection.
  3b. Sign-constrained feature selection on the training split: a feature
     whose fitted weight contradicts its expected risk direction is dropped
     and the model refit, so every reason code points the right way.
  4. 5-fold stratified CV on the training split (scaler fit inside each fold).
  5. Platt calibration fit on the out-of-fold logits from step 4.
  6. Final scaler + logistic regression fit on the full training split.
  7. Holdout evaluation using exactly the inference math the TypeScript
     engine uses.

Outputs (both are overwritten; the run is deterministic for a given
numpy/scikit-learn version):
  - src/lib/risk_model_artifact.json   model parameters + metrics for TS inference
  - ml/evaluation_report.md            human-readable evaluation report

Usage:
  pip install -r ml/requirements.txt
  python ml/train_risk_model.py
"""

from __future__ import annotations

import json
import platform
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import sklearn
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    brier_score_loss,
    confusion_matrix,
    f1_score,
    log_loss,
    precision_score,
    recall_score,
    roc_auc_score,
)
from sklearn.model_selection import StratifiedKFold, train_test_split
from sklearn.preprocessing import StandardScaler

SEED = 42
N_BORROWERS = 5000
CV_FOLDS = 5
HOLDOUT_FRACTION = 0.20
DECISION_THRESHOLD = 0.5
MODEL_VERSION = "metric-risk-lr-v2"

FEATURE_NAMES: List[str] = [
    "repayment_ratio",
    "default_count",
    "repaid_count",
    "active_loan_progress",
    "debt_to_balance_ratio",
    "active_loan_count",
    "collateral_ratio",
    "log_balance",
]

# Direction each feature should push default risk (+1 raises risk, -1 lowers
# it). Features whose fitted weight has the opposite sign are dropped during
# selection (training split only).
EXPECTED_SIGNS: Dict[str, int] = {
    "repayment_ratio": -1,
    "default_count": 1,
    "repaid_count": -1,
    "active_loan_progress": -1,
    "debt_to_balance_ratio": 1,
    "active_loan_count": 1,
    "collateral_ratio": -1,
    "log_balance": -1,
}

# --- Generative assumptions (fixed before training; not tuned to a metric) ---
# Base default log-odds: logit(0.12). A 12% base rate is in the range of
# published charge-off rates for unsecured consumer P2P loans.
BASE_LOGIT = float(np.log(0.12 / 0.88))
# Latent creditworthiness (unobserved, standard normal) effect on log-odds of
# defaulting on any given loan, past or current.
LATENT_EFFECT = -1.0
# Current-loan risk drivers (log-odds per unit).
LEVERAGE_EFFECT = 0.5  # per unit of log(1 + requested / balance)
ACTIVE_LOAN_EFFECT = 0.2  # per concurrent active loan
COLLATERAL_EFFECT = -0.7  # per unit collateral / principal
# Thin-file defaults used by the TS feature extractor.
THIN_FILE_REPAYMENT_RATIO = 0.75
NO_ACTIVE_LOAN_PROGRESS = 0.5


def sigmoid(z: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(z, -500.0, 500.0)))


def simulate_borrowers(n: int, seed: int) -> Tuple[np.ndarray, np.ndarray]:
    """
    Simulates `n` borrowers and the outcome of one new loan each.

    Every borrower has a latent creditworthiness `h ~ N(0, 1)` that the model
    never sees. Observable history is generated from `h`, so the features are
    noisy proxies for it:
      - closed loans ~ Poisson(2); each closed loan defaulted with
        probability sigmoid(BASE_LOGIT + LATENT_EFFECT * h)
      - active loans ~ Poisson(0.8); repayment progress = sigmoid(N(0.4h, 1))
      - wallet balance ~ LogNormal(7.5 + 0.6h, 1.0) dollars (median ~ $1.8k)
      - requested amount ~ LogNormal(7.6, 0.8), clipped to [$100, $50,000]
      - 40% of requests post collateral, ratio ~ U(0.1, 1.0)
    The new loan defaults with probability
      sigmoid(BASE_LOGIT + LATENT_EFFECT * h
              + LEVERAGE_EFFECT * log(1 + requested / balance)
              + ACTIVE_LOAN_EFFECT * active_loans
              + COLLATERAL_EFFECT * collateral_ratio).
    Returns (X, y) with y = 1 for default.
    """
    rng = np.random.default_rng(seed)
    h = rng.normal(0.0, 1.0, size=n)

    closed_loans = rng.poisson(2.0, size=n)
    p_past_default = sigmoid(BASE_LOGIT + LATENT_EFFECT * h)
    default_count = rng.binomial(closed_loans, p_past_default)
    repaid_count = closed_loans - default_count
    repayment_ratio = np.where(
        closed_loans > 0,
        repaid_count / np.maximum(closed_loans, 1),
        THIN_FILE_REPAYMENT_RATIO,
    )

    active_loan_count = rng.poisson(0.8, size=n)
    progress = sigmoid(rng.normal(0.4 * h, 1.0))
    active_loan_progress = np.where(active_loan_count > 0, progress, NO_ACTIVE_LOAN_PROGRESS)

    balance = np.exp(rng.normal(7.5 + 0.6 * h, 1.0))
    requested = np.clip(np.exp(rng.normal(7.6, 0.8, size=n)), 100.0, 50_000.0)
    has_collateral = rng.random(n) < 0.4
    collateral_ratio = np.where(has_collateral, rng.uniform(0.1, 1.0, size=n), 0.0)

    # Features exactly as src/lib/risk-engine.ts computes them.
    debt_to_balance_ratio = np.clip(requested / (balance + 1.0), 0.0, 5.0)
    log_balance = np.log1p(balance)

    X = np.column_stack(
        [
            repayment_ratio,
            default_count.astype(float),
            repaid_count.astype(float),
            active_loan_progress,
            debt_to_balance_ratio,
            active_loan_count.astype(float),
            collateral_ratio,
            log_balance,
        ]
    )

    true_logit = (
        BASE_LOGIT
        + LATENT_EFFECT * h
        + LEVERAGE_EFFECT * np.log1p(requested / balance)
        + ACTIVE_LOAN_EFFECT * active_loan_count
        + COLLATERAL_EFFECT * collateral_ratio
    )
    y = (rng.random(n) < sigmoid(true_logit)).astype(int)
    return X, y


def expected_calibration_error(y_true: np.ndarray, y_prob: np.ndarray, n_bins: int = 10) -> float:
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    for i in range(n_bins):
        upper = y_prob <= edges[i + 1] if i == n_bins - 1 else y_prob < edges[i + 1]
        mask = (y_prob >= edges[i]) & upper
        if mask.any():
            ece += mask.mean() * abs(y_true[mask].mean() - y_prob[mask].mean())
    return float(ece)


def calibration_table(y_true: np.ndarray, y_prob: np.ndarray, n_bins: int = 10) -> List[Dict[str, float]]:
    """Equal-count bins of predicted probability: mean predicted vs observed rate."""
    order = np.argsort(y_prob)
    rows = []
    for chunk in np.array_split(order, n_bins):
        rows.append(
            {
                "count": int(len(chunk)),
                "meanPredicted": round(float(y_prob[chunk].mean()), 4),
                "observedRate": round(float(y_true[chunk].mean()), 4),
            }
        )
    return rows


def fit_logreg(X: np.ndarray, y: np.ndarray) -> LogisticRegression:
    clf = LogisticRegression(C=1.0, solver="lbfgs", max_iter=1000)
    clf.fit(X, y)
    return clf


def select_sign_consistent_features(X: np.ndarray, y: np.ndarray) -> Tuple[List[int], List[Dict[str, object]]]:
    """
    Backward elimination on sign: fit on all remaining features, drop the
    feature with the largest wrong-signed standardized weight, repeat until
    every weight has its expected sign. Uses the training split only.
    """
    keep = list(range(len(FEATURE_NAMES)))
    dropped: List[Dict[str, object]] = []
    while True:
        scaler = StandardScaler().fit(X[:, keep])
        w = fit_logreg(scaler.transform(X[:, keep]), y).coef_[0]
        wrong = [
            (abs(w[j]), j) for j, idx in enumerate(keep)
            if np.sign(w[j]) != EXPECTED_SIGNS[FEATURE_NAMES[idx]]
        ]
        if not wrong:
            return keep, dropped
        _, j = max(wrong)
        dropped.append({"feature": FEATURE_NAMES[keep[j]], "fittedWeight": round(float(w[j]), 6)})
        keep.pop(j)


def train_and_evaluate() -> Dict[str, object]:
    X_all, y = simulate_borrowers(N_BORROWERS, SEED)
    X_train_all, X_test_all, y_train, y_test = train_test_split(
        X_all, y, test_size=HOLDOUT_FRACTION, stratify=y, random_state=SEED
    )
    keep, dropped = select_sign_consistent_features(X_train_all, y_train)
    feature_names = [FEATURE_NAMES[i] for i in keep]
    X_train, X_test = X_train_all[:, keep], X_test_all[:, keep]

    # Cross-validation on the training split only.
    skf = StratifiedKFold(n_splits=CV_FOLDS, shuffle=True, random_state=SEED)
    cv_acc, cv_auc, cv_brier = [], [], []
    oof_logits = np.zeros(len(y_train))
    for tr, va in skf.split(X_train, y_train):
        scaler = StandardScaler().fit(X_train[tr])
        clf = fit_logreg(scaler.transform(X_train[tr]), y_train[tr])
        logits = clf.decision_function(scaler.transform(X_train[va]))
        oof_logits[va] = logits
        probs = sigmoid(logits)
        cv_acc.append(accuracy_score(y_train[va], probs >= DECISION_THRESHOLD))
        cv_auc.append(roc_auc_score(y_train[va], probs))
        cv_brier.append(brier_score_loss(y_train[va], probs))

    # Platt scaling on out-of-fold logits (effectively unregularised).
    platt = LogisticRegression(C=1e6, solver="lbfgs", max_iter=1000)
    platt.fit(oof_logits.reshape(-1, 1), y_train)
    platt_slope = float(platt.coef_[0, 0])
    platt_intercept = float(platt.intercept_[0])

    # Final model on the full training split.
    scaler = StandardScaler().fit(X_train)
    clf = fit_logreg(scaler.transform(X_train), y_train)
    weights = clf.coef_[0].astype(float)
    intercept = float(clf.intercept_[0])
    means = scaler.mean_.astype(float)
    stds = scaler.scale_.astype(float)

    # Holdout evaluation with the same math as risk-engine.ts.
    raw_logits = ((X_test - means) / stds) @ weights + intercept
    p_uncal = sigmoid(raw_logits)
    p_cal = sigmoid(platt_slope * raw_logits + platt_intercept)
    preds = (p_cal >= DECISION_THRESHOLD).astype(int)
    tn, fp, fn, tp = (int(v) for v in confusion_matrix(y_test, preds, labels=[0, 1]).ravel())

    prevalence_test = float(y_test.mean())
    majority_baseline = max(prevalence_test, 1.0 - prevalence_test)

    sign_audit = []
    for name, w in zip(feature_names, weights):
        learned = int(np.sign(w))
        sign_audit.append(
            {"feature": name, "expectedSign": EXPECTED_SIGNS[name], "learnedSign": learned,
             "matches": learned == EXPECTED_SIGNS[name]}
        )

    return {
        "modelVersion": MODEL_VERSION,
        "algorithm": "logistic_regression_platt_calibrated",
        "trainingData": {
            "source": "synthetic",
            "description": "Simulated borrowers from the generative model in ml/train_risk_model.py. Not real loan data.",
            "seed": SEED,
            "totalSamples": int(len(y)),
            "trainSamples": int(len(y_train)),
            "holdoutSamples": int(len(y_test)),
            "defaultPrevalence": round(float(y.mean()), 4),
            "cvFolds": CV_FOLDS,
        },
        "environment": {
            "python": platform.python_version(),
            "numpy": np.__version__,
            "scikitLearn": sklearn.__version__,
        },
        "featureNames": feature_names,
        "droppedFeatures": dropped,
        "scaler": {
            "means": [round(float(v), 8) for v in means],
            "stds": [round(float(v), 8) for v in stds],
        },
        "model": {
            "weights": [round(float(v), 8) for v in weights],
            "intercept": round(intercept, 8),
        },
        "calibration": {
            "method": "platt_out_of_fold",
            "slope": round(platt_slope, 8),
            "intercept": round(platt_intercept, 8),
        },
        "scoreMapping": {
            "minScore": 300,
            "maxScore": 850,
            "lowRiskThreshold": 750,
            "mediumRiskThreshold": 600,
        },
        "metrics": {
            "decisionThreshold": DECISION_THRESHOLD,
            "cvAccuracyMean": round(float(np.mean(cv_acc)), 4),
            "cvAccuracyStd": round(float(np.std(cv_acc)), 4),
            "cvRocAucMean": round(float(np.mean(cv_auc)), 4),
            "cvRocAucStd": round(float(np.std(cv_auc)), 4),
            "cvBrierMean": round(float(np.mean(cv_brier)), 4),
            "holdoutAccuracy": round(float(accuracy_score(y_test, preds)), 4),
            "holdoutMajorityClassAccuracy": round(majority_baseline, 4),
            "holdoutPrecision": round(float(precision_score(y_test, preds, zero_division=0)), 4),
            "holdoutRecall": round(float(recall_score(y_test, preds, zero_division=0)), 4),
            "holdoutF1": round(float(f1_score(y_test, preds, zero_division=0)), 4),
            "holdoutRocAuc": round(float(roc_auc_score(y_test, p_cal)), 4),
            "holdoutAveragePrecision": round(float(average_precision_score(y_test, p_cal)), 4),
            "holdoutLogLoss": round(float(log_loss(y_test, p_cal)), 4),
            "holdoutBrier": round(float(brier_score_loss(y_test, p_cal)), 4),
            "holdoutBrierUncalibrated": round(float(brier_score_loss(y_test, p_uncal)), 4),
            "holdoutBrierPrevalenceOnly": round(float(brier_score_loss(y_test, np.full(len(y_test), float(y_train.mean())))), 4),
            "holdoutEce": round(expected_calibration_error(y_test, p_cal), 4),
            "confusionMatrix": {"tn": tn, "fp": fp, "fn": fn, "tp": tp},
            "calibrationTable": calibration_table(y_test, p_cal),
        },
        "signAudit": sign_audit,
    }


def pct(x: float) -> str:
    return f"{x * 100:.2f}%"


def write_report(a: Dict[str, object], path: Path) -> None:
    td = a["trainingData"]  # type: ignore[index]
    m = a["metrics"]  # type: ignore[index]
    cm = m["confusionMatrix"]
    cal = a["calibration"]  # type: ignore[index]
    env = a["environment"]  # type: ignore[index]
    weights = a["model"]["weights"]  # type: ignore[index]
    means = a["scaler"]["means"]  # type: ignore[index]
    stds = a["scaler"]["stds"]  # type: ignore[index]

    coef_rows = "\n".join(
        f"| `{s['feature']}` | {mu:.4f} | {sd:.4f} | {w:+.4f} | {'+' if s['expectedSign'] > 0 else '-'} | {'yes' if s['matches'] else '**no**'} |"
        for s, mu, sd, w in zip(a["signAudit"], means, stds, weights)  # type: ignore[arg-type]
    )
    cal_rows = "\n".join(
        f"| {i + 1} | {row['count']} | {row['meanPredicted']:.4f} | {row['observedRate']:.4f} |"
        for i, row in enumerate(m["calibrationTable"])
    )
    mismatches = [s["feature"] for s in a["signAudit"] if not s["matches"]]  # type: ignore[union-attr]
    dropped = a["droppedFeatures"]  # type: ignore[index]
    sign_note = (
        "All weights in the final model have the expected sign."
        if not mismatches
        else "Weights with an unexpected sign: " + ", ".join(f"`{f}`" for f in mismatches) + "."
    )
    dropped_note = (
        "No features were dropped by sign-constrained selection."
        if not dropped
        else "Dropped by sign-constrained selection on the training split (fitted weight had the wrong sign, "
        "so its reason code would have pointed the wrong way): "
        + ", ".join(f"`{d['feature']}` (weight {d['fittedWeight']:+.4f})" for d in dropped)  # type: ignore[index]
        + ". The inference engine still computes the feature but the artifact gives it no weight."
    )
    specificity = cm["tn"] / max(cm["tn"] + cm["fp"], 1)

    report = f"""# Credit risk model: evaluation report

> **The training and evaluation data are synthetic.** Metric has no production
> loan history. The borrowers below were simulated by `simulate_borrowers` in
> `ml/train_risk_model.py` from assumptions written in that file. These numbers
> measure how well the model recovers that simulated process. They are not
> evidence of performance on real borrowers and should not be quoted as such.

Generated by `python ml/train_risk_model.py` (seed {td['seed']}, Python {env['python']},
numpy {env['numpy']}, scikit-learn {env['scikitLearn']}). Model version `{a['modelVersion']}`.

## Data

| | |
| --- | --- |
| Simulated borrowers | {td['totalSamples']:,} |
| Train / holdout (stratified) | {td['trainSamples']:,} / {td['holdoutSamples']:,} |
| Default prevalence | {pct(td['defaultPrevalence'])} |
| Cross-validation | {td['cvFolds']}-fold stratified, training split only |

The outcome depends on a latent creditworthiness variable the model never
sees; the observable features (history, balance, repayment progress) are noisy
proxies for it. The parameters of the simulation were fixed before training and
were not adjusted to reach any metric.

## Results

| Metric | {td['cvFolds']}-fold CV (train) | Holdout |
| --- | --- | --- |
| Accuracy @ {m['decisionThreshold']} | {pct(m['cvAccuracyMean'])} ± {pct(m['cvAccuracyStd'])} | **{pct(m['holdoutAccuracy'])}** |
| Majority-class baseline accuracy | | {pct(m['holdoutMajorityClassAccuracy'])} |
| ROC-AUC | {m['cvRocAucMean']:.4f} ± {m['cvRocAucStd']:.4f} | **{m['holdoutRocAuc']:.4f}** |
| Average precision (PR-AUC) | | {m['holdoutAveragePrecision']:.4f} |
| Precision (default class) | | {m['holdoutPrecision']:.4f} |
| Recall (default class) | | {m['holdoutRecall']:.4f} |
| F1 (default class) | | {m['holdoutF1']:.4f} |
| Log loss | | {m['holdoutLogLoss']:.4f} |
| Brier score | {m['cvBrierMean']:.4f} (uncalibrated) | {m['holdoutBrier']:.4f} (uncalibrated {m['holdoutBrierUncalibrated']:.4f}) |
| Brier score, predicting prevalence only | | {m['holdoutBrierPrevalenceOnly']:.4f} |
| Expected calibration error (10 bins) | | {m['holdoutEce']:.4f} |

Accuracy should be read against the majority-class baseline: with a default
rate of {pct(td['defaultPrevalence'])}, a model that always predicts "no default"
is already {pct(m['holdoutMajorityClassAccuracy'])} accurate on the holdout. ROC-AUC, average
precision, and the Brier score (compared with the prevalence-only Brier score)
are the more informative measures of ranking and probability quality here.

### Holdout confusion matrix (threshold {m['decisionThreshold']})

| | Predicted no default | Predicted default |
| --- | --- | --- |
| Actual no default | TN = {cm['tn']} | FP = {cm['fp']} |
| Actual default | FN = {cm['fn']} | TP = {cm['tp']} |

Specificity {pct(specificity)}, recall {pct(m['holdoutRecall'])}. The 0.5 threshold is
only used for these classification metrics; the application uses the
calibrated probability to set the score and pricing tier.

### Calibration (holdout, 10 equal-count bins)

| Bin | n | Mean predicted P(default) | Observed default rate |
| --- | --- | --- | --- |
{cal_rows}

Platt scaling was fit on out-of-fold logits from the training split:
`P(default) = sigmoid({cal['slope']:.6f} * raw_logit {'-' if cal['intercept'] < 0 else '+'} {abs(cal['intercept']):.6f})`.

## Model

Standardized logistic regression (L2, C = 1.0). Weights are per standard
deviation of the feature.

| Feature | Train mean | Train std | Weight | Expected direction | Sign as expected |
| --- | --- | --- | --- | --- | --- |
{coef_rows}

Intercept: {a['model']['intercept']:+.6f}. {sign_note}

{dropped_note}

Score mapping used by `src/lib/risk-engine.ts`:
`score = clamp(round(850 - 550 * P(default)), 300, 850)`; tiers LOW >= 750,
MEDIUM >= 600, otherwise HIGH.

## Limitations

- Synthetic data. Real borrower behaviour will differ; the model must be
  retrained and re-evaluated on real outcomes before its scores are used for
  credit decisions.
- The simulated default probability is a logistic function of the latent
  variable and the loan terms, which suits logistic regression. Results on
  real data are likely to be worse.
- No protected attributes exist in the data, so disparate impact cannot be
  measured here. See `docs/ARCHITECTURE.md` for the fairness checks to run
  once real data is available.

## Reproducing

```bash
pip install -r ml/requirements.txt
python ml/train_risk_model.py
```

This rewrites `src/lib/risk_model_artifact.json` and this report.
"""
    path.write_text(report, encoding="utf-8")


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    artifact_path = repo_root / "src" / "lib" / "risk_model_artifact.json"
    report_path = repo_root / "ml" / "evaluation_report.md"

    artifact = train_and_evaluate()
    artifact_path.write_text(json.dumps(artifact, indent=2) + "\n", encoding="utf-8")
    write_report(artifact, report_path)

    m = artifact["metrics"]  # type: ignore[index]
    td = artifact["trainingData"]  # type: ignore[index]
    print(f"model {artifact['modelVersion']} trained on SYNTHETIC data (n={td['totalSamples']}, prevalence {pct(td['defaultPrevalence'])})")
    print(f"CV accuracy {pct(m['cvAccuracyMean'])} +/- {pct(m['cvAccuracyStd'])}, CV ROC-AUC {m['cvRocAucMean']:.4f}")
    print(
        f"holdout accuracy {pct(m['holdoutAccuracy'])} (majority baseline {pct(m['holdoutMajorityClassAccuracy'])}), "
        f"ROC-AUC {m['holdoutRocAuc']:.4f}, Brier {m['holdoutBrier']:.4f}, ECE {m['holdoutEce']:.4f}"
    )
    for d in artifact["droppedFeatures"]:  # type: ignore[union-attr]
        print(f"dropped {d['feature']} (wrong-signed weight {d['fittedWeight']:+.4f})")
    mismatches = [s["feature"] for s in artifact["signAudit"] if not s["matches"]]  # type: ignore[union-attr]
    if mismatches:
        print(f"WARNING: unexpected weight signs for {', '.join(mismatches)}")
    print(f"wrote {artifact_path}")
    print(f"wrote {report_path}")


if __name__ == "__main__":
    main()
