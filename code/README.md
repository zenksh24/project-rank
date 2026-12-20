# Project Rank

A local campaign planner for the December Orchestrate data. Each request gets a separate budget and evidence cutoff.

## Reproduce a run

Use Node.js 24 with its built-in SQLite module. The reference run used Node 24.18.1. There are no packages to install, API keys to set or model prompts to retrieve.

1. Get the [official challenge inputs](https://github.com/interviewstreet/hackerrank-orchestrate-december26/tree/44cc3a7d4938176de59dc28420d9ce95839f380a). Keep the supplied `dataset/` directory intact, including `media/`, the campaign briefs and all eight SQLite files.
2. Extract the contents of the solution archive directly into `code/` beside `dataset/`. If using the solution repository, put the official dataset next to its existing `code/`.
3. Run this command from the project root.

```sh
node code/main.cjs
```

This regenerates `output.csv`, `code/evaluation/traces.jsonl`, `code/evaluation/evaluation.md` and `code/evaluation/usage_report.md`. The process exits unsuccessfully if the evaluator flags a request. Use `node code/verify.cjs` to recheck an existing CSV against its traces. Run `node code/check.cjs` to reproduce the sample allocation checks and the deliberate error tests in `evaluation/checks.md`. To point at another copy of the inputs, set the environment variable `CAMPAIGN_DATA` to an absolute path to that dataset directory. The output stays one directory above the program.

The programmatic entry point is `require('./code/main.cjs').predict(requestRows)`. Each return item contains the answer and its trace. The sample file is read only by the regression tests. No result rows are edited after generation.

## Test funding limits without the dataset

From the repository root, run this command with Node.js 24.

```sh
node --test code/guardrails.test.cjs
```

The tests call the planner with one eligible placement and a $100 budget. With a 12% limit, eight settled misroutes plus four unresolved cases out of 100 allow funding when the client explicitly asks for a worst-case check. A fifth unresolved case blocks funding. Without that instruction, pending results keep the budget on hold.

The tests check the allocated and unallocated dollars as well as the reported rate. They also cover missing reports, a zero denominator, and a rate of 12.001% that displays as 12%.

With the full dataset in place, run `npm --prefix code test` to run these tests followed by the sample and mutation checks.

## How the planner decides

- **Retrieval** — The program reads each brief, joins requests to scopes and ads to deliveries, and follows each delivery to its own reports. Explicit reference deliveries can be read outside the buying scope. Each source must have been published by the cutoff. Ad limits also have to be effective. Later signed reconciliations supersede earlier counts for the same event. Dashboard counts never substitute for a required signed reconciliation.
- **Performance** — The success event determines the outcome count. Pending reports retain nulls. Confirmed zero remains zero and cost per outcome is undefined. The planner checks guardrails using unrounded counts before formatting. It sums numerators and denominators across eligible deliveries within an arm, excludes out-of-scope refill batches, checks the assignment audit and identifies differences in the actual button, language, copy and served media.
- **Budget** — For divisible placements the agent uses observed outcomes or net contribution per dollar to allocate the highest-return supported spend first. It enforces both scope and ad ceilings, shared caps and minimum outcome counts. For fixed quotes it compares whole projected counts and contributions after credits. For overlapping bundles it enumerates the feasible combinations and tests combined and local limits separately. Rejected options leave cash open.
- **Creative evidence** — During development the source stills and sampled video frames were reviewed visually. The compact observation cache in `observations.json` contains descriptions of visible features, keyed by SHA-256 of the original bytes, with video timestamps in milliseconds. It contains no campaign decisions, predicted labels, case IDs or allocations. The runtime reads local assets, checks their signatures and content hashes, and filters observations to recorded playback segments. It matches sign-off language to the remaining observations, catalog copy and CTA. Gallery order is preserved. The cache does not cover every frame. New assets require fresh observations for visual claims. Copy remains available when a visual observation is missing.
- **Tests** — The comparison tool distinguishes the whole treatment from an isolated edit, checks peer definitions and windows, and prices future tests from the remaining balance. A day-zero schedule adds whole delivery days and then review days. Test budgets are separate from rollout allocations.
- **Evaluation** — A separate pass reads the serialized submission and traces, reopens the source tables and checks the cutoff, outcome math, active limits, spend ranking, trial populations, controls, asset identity, time windows, feasibility and trace digest. It uses the agent’s creative eligibility assessment. A pass does not guarantee that a visual interpretation or suggested edit is correct. No private answer key was used.

## Reproducibility and scope

The prediction run is deterministic on the pinned data and runtime. There are no model charges or random seeds. The implementation uses the supplied archive’s schemas and phrase patterns. New wording, different contracts or unfamiliar media require review. Limits in individual decisions take priority over general campaign guidance. The report measures execution costs for prediction and excludes development work.

The archive includes one JSONL trace per scored request. The file records selected report IDs, media hashes, candidate scores, blocking conditions, allocation amounts, comparisons and a SHA-256 digest of the answer object. Development conversations belong in the separate transcript archive.
