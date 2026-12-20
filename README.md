# Project Rank

Project Rank recommends which ads to fund, where to run them and how much of each campaign budget to leave unallocated. It evaluates evidence available on the decision date, including qualifying outcomes, client limits, creative approvals and completed experiments.

The project uses the [December 2026 HackerRank Orchestrate challenge](https://github.com/interviewstreet/hackerrank-orchestrate-december26/tree/44cc3a7d4938176de59dc28420d9ce95839f380a). Predictions run locally with Node.js 24 and its built-in SQLite module. No API key or package installation is required.

## Try the campaign planner

[Open the live demo](https://project-rank-nine.vercel.app/) to explore five sample campaigns in your browser. No setup or ad account is needed. The demo simulates spending with synthetic data.

1. Select **IKEA** and click **Reset**. The dresser safety kit campaign has a $166 budget and a 12% kit rejection limit.
2. Open the **Tipping dresser** placement in New York City. Its 14.29% rejection rate exceeds the limit, so it receives $0. The two other placements receive $115 in total, leaving $51 unallocated.
3. Raise the rejection limit to **18%**. The New York City placement now receives $99 and Chicago receives $67. The full budget is allocated, leaving no money for the proposed $50 A/B test.

Choose **Export CSV** to download the current scenario. The local run below generates the full set of 500 campaign plans.

## Run

1. Copy the complete `dataset/` directory from the linked challenge snapshot into this repository beside `code/`. Include the original media, briefs and SQLite files.
2. Run the planner and its checks from the repository root.

```sh
node code/main.cjs
node code/check.cjs
```

The first command generates `output.csv` and the per-request traces, verdicts and usage report in `code/evaluation/`. The second compares allocations with the worked examples and checks whether the evaluator rejects intentionally corrupted plans. To recheck the existing output, run `node code/verify.cjs`.

## Local validation

| Check | Result |
| --- | --- |
| Scored requests evaluated | 500 across 30 campaigns |
| Allocation decisions | 584 placements funded, 4 requests fully held |
| Worked examples | 37 of 37 matched on ad, scope, spend and remaining budget |
| Deliberately corrupted plans | 12 of 12 rejected |
| Clean reproduction | Identical predictions, traces and reports |

These results describe the local checks. HackerRank determines the competition score. The evaluator shares the planner’s visual evidence, so a passing check cannot independently confirm every media interpretation.

## Implementation

- [Evidence retrieval](code/evidence.cjs) joins reports at the decision cutoff and filters observations to the served playback window.
- [Budget planner](code/planner.cjs) compares eligible alternatives and handles caps, fixed bookings, pending evidence and contribution after incentives.
- [Comparison tools](code/tests.cjs) review A/B assignments, benchmarks and the cost and timing of proposed tests.
- [Evaluator](code/verify.cjs) reads the generated plans and traces against the source data. [Regression tests](code/check.cjs) check the worked examples and deliberate errors.

See the [implementation guide](code/README.md) for the prediction API, assumptions and limits of the media observation cache. The dataset, generated results and development transcript stay outside this repository.
