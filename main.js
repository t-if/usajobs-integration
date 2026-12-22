'use strict';
const {Platform, requestUrl, Plugin, PluginSettingTab, Setting, SecretComponent, MarkdownRenderChild, Notice, setIcon, normalizePath} = require('obsidian');
// Obsidian mobile has no Node runtime. Use native requests unless running in Electron.
const desktop=Platform?.isDesktopApp===true;
const mobile=Platform?.isMobile===true;
const networkFailure=()=>Error('Network or response error. Check your connection and try again.');
function statusFailure(status){
  return Error('USAJOBS HTTP '+status+([401,403].includes(status)?' • Check both secrets on this device.':status===429?' • Try again later.':''));
}
// requestUrl manages redirects and buffering. Reject late results without retrying
// or exposing response bodies, credentials or native request errors to the UI.
async function nativeGet(url,headers,ms,max){
  let timer,response;
  try{
    response=await Promise.race([
      requestUrl({url,method:'GET',headers,throw:false}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(networkFailure()),ms);})
    ]);
  }catch{throw networkFailure();}
  finally{clearTimeout(timer);}
  if(response.status!==200)throw statusFailure(Number(response.status)||0);
  if(response.arrayBuffer?.byteLength>max)throw networkFailure();
  if(typeof response.text!=='string'||response.text.length>max)throw networkFailure();
  return response.text;
}
async function mobileSearch(query,email,key){
  const raw=await nativeGet('https://data.usajobs.gov/api/Search?'+query,
    {'User-Agent':email,'Authorization-Key':key,Accept:'application/json'},30000,40000000);
  try{return JSON.parse(raw).SearchResult;}catch{throw networkFailure();}
}

