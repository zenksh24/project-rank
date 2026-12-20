'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { plan } = require('./planner.cjs');

// A single eligible placement can take the whole budget. Only the secondary
// report and the client's instructions vary between scenarios.
function decide(report, question = 'Allocate the remaining budget.') {
  const q = {
    case_id: 'case_limit', campaign_id: 'campaign_limit', as_of: '2026-01-20',
    budget_usd: '100', objective: 'cost_per_outcome', success_event: 'orders',
    secondary_metric: 'misroute_rate', secondary_operator: '<=',
    secondary_limit_pct: '12', question
  };
  const s = { scope_id: 'scope_test', region: 'Chicago', os: 'iOS', channel: 'feed' };
  const o = { report_id: 'outcome', stage: 'outcome', event: 'orders', count: 20 };
  const b = report && { report_id: 'audit', metric: q.secondary_metric, ...report };
  const row = {
    id: 'delivery_test', ok: true, s, o, b, or: [o], sr: b ? [b] : [],
    a: { ad_id: 'ad_test', ad_copy: 'Order for pickup.' },
    d: { spend_usd: 50, delivery_date: '2026-01-10', impressions: 500, clicks: 60 },
    media: { format: 'text only', observations: [] }, segments: [], f: []
  };
  const brief = { file: 'sample.md', body: '# Pickup orders' };
  return plan({ q, brief, scopes: [s], rows: [row] }).answer;
}

function checkFunding(answer, expectedPass) {
  const secondary = answer.decision_metrics_json[0].secondary;
  assert.equal(secondary.meets_limit, expectedPass);
  const funded = expectedPass === true;
  assert.equal(answer.allocations_json.length, funded ? 1 : 0);
  if (funded) assert.equal(answer.allocations_json[0].allocation_usd, 100);
  assert.equal(answer.unallocated_budget_usd, funded ? 0 : 100);
  return secondary;
}

test('the settled rate can equal the inclusive limit', () => {
  checkFunding(decide({ numerator: 12, denominator: 100 }), true);
});

test('a rate displayed as 12% can still be over the limit', () => {
  const answer = decide({ numerator: 12001, denominator: 100000 });
  assert.equal(checkFunding(answer, false).value, 12);
});

test('missing reports and zero denominators cannot authorize spend', () => {
  checkFunding(decide(null), null);
  checkFunding(decide({ numerator: 0, denominator: 0 }), null);
});

const pending = { numerator: null, denominator: 100 };

test('pending outcomes require an explicit worst-case request', () => {
  const answer = decide(pending, 'The audit records 8 misroutes. 96 have been adjudicated.');
  const metric = checkFunding(answer, null);
  assert.equal(metric.status, 'pending');
  assert.equal(metric.value, null);
});

test('eight settled failures plus four unresolved cases exactly meet the limit', () => {
  const answer = decide(pending,
    'Check the worst-case rate. The audit records 8 misroutes. 96 have been adjudicated.');
  const metric = checkFunding(answer, true);
  assert.equal(metric.status, 'pending');
  assert.equal(metric.value, null);
  assert.equal(metric.unresolved, 4);
  assert.equal(metric.best_case_pct, 8);
  assert.equal(metric.worst_case_pct, 12);
  assert.equal(metric.max_additional_misroutes, 4);
});

test('one additional unresolved case blocks the entire placement', () => {
  const answer = decide(pending,
    'Check the worst-case rate. The audit records 8 misroutes. 95 have been adjudicated.');
  assert.equal(checkFunding(answer, false).worst_case_pct, 13);
});

test('unresolved cases alone can exceed the limit', () => {
  const answer = decide(pending,
    'Check the worst-case rate. The audit records 0 misroutes. 87 have been adjudicated.');
  assert.equal(checkFunding(answer, false).worst_case_pct, 13);
});
