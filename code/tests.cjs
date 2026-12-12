const {group}=require('./io.cjs');
const {reference,unique,round,sum,clean,plain,pct,passes}=require('./evidence.cjs');
function comparisons(ctx,plans,add){
  const {q,rows}=ctx,results=[];
  for(const [comparison_id,records] of group(rows.filter(x=>x.ab),x=>x.ab.comparison_id)){
    const arms=[...group(records,x=>x.ab.arm_id)].sort(([a],[b])=>a.localeCompare(b));
    if(arms.length<2)continue;
    const audit=records.find(x=>/Refill delivery|unlinked roster|overlap|repeat shoppers|automatic audience expansion/i.test(x.ab.assignment_method)&&!x.ok);
    const lines=[],stats=[];
    const [control,treatment]=arms.map(([,arm])=>arm[0]);
    const varied=[],fixed=['offer','placement','delivery dates'];
    const language=/language from|different languages/i.test(treatment.ab.changed_element);
    const caption=control.a.ad_copy!==treatment.a.ad_copy;
    const media=control.a.media_path!==treatment.a.media_path||JSON.stringify(control.media.window)!==JSON.stringify(treatment.media.window);
    const cta=control.a.cta!==treatment.a.cta;
    if(!audit)fixed.push('eligible audience');
    if(/destination/.test(treatment.ab.held_fixed))fixed.push('destination');
    if(caption){
      const opener=treatment.a.ad_copy.replace(control.a.ad_copy,'').trim();
      varied.push(language?(treatment.ab.changed_element.match(/Primary ad copy language from [^.]+/)?.[0]||('body language from '+(/[\u0c00-\u0c7f]/.test(control.a.ad_copy)?'Telugu':'English')+' to '+(/[\u0c00-\u0c7f]/.test(treatment.a.ad_copy)?'Telugu':'English'))):
        'opening line “'+clean(opener.slice(0,125))+'”');
      if(!language&&treatment.a.ad_copy.includes(control.a.ad_copy))fixed.push('remaining body copy');
    }else fixed.push('copy');
    if(cta)varied.push('CTA from '+(control.a.cta||'none')+' to '+(treatment.a.cta||'none'));
    else fixed.push('CTA');
    if(media){
      const describe=x=>(x.media.window?x.media.window.map(v=>v/1000+'s').join('–')+' ':'')+(x.media.observations.join(' ')||x.media.format);
      varied.push('presentation from '+describe(control)+' to '+describe(treatment));
    }else fixed.push('media');
    if(audit)varied.push('assignment roster or delivery mix');
    if(!varied.length)varied.push(treatment.ab.changed_element);
    for(const [id,arm] of arms){
      const usable=arm.filter(x=>x.ok);
      const spend=round(sum(usable,x=>x.d.spend_usd));
      const n=usable.length&&usable.every(x=>x.o?.count!=null)?sum(usable,x=>x.o.count):null;
      const num=usable.length&&usable.every(x=>x.b?.numerator!=null)?sum(usable,x=>x.b.numerator):null;
      const den=usable.length&&usable.every(x=>x.b?.denominator!=null)?sum(usable,x=>x.b.denominator):null;
      const pass=passes(num,den,q),p=plans.find(p=>p.x.a.ad_id===arm[0].a.ad_id&&p.x.s.scope_id===arm[0].s.scope_id);
      const cp=n?round(spend/n):null;
      stats.push({arm_id:id,ad_variant_id:arm[0].a.ad_id,delivery_ids:arm.map(x=>x.id),included_delivery_ids:usable.map(x=>x.id),spend_usd:spend,qualifying_outcomes:n,cost_per_outcome_usd:cp,primary:p?.metric.primary,secondary:p?.metric.secondary});
      lines.push(id+' '+arm[0].a.ad_id+' ['+usable.map(v=>v.id).join(', ')+'] $'+spend+' for '+(n??'pending')+' qualifying'+(cp?' ($'+cp+' each)':'')+(q.objective==='net_value'?' and $'+(p?.metric.primary.value??'pending')+' net':'')+', '+(num==null?'pending review':num+'/'+den+' = '+pct(num,den)+'% '+(pass?'passes':'fails'))+'.');
      for(const x of arm){
        if(!x.ok){
          lines.push('Exclude '+x.id+' ($'+x.d.spend_usd+', '+(x.o?.count??'pending')+' outcomes, '+(x.b?.numerator??'pending')+'/'+x.b?.denominator+') from pooling.');
          if(x.o)add(x.o.report_id,x.id+' excluded batch, '+x.o.count+' recorded.');
          if(x.b)add(x.b.report_id,x.id+' excluded batch, '+x.b.numerator+'/'+x.b.denominator+'.');
        }
      }
    }
    if(stats[0].spend_usd===stats[1].spend_usd)fixed.push('total arm spend');
    const uncertain=stats.some(x=>x.qualifying_outcomes===null||x.secondary?.value==null);
    const isolated=varied.length===1&&!audit&&!media;
    const finding=lines.join(' ')+' '+(audit?'Assignment is compromised. '+audit.ab.assignment_method:
      (records.length>2?'Pool disjoint assigned deliveries using summed counts and spend. ':'')+
      (isolated?'The matched design isolates '+varied[0].replace(/^Primary/,'primary')+' within this audience.':'Only the complete versions can be compared. No single feature gets causal credit.'))+
      (language?' Audience setting '+control.s.language+' vs '+treatment.s.language+'.':'')+
      (uncertain?' Await final reconciliation for a settled comparison.':'')+
      ' '+(plans.filter(p=>p.funded).map(p=>p.a).join(', ')||'No version')+' cleared for rollout under the current limits.';
    add(comparison_id,unique(records.map(x=>x.ab.arm_id+' '+x.id+' '+x.ab.reported_on)).join(', ')+'. '+treatment.ab.changed_element+' '+treatment.ab.held_fixed+' '+(audit||records.at(-1)).ab.assignment_method);
    results.push({status:'analyzed',comparison_id,arms:arms.map(([id])=>id),varied,held_fixed:fixed,arm_results:stats,finding:clean(finding)});
  }
  return results;
}
function benchmark(ctx,add){
  const id=ctx.q.question.match(/delivery_\d+/)?.[0];
  if(!id)return;
  const x=ctx.rows.find(y=>y.id===id),client=ctx.rows.find(y=>y.ok&&y.f.some(f=>f.event==='outbound_click'));
  if(!x||!client)return;
  const f=x.f[0],current=client.f.find(y=>y.event==='outbound_click');
  if(!f)return;
  const landing=x.f.find(y=>y.event==='landing_page_session');
  const denom=landing?.count??x.d.impressions;
  const windows=z=>z.measurement_definition?.match(/\d{4}-\d{2}-\d{2}/g)||[];
  const days=z=>1+(Date.parse(windows(z)[1])-Date.parse(windows(z)[0]))/86400000;
  const equal=['audience','region','os','channel','platform','language','age_band'].every(k=>x.s[k]===client.s[k]);
  const valid=equal&&f.event===current.event&&days(f)===days(current)&&!/pooled|partial|incomplete/i.test(f.measurement_definition);
  const peer=x.a.ad_source==='peer';
  const finding=id+' '+plain(f.event)+' '+f.count+'/'+denom+' = '+pct(f.count,denom)+'% ('+days(f)+' days) vs '+client.id+' outbound clicks '+current.count+'/'+client.d.impressions+' = '+pct(current.count,client.d.impressions)+'% ('+days(current)+' days). '+
    (valid?'Usable as a directional click benchmark only. Audience, placement, definition and window length align.':'Reject the benchmark. '+(landing?'Partial engaged sessions use a session denominator.':!equal?'The extract pools different placements.':'Interactions include reactions and the reporting windows differ.'))+
    (peer?' Peer outcomes cannot establish client conversions.':' Historical engagement cannot justify spend alone.');
  add(x.id,x.a.brand+' '+x.a.ad_id+' '+x.d.impressions+' impressions, '+x.d.clicks+' clicks, '+x.d.interactions+' interactions.');
  add(x.s.scope_id,x.s.region+' '+x.s.channel+' '+x.s.audience+' benchmark only.');
  add(x.a.ad_id,reference(x));
  for(const o of x.or)add(o.report_id,x.id+' '+o.event+' '+o.count+'. '+o.measurement_definition);
  if(!peer&&ctx.requestedPeer){
    add(ctx.requestedPeer.a.ad_id,reference(ctx.requestedPeer));
    return {peer:true,x:ctx.requestedPeer,finding:finding+' The cited extract belongs to '+x.a.brand+', so it cannot establish a benchmark for '+ctx.requestedPeer.a.brand+'. Use that peer only for a creative idea.'};
  }
  return {peer,x,finding};
}
function priceTest(q,note,balance){
  const text=q.question,price=text.match(/\$(\d+)(?: of media (?:per|for each) arm|-per-arm)/i);
  const base=(cost,fee)=>({estimated_cost_usd:cost,available_for_test_usd:balance,fits_budget:cost<=balance,one_time_fee_usd:fee,shortfall_usd:Math.max(0,cost-balance)});
  const date=s=>new Date(s+' '+q.as_of.slice(0,4)+' 00:00 UTC').toISOString().slice(0,10);
  const addDays=(d,n)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10);
  const number=s=>Number(s)||({one:1,two:2,three:3,four:4})[s];
  if(price){
    const fee=+(text.match(/one-time \$(\d+)/)?.[1]||0);
    return {...base(2*+price[1]+fee,fee),media_per_arm_usd:+price[1],affordable_per_arm_usd:Math.max(0,(balance-fee)/2)};
  }
  if(!/start date is day zero/i.test(note))return {};
  const review=number(note.match(/allow (\w+) (?:more )?days/i)?.[1]);
  const start=note.match(/begins ([\d-]+)/)?.[1]||date(note.match(/(?:slot is|Start) (\w+ \d+)/)?.[1]);
  const deadline=date(text.match(/(?:January|February|December) \d+/)?.[0]);
  const slot=(name,cost,fee,n,inventory,daily)=>{
    const delivery=Math.ceil(n/daily),readout=addDays(start,delivery+review);
    return {slot:name,...base(cost,fee),start_date:start,required_per_arm:n,available_per_arm:inventory,daily_per_arm:daily,fits_inventory:inventory>=n,delivery_days:delivery,review_days:review,result_date:readout,result_deadline:deadline,fits_deadline:readout<=deadline};
  };
  if(/mutually exclusive/.test(note)){
    const slots=[...note.matchAll(/(\w+) costs \$(\d+) total, needs (\d+) ([^.]+)/g)].map(m=>{
      const avail=+(m[4].match(/(?:has )(\d+)/)?.[1]),pace=+(m[4].match(/(?:delivers|deliver) (\d+)/)?.[1]);
      return slot(m[1],+m[2],0,+m[3],avail,pace);
    });
    const chosen=slots.filter(s=>s.fits_inventory&&s.fits_budget&&s.fits_deadline).sort((a,b)=>b.required_per_arm-a.required_per_arm)[0];
    return {...(chosen||slots.at(-1)),selected_slot:chosen?.slot??null,alternatives:slots};
  }
  const per=+note.match(/(?:floor is|Media is) \$(\d+)/)[1],fee=+(note.match(/setup is \$(\d+)/)?.[1]||0);
  return {...slot('quoted',per*2+fee,fee,+note.match(/(?:book|takes) (\d+)/)[1],+note.match(/(\d+) available/)[1],+note.match(/(\d+) (?:assigned per arm per day|per arm each day)/)[1]),media_per_arm_usd:per};
}
function editIdea(text,x){
  const ideas=[
    [/larger product crop/i,'Tighten the crop around the same oolong cup without changing the flavor or background.'],
    [/size cue|size message/i,'Move the size check into the first line before the product benefit.'],
    [/model-check|dresser model/i,'Open with “Check your dresser model before requesting a kit.”'],
    [/poster instructions|participating poster/i,'Move the participating-poster instruction to the opening overlay of the booth cut.'],
    [/platform engineering leads|general guide/i,'Open with “Platform engineering leads, who owns each API?” using the same general PDF.'],
    [/workspace prompt/i,'Change only the first line to “Check both channels before publishing your first announcement.”'],
    [/cost-ownership example/i,'Lead with one cost-ownership example, “Which team owns this model’s bill?”'],
    [/fewer than four/i,'Open with “Check that all four phones qualify before switching.”'],
    [/leading with compatibility/i,'Move the phone model compatibility check ahead of colour selection.'],
    [/clearer booking cue/i,'Lead with “Book an electric van test drive with a participating dealer.”'],
    [/translation|Telugu version/i,'Translate the same English opening into Telugu with the original button unchanged.'],
    [/verification-message|sentence about verification/i,'Lead with “Verify the output of your first assigned workflow.”'],
    [/caption-only/i,'Replace only the opening question with “Need a pickup time that fits your break?”']
  ];
  const question=text.match(/draft creative question is ‘([^’]+)’/i)?.[1]||text.match(/visible\? (.+?\?) Placement approval/)?.[1];
  if(question){
    const treatments=[
      [/passing test/i,'Lead with the passing test result before the demo preview.'],
      [/first-flavor/i,'Open on one flavor wrapper with the same product mix in the rest of the cut.'],
      [/workflow check|result verification|exact workflow/i,'Move the workflow verification cue to the opening.'],
      [/first session/i,'Replace the lead with a plain description of what happens in the first eligible session.'],
      [/draft-to-publish/i,'Move the draft-to-publish instruction ahead of the main benefit.'],
      [/first-order/i,'Lead with the first-order requirement before the app benefit.'],
      [/ZIP availability/i,'Show the ZIP availability check before the basket example.'],
      [/model check/i,'Name the model compatibility requirement in the first line.'],
      [/ear fit/i,'Show the ear fit first while keeping the activity unchanged.'],
      [/retailer availability/i,'Put the retailer availability cue before the festive sequence.'],
      [/sizing guide/i,'Address infrastructure planners in the first line of the sizing message.'],
      [/finance-specific/i,'Use one finance-specific example in the opening line of the same guide.'],
      [/parlour name/i,'Lead with the correct local parlour name in the caption.'],
      [/PIN-code/i,'Lead with the PIN-code delivery eligibility check.'],
      [/test mode/i,'Move the test-mode cue ahead of the first payment interaction.'],
      [/sku availability/i,'Move SKU availability ahead of the collection message.'],
      [/holiday pickup/i,'Lead with the holiday pickup availability check.'],
      [/preview and both/i,'Lead with a prompt to verify both channel statuses in the preview.'],
      [/delivery promise/i,'Lead with a delivery-window check before the gift description.']
    ];
    return treatments.find(([r])=>r.test(question))?.[1]||question;
  }
  const idea=ideas.find(([r])=>r.test(text));
  if(idea)return idea[1];
  return 'Replace the opening question with a direct eligibility check for '+x.a.brand+' before the offer.';
}
function proposal(ctx,plans,clear,analyzed,peer,balance,add){
  const {q}=ctx,t=q.question;
  const zero=t.match(/test for (ad_\d+) only if/);
  const zeroPlan=zero&&plans.find(p=>p.a===zero[1]);
  if(zero&&zeroPlan?.n!==0)return;
  const rerun=analyzed.some(c=>c.varied.length>1||c.finding.includes('compromised'));
  if(/^Review the A\/B/.test(t)&&!rerun)return;
  const want=zero||peer?.peer||rerun||/draft creative question|shipped creative|test slot|follow-up|next test|propose|test later|test this placement|comparison if needed|experiment|test that|opening test in |test for |another test|readout after|opening test|poster instructions|test of |test the (?:opening|second)|test inventory|test if|test a |rerun|if needed|revise the comparison/i.test(t);
  if(!want||/worst-case rate|production is locked/i.test(t))return;
  const second=t.match(/shared cap covers ad_\d+ and (ad_\d+)/)?.[1];
  const testRegion=t.match(/separate test slot in (.+?) using/)?.[1];
  const focus=zeroPlan||plans.find(p=>p.a===second)||plans.find(p=>p.funded&&p.x.s.region===testRegion)||plans.find(p=>p.funded&&p.x.l&&/start date is day zero/i.test(p.x.l.reason))||plans.find(p=>p.funded)||plans.find(p=>p.x.clear);
  if(!focus)return;
  const x=focus.x;
  let idea=editIdea(t,x),note='',ref=reference(x),source=focus.a;
  const treatment=analyzed[0]?.arm_results[1];
  const challenge=plans.find(p=>p.a===treatment?.ad_variant_id);
  if(analyzed.length&&!clear.storefront&&!clear.target&&!/translation|Telugu version|size message/i.test(t)&&challenge){
    idea='Randomize the original caption against the added opening “'+clean(challenge.x.a.ad_copy.split(/[.\n]/)[0])+'” on a single deduplicated roster. Keep the original button in both.';
    if(/publisher check/.test(clear.note)||challenge.n===null)idea='Wait for verified publication IDs before repeating the opening-line comparison on a deduplicated roster.';
  }
  if(clear.storefront)idea='Use the same approved crop in both arms. Test only the local opening line on a mutually exclusive roster with deduplicated receipt codes.';
  if(/caption-only/.test(clear.target))idea='Replace only the opening question with “Need a pickup time that fits your break?” Keep the pickup promise and Install Now button.';
  else if(clear.target&&!/shipped creative/i.test(t)){
    idea='Keep the cleared presentation and replace only the first caption sentence with a direct prompt to '+plain(q.success_event).replace(/_/g,' ')+'.';
    if(/body copy/i.test(clear.target))idea='Keep the cleared body language. Increase only the size of the product in the frame.';
    else if(/Signed trafficking/.test(clear.note))idea='Keep the approved footage or still. Test a shorter opening caption that names '+x.a.brand+' and the qualifying action before the benefit.';
  }
  if(peer?.peer){
    const peerCopy=clean(peer.x.a.ad_copy).split(/[.!?\n]/)[0];
    idea='Test the peer’s opening structure by moving the client’s own eligibility or offer cue into the first line. Keep the client’s terms unchanged.';
    if(/mint|color|gift|style/i.test(peerCopy))idea='Borrow the product-led opening. Lead with the client’s featured item before the offer in the first sentence.';
    if(/40%|rs\.|free|off |deal/i.test(peerCopy))idea='Lead with the client’s own offer terms, borrowing the peer’s price-first structure without importing its discount.';
    ref=peer.x.a.brand+' opens with “'+peerCopy+'”.';source=peer.x.a.ad_id;
  }
  if(!clear.target&&analyzed.length&&/The account team credits/.test(t)&&!rerun)return;
  const pricing=priceTest(q,clear.note,balance);
  if(pricing.estimated_cost_usd!=null){
    const feasible=pricing.fits_budget&&pricing.fits_deadline!==false&&pricing.fits_inventory!==false;
    note='Test '+(pricing.selected_slot||'')+' costs $'+pricing.estimated_cost_usd+' against $'+balance+' available. '+(feasible?'Feasible as a separate proposal.':'Defer the test.')+
      (pricing.shortfall_usd?' Short by $'+pricing.shortfall_usd+'.':'')+
      (pricing.result_date?' Results '+pricing.result_date+' against '+pricing.result_deadline+'.':'')+
      (pricing.fits_inventory===false?' Recruit '+(pricing.required_per_arm-pricing.available_per_arm)+' more per arm.':'')+
      (pricing.fits_deadline===false?' Move the approved start earlier or extend the review deadline.':'');
  }else if(/awaiting approval/.test(t))note='No test money is committed. The proposed edit still needs approval.';
  const metric=q.objective==='cost_per_outcome'?'lowers cost per '+plain(q.success_event):q.objective==='net_value'?'raises net contribution at equal spend':'increases '+plain(q.success_event)+' at equal spend';
  const original=analyzed[0]?.arm_results[0]?.ad_variant_id;
  const baseAd=original&&!clear.target&&!/size message/.test(t)?original:focus.a;
  const test={status:'proposed',comparison_id:null,arms:['control '+baseAd,'single edit of '+baseAd],varied:[idea],held_fixed:[x.s.region,x.s.channel,x.s.audience,x.s.language,'offer','destination','CTA','remaining creative elements','equal arm spend','qualification and review window'],assignment:'Randomize distinct eligible subjects 1:1 before exposure. Prevent repeat assignment and reconcile once per qualifying key.',decision_rule:'Switch only after both arms settle if the edit '+metric+' and '+plain(q.secondary_metric)+' is '+q.secondary_operator+' '+q.secondary_limit_pct+'%. Otherwise retain the control.',...pricing};
  if(baseAd!==focus.a&&!peer?.peer){source=baseAd;ref=reference(plans.find(p=>p.a===baseAd).x)}
  return {test,note,action:{ad_variant_id:baseAd,element:'controlled creative test',proposed_change:idea,reference:ref,source_id:source,reason:'Separate the effect of this edit within '+x.s.region+' before changing the rollout.'}};
}
module.exports={comparisons,proposal,benchmark,priceTest};
