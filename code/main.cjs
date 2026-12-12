'use strict';
const {fs,path,read,root}=require('./io.cjs');
const {repository,digest}=require('./evidence.cjs');
const {plan}=require('./planner.cjs');
const {verify,columns}=require('./verify.cjs');

function predict(requests,lookup=repository()){
  return requests.map(q=>plan(lookup(q)));
}
function csvCell(v){
  const s=typeof v==='object'?JSON.stringify(v):String(v);
  return /[",\r\n]/.test(s)?'"'+s.replaceAll('"','""')+'"':s;
}
function run(){
  const requests=read('marketing_requests.csv');
  const results=predict(requests);
  const csv=[columns.join(','),...results.map(({answer})=>columns.map(c=>csvCell(answer[c])).join(','))].join('\n')+'\n';
  const output=path.join(root,'output.csv');
  const folder=path.join(__dirname,'evaluation');
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(output,csv);
  const traces=path.join(folder,'traces.jsonl');
  fs.writeFileSync(traces,results.map(({trace,answer})=>JSON.stringify({...trace,output_sha256:digest(JSON.stringify(answer))})).join('\n')+'\n');
  const usage=[
    '# Run usage and cost','',
    'The campaign agent and evaluator ran locally with deterministic rules. No model API was called. The runtime reads visual observations indexed by media content. This accounting covers the prediction run only. Development and the review of source imagery are excluded.','',
    '| Provider | Model | Calls | Input tokens | Output tokens | Total tokens | Estimated cost (USD) |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    '| None | None | 0 | 0 | 0 | 0 | $0.00 |',
    '| Total | All | 0 | 0 | 0 | 0 | $0.00 |','',
    'Across '+requests.length+' requests, the average was 0 tokens and $0.00 per request. Local compute costs are excluded.','',
    'Output SHA-256: '+digest(csv),''
  ].join('\n');
  fs.writeFileSync(path.join(folder,'usage_report.md'),usage);
  const report=verify(output,traces,folder);
  console.log(JSON.stringify({requests:results.length,allocations:results.reduce((n,r)=>n+r.answer.allocations_json.length,0),sha256:digest(csv),...report}));
  if(report.failed)process.exitCode=1;
}
if(require.main===module)run();
module.exports={predict,run};
