/* Dedicated read-only calendar bridge. Never load the normal calendar UI or auto sync. */
(()=>{'use strict';
const origin='https://goodjob-north-journal.careercounselor1984.workers.dev';
if(window.parent===window)return;
const validDate=s=>typeof s==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s+'T12:00:00Z'))&&new Date(s+'T12:00:00Z').toISOString().slice(0,10)===s;
const email=s=>String(s||'').trim().toLowerCase();
const north=s=>['north','북부','북부센터'].includes(String(s||'').trim());
const reg=s=>String(s||'').trim().toUpperCase();
const safeName=s=>typeof s==='string'&&!!s.trim()&&s.length<=100&&!s.includes('*');
const storage={getItem:key=>{try{const remember=localStorage.getItem('goodjob_schedule_remember_v1')!=='0';return sessionStorage.getItem(key)??(remember?localStorage.getItem(key):null)}catch{return null}},setItem:()=>{},removeItem:()=>{}};
let client=null,used=false;
try{client=window.supabase?.createClient('https://hnhccnyitrlzqprnredi.supabase.co','sb_publishable_3tzdh4GuDjdx9GX8K9B4dQ_4gUaZAds',{auth:{persistSession:true,autoRefreshToken:false,detectSessionInUrl:false,storageKey:'sb-hnhccnyitrlzqprnredi-auth-token',storage}})}catch{}
const session=async()=>{const r=await client.auth.getSession();if(r.error)throw Error('일정표 로그인 상태를 확인해 주세요.');const u=r.data?.session?.user;if(!u?.id||!email(u.email))throw Error('일정표 직원 로그인이 필요합니다.');return {id:u.id,email:email(u.email)}};
const staff=async()=>{const r=await client.rpc('schedule_claim_identity');if(r.error||!r.data?.id||r.data.mustChangePassword||!north(r.data.center))throw Error('북부센터 일정표 직원 권한을 확인해 주세요.');return {id:r.data.id,center:String(r.data.center)}};
window.addEventListener('message',async e=>{
 const d=e.data;if(e.origin!==origin||e.source!==window.parent||d?.type!=='goodjob:client-deadline-preview:v1'||typeof d.requestId!=='string'||!(/^[a-z0-9-]{10,100}$/i.test(d.requestId)))return;
 const answer=(ok,extra={})=>window.parent.postMessage({type:'goodjob:client-deadline-preview-result:v1',requestId:d.requestId,ok,...extra},origin);
 if(used){answer(false,{message:'이미 사용한 비교 요청입니다.'});return}used=true;
 try{
  if(!client)throw Error('일정표 로그인 모듈을 확인해 주세요.');
  const x=d.deadline,now=Date.now(),observed=Date.parse(x?.observedAt),verified=Date.parse(x?.verifiedAt);
  if(d.expectedCenter!=='north'||!email(d.expectedEmail)||!x||x.kind!=='job-expiry'||!['work24-basic','management-workbook-saved'].includes(x.source)||!/^A\d{10,30}$/.test(x.regNo)||!safeName(x.name)||!validDate(x.date)||!Number.isInteger(x.physicalRow)||x.physicalRow<1||!Number.isFinite(observed)||!Number.isFinite(verified)||observed>verified||verified>now||now-observed>86400000)throw Error('확인된 원본 구직기한 자료를 다시 선택하세요.');
  const u=await session();if(email(d.expectedEmail)!==u.email)throw Error('통합본과 일정표의 로그인 직원이 다릅니다.');
  const a=await staff();
  const result=await client.from('schedule_private_items').select('regNo:payload->>regNo,name:payload->>name,jobCertExpire:payload->>jobCertExpire,clientStatus:payload->>clientStatus').eq('user_id',u.id).eq('kind','iap').eq('payload->>regNo',x.regNo).limit(2);
  if(result.error)throw Error('일정표 구직기한 조회 실패. 다시 확인해 주세요.');
  const found=result.data;if(!Array.isArray(found)||found.length!==1)throw Error('일정표에 일치하는 내담자가 한 명인지 확인해 주세요.');
  const row=found[0];if(reg(row.regNo)!==x.regNo||!safeName(row.name)||row.name.trim()!==x.name.trim()||!['','active'].includes(String(row.clientStatus||'')))throw Error('일정표 내담자 이름 또는 관리 상태가 일치하지 않습니다.');
  const previous=String(row.jobCertExpire??'');if(previous&&!validDate(previous))throw Error('일정표 기존 구직기한의 날짜를 확인해 주세요.');
  const later=await session(),b=await staff();if(later.id!==u.id||later.email!==u.email||b.id!==a.id||b.center!==a.center)throw Error('일정표 직원 권한이 변경되었습니다.');
  answer(true,{preview:{action:previous===x.date?'same':'preview',previous,date:x.date}});
 }catch(e){answer(false,{message:String(e?.message||'일정표 비교 실패').slice(0,140)})}
});
window.parent.postMessage({type:'goodjob:client-deadline-preview-ready:v1'},origin);
})();
