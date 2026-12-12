'use strict';
const {fs,path,root,read,group,parse,load,data}=require('./io.cjs');
const {digest}=require('./evidence.cjs');
const columns='case_id,allocations_json,unallocated_budget_usd,decision_metrics_json,creative_recommendations_json,comparisons_json,evidence_refs_json,rationale'.split(',');
function decode(row){
  return Object.fromEntries(columns.map(c=>{
    let val=row[c];
    if(c.endsWith('_json')){
      val=JSON.parse(val);
      if(!Array.isArray(val)||val.some(x=>!x||typeof x!=='object'||Array.isArray(x)))throw Error('Expected object array in '+c);
    }else if(c==='unallocated_budget_usd'){
      if(!val.trim()||!Number.isFinite(+val))throw Error('Bad budget');
      val=+val;
    }
    return [c,val];
  }));
}
const sum=(a,f)=>a.reduce((s,v)=>s+f(v),0);
const same=(a,b)=>a===b||(a!=null&&b!=null&&Math.abs(a-b)<=.005001);
const last=(rows,date)=>rows.filter(x=>x.reported_on<=date).sort((a,b)=>a.reported_on.localeCompare(b.reported_on)||String(a.effective_on||'').localeCompare(String(b.effective_on||''))||Number(a.report_id?.split('_')[1])-Number(b.report_id?.split('_')[1])).at(-1);
const table=(rows,k)=>new Map(rows.map(x=>[x[k],x]));
function auditor(){
  const db=load(),scopes=table(db.case_scopes,'scope_id'),ads=table(db.ads,'ad_id'),deliveries=table(db.delivery_report,'delivery_id');
  const outs=group(db.outcome_reports,'delivery_id'),rates=group(db.secondary_reports,'delivery_id'),limits=group(db.ad_limits,'scope_id');
  const segments=table(db.video_segment_metrics,'segment_report_id');
  const reports=table([...db.secondary_reports,...db.outcome_reports],'report_id');
  const mediaHashes=new Map();
  return function audit(q,a,t){
    const errors=[],check=(v,m)=>{if(!v)errors.push(m)};
    const at=q.as_of,cap=+q.budget_usd,cut=+q.secondary_limit_pct;
    const refs=new Set(a.evidence_refs_json.map(z=>z.source_id));
    const retrieved=table(t.retrieved,'delivery');
    const source=db.delivery_report.filter(d=>scopes.get(d.scope_id).case_id===q.case_id&&d.delivery_date<=at);
    check(t.case_id===q.case_id&&t.as_of===at&&db.briefs.get(q.campaign_id)?.file===t.brief&&refs.has(q.campaign_id),'brief or date');
    check(source.every(x=>retrieved.has(x.delivery_id)),'missed delivery');
    const ref=q.question.match(/delivery_\d+/)?.[0];
    if(ref)check(retrieved.has(ref)&&refs.has(ref)&&a.rationale.includes(ref),'missing reference comparison');
    for(const row of t.retrieved){
      const d=deliveries.get(row.delivery);
      check(d&&d.ad_id===row.ad&&d.scope_id===row.scope&&d.delivery_date<=at&&(source.includes(d)||ref===row.delivery),'wrong delivery');
      for(const id of row.reports){
        const r=reports.get(id);
        check(r&&r.delivery_id===row.delivery&&r.reported_on<=at,'report cutoff or linkage');
      }
      for(const id of row.segments){
        const v=segments.get(id);
        check(v&&v.delivery_id===row.delivery&&v.reported_on<=at,'video cutoff');
      }
      const hashes=ads.get(row.ad).media_path.split(/\r?\n/).filter(Boolean).map(file=>{
        if(!mediaHashes.has(file))mediaHashes.set(file,digest(fs.readFileSync(path.join(data,file))));
        return mediaHashes.get(file);
      });
      check(hashes.join()===row.media.hashes.join(),'asset identity');
      if(row.media.window)for(const line of row.media.observations){
        const ms=parseFloat(line)*1000;
        check(row.segments.some(id=>{let s=segments.get(id);return ms>=s.segment_start_ms&&ms<s.segment_end_ms}),'frame outside served window');
      }
    }
    const approved=source.filter(d=>scopes.get(d.scope_id).eligible===1&&ads.get(d.ad_id).ad_source==='campaign'&&ads.get(d.ad_id).campaign_id===q.campaign_id);
    const pairs=group(approved,d=>d.scope_id+'/'+d.ad_id);
    const blocked=new Set(),scores=[],byScope=new Map();
    const bundle=/bundle overlaps/.test(q.question),block=/indivisible|one complete block|full-budget alternatives/.test(q.question);
    const min=+(q.question.match(/at least (\d+) confirmed/)?.[1]||0);
    const booked=new Map();
    for(const line of a.allocations_json){
      const id=line.scope.scope_id,k=id+'/'+line.ad_variant_id,v=line.allocation_usd;
      check(pairs.has(k)&&!booked.has(k),'unapproved or duplicate booking');
      check(Number.isFinite(v)&&v>0,'invalid spend');
      booked.set(k,v);byScope.set(id,(byScope.get(id)||0)+v);
    }
    const total=sum(a.allocations_json,z=>z.allocation_usd);
    check(same(total+a.unallocated_budget_usd,cap)&&a.unallocated_budget_usd>=0,'budget reconciliation');
    for(const [id,v] of byScope)check(v<=(scopes.get(id)?.max_spend_usd??cap),'scope cap');
    const shared=[...q.question.matchAll(/shared cap published and effective on (\S+) \w+ \$(\d+)/gi)].filter(m=>m[1]<=at).sort((a,b)=>a[1].localeCompare(b[1])).at(-1);
    const available=Math.min(cap,shared?Number(shared[2]):cap);
    check(total<=available,'shared budget');
    for(const [k,ds] of pairs){
      const {scope_id:id,ad_id:ad}=ds[0],allocated=booked.get(k)||0;
      const m=a.decision_metrics_json.find(z=>z.ad_variant_id===ad&&z.scope.scope_id===id);
      if(!m){errors.push('missing decision metric');continue}
      const lim=last((limits.get(id)||[]).filter(v=>v.ad_id===ad&&v.effective_on<=at),at);
      const room=Math.min(cap,lim?.max_spend_usd??cap,scopes.get(id).max_spend_usd??cap);
      check(allocated<=room,'ad cap');
      if(lim)check(refs.has(lim.limit_id)&&retrieved.get(ds[0].delivery_id)?.limit===lim.limit_id,'latest clearance');
      const trace=t.candidates.find(x=>x.key===k);
      check(trace&&trace.allocation===allocated,'trace allocation');
      let count=0,num=0,den=0,live=true;
      for(const d of ds){
        const did=d.delivery_id,rec=retrieved.get(did);
        const o=last((outs.get(did)||[]).filter(z=>z.stage==='outcome'&&z.event===q.success_event&&!/Operational dashboard/i.test(z.measurement_definition)),at);
        const s=last((rates.get(did)||[]).filter(z=>z.metric===q.secondary_metric),at);
        if(/zero live-mode/i.test(q.question))live=last(rates.get(did).filter(z=>z.metric==='live_mode_misrouting_rate'),at)?.numerator===0;
        check(rec?.outcome===o?.report_id&&rec?.secondary===s?.report_id,'snapshot selection');
        check([id,ad,did,o?.report_id,s?.report_id].filter(Boolean).every(v=>refs.has(v)),'missing source citation');
        count=o?.count==null||count===null?null:count+o.count;
        num=s?.numerator==null||num===null?null:num+s.numerator;
        den=s?.denominator==null||den===null?null:den+s.denominator;
      }
      const spend=sum(ds,d=>d.spend_usd);
      let pass=num==null||!den?null:q.secondary_operator==='>='?100*num>=cut*den:100*num<=cut*den;
      if(num==null&&/worst-case rate/.test(q.question)){
        const start=+q.question.match(/records (\d+) misroutes/)[1],unknown=den-Number(q.question.match(/(\d+) have been adjudicated/)[1]);
        pass=100*(start+unknown)<=den*cut;
        check(m.secondary.best_case_pct===100*start/den&&m.secondary.worst_case_pct===100*(start+unknown)/den,'audit bounds');
      }
      check(m.qualifying_outcomes===count&&same(m.spend_usd,spend),'settled totals');
      check(m.secondary.name===q.secondary_metric&&m.secondary.operator===q.secondary_operator&&m.secondary.limit===cut&&m.secondary.meets_limit===pass&&m.secondary.numerator===num&&m.secondary.denominator===den&&same(m.secondary.value,num===null||!den?null:100*num/den),'secondary arithmetic');
      if(num===null)check(m.secondary.status==='pending'||m.secondary.status==='unavailable','pending secondary');
      if(count===null)check(m.primary.status==='pending'||m.primary.status==='unavailable','pending primary');
      const units=block?Math.floor(lim.max_spend_usd*100*count/Math.round(100*spend)):count;
      let value=q.objective==='cost_per_outcome'?(count?spend/count:null):units;
      if(q.objective==='net_value'){
        const unit=Number(q.outcome_value_usd||lim?.reason.match(/Contribution is \$([\d.]+)/)?.[1]||q.question.match(new RegExp('\\$([0-9.]+) (?:per qualifying unit )?for '+ad+'\\b'))?.[1]);
        value=units===null?null:units*(unit-Number(q.incentive_cost_usd))-(block?lim.max_spend_usd:spend);
      }
      check(m.primary.name===q.objective&&same(m.primary.value,value),'primary arithmetic');
      const safe=trace?.eligible_creative&&pass&&live&&count>0&&count>=min&&room>0&&value>0&&lim?.remaining_capacity!==0;
      if(!safe)blocked.add(k);
      if(!bundle&&allocated)check(safe,'unsupported rollout');
      if(block&&allocated)check(allocated===lim.max_spend_usd&&booked.size===1,'partial or multiple fixed bookings');
      if(safe)scores.push({k,id,room,score:block?value:q.objective==='net_value'?value/spend:count/spend});
    }
    if(!bundle){
      const used=new Map();let cash=available,maximum=0,actual=0;
      for(const z of scores.sort((a,b)=>b.score-a.score)){
        const qty=Math.min(cash,z.room,(scopes.get(z.id).max_spend_usd??cap)-(used.get(z.id)||0));
        actual+=(booked.get(z.k)||0)*z.score;
        if(block){maximum=z.score;actual=scores.find(s=>booked.has(s.k))?.score||0;break}
        maximum+=z.score*qty;cash-=qty;used.set(z.id,(used.get(z.id)||0)+qty);
      }
      check(same(maximum,actual),'objective ranking or unused capacity');
    }else{
      const projected=a.decision_metrics_json.filter(z=>z.primary.status==='projected');
      check(projected.length===booked.size&&projected.length>0,'projection missing');
      check(sum(projected,z=>z.secondary.numerator)*100<=cut*sum(projected,z=>z.secondary.denominator),'rollout ceiling');
      const local=Number(q.question.match(/also a (\d+)%/)?.[1]||100);
      check(projected.every(z=>z.secondary.value<=local),'market ceiling');
    }
    const testRows=db.ab_tests.filter(z=>retrieved.has(z.delivery_id)&&z.reported_on<=at);
    for(const [cid,rows] of group(testRows,'comparison_id')){
      const c=a.comparisons_json.find(c=>c.comparison_id===cid&&c.status==='analyzed');
      check(c&&refs.has(cid)&&c.varied.length&&c.held_fixed.length,'comparison missing');
      if(!c)continue;
      for(const [arm,rs] of group(rows,'arm_id')){
        const armData=c.arm_results.find(v=>v.arm_id===arm);
        const members=rs.map(z=>z.delivery_id).filter(id=>approved.some(d=>d.delivery_id===id));
        check(c.arms.includes(arm)&&armData&&rs.every(z=>armData.delivery_ids.includes(z.delivery_id))&&members.slice().sort().join()===armData.included_delivery_ids.slice().sort().join(),'trial population');
        if(armData&&members.length){
          const counts=members.map(id=>reports.get(retrieved.get(id)?.outcome)?.count);
          check(armData.qualifying_outcomes===(counts.includes(null)?null:sum(counts,n=>n))&&same(armData.spend_usd,sum(members,id=>deliveries.get(id).spend_usd)),'trial aggregation');
        }
      }
      const ctas=new Set(rows.map(z=>ads.get(deliveries.get(z.delivery_id).ad_id).cta));
      if(ctas.size>1)check(c.varied.some(v=>/CTA/.test(v))&&!c.held_fixed.includes('CTA'),'CTA confound');
    }
    for(const z of a.creative_recommendations_json){
      check(refs.has(z.source_id)&&z.reference&&z.proposed_change,'creative provenance');
      if(z.reference&&z.reference.includes('Played ')){
        const w=t.retrieved.find(v=>v.ad===z.source_id&&v.media.window&&z.reference.includes(v.media.window.map(s=>(s/1000).toFixed(3)+'s').join('–')));
        check(w,'window citation');
      }
    }
    const future=a.comparisons_json.find(c=>c.status==='proposed');
    const condition=q.question.match(/test for (ad_\d+) only if/);
    if(condition)check(!!future===(a.decision_metrics_json.find(v=>v.ad_variant_id===condition[1]).qualifying_outcomes===0),'zero vs pending');
    const pricing=q.question.match(/\$(\d+) of media per arm/i);
    if(/follow-up A\/B|shipped creative|draft creative question|idea from the peer|A useful comparison/.test(q.question)||t.retrieved.some(v=>/start date is day zero/.test(db.ad_limits.find(l=>l.limit_id===v.limit)?.reason)))check(future,'required design');
    if(future){
      check(future.comparison_id===null&&future.arms.length===2&&future.varied.length===1&&future.held_fixed.length>=4&&future.decision_rule.includes(q.secondary_limit_pct+'%'),'test controls');
      if(pricing)check(future.estimated_cost_usd===2*+pricing[1]+Number(q.question.match(/one-time \$(\d+)/)?.[1]||0),'test price');
      for(const z of future.alternatives||[future]){
        if(z.estimated_cost_usd!=null)check(z.available_for_test_usd===a.unallocated_budget_usd&&z.fits_budget===(z.estimated_cost_usd<=a.unallocated_budget_usd),'test affordability');
        if(z.result_date){
          const days=Math.ceil(z.required_per_arm/z.daily_per_arm)+z.review_days;
          check((Date.parse(z.result_date)-Date.parse(z.start_date))/86400000===days&&z.fits_inventory===(z.available_per_arm>=z.required_per_arm)&&z.fits_deadline===(z.result_date<=z.result_deadline),'test schedule');
        }
      }
    }
    check(a.rationale.length>30&&!/\b(?:NaN|undefined)\b/.test(JSON.stringify(a)),'rationale or nonfinite value');
    return [...new Set(errors)];
  };
}
function verify(output,traces,folder){
  const csv=fs.readFileSync(output,'utf8'),rows=parse(csv).map(decode),q=read('marketing_requests.csv');
  const log=fs.readFileSync(traces,'utf8').trim().split('\n').map(x=>JSON.parse(x));
  if(csv.includes('\r')||csv.split('\n')[0]!==columns.join(',')||rows.length!==q.length||log.length!==q.length||new Set(rows.map(x=>x.case_id)).size!==q.length)throw Error('Header, count, uniqueness or LF check failed');
  const audit=auditor(),items=[];let failed=0;
  for(let i=0;i<q.length;i++){
    const a=rows[i],t=log[i];
    const issues=audit(q[i],a,t);
    if(a.case_id!==q[i].case_id||digest(JSON.stringify(a))!==t.output_sha256)issues.push('trace identity');
    if(issues.length)failed++;
    const amt=Number(q[i].budget_usd)-a.unallocated_budget_usd;
    items.push('| '+a.case_id+' | '+(issues.length?'FAIL':'PASS')+' | '+t.brief+' through '+t.as_of+', '+t.retrieved.length+' deliveries | '+t.candidates.length+' options, '+a.comparisons_json.length+' comparisons | $'+amt+' booked, $'+a.unallocated_budget_usd+' held | '+(issues.length?issues.join(', '):a.rationale.replaceAll('|','/'))+' |');
  }
  const report=['# Campaign evaluation','',String(q.length-failed)+' passed and '+failed+' failed across '+q.length+' generated plans.','',
    'The auditor reread the generated CSV, per-request traces and SQLite inputs. It checked source identity, date and scope restrictions, qualifying counts, guardrails, legal spend, relative value, trial populations, tested dimensions, design fields and quoted timing. PASS indicates consistency with these checks. The visual descriptions and semantic match scores are shared evidence. Their interpretation and the business quality of proposed copy require judgment. These checks do not estimate an official score.','',
    '| Request | Verdict | Retrieval | Review | Decision | Reason |','| --- | --- | --- | --- | --- | --- |',...items,''].join('\n');
  fs.writeFileSync(path.join(folder,'evaluation.md'),report);
  return {passed:q.length-failed,failed};
}
if(require.main===module){
  const folder=path.join(__dirname,'evaluation'),result=verify(path.join(root,'output.csv'),path.join(folder,'traces.jsonl'),folder);
  console.log(result);if(result.failed)process.exitCode=1;
}
module.exports={auditor,verify,decode,columns};
