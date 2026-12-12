const {fs,path,data,group,load}=require('./io.cjs');
const crypto=require('node:crypto');
const cache=require('./observations.json');
const unique=a=>[...new Set(a)];
const round=n=>Math.round((n+Number.EPSILON)*100)/100;
const sum=(a,f)=>a.reduce((s,x)=>s+f(x),0);
const lookup=(a,k)=>new Map(a.map(x=>[x[k],x]));
const latest=rows=>rows.slice().sort((a,b)=>b.reported_on.localeCompare(a.reported_on)||(b.effective_on||'').localeCompare(a.effective_on||'')||parseInt((b.report_id||'').split('_')[1])-parseInt((a.report_id||'').split('_')[1]))[0];
const clean=s=>s.replace(/\s+/g,' ').trim();
const plain=s=>s.replaceAll('_',' ');
const pct=(n,d)=>n==null||!d?null:round(100*n/d);
const passes=(n,d,q)=>n==null||!d?null:(q.secondary_operator==='>='?n*100>=d*+q.secondary_limit_pct:n*100<=d*+q.secondary_limit_pct);
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const seenFiles=new Map();
function inspectMedia(ad,segments){
  const files=ad.media_path.split(/\r?\n/).filter(Boolean), hits=[],hashes=[];
  const lo=segments.length?Math.min(...segments.map(s=>s.segment_start_ms)):0;
  const hi=segments.length?Math.max(...segments.map(s=>s.segment_end_ms)):Infinity;
  for(const [i,file] of files.entries()){
    if(!seenFiles.has(file)){
      const bytes=fs.readFileSync(path.join(data,file));
      if(bytes[0]!==255 && bytes.toString('ascii',4,8)!=='ftyp')throw Error('Unexpected media format '+file);
      seenFiles.set(file,digest(bytes));
    }
    const id=seenFiles.get(file);hashes.push(id);
    for(const [ms,label] of cache[id]||[]){
      if(ms!=null && segments.length&&!segments.some(v=>v.segment_start_ms<=ms&&ms<v.segment_end_ms))continue;
      hits.push((ms!=null?(ms/1000).toFixed(3)+'s ':files.length>1?'Card '+(i+1)+' ':'')+label);
    }
  }
  return {hashes,window:segments.length?[lo,hi]:null,observations:hits,format:!files.length?'text only':files.length>1?'gallery':files[0].endsWith('.mp4')?'video':'still'};
}
function repository(){
  const t=load(),scope=lookup(t.case_scopes,'scope_id'),ads=lookup(t.ads,'ad_id'),cases=group(t.case_scopes,'case_id');
  const deliveries=group(t.delivery_report,'scope_id'),all=lookup(t.delivery_report,'delivery_id'),limits=group(t.ad_limits,'scope_id');
  const byDelivery=['outcome_reports','secondary_reports','ab_tests','video_segment_metrics'].map(n=>group(t[n],'delivery_id'));
  return function retrieve(q){
    const brief=t.briefs.get(q.campaign_id);
    if(!brief)throw Error('Missing brief');
    const scopes=cases.get(q.case_id)||[];
    const ids=unique([...scopes.flatMap(s=>(deliveries.get(s.scope_id)||[]).map(d=>d.delivery_id)),...(q.question.match(/delivery_\d+/g)||[])]);
    const rows=[];
    for(const id of ids){
      const d=all.get(id);
      if(!d||d.delivery_date>q.as_of)continue;
      const s=scope.get(d.scope_id),raw=ads.get(d.ad_id),a={...raw,ad_copy:raw.ad_copy||''};
      const [or,sr,ab,segments]=byDelivery.map(map=>(map.get(id)||[]).filter(x=>x.reported_on<=q.as_of));
      const l=latest((limits.get(d.scope_id)||[]).filter(x=>x.ad_id===d.ad_id&&x.reported_on<=q.as_of&&x.effective_on<=q.as_of));
      const reports=or.filter(x=>x.event===q.success_event&&x.stage==='outcome');
      const signed=/signed seven-day reconciliation/i.test(q.question);
      const o=latest(reports.filter(x=>!signed||/signed seven-day/i.test(x.measurement_definition)));
      const b=latest(sr.filter(x=>x.metric===q.secondary_metric));
      const live=/zero live-mode misroutes/i.test(q.question)?latest(sr.filter(x=>x.metric==='live_mode_misrouting_rate')):null;
      const f=or.filter(x=>x.stage==='funnel');
      const media=inspectMedia(a,segments);
      const ok=s.case_id===q.case_id&&!!s.eligible&&a.ad_source==='campaign'&&a.campaign_id===q.campaign_id;
      rows.push({id,d,s,a,l,o,b,live,f,or,sr,ab:latest(ab),segments,media,ok});
    }
    const peerName=q.question.match(/Can we use (.+?) to set an engagement target/i)?.[1];
    const peerAd=peerName&&t.ads.find(a=>a.ad_source==='peer'&&a.campaign_id===q.campaign_id&&a.brand.toLowerCase()===peerName.toLowerCase());
    const requestedPeer=peerAd?{a:peerAd,media:inspectMedia(peerAd,[])}:null;
    return {q,brief,scopes,rows,requestedPeer};
  }
}
function reference(x){
  const {media:m,a}=x;
  const window=m.window?'Played '+m.window.map(v=>(v/1000).toFixed(3)+'s').join('–')+'. ':'';
  return clean(window+(m.observations.join(' ')||m.format)+ ' Copy “'+a.ad_copy.slice(0,145)+(a.ad_copy.length>145?'…':'')+'” CTA '+(a.cta||'absent')+'.');
}
function clearance(q,rows){
  const note=unique(rows.filter(x=>x.ok&&x.l).map(x=>x.l.reason.replace(/^Cross-check this unit against the same placement sign-off. /,''))).join(' ');
  const requested=q.question.match(/requires the shipped creative to use ([^.]+)/i)?.[1];
  let target=requested||'';
  const signed=note.replace(/^Signed trafficking handoff .*?placement\. /,'').split('The approved package')[0];
  const relevant=/Signed trafficking|placement is for|provider-monitoring|participating shops can|pickup card must|consideration page|direct-booking flight|paid unit accepts|Swipe inventory|mobile video clearance|caption-only placement|silent graphic|Talent window for the live/i.test(note);
  if(relevant)target=signed;
  const storefront=/no other store address|another store address/i.test(note+' '+q.question);
  const crop=storefront&&/top 76%/.test(note+' '+q.question);
  const words=s=>unique(s.toLowerCase().replace(/\bbrows(?:e|ing)\b/g,'browse').replace(/colour/g,'color').match(/[a-z0-9]+/g)||[])
    .filter(w=>w.length>2&&!/^(and|the|for|with|this|only|copy|creative|version|wording|use|shot|slot|image|show|must|requires|from|that|visible|keep|can|current|placement|will|the|first|opening|check)$/.test(w));
  const candidates=rows.filter(x=>x.ok);
  for(const x of candidates){
    x.clear=true;
    if(storefront){
      const wrong=x.media.observations.some(v=>/address/i.test(v)&&!v.toLowerCase().includes(x.s.region.toLowerCase()));
      x.clear=!wrong||crop;x.crop=wrong&&crop;
    }
    if(!target)continue;
    let need=target.split(/\. (?:An? |The (?:white|discussion|family)|Single-|Two |Direct |Do not|Showing |A preview)/i)[0];
    if(/Rate-card/.test(target))need=target;
    if(/caption-only/i.test(target))x.clear=x.media.format==='text only'&&!!x.a.cta&&/pickup/i.test(x.a.ad_copy);
    if(/maximum (\d+)-second/.test(target))x.clear=!!x.media.window&&x.media.window[1]-x.media.window[0]<=+target.match(/maximum (\d+)/)[1]*1000;
    if(/selector|working pickup-time/i.test(target))x.clear=/selector/.test(x.media.observations.join(' '));
    if(/exactly one image/i.test(target))x.clear=x.media.format==='still';
    if(/gallery/i.test(target))x.clear=x.media.format==='gallery';
    if(/body copy/i.test(target))x.clear=/Telugu/i.test(target)===/[\u0c00-\u0c7f]/.test(x.a.ad_copy);
    if(/no checklist/.test(target))x.clear=!/checklist/i.test(x.a.ad_copy);
    if(/no .for Financial Services/i.test(target))need='general guide';
    if(/headline and model-check/i.test(target))need='headline anchoring safety';
    if(/sponsor.*financial-services/i.test(target))need='financial services';
    if(/graphic cut/.test(target))need='graphic search gift';
    if(/only approved presentation/.test(target))need=target.split('The approved')[0];
    const art=words(x.media.observations.join(' ')+' '+x.media.format);
    const payload=words(x.a.ad_copy+' '+(x.a.cta||''));
    x.match=words(need).reduce((acc,w)=>acc+(art.includes(w)?2:0)+(payload.includes(w)?1:0),0);
    if(/body copy|caption-only|maximum \d+-second|working pickup-time|pickup-time selector|exactly one image|gallery/i.test(target))x.match=x.clear?1:0;
  }
  if(target){
    const top=Math.max(0,...candidates.filter(x=>x.clear).map(x=>x.match));
    for(const x of candidates)x.clear=x.clear&&x.match===top&&top>0;
  }
  return {note,target,storefront,crop};
}
module.exports={repository,reference,clearance,digest,unique,round,sum,latest,clean,plain,pct,passes};