const defaults={education:false,additional:false,zone:'device',email:'',key:'',folder:'',series:'',keyword:'',skip:'',interests:'',studentOptions:false,auto:true};
const labels={grad:'Postgraduate',fall:'Fall',spring:'Spring',summer:'Summer',review:'Check eligibility',other:'Other'};
const DAY=86400000, cacheKey='usajobs-integration-v2';
const parts=s=>[...new Set(String(s||'').toLowerCase().split(/[,;\n]/).map(x=>x.trim().replace(/\s+/g,' ')).filter(Boolean))];
const seriesParts=s=>[...new Set(String(s||'').split(/[,;\s]+/).filter(Boolean))];
const clean=s=>String(s??'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
const date=s=>String(s||'').match(/^\d{4}-\d\d-\d\d/)?.[0]||'';
const eastern='America/New_York';
function zoneOf(choice){
  if(choice&&choice!=='device'){
    try{return new Intl.DateTimeFormat('en-US',{timeZone:choice}).resolvedOptions().timeZone;}catch{}
  }
  return new Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
}
const formats=new Map();
function fmt(zone,style){
  const key=zone+' '+style;
  if(!formats.has(key)){
    const options=style==='iso'?{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}:
      {month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'};
    formats.set(key,new Intl.DateTimeFormat('en-US',{timeZone:zone,...options}));
  }
  return formats.get(key);
}
function wall(instant,zone){
  const m=Object.fromEntries(fmt(zone,'iso').formatToParts(instant).map(x=>[x.type,x.value]));
  return m.year+'-'+m.month+'-'+m.day+'T'+m.hour+':'+m.minute+':00';
}
const stamp=(instant,zone)=>fmt(zone,'label').format(instant);
const days=(d,now)=>d?(Date.parse(d)-now)/DAY:Infinity;
const short=d=>d?new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'}):'Verify date';
const link=id=>'https://www.usajobs.gov/job/'+id;
const terms=(s,list)=>parts(list).filter(x=>s.includes(x));
function truncate(text,n){
  if(text.length<=n)return text;
  const cut=text.lastIndexOf(' ',n-1);
  return (cut>0?text.slice(0,cut):text.split(' ')[0]).replace(/[.,;:…]+$/,'')+'…';
}
function studentGroups(title,code,body){
  const intern=/\b(?:interns?|internships?|externs?|externships?|student(?:s)?|co-op|cooperative education)\b/i;
  const grad=/\b(?:recent graduates?|new graduates?|post[- ]?grad(?:uate)?|honors? (?:attorney|law clerk|program)|attorney honors|presidential management fellows?|graduate development program)\b/i;
  const trainee=intern.test(title)||/^\d\d99$/.test(code)||/\b(?:this (?:is an? )?(?:paid |unpaid )?(?:internship|externship)|pathways intern|currently enrolled students|student trainee)\b/.test(body);
  if(grad.test(title)&&!intern.test(title))return ['grad'];
  if(trainee){
    const terms=['fall','spring','summer'].filter(term=>{
      const word=term==='fall'?'(?:fall|autumn)':term;
      return new RegExp('\\b'+word+'\\b','i').test(title)||
        new RegExp('\\b'+word+'\\b(?=\\s*(?:(?:/|and|or|&|,|-)\\s*(?:spring|summer|fall|autumn)\\s*)*(?:20\\d{2}|of 20\\d{2}|semester|term|intern|extern|session|program))|\\b20\\d{2} '+word+'\\b').test(body);
    });
    return terms.length?terms:['review'];
  }
  if(code==='0904'||grad.test(body)||/pending (?:bar|admission)|awaiting (?:bar|admission)|class of 20\d{2}/.test(body))return ['grad'];
  if(code==='0905'||/attorney|counsel|fellowship|trainee|pathways/i.test(title)||/\b(?:current students|must be enrolled|graduating students)\b/.test(body))return ['review'];
  return ['other'];
}
function parse(item,config){
  const d=item.MatchedObjectDescriptor, id=String(item.MatchedObjectId);
  if(!d?.PositionTitle || !/^\d+$/.test(id)) throw Error('Unexpected listing format. Previous results retained.');
  const u=d.UserArea?.Details||{}, title=clean(d.PositionTitle), agency=clean(d.OrganizationName);
  const series=(d.JobCategory||[]).map(c=>String(c.Code).padStart(4,'0'));
  const code=series.find(x=>seriesParts(config.series).includes(x))||series[series.length-1]||'';
  const summary=clean(u.JobSummary), quals=clean([d.QualificationSummary,u.Education,u.Requirements].join(' '));
  const body=[title,summary,clean(u.MajorDuties),quals,clean(u.OtherInformation),clean(u.KeyRequirements)].join(' ').toLowerCase();
  const lanes=studentGroups(title,code,body);
  const lane=lanes[0];
  const grade=[...new Set([u.LowGrade,u.HighGrade].filter(Boolean))].join('–');
  const cap=(body+' '+clean(u.HowToApply)).match(/(?:first |received |limit(?:ed)? (?:of |to )?)([\d,]+) (?:applications|applicants)/i);
  return {id,title,agency,dept:clean(d.DepartmentName),code,seriesCodes:series,grade,lane,lanes,
    place:clean(d.PositionLocationDisplay),posted:date(d.PublicationStartDate),due:date(d.ApplicationCloseDate)||date(d.PositionEndDate),
    highlights:terms(body+' '+agency.toLowerCase(),config.interests).slice(0,4),
    skip:terms((title+' '+agency).toLowerCase(),config.skip)[0]||'',
    cap:cap?.[1]||'',summary:truncate(summary,750),quals:truncate(quals,1000)};
}
// Construct authenticated requests only for the fixed Search endpoint.
function request(query,email,key){
  if(!desktop)return mobileSearch(query,email,key);
  const https=require('https');
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('Network or response error. Check your connection and try again.'));
    const req=https.get('https://data.usajobs.gov/api/Search?'+query,
      {headers:{'User-Agent':email,'Authorization-Key':key,Accept:'application/json'}},res=>{
        res.on('error',fail);
        if(res.statusCode!==200){
          res.resume();
          return reject(statusFailure(res.statusCode));
        }
        let raw='';
        res.setEncoding('utf8');
        res.on('data',chunk=>{raw+=chunk;if(raw.length>40000000)req.destroy(Error('size'));});
        res.on('close',()=>{if(!res.complete)fail();});
        res.on('end',()=>{try{resolve(JSON.parse(raw).SearchResult);}catch{fail();}});
      });
    req.setTimeout(30000,()=>req.destroy(Error('timeout')));
    req.on('error',fail);
  });
}
async function fetchAll(config,email,key,get=request,counts=[],descriptors=new Map()){
  const codes=seriesParts(config.series);
  if(codes.some(x=>!/^\d{4}$/.test(x)))throw Error('Enter four-digit series in settings.');
  const keywords=parts(config.keyword);
  const searches=(codes.length?codes:['']).flatMap(code=>(keywords.length?keywords:['']).map(keyword=>({code,keyword})));
  if(searches.length>40)throw Error('Search too broad. Use fewer series or keywords (40 request limit).');
  const jobs=new Map();
  let requests=0;
  // OR within each list, AND between series and keyword; merge by announcement ID.
  for(const {code,keyword} of searches){
    const ids=new Set();
    for(let page=1;;page++){
      if(++requests>40)throw Error('Search too broad. Narrow the series in settings.');
      const q=new URLSearchParams({SortField:'opendate',SortDirection:'Desc',Fields:'Full',ResultsPerPage:'100',Page:String(page)});
      if(code)q.set('JobCategoryCode',code);
      if(keyword)q.set('Keyword',keyword);
      const result=await get(q,email,key);
      const total=Number(result?.SearchResultCountAll);
      const rows=result?.SearchResultItems??(total===0?[]:null);
      if(!Array.isArray(rows)||!Number.isInteger(total)||total<0||(!rows.length&&total>0))
        throw Error('Unexpected search response. Previous results retained.');
      for(const item of rows){
        const job=parse(item,config);
        jobs.set(job.id,job);
        const d=item.MatchedObjectDescriptor;
        // Retain clip fallbacks while dropping large unused location and search metadata.
        descriptors.set(job.id,mobile?{
          UserArea:{Details:d.UserArea?.Details},QualificationSummary:d.QualificationSummary,
          PositionLocation:(d.PositionLocation||[]).map(loc=>({LocationName:loc.LocationName}))
        }:d);
        ids.add(job.id);
      }
      if((!code&&!keyword)||page*100>=total)break;
    }
    if(code||keyword)counts.push([code,keyword].filter(Boolean).join(' / ')+' · '+ids.size);
  }
  return [...jobs.values()];
}
// Resolve the posting from a web clipping or an earlier saved note.
// A USA Staffing application number is never an announcement ID.
function control(a){
  for(const value of [a?.source].flat()){
    try{
      const u=new URL(String(value));
      if(!/^https?:$/.test(u.protocol)||!/(^|\.)usajobs\.gov$/i.test(u.hostname))continue;
      const id=u.pathname.match(/^\/(?:job|GetJob\/ViewDetails)\/(\d+)\/?$/i)?.[1];
      if(id)return id;
    }catch{}
  }
  return /^\d+$/.test(String(a?.usajobs_id))?String(a.usajobs_id):'';
}
const pad=n=>String(n).padStart(2,'0');
function calendar(d){
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
}
// The API gives a US closing day. Determine the Eastern offset on that day,
// including the March and November transitions, before converting the instant.
function cutoff(day){
  const noon=Date.parse(day+'T12:00:00Z');
  const offset=Date.parse(wall(noon,eastern)+'Z')-noon;
  return Date.parse(day+'T23:59:00Z')-offset;
}
function deadline(day,zone=zoneOf()){
  return wall(cutoff(day),zone);
}
function choices(){
  const zones=new Set([eastern,'America/Chicago','America/Denver','America/Phoenix','America/Los_Angeles','America/Anchorage','Pacific/Honolulu','America/Puerto_Rico','Pacific/Guam','UTC',...(Intl.supportedValuesOf?.('timeZone')||[])]);
  return {device:'Follow device ('+zoneOf()+')',...Object.fromEntries([...zones].map(z=>[z,z.replaceAll('_',' ')]))};
}
const authorOf=j=>j.dept&&!/^(independent agencies|other agencies and independent organizations)$/i.test(j.dept)?j.dept:j.agency;
// Keep the search cache small. Fetch the public announcement only for a requested clip.
// The plugin attaches no credentials or vault data to either public request.
function publicText(id,page){
  if(!/^\d+$/.test(id))return Promise.reject(Error('Invalid control number'));
  const url=page?link(id):'https://data.usajobs.gov/api/HistoricJoa/AnnouncementText?USAJOBSControlNumbers='+id;
  if(!desktop)return nativeGet(url,{Accept:page?'text/html':'application/json'},15000,6000000);
  const https=require('https');
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('Public announcement unavailable'));
    const req=https.get(url,{headers:{Accept:page?'text/html':'application/json','User-Agent':'USAJOBS-Integration/2.7.0'}},res=>{
      res.on('error',fail);
      if(res.statusCode!==200){res.resume();return fail();}
      let raw='';
      res.setEncoding('utf8');
      res.on('data',chunk=>{raw+=chunk;if(raw.length>6000000)req.destroy(Error('size'));});
      res.on('end',()=>res.complete?resolve(raw):fail());
      res.on('aborted',fail);
    });
    const timer=setTimeout(()=>{req.destroy();fail();},15000);
    req.on('error',fail);req.on('close',()=>clearTimeout(timer));
  });
}
function record(data,id){
  if(!data||typeof data!=='object')return null;
  const key=data.usajobsControlNumber??data.USAJOBSControlNumber??data.UsajobsControlNumber??data.usaJobsControlNumber;
  if(key!=null)return String(key)===String(id)?Object.fromEntries(Object.entries(data).map(([k,v])=>[k.toLowerCase(),v])):null;
  for(const child of Object.values(data)){
    const found=record(child,id);if(found)return found;
  }
  return null;
}
function decode(text){
  const codes={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—',bull:'•',rsquo:'’',lsquo:'‘',ldquo:'“',rdquo:'”',hellip:'…'};
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi,(raw,c)=>{
    if(c[0]!=='#')return Object.prototype.hasOwnProperty.call(codes,c)?codes[c]:raw;
    const n=c[1].toLowerCase()==='x'?parseInt(c.slice(2),16):Number(c.slice(1));
    return n>0&&n<=0x10ffff?String.fromCodePoint(n):raw;
  });
}
const stripActive=s=>s.replace(/<!--[\s\S]*?-->|<(script|style|noscript|svg|template|button|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
const untag=s=>decode(stripActive(String(s)).replace(/<[^>]+>/g,' ')).replace(/\s+/g,' ').trim();
const escapeMd=s=>String(s).replace(/[\\`*_\[\]<>~|$]/g,'\\$&').replace(/(^|\s)([#>]|!\[)/g,'$1\\$2');
function prose(value){
  if(Array.isArray(value))return [...new Set(value.map(prose).filter(Boolean))].map(v=>/^[-*] |^\d+[.)] /.test(v)?v:'- '+v).join('\n');
  if(typeof value!=='string')return '';
  let text=stripActive(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');
  const tokens=[];
  const mark=s=>'\u0001'+(tokens.push(s)-1)+'\u0001';
  text=text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi,(_,attrs,body)=>{
    const label=untag(body);
    if(/^help$/i.test(label))return '';
    const href=attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if(!href)return body;
    try{
      const url=new URL(decode(href),'https://www.usajobs.gov/');
      if(!['https:','http:','mailto:'].includes(url.protocol))return body;
      return mark('['+escapeMd(label||url.href)+']('+url.href.replaceAll('(','%28').replaceAll(')','%29')+')');
    }catch{return body;}
  });
  const lists=[];
  text=text.replace(/<\/?[a-z][^>]*>/gi,tag=>{
    const name=tag.match(/^<\/?([a-z0-9]+)/i)?.[1]?.toLowerCase(),end=tag[1]==='/';
    if(name==='ol'||name==='ul'){
      if(end)lists.pop();else lists.push(name==='ol'?Number(tag.match(/start=["']?(\d+)/i)?.[1]||1):null);
      return '\n\n';
    }
    if(name==='li'){
      if(end)return '\n';
      const i=lists.length-1;
      return '\n'+(lists[i]!=null?(lists[i]++)+'. ':'- ');
    }
    if(name==='strong'||name==='b')return mark('**');
    if(name==='em'||name==='i')return mark('*');
    if(name==='br'||name==='tr')return '\n';
    if(/^(p|div|h[1-6]|section|address|dl|dt|dd|blockquote)$/.test(name))return '\n\n';
    return ' ';
  });
  return text.split(/\r?\n/).map(line=>escapeMd(decode(line).replace(/\s+/g,' ').trim().replace(/^•\s*/,'- ')))
    .join('\n').replace(/\u0001(\d+)\u0001/g,(_,i)=>tokens[Number(i)]||'')
    .replace(/\n{3,}/g,'\n\n').replace(/\n\n(?=(?:- |\d+\. ))/g,'\n').trim();
}
function pageSections(html){
  const safe=stripActive(html).replace(/<a\b[^>]*>\s*Help\s*<\/a>/gi,'');
  const headings=[...safe.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)];
  const mapping={'summary':'summary','duties':'duties','requirements':'requirements','conditions of employment':'conditions',
    'qualifications':'qualifications','education':'education','additional information':'extra',
    'how you will be evaluated':'evaluation','required documents':'documents','how to apply':'application',
    'agency contact information':'contact','next steps':'next'};
  const sections={};
  for(const [i,h] of headings.entries()){
    const label=untag(h[2]).toLowerCase().replace(/\s+help$/,'').replace(/:$/,'');
    if(!Object.prototype.hasOwnProperty.call(mapping,label))continue;
    const key=mapping[label];
    let k=i+1;
    while(k<headings.length&&Number(headings[k][1])>Number(h[1])&&!Object.prototype.hasOwnProperty.call(mapping,untag(headings[k][2]).toLowerCase()))k++;
    if(key==='contact'){
      // A contact name or phone label can itself be a heading.
      k=i+1;
      while(k<headings.length&&!/^(next steps|fair and transparent|required documents|how to apply|agency contact information)$/i.test(untag(headings[k][2])))k++;
      if(k===headings.length&&safe.length-h.index>7000)continue;
    }
    const raw=safe.slice(h.index+h[0].length,headings[k]?.index??safe.length);
    if(!sections[key]&&untag(raw).replace(/^help\b/i,'').trim())sections[key]=raw;
  }
  return sections;
}
function contactInfo(raw,u){
  const info={};
  const lines=decode(stripActive(raw||'').replace(/<\/?(?:br|div|p|dt|dd|dl|address|h[1-6]|li|tr|strong|b)\b[^>]*>/gi,'\n')
    .replace(/<[^>]+>/g,'')).split(/\r?\n/).map(l=>l.replace(/\s+/g,' ').trim()).filter(Boolean);
  let field='contact';
  for(let line of lines){
    if(/^(next steps|fair and transparent|agency overview|learn more about this agency)$/i.test(line))break;
    if(/^(help|agency contact information|opens in a new window)$/i.test(line))continue;
    const match=line.match(/^(contact name|name|phone|telephone|e-?mail|address|fax|website|agency contact)(?:\s*:\s*|\s+|$)(.*)$/i);
    if(match){
      const label=match[1].toLowerCase();
      field=/mail/.test(label)?'email':/phone/.test(label)?'phone':/name|contact/.test(label)?'contact':label;
      line=match[2].trim();
    }
    if(!line||!['contact','email','phone','address'].includes(field))continue;
    if(field==='contact'&&/^[^@ ]+@[^@ ]+$/i.test(line))field='email';
    (info[field]??=[]).push(line);
  }
  const fallback={contact:u.AgencyContactName||u.ContactName,phone:u.AgencyContactPhone||u.ContactPhone,
    email:u.AgencyContactEmail||u.ContactEmail,address:u.AgencyContactAddress||u.ContactAddress};
  for(const key of Object.keys(fallback)){
    if(!info[key]?.length&&typeof fallback[key]==='string')info[key]=fallback[key].split(/<br\s*\/?>|\n/i).map(untag).filter(Boolean);
  }
  return info;
}
async function fullListing(j,d={},get=publicText){
  const [api,site]=await Promise.allSettled([get(j.id,false),get(j.id,true)]);
  let h={};
  try{h=record(JSON.parse(api.value),j.id)||{};}catch{}
  const page=pageSections(site.value||'');
  const u=d.UserArea?.Details||{};
  const pick=(...values)=>values.map(prose).find(Boolean)||'';
  const combine=(...values)=>{
    const items=[];
    for(const v of values){
      if(!v)continue;
      const norm=x=>x.replace(/[*\s\-]/g,'').toLowerCase();
      if(items.some(t=>norm(t).includes(norm(v))))continue;
      if(items.length&&norm(v).includes(norm(items[items.length-1])))items.pop();
      items.push(v);
    }
    return items.join('\n\n');
  };
  const summary=pick(h.summary,u.JobSummary,page.summary);
  const conditions=pick(page.conditions,h.requirementsconditionsofemployment,u.KeyRequirements);
  const qualifications=pick(h.requirementsqualifications,d.QualificationSummary,page.qualifications);
  let requirements=pick(h.requirements,u.Requirements,page.requirements);
  if(requirements===conditions||requirements===qualifications)requirements='';

  const locations=[...new Set((d.PositionLocation||[]).map(x=>x.LocationName).filter(Boolean))];
  const close=date(h.positionclosedate)||j.due;
  const detail={summary,requirements,conditions,qualifications,close,locations,
    duties:combine(prose(h.duties),prose(h.majordutieslist))||pick(page.duties,u.MajorDuties),
    evaluation:pick(h.evaluations,u.Evaluations,page.evaluation),
    documents:combine(prose(h.requiredstandarddocuments),prose(h.requireddocuments))||pick(u.RequiredDocuments,page.documents),
    application:pick(h.howtoapply,u.HowToApply,page.application),
    next:pick(h.howtoapplynextsteps,u.WhatToExpectNext,page.next),
    education:pick(h.requirementseducation,u.Education,page.education),
    extra:pick(h.otherinformation,u.OtherInformation,page.extra),
    contact:contactInfo(page.contact,u)};
  return detail;
}
function note(j,zone=zoneOf(),full={},settings={}){
  const author=(authorOf(j)||'USAJOBS').replace(/^Department of /,'U.S. Department of ');
  const title=j.title,source=link(j.id),summary=full.summary||escapeMd(j.summary||'');
  const fields={title,author:[author],position:j.code?[j.code]:[],location:full.locations?.length?full.locations:(j.place?[j.place]:[]),
    description:summary.replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/\\([*_\[\]<>|$])/g,'$1').replace(/\*\*/g,'').replace(/\s+/g,' ').trim(),
    status:false,source,reference:[]};
  const yaml=Object.entries(fields).map(([k,v])=>k+': '+JSON.stringify(v));
  yaml.push('created: '+calendar(new Date()));
  if(j.posted)yaml.push('published: '+j.posted);
  const day=full.close||j.due;
  if(day)yaml.push('due: '+deadline(day,zone),'usajobs_close: '+day);
  yaml.push('type: clipping','tags: [career]','project: [USAJOBS]');
  const body=['# '+escapeMd(title),summary];
  if(j.cap)body.push('> [!warning] Possible early closure\n> Check the announcement for a limit of '+j.cap+' applications.');
  const missing=[];
  function section(heading,key,essential=true){
    if(full[key])body.push(heading,full[key]);
    else if(essential)missing.push(heading.replace(/^#+ /,''));
  }
  section('## Duties','duties');
  if(full.requirements||full.conditions||full.qualifications||(settings.education&&full.education)||(settings.additional&&full.extra))body.push('## Requirements',full.requirements);
  section('### Conditions of employment','conditions');
  section('### Qualifications','qualifications');
  if(settings.education)section('### Education','education',false);
  if(settings.additional)section('### Additional information','extra',false);
  section('## How you will be evaluated','evaluation');
  section('## Required documents','documents');
  body.push('## How to apply');
  if(full.application)body.push(full.application);else missing.push('How to apply');
  body.push('### Agency contact information');
  const cell=key=>(full.contact?.[key]||[]).map(v=>key==='email'&&/^[a-z0-9.+_-]+@[a-z0-9.-]+$/i.test(v)?v:escapeMd(v)).join('<br>')||'—';
  const name=cell('contact');
  body.push(['| Contact | '+(name==='—'?'[View announcement]('+source+')':name)+' |','| --- | --- |',
    '| Phone | '+cell('phone')+' |','| Email | '+cell('email')+' |','| Address | '+cell('address')+' |'].join('\n'));
  section('### Next steps','next');
  if(!full.summary)missing.unshift('Summary');
  if(missing.length)body.splice(1,0,'> [!warning] Incomplete clipping\n> Check [USAJOBS]('+source+') for '+missing.join(', ')+'.');
  return ['---',...yaml,'---',body.filter(Boolean).join('\n\n'),''].join('\n');
}
function filename(j){
  const safe=(j.title+' - '+(j.agency||authorOf(j)||'USAJOBS')).replace(/[\x00-\x1f\\/:*?"<>|#^\[\]]/g,' ').replace(/\s+/g,' ').trim();
  return Array.from(safe).slice(0,58).join('').trim()+' ('+j.id+').md';
}
async function destination(app,override,source){
  const raw=override.trim();
  if(!raw)return app.fileManager.getNewFileParent(source||app.workspace.getActiveFile()?.path||'').path;
  if(raw==='/')return '/';
  if(/^[\\/]|[<>:"|?*\\]|(^|\/)\./.test(raw))throw Error('Invalid folder');
  const dir=normalizePath(raw);
  if(!app.vault.getAbstractFileByPath(dir))await app.vault.createFolder(dir);
  return dir;
}
class Preferences extends PluginSettingTab{
  constructor(app,p){super(app,p);this.p=p;}
  display(){
    const el=this.containerEl,p=this.p;el.empty();
    el.addClass('fd-settings');
    const change=(k,v)=>{p.config[k]=typeof v==='string'?v.trim():v;p.saveData(p.config);};
    for(const [k,name] of [['email','Registered email'],['key','USAJOBS API key']]){
      new Setting(el).setName(name).setDesc('Select or create a separate Obsidian secret.').addComponent(c=>
        new SecretComponent(this.app,c).setValue(p.config[k]).onChange(v=>change(k,v)));
    }
    new Setting(el).setName('Deadline time zone')
      .setDesc('Follow your device or pin a region. Applies to the board and new clips. Existing notes change only on request.')
      .addDropdown(d=>d.addOptions(choices()).setValue(p.config.zone).onChange(v=>{change('zone',v);p.render();}));
    for(const [k,name,desc] of [['folder','New note folder','Blank follows Files and links → Default location for new notes. Enter a vault-relative folder to override.'],
      ['keyword','USAJOBS keywords','Optional comma-separated words or phrases. Searches each separately for every selected series; matches any keyword. Both fields blank loads the 100 newest results.'],
      ['series','Job series','Four-digit codes separated by commas. Each is searched separately. Click Refresh after edits.'],
      ['interests','Highlight terms','Comma-separated phrases. Any match raises priority (up to four distinct matches). Refresh after edits.'],
      ['skip','Set aside','Comma-separated title or agency phrases. Any match sets the listing aside. Restore overrides this for that listing. Refresh after edits.']])
      new Setting(el).setName(name).setDesc(desc).addText(t=>t.setValue(p.config[k]).onChange(v=>change(k,v)));
    new Setting(el).setName('Student Options')
      .setDesc('Group openings by postgraduate and student opportunities across all years. A listing can appear in multiple terms. Check the announcement for eligibility.')
      .addToggle(t=>t.setValue(p.config.studentOptions).onChange(v=>{change('studentOptions',v);p.render();}));
    for(const [k,label] of [['education','Education'],['additional','Additional information']])
      new Setting(el).setName('Include '+label+' in new clips').addToggle(t=>t.setValue(p.config[k]).onChange(v=>change(k,v)));
    new Setting(el).setName('Refresh every six hours while Obsidian is running').addToggle(t=>t.setValue(p.config.auto).onChange(v=>change('auto',v)));
    new Setting(el).setName('Test credentials and fetch listings').addButton(b=>b.setButtonText('Refresh').onClick(()=>p.refresh(true)));
  }
}

function button(parent,text,fn){
  const b=parent.createEl('button',{text}); b.type='button';
  b.onclick=e=>{e.preventDefault();fn();};return b;
}
function iconButton(parent,icon,label,fn){
  const b=button(parent,'',fn);
  b.addClass('fd-icon');
  b.setAttribute('aria-label',label);
  b.title=label;
  setIcon(b,icon);
  return b;
}
// Flat, line-oriented options preserve leading zeroes in series codes.
const viewKeys={browse:'open',new:'fresh',tracking:'saved',completed:'done','set-aside':'hidden'};
const names={open:'Browse',fresh:'New',saved:'Tracking',done:'Completed',hidden:'Set aside'};
const sortKeys={fit:'Fit',deadline:'Closing soon','closing-soon':'Closing soon',newest:'Newest',agency:'Agency',title:'Title'};
const fieldNames='links title agency location series grade posted deadline countdown alerts preview actions'.split(' ');
function optionsFor(raw='',source=''){
  const opts=Object.create(null);
  const bad=msg=>{throw Error('USAJOBS · '+msg);};
  const allowed='title display view views category search agency series location exclude closing posted sort limit fields show-tabs show-search show-refresh show-filter show-more hide-empty'.split(' ');
  for(const [i,line] of raw.split(/\r?\n/).entries()){
    if(!line.trim()||line.trimStart().startsWith('#'))continue;
    const colon=line.indexOf(':');
    const key=line.slice(0,colon).trim().toLowerCase();
    if(colon<1||!allowed.includes(key))bad('Check option on line '+(i+1)+'. Use one key: value per line.');
    if(key in opts)bad('Repeated option '+key+'.');
    const v=line.slice(colon+1).trim().replace(/^(['"])(.*)\1$/,'$2');
    if(!v)bad('Provide a value for '+key+'.');
    opts[key]=v;
  }
  const pick=(k,v,valid)=>{
    v=v.toLowerCase().replace(/\s+/g,'-');
    if(!valid.includes(v))bad(k+' expects '+valid.join(', ')+'.');
    return v;
  };
  const flag=(k,d)=>opts[k]?pick(k,opts[k],['true','false'])==='true':d;
  const list=(k,v,valid)=>[...new Set(v.split(',').map(x=>pick(k,x.trim(),valid)))];
  const mode=pick('display',opts.display||'full',['full','compact','table','dashboard','search']);
  const full=mode==='full',dash=mode==='dashboard';
  const view=viewKeys[pick('view',opts.view||'browse',Object.keys(viewKeys))];
  if(opts.views&&(!dash||opts.view))bad('Use views only for a dashboard, in place of view.');
  const views=list('views',opts.views||opts.view||'browse,new,tracking,completed',Object.keys(viewKeys)).map(k=>viewKeys[k]);
  const sort=sortKeys[pick('sort',opts.sort||'fit',Object.keys(sortKeys))];
  if(opts.limit&&!/^(?:[1-9]\d?|100)$/.test(opts.limit))bad('limit must be 1 to 100.');
  const fields=list('fields',opts.fields||(full? 'links,title,agency,location,deadline,countdown,alerts,preview,actions':
    'links,title,agency,deadline'),fieldNames);
  if(!fields.includes('title'))bad('Include title in fields.');
  if(mode==='table'&&fields.some(f=>['actions','preview','alerts'].includes(f)))bad('Table fields cannot include actions, preview or alerts.');
  const categories=Object.fromEntries(Object.entries(labels).map(([k,v])=>[v.toLowerCase().replaceAll(' ','-'),k]));
  const groups=opts.category?list('category',opts.category,Object.keys(categories)).map(k=>categories[k]):[];
  const codes=seriesParts(opts.series);
  if(opts.series&&(!codes.length||codes.some(c=>!/^\d{4}$/.test(c))))bad('Use four-digit series codes, e.g. 0904, 0905.');
  const windows={};
  for(const k of ['closing','posted']){
    if(!opts[k])continue;
    let v=opts[k].toLowerCase();
    if(v==='note-month'||v==='note-day'){
      const base=source.split('/').pop().replace(/\.md$/i,'');
      const stamp=base.match(/^(\d{4}-\d\d)(-\d\d)?(?:\b|$)/);
      if(!stamp||(v==='note-day'&&!stamp[2]))bad(v+' needs a filename starting with '+(v==='note-day'?'YYYY-MM-DD':'YYYY-MM')+'.');
      v=stamp[1]+(v==='note-day'?stamp[2]:'');
    }
    if(!['today','this-month',...(k==='closing'?['overdue','upcoming','tomorrow']:[])].includes(v)
      &&!/^\d{1,4}d$/.test(v)&&!/^\d{4}-(0[1-9]|1[012])$/.test(v)
      &&!(/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().startsWith(v)))
      bad('Invalid '+k+' window. Try 7d, this-month, YYYY-MM or YYYY-MM-DD.');
    windows[k]=v;
  }
  const tabs=flag('show-tabs',full&&!opts.view);
  if((dash||view==='hidden')&&tabs)bad('Remove show-tabs for a dashboard or set-aside view.');
  const filter=flag('show-filter',full&&(tabs||view==='open')&&!groups.length);
  if(filter&&(dash||(!tabs&&view!=='open')))bad('show-filter requires a Browse list.');
  const search=flag('show-search',full||mode==='search');
  if(mode==='search'&&!search)bad('Search display requires show-search.');
  return {mode,full,dash,view,views,sort,tabs,filter,search,groups,codes,...windows,
    title:opts.title,fields,words:wordsOf(opts.search),agencies:parts(opts.agency),places:parts(opts.location),exclude:parts(opts.exclude),
    refresh:flag('show-refresh',full),more:flag('show-more',!opts.limit),hide:flag('hide-empty',false),
    limit:Number(opts.limit||(full?10:5)),configured:!!Object.keys(opts).length};
}
const wordsOf=s=>String(s||'').toLowerCase().split(/\s+/).filter(Boolean);
function within(value,day,now,expired,posted=false){
  if(!value)return true;
  if(!day)return false;
  const n=days(day,now);
  if(value==='today')return n===0;
  if(value==='tomorrow')return n===1;
  if(value==='overdue')return n<0||expired;
  if(value==='upcoming')return n>=0&&!expired;
  if(value==='this-month')return day.slice(0,7)===new Date(now).toISOString().slice(0,7);
  if(/^\d+d$/.test(value))return (posted?n<=0:n>=0&&!expired)&&Math.abs(n)<=parseInt(value,10);
  return day.startsWith(value);
}
const lower=x=>String(x??'').toLowerCase();
function localMatch(j,o,p,day,now,clock){
  if(o.codes.length&&![j.code,j.seriesCodes].flat().some(v=>v&&o.codes.includes(String(v||'').padStart(4,'0'))))return false;
  if(o.groups.length&&!o.groups.some(k=>j.lanes?.includes(k)))return false;
  if(o.places.length&&!o.places.some(x=>lower(j.place).includes(x)))return false;
  if(!within(o.posted,j.posted,now,false,true))return false;
  if(o.closing&&!within(o.closing,day(j),now,!!(j.due&&!j.legacy&&clock>=cutoff(j.due)+60000)))return false;
  if(!o.agencies.length&&!o.exclude.length&&!o.words.length)return true;
  const agencies=[j.agency,j.dept,j.originalAgency].filter(Boolean).map(lower);
  const aliases=agencies.map(x=>p.acronyms?.get(x.replace(/[^a-z0-9]/g,'')));
  if(o.agencies.length&&!o.agencies.some(x=>aliases.includes(x)||agencies.some(a=>a.includes(x))))return false;
  const text=[j.id,j.title,...agencies,...aliases,j.place,j.code,j.seriesCodes,j.grade,j.savedDescription,j.summary,j.quals,j.posted,j.due,j.highlights,j.lane,j.skip,j.cap,j.lanes?.map(k=>labels[k])].join(' ').toLowerCase();
  return o.words.every(w=>text.includes(w))&&!o.exclude.some(w=>text.includes(w));
}
function attachDeadline(el,tooltip,instant){
  el.title=tooltip;
  if(!mobile||!instant)return;
  el.setAttribute('aria-label',tooltip);
  el.onclick=e=>{e.preventDefault();e.stopPropagation();new Notice(tooltip);};
}
function jobLinks(parent,j,s,p,source){
  const links=parent.createDiv({cls:'fd-links'});
  const web=links.createEl('a',{cls:'fd-web',href:link(j.id),
    attr:{target:'_blank',rel:'noopener noreferrer','aria-label':'Open '+j.title+' on USAJOBS',title:'Open on USAJOBS · '+j.id}});
  setIcon(web,'earth');
  const action=iconButton(links,s?'file-text':'file-plus',s?'Open note · '+j.title:'Clip · '+j.title,
    ()=>s?p.openSaved(s):p.track(j,source));
  action.title=s?'Open note · '+s.file.path:'Clip to a new note';
}

class Board extends MarkdownRenderChild{
  constructor(el,p,source,raw=''){
    super(el);this.source=source;this.p=p;this.o=optionsFor(raw,source);
    this.tab=this.o.view;this.filter='open';this.query='';this.limit=this.o.limit;this.order=this.o.sort;
  }
  onload(){
    const o=this.o;
    const root=this.root=this.containerEl.createDiv({cls:'fed-desk'});
    if(mobile&&Platform.isPhone)root.addClass('fd-phone');
    if(!o.full)root.addClass('fd-'+o.mode);
    if(o.title)root.createDiv({cls:'fd-caption',text:o.title});
    const bar=root.createDiv({cls:'fd-bar'});
    bar.hidden=!(o.tabs||o.refresh||(o.search&&o.mode!=='search'));
    this.tabs=bar.createDiv({cls:'fd-tabs'});
    this.tabs.hidden=!o.tabs;
    const tools=bar.createDiv({cls:'fd-tools'});
    const controls=root.createDiv({cls:'fd-controls'});
    controls.hidden=o.mode!=='search';
    const toggle=iconButton(tools,'search','Search and sort',()=>{
      controls.hidden=!controls.hidden;
      toggle.setAttribute('aria-expanded',String(!controls.hidden));
      if(!controls.hidden)search.focus();
    });
    toggle.setAttribute('aria-expanded','false');
    this.refreshButton=iconButton(tools,'refresh-cw','Refresh',()=>this.p.refresh(true));
    toggle.hidden=!o.search||o.mode==='search';
    this.refreshButton.hidden=!o.refresh;
    const search=controls.createEl('input',{attr:{type:'search',autocapitalize:'off',autocorrect:'off',spellcheck:'false',enterkeyhint:'search',placeholder:'Search listings…','aria-label':'Filter federal jobs'}});
    search.onkeydown=e=>{
      if(mobile&&e.key==='Enter'){e.preventDefault();search.blur();return;}
      if(e.key==='Escape'){
        e.preventDefault();e.stopPropagation();
        search.value='';search.oninput();if(o.mode!=='search'){toggle.click();toggle.focus();}
      }
    };
    search.oninput=()=>{toggle.setAttribute('aria-pressed',String(!!search.value||this.order!==o.sort));this.query=search.value;this.limit=this.o.limit;this.render();};
    const sort=controls.createEl('select',{attr:{'aria-label':'Sort jobs'}});
    for(const text of new Set(Object.values(sortKeys)))sort.createEl('option',{text});
    sort.value=this.order;
    sort.onchange=()=>{this.order=sort.value;search.oninput();};
    // On phones, share one line between the picker and the two tools.
    this.filterbar=root.createDiv({cls:'fd-filterbar'});
    if(mobile&&Platform.isPhone){
      const toolbar=root.createDiv({cls:'fd-mobile-tools'});
      tools.hidden=!o.refresh&&(!o.search||o.mode==='search');
      toolbar.append(this.filterbar,tools);
      root.insertBefore(toolbar,controls);
      bar.hidden=!o.tabs;
    }
    this.info=root.createDiv({cls:'fd-status'});
    this.info.setAttribute('role','status');
    if(o.dash){
      this.tiles=root.createDiv({cls:'fd-tiles'});
      if(o.views.length===3)this.tiles.addClass('fd-three');
    }
    this.list=root.createDiv({cls:'fd-list'});
    this.render();
    this.p.boards.add(this);
  }
  onunload(){this.p.boards.delete(this);}
  render(){
    const zone=zoneOf(this.p.config.zone);
    const clock=Date.now(),now=Date.parse(date(wall(clock,zone)));
    const p=this.p,c=p.cache,saved=p.index||(p.index=p.saved()),all=new Map(c.jobs.map(j=>[j.id,j]));
    const o=this.o,fields=o.fields;
    const has=f=>fields.includes(f);
    this.root.hidden=false;
    this.info.setText(o.refresh?(p.error||(p.busy?'Searching USAJOBS…':'')):'');
    const refresh=p.busy?'Refreshing…':c.time?'Refresh · '+(c.limited?'Latest 100 · ':'')+'Updated '+short(date(wall(c.time,zone))):'Refresh';
    this.refreshButton.title=refresh;
    this.refreshButton.setAttribute('aria-label',refresh);
    this.refreshButton.disabled=!!p.busy;
    const buckets={open:[],fresh:[],grad:[],fall:[],spring:[],summer:[],review:[],other:[],hidden:[],saved:[],done:[]};
    const dates=new Map();
    const displayDay=j=>{
      if(!j.due||j.legacy)return j.due;
      if(!dates.has(j.due))dates.set(j.due,date(deadline(j.due,zone)));
      return dates.get(j.due);
    };
    const matches=j=>localMatch(j,o,p,displayDay,now,clock);
    const freshIds=new Set(c.fresh),hiddenIds=new Set(c.hide);
    for(const j of c.jobs){
      j.lanes??=[j.lane||"other"];
      if(saved.has(j.id)||!matches(j))continue;
      if(j.skip||hiddenIds.has(j.id)){buckets.hidden.push(j);continue;}
      buckets.open.push(j);for(const key of j.lanes)buckets[key].push(j);
      if(freshIds.has(j.id))buckets.fresh.push(j);
    }
    for(const [id,s] of saved){
      const j=all.get(id)||s;
      const closing=all.get(id)?.due||s.close;
      const item={...j,title:s.title||j.title,originalAgency:j.agency,agency:s.agency||j.agency,
        savedDescription:s.savedDescription,place:j.place||s.place,posted:j.posted||s.posted,code:j.code||s.code,seriesCodes:j.seriesCodes||s.seriesCodes,
        missing:c.time&&!all.has(id)&&!s.done,due:closing||s.due,legacy:!closing};
      if(!item.lanes)item.lanes=studentGroups(item.title,item.code,lower([item.title,item.summary||item.savedDescription].join(' ')));
      if(matches(item))buckets[s.done?'done':'saved'].push(item);
    }
    this.tabs.empty();
    const students=p.config.studentOptions;
    const tabs={open:'Browse',fresh:'New',saved:'Tracking',done:'Completed'};
    if(!this.started){
      if(!o.configured&&!buckets.open.length&&saved.size)this.tab=buckets.saved.length?'saved':'done';
      this.started=true;
    }
    if(o.tabs)for(const [k,label] of Object.entries(tabs)){
      const b=button(this.tabs,label,()=>{
        this.tab=k;this.limit=this.o.limit;
        if(k==='open')this.filter='open';
        this.render();
      });
      if(buckets[k].length)b.createSpan({cls:'fd-count',text:String(buckets[k].length)});
      b.setAttribute('aria-pressed',String(this.tab===k));
    }
    this.filterbar.empty();
    const filters={open:'All openings',...(students?labels:{}),hidden:'Set aside'};
    if(!filters[this.filter]||(!buckets.hidden.length&&this.filter==='hidden'))this.filter='open';
    this.filterbar.hidden=!o.filter||this.tab!=='open'||(!students&&!buckets.hidden.length);
    if(!this.filterbar.hidden){
      const select=this.filterbar.createEl('select',{attr:{'aria-label':'Filter openings'}});
    for(const [k,label] of Object.entries(filters)){
        if(k==='hidden'&&!buckets.hidden.length)continue;
        const opt=select.createEl('option',{text:label+' ('+buckets[k].length+')'});
        opt.value=k;
      }
      select.value=this.filter;
      select.onchange=()=>{this.filter=select.value;this.limit=this.o.limit;this.render();};
    }
    const view=o.dash?this.selected:this.tab==='open'?this.filter:this.tab;
    this.list.empty();
    const extra=wordsOf(this.query);
    const narrow=items=>extra.length?items.filter(j=>localMatch(j,{...o,words:extra},p,displayDay,now,clock)):items;
    if(o.dash){
      this.tiles.empty();
      let any=false;
      for(const k of o.views){
        const n=narrow(buckets[k]).length;
        if(n)any=true;
        const tile=button(this.tiles,'',()=>{
          this.selected=this.selected===k?null:k;this.limit=o.limit;this.render();
          this.tiles.children[o.views.indexOf(k)].focus();
        });
        tile.setAttribute('aria-pressed',String(view===k));
        tile.createSpan({cls:'fd-total',text:String(n)});
        tile.createSpan({text:names[k]});
      }
      if(!any&&o.hide&&!extra.length&&!o.search&&!o.refresh)this.root.hidden=true;
      if(!view)return;
    }
    if(o.mode==='search'&&!extra.length)return;
    const rows=narrow(buckets[view]);
    const rank=j=>{
      if(!students)return -(j.highlights?.length||0);
      const senior=parseInt(j.grade,10)>=13?8:0;
      return ({grad:0,fall:1,spring:1,summer:1,review:2,other:3}[j.lane]??4)*10+senior-(j.highlights?.length||0);
    };
    rows.sort((a,b)=>
      (this.order==='Title'?a.title.localeCompare(b.title):0)||
      (this.order==='Agency'?lower(a.agency).localeCompare(lower(b.agency)):0)||(this.order==='Fit'&&!['saved','done'].includes(view)?rank(a)-rank(b):0)||
      (this.order==='Newest'?(b.posted||'').localeCompare(a.posted||''):0)||days(displayDay(a),now)-days(displayDay(b),now)||a.title.localeCompare(b.title));
    if(!rows.length&&o.hide&&!o.dash&&!extra.length&&!o.tabs&&!o.search&&this.filterbar.hidden&&this.filter==='open'&&!o.refresh){this.root.hidden=true;return;}
    if(!rows.length&&(!o.refresh||(!p.busy&&!p.error))){
      let message='No listings.';
      if(this.query||o.configured)message=!c.time&&!['saved','done'].includes(view)?'Refresh the USAJOBS feed to load openings.':'No matches.';
      else if(view==='fresh')message='No new listings since the last search.';
      else if(view==='open'){
        if(!c.time)message='Click Refresh to load openings.';
        else if(!c.jobs.length)message='USAJOBS returned 0 results. '+(c.hasKeyword?'Try clearing the USAJOBS keyword.':'Check the job series and refresh.');
        else message=[c.jobs.length-buckets.hidden.length+' already saved',buckets.hidden.length+' set aside'].join(' · ');
      }
      this.list.createDiv({cls:'fd-empty',text:message});
    }
    let body;
    if(o.mode==='table'&&rows.length){
      const wrap=this.list.createDiv({cls:'fd-table-wrap'});
      const table=wrap.createEl('table',{attr:{'aria-label':o.title||'USAJOBS'}});
      const header=table.createEl('thead').createEl('tr');
      for(const f of fields)header.createEl('th',{text:f[0].toUpperCase()+f.slice(1),attr:{scope:'col'}});
      body=table.createEl('tbody');
    }
    for(const j of rows.slice(0,this.limit)){
      const s=saved.get(j.id),n=days(displayDay(j),now);
      const instant=j.due&&!j.legacy?cutoff(j.due):null;
      const target=instant?wall(instant,zone):'';
      const differs=s&&target&&s.raw.slice(0,16)!==target.slice(0,16);
      const expired=instant&&clock>=instant+60000;
      const day=displayDay(j);
      const relative=!day||s?.done?'':expired||n<0?'Past due':n===0?'Today':n===1?'Tomorrow':n+'d left';
      const tooltip=instant?'Closes '+stamp(instant,zone):day||'No closing date';
      const soon=!expired&&n>=0&&n<=5&&!s?.done;
      const values={title:j.title,agency:j.agency,location:j.place,series:j.code,grade:j.grade,
        posted:j.posted?short(j.posted):'',deadline:day?short(day):'',countdown:relative};
      if(body){
        const tr=body.createEl('tr');
        for(const f of fields){
          const cell=tr.createEl('td');
          if(f==='links')jobLinks(cell,j,s,p,this.source);
          else {
            const isDate=f==='deadline'||f==='countdown';
            const display=String(values[f]||'—');
            const target=mobile&&instant&&isDate&&values[f]?cell.createEl('button',{cls:'fd-tap-date',attr:{type:'button'}}):cell;
            target.setText(display);
            if(isDate){
              if(values[f])attachDeadline(target,tooltip,instant);
              if(soon)target.addClass('fd-soon');
            }
          }
        }
        continue;
      }
      const row=this.list.createDiv({cls:'fd-row'});
      if(has('links'))jobLinks(row,j,s,p,this.source);
      const main=row.createDiv({cls:'fd-main'});
      main.createSpan({cls:'fd-title',text:j.title});
      const changed=s&&all.get(j.id)?.due&&(s.close?s.close!==j.due:
        s.due&&s.due!==j.due&&s.due!==displayDay(j));
      const meta=fields.filter(f=>['agency','location','series','grade','posted'].includes(f)&&values[f])
        .map(f=>({series:'Series ',grade:'Grade ',posted:'Posted '}[f]||'')+values[f]).join(' · ');
      if(meta)main.createDiv({cls:'fd-meta',text:meta,attr:{title:meta}});
      if(has('deadline')||(has('countdown')&&relative)){
        const host=mobile&&Platform.isPhone?main:row;
        const when=mobile&&instant?host.createEl('button',{cls:'fd-date fd-tap-date',attr:{type:'button'}}):host.createDiv({cls:'fd-date'});
        if(has('deadline'))when.createSpan({text:values.deadline||'—',cls:soon?'fd-soon':''});
        if(relative&&has('countdown'))when.createSpan({cls:has('deadline')?'fd-meta':'',text:relative});
        attachDeadline(when,tooltip,instant);
      }
      const alerts=[!s&&freshIds.has(j.id)&&view!=='fresh'?'New':'',!s?.done&&j.cap?'Possible cap '+j.cap:'',changed?'Date differs':''].filter(Boolean);
      if(has('alerts')&&alerts.length)main.createDiv({cls:'fd-alert',text:alerts.join(' · ')});
      if(!has('preview')&&!has('actions'))continue;
      const actions=main.createDiv({cls:'fd-actions'});
      // Only expose a preview for actual prose. Identifiers live on the globe.
      if(has('preview')&&(j.summary||j.quals)){
        const preview=row.createDiv({cls:'fd-preview'});
        const expanded=this.expanded??=new Set();
        const toggle=button(actions,'Preview',()=>{
          if(expanded.has(j.id))expanded.delete(j.id);else expanded.add(j.id);
          show();
        });
        function show(){
          preview.hidden=!expanded.has(j.id);
          toggle.setText(preview.hidden?'Preview':'Close preview');
          toggle.setAttribute('aria-expanded',String(!preview.hidden));
        }
        show();
        const attrs=[j.dept!==j.agency?j.dept:'',j.code?'Series '+j.code:'',j.grade?'Grade '+j.grade:'',students?j.lanes?.map(k=>labels[k]).join(' / '):'',j.posted?'Posted '+short(j.posted):'',instant?'Closes '+stamp(instant,zone):''].filter(Boolean);
        if(attrs.length)preview.createDiv({cls:'fd-meta',text:attrs.join(' · ')});
        for(const v of [j.summary,j.quals])if(v)preview.createEl('p',{text:v});
        const matched=[j.skip,...(j.highlights||[])].filter(Boolean);
        if(matched.length)preview.createDiv({cls:'fd-meta',text:matched.join(' · ')});
      }
      if(!has('actions'))continue;
      if(differs&&!s.done){
        const revise=button(actions,'Update note deadline',()=>{
          if(revise.dataset.confirm!=='yes'){
            revise.dataset.confirm='yes';
            revise.setText('Confirm '+target.replace('T',' ')+' · '+zone);
            return;
          }
          revise.disabled=true;
          p.updateDue(s,j.due,target).finally(()=>{revise.disabled=false;});
        });
      }
      if(!s)button(actions,view==='hidden'?'Restore':'Set aside',()=>{
        if(view==='hidden'){c.hide=c.hide.filter(x=>x!==j.id);c.keep=[...new Set([...c.keep,j.id])];j.skip='';}
        else{c.hide.push(j.id);c.keep=c.keep.filter(x=>x!==j.id);}
        p.persist();p.render();
      });
    }
    if(o.more&&rows.length>this.limit)button(this.list,'Show more · '+(rows.length-this.limit)+' left',()=>{this.limit+=o.limit;this.render();});
    if(view==='fresh'&&has('actions')&&rows.length){
      const matched=new Set(rows.map(j=>j.id));
      button(this.list,matched.size===freshIds.size?'Mark all new as seen':'Mark '+matched.size+' matches as seen',()=>{
        c.fresh=c.fresh.filter(id=>!matched.has(id));p.persist();p.render();
      });
    }
  }
}
module.exports=class UsajobsIntegration extends Plugin{
  async onload(){
    const savedConfig=await this.loadData()||{};
    this.config={...defaults,...savedConfig,studentOptions:savedConfig.studentOptions??!!savedConfig.springYear};
    delete this.config.springYear;
    this.cache={jobs:[],time:0,hide:[],keep:[],fresh:[],seen:[],...this.app.loadLocalStorage(cacheKey)};
    this.boards=new Set();this.pending=new Set();
    for(const j of this.cache.jobs){
      j.lanes??=studentGroups(j.title,j.code,[j.title,j.summary,j.quals].join(' ').toLowerCase());
      j.lane=j.lanes[0];
    }
    this.acronyms=new Map();
    requestUrl({url:'https://data.usajobs.gov/api/codelist/agencysubelements'}).then(res=>{
      if(this.closed)return;
      for(const item of res.json.CodeList[0].ValidValue){
        if(item.Acronym&&item.Value&&item.IsDisabled!=='Yes')
          this.acronyms.set(item.Value.toLowerCase().replace(/[^a-z0-9]/g,''),item.Acronym.toLowerCase());
      }
      this.render();
    }).catch(()=>console.warn('USAJOBS acronym lookup failed'));
    this.addSettingTab(new Preferences(this.app,this));
    this.addCommand({id:'refresh',name:'Refresh openings',callback:()=>this.refresh(true)});
    for(const lang of ['usajobs','federal-jobs'])this.registerMarkdownCodeBlockProcessor(lang,(raw,el,ctx)=>{
      try{ctx.addChild(new Board(el,this,ctx.sourcePath,raw));}
      catch(e){el.createDiv({cls:'fd-block-error',text:e.message});}
    });
    const update=()=>{this.index=null;clearTimeout(this.timer);this.timer=setTimeout(()=>this.render(),350);};
    this.registerEvent(this.app.metadataCache.on('changed',(f,data,m)=>{if(control(m?.frontmatter)||this.ids?.has(f.path))update();}));
    this.registerEvent(this.app.vault.on('delete',update));
    this.registerEvent(this.app.vault.on('rename',update));
    const tick=()=>{
      if(this.closed||(mobile&&document.hidden))return;
      if(this.config.auto&&this.config.email&&this.config.key&&Date.now()-Math.max(this.cache.time,this.lastTry||0)>=6*3600000)this.refresh(false);
      else this.render();
    };
    // A suspended app may miss interval ticks and a local calendar rollover.
    if(mobile)this.registerDomEvent(document,'visibilitychange',()=>{
      if(!document.hidden&&this.app.workspace.layoutReady!==false){this.index=null;tick();}
    });
    let currentZone=zoneOf(this.config.zone);
    this.registerDomEvent(window,'focus',()=>{
      const next=zoneOf(this.config.zone);
      if(next!==currentZone){currentZone=next;this.render();}
    });
    this.app.workspace.onLayoutReady(()=>{this.index=null;tick();});
    this.registerEvent(this.app.metadataCache.on('resolved',()=>{if(!this.ready){this.ready=true;update();}}));
    this.registerInterval(window.setInterval(tick,900000));
  }
  onunload(){this.closed=true;clearTimeout(this.timer);this.boards.clear();}
  persist(){this.app.saveLocalStorage(cacheKey,this.cache);}
  render(){for(const b of this.boards)b.render();}
  saved(){
    const m=new Map();this.ids=new Set();
    for(const f of this.app.vault.getMarkdownFiles()){
      const a=this.app.metadataCache.getFileCache(f)?.frontmatter;
      if(!a?.usajobs_id&&!String(a?.source||'').toLowerCase().includes('usajobs.gov/'))continue;
      const id=control(a);
      if(!id)continue;
      this.ids.add(f.path);
      if(m.get(id)?.done)continue;
      m.set(id,{id,file:f,title:String(a.title||(!Array.isArray(a.position)&&a.position)||f.basename||''),agency:[a.author||a.agency].flat().join(', '),place:a.location,posted:date(a.published),savedDescription:clean(a.description),seriesCodes:[a.series,a.position].flat().filter(Boolean),code:a.series||[a.position].flat().find(v=>/^\d{4}$/.test(v)),close:date(a.usajobs_close),raw:String(a.due||''),due:date(a.due),done:a.status===true});
    }
    return m;
  }
  async updateDue(saved,day,target){
    try{
      await this.app.fileManager.processFrontMatter(saved.file,a=>{
        if(control(a)!==saved.id||String(a.due||'')!==saved.raw||a.status===true||date(a.usajobs_close)!==saved.close)throw Error();
        a.due=target;
        a.usajobs_close=day;
      });
      new Notice('Deadline updated.');
    }catch{new Notice('Could not update deadline. Check the note and try again.');}
  }
  async refresh(manual){
    if(this.busy||this.closed)return;
    this.busy=true;this.error='';this.render();
    try{
      const cfg={...this.config};
      const read=k=>k&&this.app.secretStorage?.getSecret(k)?.trim();
      const email=read(cfg.email),key=read(cfg.key);
      if(!email?.includes('@')||!key)throw Error('Select your registered email and key in USAJOBS Integration settings on this device.');
      this.lastTry=Date.now();
      const counts=[];
      const descriptors=new Map();
      const jobs=await fetchAll(cfg,email,key,(...args)=>{
        if(this.closed)throw networkFailure();
        return request(...args);
      },counts,descriptors);
      if(this.closed)return;
      const c=this.cache,seen=new Set(c.seen),fresh=new Set(c.fresh);
      for(const j of jobs){if(c.keep.includes(j.id))j.skip='';if(c.time&&!seen.has(j.id))fresh.add(j.id);seen.add(j.id);}
      const next={...c,counts,hasKeyword:!!parts(cfg.keyword).length,limited:!parts(cfg.keyword).length&&!seriesParts(cfg.series).length,time:Date.now(),jobs,seen:[...seen].slice(-12000),fresh:jobs.filter(j=>fresh.has(j.id)).map(j=>j.id)};
      this.app.saveLocalStorage(cacheKey,next);this.cache=next;this.descriptors=descriptors;
      if(manual)new Notice(jobs.length+' unique listing'+(jobs.length===1?'':'s')+' loaded.'+
        (counts.length?'\n'+counts.slice(0,8).join('   |   ')+(counts.length>8?'   |   +'+(counts.length-8)+' searches':''):''),7000);
    }catch(e){
      if(this.closed)return;
      this.error=/^(USAJOBS HTTP|Select your|Network or|Unexpected |Enter four|Search too)/.test(e.message)?e.message:'Refresh failed. Check connection, settings and local storage.';
      if(this.cache.time)this.error+=' Showing '+short(date(wall(this.cache.time,zoneOf(this.config.zone))))+'.';
      if(manual)new Notice(this.error);
    }finally{this.busy=false;this.render();}
  }
  async openSaved(s){
    try{await this.app.workspace.getLeaf('tab').openFile(s.file);}
    catch{new Notice('Could not open this note. Refresh the list and try again.');}
  }
  async track(j,source){
    if(this.pending.has(j.id))return;
    this.pending.add(j.id);
    try{
      const {vault,workspace}=this.app;
      let file=this.saved().get(j.id)?.file;
      if(!file){
        const dir=await destination(this.app,this.config.folder,source);
        const path=normalizePath((dir&&dir!=='/'?dir+'/':'')+filename(j));
        if(vault.getAbstractFileByPath(path)){new Notice('File exists. Check '+path);return;}
        const loading=new Notice('Loading announcement…',0);
        let detail;
        try{detail=await fullListing(j,this.descriptors?.get(j.id));}
        finally{loading.hide?.();}
        if(this.closed)return;
        file=this.saved().get(j.id)?.file;
        if(!file){
          if(!detail.duties&&!detail.documents&&!detail.application&&!detail.qualifications){
            new Notice('Full announcement unavailable. Refresh listings and try Clip again. No note created.');return;
          }
          file=await vault.create(path,note(j,zoneOf(this.config.zone),detail,this.config));
        }
      }
      await workspace.getLeaf('tab').openFile(file);
    }catch{new Notice('Could not open the application. Check the folder, file name and vault permissions.');}
    finally{this.pending.delete(j.id);}
  }
};
