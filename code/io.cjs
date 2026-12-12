const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..');
const data=path.resolve(process.env.CAMPAIGN_DATA || path.join(root,'dataset'));
function parse(text){
  const rows=[];let row=[],s='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"'){
      if(quoted && text[i+1]==='"'){s+=c;i++}else quoted=!quoted;
    }else if(!quoted && (c==='\n'||c===',')){
      row.push(s);s='';
      if(c==='\n'){if(row.length>1)rows.push(row);row=[]}
    }else if(c!=='\r')s+=c;
  }
  if(quoted) throw Error("Malformed CSV");
  if(s||row.length)rows.push([...row,s]);
  const cols=rows.shift();
  return rows.map(r=>{if(r.length!==cols.length)throw Error('Bad CSV width');return Object.fromEntries(cols.map((k,i)=>[k,r[i]]))});
}
function read(name){return parse(fs.readFileSync(path.resolve(data,name),'utf8').replace(/^\uFEFF/,''))}
function group(rows,key){
  const map=new Map();
  for(const r of rows){let k=typeof key==='function'?key(r):r[key];if(!map.has(k))map.set(k,[]);map.get(k).push(r)}
  return map;
}
function load(){
  const tables={};
  for(const name of ['case_scopes','ads','ad_limits','delivery_report','outcome_reports','secondary_reports','ab_tests','video_segment_metrics']){
    const db=new DatabaseSync(path.join(data,name+'.sqlite'),{readOnly:true});
    tables[name]=db.prepare('SELECT * FROM '+name).all();
    db.close();
  }
  const briefs=new Map();
  for(const file of fs.readdirSync(path.join(data,'campaign_briefs'))){
    const body=fs.readFileSync(path.join(data,'campaign_briefs',file),'utf8');
    briefs.set(body.match(/campaign_\d+/)[0],{file,body});
  }
  return {...tables,briefs};
}
module.exports={fs,path,root,data,parse,read,group,load};
