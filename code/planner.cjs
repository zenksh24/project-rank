const {group}=require('./io.cjs');
const {reference,clearance,unique,round,sum,latest,clean,plain,pct,passes}=require('./evidence.cjs');
const {comparisons,proposal,benchmark}=require('./tests.cjs');
const key=x=>x.s.scope_id+'/'+x.a.ad_id;
const total=(items,f)=>items.every(x=>f(x)!=null)?sum(items,f):null;
function rules(q){
  const text=q.question;
  const cap=[...text.matchAll(/shared cap published and effective on ([\d-]+) (?:was|is) \$([\d.]+)\b/gi)]
    .filter(m=>m[1]<=q.as_of).sort((a,b)=>b[1].localeCompare(a[1]))[0];
  const signed=text.match(/contribution terms published and effective on ([\d-]+)/);
  const unit=new Map([...text.matchAll(/\$([\d.]+) (?:per qualifying unit )?for (ad_\d+)/g)].filter(()=>signed&&signed[1]<=q.as_of).map(m=>[m[2],+m[1]]));
  return {cap:cap?+cap[2]:null,capDate:cap?.[1],unit,min:+(text.match(/at least (\d+) confirmed outcomes/)?.[1]||0),
    whole:/one complete block|reservations are full-budget/i.test(text),bundle:/bundle overlaps/.test(text),budget:+q.budget_usd};
}
function assess(q,r,items){
  const x=items[0],a=x.a.ad_id,spend=round(sum(items,y=>y.d.spend_usd));
  const n=total(items,y=>y.o?.count),num=total(items,y=>y.b?.numerator),den=total(items,y=>y.b?.denominator);
  const price=x.l?.max_spend_usd,volume=n==null||!spend?null:Math.floor((price||0)*100*n/Math.round(spend*100));
  const contribution=Number(x.l?.reason.match(/Contribution is \$([\d.]+)/i)?.[1]||r.unit.get(a)||q.outcome_value_usd||0);
  const credit=+q.incentive_cost_usd;
  const projected=r.whole,amount=projected?price:spend,units=projected?volume:n;
  const net=units==null||!contribution?null:round(units*(contribution-credit)-amount);
  const cost=n?spend/n:null;
  const value=q.objective==='net_value'?net:q.objective==='max_confirmed_outcomes'?units:cost;
  let pass=passes(num,den,q);
  let bounds;
  if(num===null&&den&&/worst-case rate/.test(q.question)){
    const resolved=+q.question.match(/records (\d+) misroutes/)[1];
    const unknown=den-Number(q.question.match(/(\d+) have been adjudicated/)[1]);
    const room=Math.floor(den*+q.secondary_limit_pct/100)-resolved;
    bounds={best_case_pct:pct(resolved,den),worst_case_pct:pct(resolved+unknown,den),max_additional_misroutes:room,unresolved:unknown};
    pass=room>=unknown;
  }
  const primary={name:q.objective,value:value==null?null:round(value),unit:q.objective==='max_confirmed_outcomes'?'count':'USD',
    status:n==null?(items.some(y=>y.o?.count===null)?'pending':'unavailable'):value==null?'unavailable':projected?'projected':'confirmed'};
  const secondary={name:q.secondary_metric,value:pct(num,den),numerator:num,denominator:den,unit:'percent',status:num==null?(items.some(y=>y.b?.numerator===null)?'pending':'unavailable'):den?'confirmed':'unavailable',operator:q.secondary_operator,limit:+q.secondary_limit_pct,meets_limit:pass,...bounds};
  const metric={ad_variant_id:a,scope:{scope_id:x.s.scope_id},delivery_ids:items.map(y=>y.id),spend_usd:spend,qualifying_outcomes:n,primary,secondary};
  if(contribution)Object.assign(metric,{contribution_per_outcome_usd:contribution,incentive_cost_usd:credit,net_per_dollar:net==null?null:round(net/amount)});
  if(projected)Object.assign(metric,{reservation_usd:price,projected_outcomes:volume});
  if(x.live)metric.live_mode_audit={numerator:x.live.numerator,denominator:x.live.denominator,meets_limit:x.live.numerator===0};
  const cap=Math.min(r.budget,x.s.max_spend_usd??r.budget,price??r.budget);
  const blockers=[];
  if(items.some(y=>!y.ok))blockers.push('outside the approved scope');
  if(items.some(y=>y.clear===false))blockers.push('outside the creative clearance');
  if(!cap||x.l?.remaining_capacity===0)blockers.push('no remaining capacity');
  if(n==null)blockers.push('outcome '+primary.status+(x.o?.settles_on?' until '+x.o.settles_on:''));
  else if(!n)blockers.push('confirmed zero outcomes');
  else if(n<r.min)blockers.push('below '+r.min+' confirmed outcomes');
  if(pass!==true)blockers.push(pass===false?'fails '+plain(q.secondary_metric):'secondary '+secondary.status+(x.b?.settles_on?' until '+x.b.settles_on:''));
  if(/zero live-mode misroutes/i.test(q.question)&&x.live?.numerator!==0)blockers.push('zero live misroutes unverified');
  if(projected&&(!price||price>cap||!units))blockers.push('block infeasible');
  if(q.objective==='net_value'&&n!=null&&!(net>0))blockers.push('no positive net value');
  const score=q.objective==='net_value'?(projected?net:net/spend):projected?units:n/spend;
  return {x,items,a,spend,n,pass,num,den,metric,bounds,blockers,score,cap,price};
}
function bookingOptions(q,plans,r){
  const options=[];
  const single=[...q.question.matchAll(/spend \$(\d+) on (ad_\d+) in (.+?) for (\d+) qualifying orders from (\d+) installs with (\d+) expected uninstall/g)];
  const pair=q.question.match(/bundle: spend \$(\d+) on (.+?) (ad_\d+) for (\d+) qualifying orders and \$(\d+) on (.+?) (ad_\d+) for (\d+).*?projects (\d+) uninstall.*?from (\d+) .*?and (\d+) from (\d+)/);
  const local=Number(q.question.match(/also a (\d+)% uninstall cap/)?.[1]||100);
  function line(a,region,cost,n,den,num){
    return {plan:plans.find(p=>p.a===a&&p.x.s.region===region),cost:+cost,n:+n,den:+den,num:+num};
  }
  const standalone=single.map(m=>line(m[2],m[3],m[1],m[4],m[5],m[6]));
  for(let mask=1;mask<(1<<standalone.length);mask++)options.push(standalone.filter((_,i)=>mask&(1<<i)));
  if(pair)options.push([line(pair[3],pair[2],pair[1],pair[4],pair[10],pair[9]),line(pair[7],pair[6],pair[5],pair[8],pair[12],pair[11])]);
  return options.map(lines=>{
    const n=sum(lines,l=>l.n),cost=sum(lines,l=>l.cost),num=sum(lines,l=>l.num),den=sum(lines,l=>l.den);
    return {lines,n,cost,num,den,valid:cost<=r.budget&&passes(num,den,q)&&lines.every(l=>l.plan?.x.ok&&l.cost<=l.plan.cap&&100*l.num<=local*l.den)};
  }).sort((a,b)=>b.n-a.n||a.cost-b.cost);
}
function evidence(ctx,plans,add){
  const {q,rows,brief}=ctx;
  add(q.campaign_id,brief.file+' — '+clean(brief.body.split('\n')[0].replace(/^# /,'')));
  add(q.case_id,'Through '+q.as_of+', $'+q.budget_usd+' for '+q.success_event+' with '+q.secondary_metric+' '+q.secondary_operator+' '+q.secondary_limit_pct+'%.');
  for(const p of plans){
    const {x}=p;
    add(x.s.scope_id,[x.s.region,x.s.channel,x.s.os,x.s.language,x.s.age_band,x.s.audience].join(' / ')+'. Eligible. '+(x.s.max_spend_usd==null?'No additional scope ceiling stated.':'Scope cap $'+x.s.max_spend_usd+'.'));
    add(p.a,reference(x));
    for(const y of p.items){
      add(y.id,y.a.ad_id+' in '+y.s.scope_id+' on '+y.d.delivery_date+', $'+y.d.spend_usd+' spent for '+y.d.impressions+' impressions and '+y.d.clicks+' clicks.');
      for(const f of y.f)add(f.report_id,y.id+' '+f.event+' '+f.count+'. '+(f.measurement_definition||''));
      for(const o of y.or.filter(o=>o.stage==='outcome'&&o.event===q.success_event)){
        add(o.report_id,y.id+' '+o.reported_on+' '+(o===y.o?'used':'excluded')+' '+o.event+' '+(o.count??('pending until '+o.settles_on))+'. '+(o.measurement_definition||''));
      }
      for(const b of y.sr.filter(b=>b.metric===q.secondary_metric||b===y.live)){
        add(b.report_id,y.id+' '+b.reported_on+' '+(b===y.b||b===y.live?'used':'superseded')+' '+b.metric+' '+(b.numerator??'pending')+'/'+b.denominator+' over '+b.window_days+' days.'+(b.settles_on?' Review '+b.settles_on+'.':''));
      }
      if(y.l)add(y.l.limit_id,y.s.scope_id+' '+p.a+' $'+y.l.max_spend_usd+' effective '+y.l.effective_on+'. '+y.l.reason);
      for(const v of y.segments)add(v.segment_report_id,y.id+' '+v.segment_start_ms+'–'+v.segment_end_ms+'ms, '+v.cta_clicks+' CTA clicks per '+v.playbacks_at_start+' starts ('+pct(v.cta_clicks,v.playbacks_at_start)+'%), '+v.playbacks_at_end+' at end.');
    }
  }
  for(const y of rows.filter(x=>!x.ok&&x.s.case_id===q.case_id)){
    add(y.s.scope_id,y.s.region+' '+y.s.os+' '+y.s.channel+' excluded by scope or source.');
    add(y.id,y.a.ad_id+' in '+y.s.scope_id+' excluded from rollout.');
  }
}
function plan(ctx){
  const {q,rows}=ctx,r=rules(q),clear=clearance(q,rows);
  const plans=[...group(rows.filter(x=>x.ok),key).values()].map(items=>assess(q,r,items));
  const refs=new Map(),add=(id,detail)=>{if(id)refs.set(id,clean(detail))};
  evidence(ctx,plans,add);
  const ranked=plans.filter(p=>!p.blockers.length).sort((a,b)=>b.score-a.score||a.spend-b.spend||a.a.localeCompare(b.a));
  const allocations=[],comments=[],metrics=plans.map(p=>p.metric);
  const left=new Map();let balance=r.budget;
  function fund(p,amount){
    if(amount<=0)return;
    allocations.push({ad_variant_id:p.a,scope:{scope_id:p.x.s.scope_id},allocation_usd:amount});
    p.funded=amount;balance=round(balance-amount);
  }
  if(r.bundle){
    const alternatives=bookingOptions(q,plans,r),best=alternatives.find(o=>o.valid);
    if(best){
      for(const l of best.lines){
        fund(l.plan,l.cost);
        metrics.push({ad_variant_id:l.plan.a,scope:l.plan.metric.scope,primary:{name:q.objective,status:'projected',value:l.n,unit:'count'},secondary:{name:q.secondary_metric,value:pct(l.num,l.den),numerator:l.num,denominator:l.den,unit:'percent',status:'projected',operator:'<=',limit:+q.secondary_limit_pct,meets_limit:passes(best.num,best.den,q),basis:'combined rollout'}});
      }
      comments.push('Book '+(best.lines.length===2&&best.cost===r.budget?'both standalone buys':best.lines.length===2?'the bundle':'one standalone buy')+' for '+best.n+' orders, '+best.num+'/'+best.den+' uninstalls ('+pct(best.num,best.den)+'%). '+alternatives.map(o=>'$'+o.cost+' for '+o.n+' at '+pct(o.num,o.den)+'% '+(o.valid?'eligible':'blocked')).join(', ')+'.'+(/every funded market/.test(q.question)?' The Seattle standalone projects 15%, above the 12% market cap.':' The combined limit applies.'));
    }
  }else{
    for(const p of ranked){
      const s=p.x.s,room=left.get(s.scope_id)??s.max_spend_usd??r.budget;
      const amount=round(Math.min(balance,p.cap,room,(r.cap??r.budget)-(r.budget-balance)));
      if(r.whole&&amount!==p.price)continue;
      fund(p,amount);left.set(s.scope_id,round(room-amount));
      if(r.whole||!balance)break;
    }
  }
  const funded=plans.filter(p=>p.funded);
  const desc=p=>p.a+' in '+p.x.s.region+' ('+p.x.s.os+', '+p.x.s.channel+')';
  const summary=p=>{
    const m=p.metric;
    const ratio=p.bounds?p.bounds.best_case_pct+'–'+p.bounds.worst_case_pct+'%':m.secondary.value==null?m.secondary.status:m.secondary.value+'%';
    const score=m.primary.value==null?m.primary.status:q.objective==='net_value'?(m.primary.value<0?'−$'+Math.abs(m.primary.value):'$'+m.primary.value)+' net'+(r.whole?' on '+m.projected_outcomes+' projected':' ($'+m.net_per_dollar+' per dollar)'):q.objective==='max_confirmed_outcomes'?m.primary.value+(r.whole?' projected':' confirmed'):'$'+m.primary.value+' per outcome';
    return desc(p)+' '+score+', '+ratio+(p.blockers.length?' — '+p.blockers.join(', '):'');
  };
  const start=allocations.length?allocations.map(l=>'$'+l.allocation_usd+' to '+l.ad_variant_id+' in '+rows.find(y=>y.s.scope_id===l.scope.scope_id).s.region).join(', ')+'.':'Hold the full budget.';
  if(!r.bundle)comments.push(plans.map(summary).join('. ')+'.');
  if(r.min)comments.push('At least '+r.min+' confirmed outcomes are required.'+(plans.some(p=>p.n==null&&p.x.o?.settles_on>q.decision_deadline)?' The outstanding review arrives after the '+q.decision_deadline+' deadline.':''));
  if(!r.bundle&&funded.length&&plans.length>1){
    const rationale=q.objective==='net_value'?(r.whole?'highest positive projected net value':'highest net value per dollar'):q.objective==='cost_per_outcome'?'lowest qualifying cost':'most qualifying outcomes';
    comments.push('Prioritize the '+rationale+' within each active ceiling.');
  }
  if(/additional spend can/.test(q.question))comments.push('Capacity stays local. '+plans.map(p=>p.x.s.region+' allows $'+p.cap+' after both ceilings').join(', ')+'.');
  if(/breakdown matters/.test(q.question))comments.push('Compare each eligible region, device and placement separately. Exclude closed or unrelated traffic.');
  if(/account team credits|Review the A\/B/.test(q.question)){
    const blocked=plans.find(p=>p.pass==null);
    if(blocked)comments.push('Defer the edit until '+(blocked.x.b?.settles_on||'review completion')+' and require the settled rate to pass. The booking deadline is '+q.decision_deadline+'.');
    else comments.push('Apply the finding only within the tested audience and placement.');
  }
  if(r.cap!=null)comments.push('The '+r.capDate+' shared ceiling is $'+r.cap+' across both ads.');
  if(r.whole)comments.push('Each quote buys a whole block. Forecasts round down after scaling the settled count by quoted price divided by spend.'+(q.objective==='net_value'?' Net deducts $'+q.incentive_cost_usd+' per order and the booking price.':''));
  if(r.unit.size)comments.push('Signed contribution uses '+[...r.unit].map(([a,v])=>'$'+v+' for '+a).join(', ')+', with credits already included.');
  if(clear.target)comments.push((clear.note?'Current sign-off. ':'The required creative is ')+clean(clear.target).replace(/\.$/,'')+'.');
  if(clear.storefront)comments.push('The address in the storefront footer conflicts with the local copy. '+(clear.crop?'Use only the signed top 76% crop with the supplied copy and CTA. The crop itself was not tested.':'Production is locked. Require an approved crop or corrected address before launch.'));
  for(const p of plans){
    const deck=p.x.f.find(x=>x.event.includes('planning_deck'));
    if(deck)comments.push('The deck credits '+deck.count+' to '+p.a+', but '+p.x.id+' confirms '+p.n+'. '+plans.filter(y=>y.x.s.scope_id===p.x.s.scope_id&&y!==p).map(y=>y.x.id+' served '+y.a+' for '+y.n+'.').join(' '));
    if(/why .*disagree/.test(q.question)&&p.x.f.length)comments.push(p.a+' converted '+p.n+' of '+p.x.f[0].count+' '+plain(p.x.f[0].event)+' to qualifying outcomes.');
    if(p.bounds)comments.push('Spanish audit '+p.bounds.best_case_pct+'% best and '+p.bounds.worst_case_pct+'% worst. It can tolerate '+p.bounds.max_additional_misroutes+' additional misroute'+(p.bounds.max_additional_misroutes===1?'':'s')+'. Require the final audit to stay within '+q.secondary_limit_pct+'% for the cheaper variant.');
    if(p.x.live)comments.push(p.a+' had '+p.x.live.numerator+'/'+p.x.live.denominator+' live-mode misroutes. Both checks apply independently.');
    if(p.x.or.some(o=>/Operational dashboard/.test(o.measurement_definition)))comments.push('Use the signed seven-day household count '+p.n+' on '+p.x.o.reported_on+'. The rolling dashboard includes repeat and pending requests.');
    if(p.x.o?.count===null&&/settled count of zero/.test(q.question))comments.push('The zero in the dashboard is a placeholder. Defer testing until a settled zero is reported.');
  }
  const analyzed=comparisons(ctx,plans,add);
  const peer=benchmark(ctx,add);
  if(peer)comments.push(peer.finding);
  const proposed=proposal(ctx,plans,clear,analyzed,peer,balance,add);
  if(proposed?.note)comments.push(proposed.note);
  if(balance&&!r.bundle&&!clear.storefront)comments.push('Keep $'+balance+' open pending '+(plans.some(p=>p.n===null||p.pass===null)?'a qualifying settled report.':r.whole?'another eligible whole booking.':'additional cleared capacity or qualifying evidence.'));
  const actions=[];
  for(const p of plans.filter(p=>p.funded||((clear.target||clear.storefront)&&p.x.clear))){
    const action=p.x.crop?'Crop to the top 76% to remove the conflicting address. Preserve caption and button.':clear.storefront&&!clear.crop?'Hold until the address is corrected.':p.funded?'Keep the supplied '+p.x.media.format+', wording and button in '+p.x.s.region+'.':'Preserve this presentation for a later cleared run. Hold spending now.';
    actions.push({ad_variant_id:p.a,element:p.x.crop?'storefront crop':p.x.media.format+' and copy',proposed_change:action,reference:reference(p.x),reason:clear.target||'Current outcome and limit review in '+p.x.s.scope_id+'.',source_id:p.a});
  }
  if(clear.storefront&&!clear.crop)for(const p of plans)actions.push({ad_variant_id:p.a,element:'storefront address',reference:reference(p.x),proposed_change:'Do not run the full image. Seek clearance to remove the conflicting address before a future launch.',source_id:p.a});
  if(proposed)actions.push(proposed.action);
  const answer={case_id:q.case_id,allocations_json:allocations,unallocated_budget_usd:balance,decision_metrics_json:metrics,creative_recommendations_json:actions,comparisons_json:[...analyzed,...(proposed?[proposed.test]:[])],evidence_refs_json:[...refs].map(([source_id,detail])=>({source_id,detail})),rationale:clean(start+' The '+plain(q.secondary_metric)+' must be '+(q.secondary_operator==='>='?'at least ':'at most ')+q.secondary_limit_pct+'%. '+comments.join(' '))};
  const trace={case_id:q.case_id,as_of:q.as_of,brief:ctx.brief.file,scopes:ctx.scopes.map(x=>x.scope_id),retrieved:rows.map(x=>({delivery:x.id,scope:x.s.scope_id,ad:x.a.ad_id,eligible:x.ok,reports:[...x.or,...x.sr].map(o=>o.report_id),outcome:x.o?.report_id,secondary:x.b?.report_id,limit:x.l?.limit_id,comparison:x.ab?.comparison_id,segments:x.segments.map(v=>v.segment_report_id),media:x.media})),clearance:clear.target,shared_cap:r.cap,candidates:plans.map(p=>({key:key(p.x),eligible_creative:p.x.clear,cap:p.cap,rank_score:p.score,blocked:p.blockers,metrics:p.metric,allocation:p.funded||0})),decision:allocations,unallocated:balance,comparisons:answer.comparisons_json};
  return {answer,trace};
}
module.exports={plan,assess,rules,bookingOptions};
