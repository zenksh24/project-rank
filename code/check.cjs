'use strict';
const assert=require('node:assert/strict');
const {read,fs,path}=require('./io.cjs');
const {repository}=require('./evidence.cjs');
const {plan}=require('./planner.cjs');
const {auditor,decode}=require('./verify.cjs');
const get=repository(),audit=auditor();
const samples=read('sample_marketing_requests.csv'),worked=read('sample_output.csv').map(decode);
const canonical=a=>a.map(z=>[z.scope.scope_id,z.ad_variant_id,z.allocation_usd].join('/')).sort();
let matched=0;
for(const q of samples){
  const expected=worked.find(w=>w.case_id===q.case_id);
  const {answer}=plan(get(q));
  assert.deepEqual(canonical(answer.allocations_json),canonical(expected.allocations_json),q.case_id);
  assert.equal(answer.unallocated_budget_usd,expected.unallocated_budget_usd);
  matched++;
}
const cases=read('marketing_requests.csv').map(q=>({q,...plan(get(q))}));
const tests=[];
function mutate(label,filter,edit){
  const {q,answer:a,trace:t}=structuredClone(cases.find(({q,answer,trace})=>filter(answer,trace,q)));
  assert.deepEqual(audit(q,a,t),[]);
  edit(a,t);
  const errors=audit(q,a,t);
  assert.ok(errors.length,label+' was not caught');
  tests.push('- '+label+' — rejected for '+errors.join(', ')+'.');
}
const funded=a=>a.allocations_json.length>0;
mutate('Overspend',funded,a=>a.allocations_json[0].allocation_usd+=100);
mutate('Unsupported scope',funded,a=>a.allocations_json[0].scope.scope_id='nonexistent');
mutate('Altered cutoff',funded,(a,t)=>t.as_of='2099-01-01');
mutate('Missing evidence',funded,a=>a.evidence_refs_json=[]);
mutate('Wrong settled count',funded,a=>a.decision_metrics_json[0].qualifying_outcomes=987654);
mutate('Flipped limit check',funded,a=>{const s=a.decision_metrics_json[0].secondary;s.meets_limit=!s.meets_limit});
mutate('Missing arm',a=>a.comparisons_json.some(v=>v.status==='analyzed'),a=>a.comparisons_json[0].arms.pop());
mutate('CTA difference marked fixed',a=>a.comparisons_json.some(v=>v.status==='analyzed'&&v.varied.some(z=>z.includes('CTA from'))),a=>a.comparisons_json[0].held_fixed.push('CTA'));
mutate('Incorrect test fee',(a,t,q)=>q.question.includes('of media per arm'),a=>a.comparisons_json.at(-1).estimated_cost_usd++);
mutate('Incorrect test readout',a=>a.comparisons_json.some(v=>v.result_date&&!v.alternatives),a=>a.comparisons_json.at(-1).result_date='2099-01-01');
mutate('Out-of-window frame',(a,t)=>t.retrieved.some(v=>v.media.window),(a,t)=>t.retrieved.find(v=>v.media.window).media.observations.push('99999s impossible frame'));
mutate('Lowered objective with idle funds',a=>funded(a)&&a.allocations_json[0].allocation_usd>1,(a,t)=>{
  const z=a.allocations_json[0];z.allocation_usd--;a.unallocated_budget_usd++;
  t.candidates.find(c=>c.key===z.scope.scope_id+'/'+z.ad_variant_id).allocation--;
});
const report=['# Regression and mutation checks','',matched+' of '+samples.length+' sample requests matched every funded ad, scope, allocation and remaining balance. This check uses the worked plans only in the test process. It does not grade free text.','',
  'Every mutation below was applied to a fresh in-memory copy after the original passed. The submission file stays untouched.','',...tests,''].join('\n');
fs.mkdirSync(path.join(__dirname,'evaluation'),{recursive:true});
fs.writeFileSync(path.join(__dirname,'evaluation','checks.md'),report);
console.log(report);
