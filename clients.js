/* Independent client dates. This module never reads or writes schedule_events. */
(function(root){'use strict';
const validDate=v=>root.PrivatePlanner.validDate(v);
const states={active:'참여 중',employed:'취업',paused:'일시 중지',ended:'종료·중단'};
function excluded(payload,event){const rule=payload?.eventRules?.[event.key];if(rule&&typeof rule.excluded==='boolean')return rule.excluded;return ['employed','paused','ended'].includes(payload?.clientStatus)&&validDate(payload.statusDate)&&event.date>=payload.statusDate}
const labels={rediagnosisStart:'재진단 시작일',rediagnosisEnd:'재진단 종료일',rediagnosis:'재진단 지정일',due:'지정일',trainingStart:'훈련 시작',trainingEnd:'훈련 종료',serviceEnd:'서비스 기간만료',jobCertExpire:'구직인증번호 만료',workStart:'출근 예정',attendanceNotice:'출석통보 지정일',custom:'기타 중요일'};
function trainingFromState(state){
 const source=(state?.jobRows||[]).filter(r=>/직업훈련/.test(String(r.kind||''))&&validDate(r.start)&&validDate(r.end)&&r.start<=r.end).map(r=>({name:String(r.name||r.org||'직업훈련'),org:String(r.org||''),start:r.start,end:r.end})).sort((a,b)=>a.name.localeCompare(b.name)||a.org.localeCompare(b.org)||a.start.localeCompare(b.start));
 const out=[];
 for(const row of source){const prev=out.at(-1),next=prev?new Date(prev.end+'T12:00:00'):null;if(next)next.setDate(next.getDate()+1);if(prev&&prev.name===row.name&&prev.org===row.org&&new Date(row.start+'T12:00:00')<=next){if(row.end>prev.end)prev.end=row.end}else out.push({...row})}
 return out;
}
function reassessmentFromState(state){const f=state?.fields||{};return {rediagnosisStart:String(f['#visitStart']||''),rediagnosisEnd:String(f['#visitEnd']||'')}}
function savedClientIaps(storage){
 try{const db=JSON.parse(storage.getItem('iap_participant_records_v1')||'{}');return Object.entries(db.records||{}).map(([key,r])=>{const f=r.state?.fields||{};return {regNo:String(r.regNo||key),...reassessmentFromState(r.state),iapDate:f['#iapDate']||'',type:f['name:userType:2']===true?'2':'1',serviceEnd:validDate(f['#svcEnd'])?f['#svcEnd']:'',trainings:trainingFromState(r.state)}}).filter(r=>r.regNo&&validDate(r.iapDate)).sort((a,b)=>a.regNo.localeCompare(b.regNo))}catch{return []}
}
function eventsFor(rows,includeExcluded=false){
 const events=[];
 for(const row of rows.filter(r=>r.kind==='iap')){const p=row.payload||{},name=String(p.name||'이름 미입력');const push=(date,kind,detail,key,extra={})=>{const event={rowId:row.id,name,regNo:String(p.regNo||''),date,kind,detail,key,note:String(extra.note||''),highlighted:typeof p.eventHighlights?.[key]==='boolean'?p.eventHighlights[key]:!!extra.important};event.checked=!!root.ClientDeadlines?.checked(p,event);event.source=root.ClientDeadlines?.source(p,event)||null;if(validDate(date)&&(includeExcluded||!excluded(p,event)))events.push(event)};
  (Array.isArray(p.dates)?p.dates:[]).slice(0,6).forEach((date,i)=>push(date,'due',(i+1)+'회차'+(i===0?' · IAP 수립일':''),'due:'+(i+1)));
  for(const [i,t] of (Array.isArray(p.trainings)?p.trainings:[]).entries()){const key='training:'+(t.id||i);push(t.start,'trainingStart',String(t.name||'직업훈련'),key+':start');push(t.end,'trainingEnd',String(t.name||'직업훈련'),key+':end')}
  for(const t of (Array.isArray(p.importantDates)?p.importantDates:[]))push(t.date,['workStart','attendanceNotice','custom'].includes(t.kind)?t.kind:'custom',String(t.title||labels[t.kind]||'중요일'),'custom:'+t.id,t);
  push(p.jobCertExpire,'jobCertExpire','구직인증번호 유효기간 만료일','jobCertExpire');
  push(p.rediagnosisStart,'rediagnosisStart','필수 대면 재진단 가능기간 시작','rediagnosisStart');
  push(p.rediagnosisEnd,'rediagnosisEnd','필수 대면 재진단 가능기간 종료','rediagnosisEnd');
  push(p.serviceEnd,'serviceEnd','취업지원서비스 만료일','serviceEnd');push(p.rediagnosisDate,'rediagnosis','취업역량 재진단','rediagnosis');
 }
 return events.sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name,'ko')||a.kind.localeCompare(b.kind));
}
root.ClientTimeline={reassessmentFromState,trainingFromState,savedClientIaps,eventsFor,excluded,states};
if(typeof module!=='undefined'){module.exports=root.ClientTimeline;return}
// Calendar overlays reuse the date rules without mounting the client editor.
if(!document.getElementById('workspace'))return;
const $=id=>document.getElementById(id),escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const D=root.ClientDeadlines;
const keyDate=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
let client=null,identity=null,userId='',rows=[],editing=null,busy=false,loaded=false,loading=false,epoch=0,loadSeq=0,authSeq=0,userEmail='',filter='all',view='month',focusDate=keyDate(new Date());
let autoPending=false;
let activityRows=[],activityError='자료를 불러오는 중…';
let importDroppedFile=null,importMode='recipient',queue='period';
let importRecords=[],importPlan=[],importSheets=[],importReadSeq=0,importReviewEpoch=-1;
function importMessage(text,error=false){$('clientImportStatus').textContent=text;$('clientImportStatus').classList.toggle('error',error)}
function clearImport(){const resumeAuto=importMode==='recipient';importMode='recipient';for(const n of document.querySelectorAll('[data-recipient-input]'))n.hidden=false;$('importTitle').textContent='수급자 목록에서 가져오기';importDroppedFile=null;$('clientImportDropZone').classList.remove('dragging');$('clientImportFileName').textContent='암호화된 파일은 엑셀에서 복사·붙여넣기를 이용하세요.';for(const id of ['previewClientImport','clientImportFile','clientImportText','importIncludeEnded','closeClientImport','cancelClientImport','clientImportSheet'])$(id).disabled=false;importReadSeq++;importRecords=[];importPlan=[];importSheets=[];importReviewEpoch=-1;$('clientImportText').value='';$('clientImportFile').value='';$('clientImportPreview').innerHTML='';$('clientImportSheet').innerHTML='';$('clientImportSheetWrap').hidden=true;$('importIncludeEnded').checked=false;$('clientImportSelection').textContent='';$('commitClientImport').disabled=true;importMessage('');if($('clientImportDialog').open)$('clientImportDialog').close();if(resumeAuto&&userId&&loaded)setTimeout(autoSyncIap,0)}
function importSelection(){const n=importPlan.filter(p=>p.selected&&['new','update'].includes(p.action)).length;$('clientImportSelection').textContent=n+'명 선택';$('commitClientImport').textContent='선택한 '+n+'명 반영';$('commitClientImport').disabled=!n||busy||loading||!loaded;}
function paintImport(){
 if(!identity||!userId)return;importPlan=importMode==='iap'?D.planSaved(importRecords,rows,identity):root.ClientImport.plan(importRecords,rows,identity,{includeEnded:$('importIncludeEnded').checked});importReviewEpoch=epoch;
 const count=action=>importPlan.filter(p=>p.action===action).length,states={new:'신규',update:'변경 확인',same:'기존과 동일',blocked:'확인·제외'};
 const summary='<div class="import-summary"><b>총 '+importPlan.length+'명</b><b>신규 '+count('new')+'명</b><b>변경 '+count('update')+'명</b><b>동일 '+count('same')+'명</b><b>확인·제외 '+count('blocked')+'명</b></div>';
 const display=v=>escape(Array.isArray(v)?v.filter(Boolean).join(', '):v||'없음');
 $('clientImportPreview').innerHTML=summary+'<table class="import-table"><thead><tr><th>선택</th><th>내담자 / IAP 번호</th><th>구분</th><th>IAP 수립일</th><th>기간만료일</th><th>반영 내용 · 확인사항</th></tr></thead><tbody>'+importPlan.map(p=>'<tr class="import-'+p.action+'"><td><input type="checkbox" data-import-index="'+p.index+'" aria-label="'+escape(p.payload.name||p.source.name)+' 반영" '+(p.selected?'checked':'')+' '+(!['new','update'].includes(p.action)?'disabled':'')+'></td><td><strong>'+escape(p.payload.name||p.source.name)+'</strong><small>'+escape(p.source.regNo)+'</small></td><td>'+states[p.action]+'<small>'+escape((p.source.type||'?')+'유형 · '+(p.source.sourceStatus||(importMode==='iap'?'기존 상태 유지':'참여 중')))+'</small></td><td>'+display(p.payload.iapDate)+'<small>지정일 '+(p.payload.dates||[]).filter(Boolean).length+'개</small></td><td>'+display(p.payload.serviceEnd)+'</td><td>'+p.errors.map(e=>'<div>'+escape(e)+'</div>').join('')+p.warnings.map(e=>'<small>'+escape(e)+'</small>').join('')+(p.changes.length?'<details><summary>'+(p.row?'변경':'가져올')+' 항목 '+p.changes.length+'개</summary>'+p.changes.map(c=>'<div>'+escape(c.label)+': '+(p.row?display(c.from)+' → ':'')+display(c.to)+'</div>').join('')+'</details>':'')+'</td></tr>').join('')+'</tbody></table>';
 importMessage('미리보기를 확인하세요. 신규 진행자는 기본 선택되며, 기존 정보의 변경은 행을 선택한 경우에만 반영합니다.');importSelection();
}
async function previewImport(){
 if(busy||loading||!loaded||!userId){importMessage('로그인 및 자료 불러오기를 먼저 완료해 주세요.',true);return}
 const token=epoch,seq=++importReadSeq,file=importDroppedFile||$('clientImportFile').files?.[0],text=$('clientImportText').value;importRecords=[];importSheets=[];importReviewEpoch=-1;importPlan=[];$('clientImportPreview').innerHTML='';importSelection();importMessage('내용 확인 중…');
 try{let nextRecords=[],nextSheets=[],chosen=0;
  if(file){if(file.size>8*1024*1024)throw Error('8MB 이하 파일을 선택해 주세요.');if(/\.xlsx$/i.test(file.name)){nextSheets=await root.ClientXlsx.readXlsx(await file.arrayBuffer());if(seq!==importReadSeq||token!==epoch)return;for(let i=0;i<nextSheets.length;i++){try{root.ClientImport.parseRows(nextSheets[i].rows);chosen=i;break}catch{}}nextRecords=root.ClientImport.parseRows(nextSheets[chosen].rows);}
   else if(/\.(csv|tsv|txt)$/i.test(file.name)){const bytes=await file.arrayBuffer();if(seq!==importReadSeq||token!==epoch)return;let content=new TextDecoder('utf-8',{fatal:false}).decode(bytes);if(content.includes('\uFFFD'))content=new TextDecoder('euc-kr').decode(bytes);nextRecords=root.ClientImport.parseRows(root.ClientImport.parseText(content));}
   else throw Error('.xlsx, CSV, TSV 파일을 선택하거나 엑셀 내용을 붙여넣어 주세요.');
  }else nextRecords=root.ClientImport.parseRows(root.ClientImport.parseText(text));
  if(seq!==importReadSeq||token!==epoch)return;if(!nextRecords.length)throw Error('가져올 내담자가 없습니다.');importRecords=nextRecords;importSheets=nextSheets;$('clientImportSheet').innerHTML=nextSheets.map((s,i)=>'<option value="'+i+'">'+escape(s.name)+'</option>').join('');$('clientImportSheet').value=String(chosen);$('clientImportSheetWrap').hidden=nextSheets.length<2;paintImport();
 }catch(error){if(seq!==importReadSeq||token!==epoch)return;importRecords=[];importPlan=[];importMessage(error.message,true);importSelection();}
}
async function commitImport(){
 const selected=importPlan.filter(p=>p.selected&&['new','update'].includes(p.action));if(!selected.length||busy||loading||!loaded||!userId||importReviewEpoch!==epoch)return;
 const token=epoch,uid=userId,reviewSeq=importReadSeq;
 await load();if(token!==epoch||uid!==userId||reviewSeq!==importReadSeq)return;
 if(!loaded){importMessage('최신 목록을 확인하지 못했습니다. 다시 시도해 주세요.',true);return}
 const changed=selected.some(entry=>{const found=rows.filter(r=>String(r.payload?.regNo||'').replace(/\s/g,'').toLowerCase()===String(entry.source.regNo).toLowerCase());return entry.row?found.length!==1||found[0].id!==entry.row.id||found[0].updated_at!==entry.row.updated_at:found.length>0});
 if(changed){paintImport();importMessage('다른 창에서 목록이 변경됐습니다. 최신 미리보기에서 반영할 항목을 다시 선택해 주세요. 확인 필요 항목은 기존 자료를 유지했습니다.',true);return}
 busy=true;loadSeq++;setButtons(true);for(const id of ['previewClientImport','clientImportFile','clientImportText','importIncludeEnded','closeClientImport','cancelClientImport','clientImportSheet'])$(id).disabled=true;importSelection();let saved=0,failed=[];
 try{
  for(const entry of selected){
   if(token!==epoch||uid!==userId)break;const p={...entry.payload};if(entry.row&&entry.changes.length){p.changeHistory=[...(p.changeHistory||[]),{at:new Date().toISOString(),by:identity.id,from:entry.row.payload.clientStatus||'active',to:p.clientStatus,effectiveDate:p.statusDate||entry.itemDate,reason:importMode==='iap'?'저장된 IAP 일정 보완':'수급자 목록 가져오기',summary:entry.changes.map(c=>c.label).join(', '),changes:[]}];}
   if(new TextEncoder().encode(JSON.stringify(p)).length>=19500){failed.push(entry.source.name+': 저장 용량 초과');continue}
   const record={kind:'iap',item_date:entry.itemDate,payload:p};importMessage((saved+failed.length+1)+' / '+selected.length+'명 반영 중…');
   try{let q=client.from('schedule_private_items');if(entry.row)q=q.update({...record,updated_at:new Date().toISOString()}).eq('id',entry.row.id).eq('user_id',uid).eq('kind','iap').eq('updated_at',entry.row.updated_at);else{const id=await root.ClientImport.stableId(uid,entry.source.regNo);if(token!==epoch)break;q=q.insert({...record,id,user_id:uid})}const {data,error}=await q.select('id,kind,item_date,payload,updated_at');if(token!==epoch)break;if(error)throw error;if(!data?.length)throw Error('다른 기기 수정 · 새로 확인 필요');rows=rows.filter(r=>r.id!==entry.row?.id&&r.id!==data[0].id);rows.push(data[0]);saved++;}
   catch(error){if(token!==epoch)break;failed.push(entry.source.name+': '+(error.code==='23505'?'이미 반영된 자료입니다. 새로 확인하세요.':error.message));}
  }
 }finally{
  if(token===epoch){busy=false;setButtons(false);for(const id of ['previewClientImport','clientImportFile','clientImportText','importIncludeEnded','closeClientImport','cancelClientImport','clientImportSheet'])$(id).disabled=false;await load();if(token!==epoch)return;paintImport();if(saved)$('rosterTitle').parentElement.open=true;importMessage(saved+'명 반영 완료'+(failed.length?' · '+failed.length+'명 확인 필요: '+failed.join(' / '):' · 기존 지정일·훈련·메모를 유지했습니다.'),!!failed.length);message((importMode==='iap'?'IAP 일정 보완: ':'수급자 목록: ')+saved+'명 반영'+(failed.length?' · '+failed.length+'명 확인 필요':''),!!failed.length);}
 }
}
function initImport(){
 $('openIapImport').onclick=()=>{if(busy||loading||!loaded||!userId){message('목록을 불러온 뒤 다시 시도하세요.',true);return}clearImport();importMode='iap';for(const n of document.querySelectorAll('[data-recipient-input]'))n.hidden=true;$('importTitle').textContent='저장된 IAP로 일정 보완';importRecords=D.savedRecords(localStorage,rows,userEmail);$('clientImportDialog').showModal();if(!importRecords.length){importMessage('이 브라우저에 저장된 IAP 중 내 목록의 등록번호와 일치하는 자료가 없습니다. 수급자 목록을 먼저 등록하고, IAP 수립상담에서 자료를 저장한 뒤 다시 열어주세요.');return}paintImport();importMessage('내 목록과 등록번호가 일치하는 '+importRecords.length+'명입니다. 변경 항목을 확인하고 반영할 내담자를 선택하세요. 기존 날짜·훈련·메모는 유지합니다.');};
 $('openClientImport').onclick=()=>{if(busy||loading||!loaded||!userId){message('자료를 불러온 뒤 다시 시도하세요.',true);return}clearImport();$('clientImportDialog').showModal();$('clientImportText').focus()};
 $('closeClientImport').onclick=$('cancelClientImport').onclick=()=>{if(!busy)clearImport()};$('clientImportDialog').addEventListener('cancel',e=>{if(busy)e.preventDefault();else clearImport()});
 $('previewClientImport').onclick=previewImport;$('commitClientImport').onclick=commitImport;
 const invalidate=()=>{importReadSeq++;importRecords=[];importPlan=[];importSheets=[];$('clientImportSheetWrap').hidden=true;$('clientImportPreview').innerHTML='';importSelection();importMessage('내용이 변경됐습니다. 미리보기를 다시 확인해 주세요.')};
 $('clientImportText').oninput=()=>{importDroppedFile=null;$('clientImportFile').value='';$('clientImportFileName').textContent='붙여넣은 내용을 확인합니다.';invalidate()};
 $('clientImportFile').onchange=()=>{importDroppedFile=null;$('clientImportText').value='';invalidate();const file=$('clientImportFile').files?.[0];$('clientImportFileName').textContent=file?file.name:'선택한 파일이 없습니다.';if(file)previewImport()};
 const dropZone=$('clientImportDropZone'),hasFiles=e=>Array.from(e.dataTransfer?.types||[]).includes('Files')||e.dataTransfer?.files?.length;
 dropZone.addEventListener('dragover',e=>{if(!hasFiles(e))return;e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect=busy?'none':'copy';if(!busy)dropZone.classList.add('dragging')});
 dropZone.addEventListener('dragleave',e=>{if(!e.relatedTarget||!dropZone.contains(e.relatedTarget))dropZone.classList.remove('dragging')});
 dropZone.addEventListener('drop',e=>{
  if(!hasFiles(e))return;e.preventDefault();e.stopPropagation();dropZone.classList.remove('dragging');if(busy||loading||!loaded||!userId)return;
  importDroppedFile=null;$('clientImportFile').value='';$('clientImportText').value='';invalidate();const files=Array.from(e.dataTransfer?.files||[]);
  if(files.length!==1){$('clientImportFileName').textContent='선택한 파일이 없습니다.';importMessage('파일을 한 개씩 끌어놓아 주세요.',true);return}
  const file=files[0];if(!/\.(xlsx|csv|tsv|txt)$/i.test(file.name)){$('clientImportFileName').textContent='지원하지 않는 파일입니다.';importMessage('.xlsx, CSV, TSV 파일을 끌어놓거나 엑셀 내용을 복사·붙여넣어 주세요.',true);return}
  importDroppedFile=file;$('clientImportFileName').textContent=file.name;previewImport();
 });
 // Stop a dropped file from navigating away from the unsaved import review.
 for(const type of ['dragover','drop'])document.addEventListener(type,e=>{if($('clientImportDialog').open&&hasFiles(e)){e.preventDefault();if(type==='drop'&&!dropZone.contains(e.target)){dropZone.classList.remove('dragging');importMessage('위의 파일 끌어놓기 영역에 놓아 주세요.',true)}}});
 $('clientImportSheet').onchange=()=>{try{importRecords=root.ClientImport.parseRows(importSheets[Number($('clientImportSheet').value)].rows);paintImport()}catch(e){importPlan=[];$('clientImportPreview').innerHTML='';importSelection();importMessage(e.message,true)}};
 $('importIncludeEnded').onchange=()=>{if(importRecords.length)paintImport()};$('clientImportPreview').onchange=e=>{const cb=e.target.closest('[data-import-index]');if(!cb||busy)return;const p=importPlan[Number(cb.dataset.importIndex)];if(p&&['new','update'].includes(p.action))p.selected=cb.checked;importSelection()};
}

function message(text,error=false){$('status').textContent=text;$('status').classList.toggle('error',error)}
function gate(text){$('gate').hidden=false;$('workspace').hidden=true;$('gate').querySelector('h2').textContent='직원 로그인 필요';$('gateMessage').textContent=text}
function clearPrivate(){autoPending=false;clearImport();epoch++;loadSeq++;userId='';userEmail='';identity=null;rows=[];editing=null;loaded=false;loading=false;busy=false;$('workspace').hidden=true;$('timeline').innerHTML='';$('roster').innerHTML='';$('filters').innerHTML='';$('identity').textContent='';$('savedIap').innerHTML='';$('trainingRows').innerHTML='';$('importantDateRows').innerHTML='';$('clientOverview').innerHTML='';$('clientAttention').innerHTML='';$('clientSyncHealth')?.replaceChildren();$('clientForm').reset();$('remainingEvents').innerHTML='';$('lifecyclePreview').textContent='';$('lifecycleSaveStatus').textContent='';$('lifecycleState').textContent='';$('lifecycleHistory').innerHTML='';if($('clientDialog').open)$('clientDialog').close();activityRows=[];activityError='';$('clientConsultWatchBody')?.replaceChildren();$('consultHistoryList')?.replaceChildren();message('')}
async function authenticate(){
 const token=epoch,request=++authSeq;
 try{const {data,error}=await client.auth.getSession();if(error)throw error;const session=data?.session;if(token!==epoch||request!==authSeq)return;if(!session){clearPrivate();gate('상담일정표에서 직원 계정으로 로그인한 뒤 이 화면을 열어주세요.');return}
  const {data:staff,error:staffError}=await client.rpc('schedule_claim_identity');if(staffError)throw staffError;if(token!==epoch||request!==authSeq)return;if(!staff?.id||staff.mustChangePassword){clearPrivate();gate('상담일정표에서 직원 인증과 비밀번호 변경을 완료해 주세요.');return}
  if(userId&&userId!==session.user.id){clearPrivate();return authenticate()}
  if(userId!==session.user.id){rows=[];loaded=false;$('timeline').innerHTML='';$('roster').innerHTML='';$('clientOverview').innerHTML='';$('clientAttention').innerHTML=''}
  userId=session.user.id;userEmail=String(session.user.email||'').trim().toLowerCase();identity=staff;$('autoIap').checked=autoEnabled();$('handoffAdminLink').hidden=!(staff.isAdmin||['director','manager'].includes(staff.role));$('identity').textContent=staff.center+' · '+staff.name+'의 내담자 일정';$('clientOwner').textContent=staff.name+' · 본인 담당';$('gate').hidden=true;$('workspace').hidden=false;await load();const sourceRow=new URLSearchParams(location.search).get('sourceRow');if(sourceRow&&/^[a-z0-9-]{10,80}$/i.test(sourceRow)&&loaded){const found=rows.find(r=>r.id===sourceRow);if(found){history.replaceState(null,'',location.pathname);openEditor(found)}else message('원본 내담자 일정에 접근할 수 없거나 삭제되었습니다.',true)}
 }catch(error){if(token!==epoch||request!==authSeq)return;clearPrivate();gate('계정 확인 실패: '+error.message)}
}
function autoEnabled(){if(!userId)return false;try{return localStorage.getItem('goodjob_client_iap_auto_v1:'+userId)!=='0'}catch{return false}}
function resumeAuto(){if(autoPending&&!busy&&!loading&&userId&&loaded&&!$('clientDialog').open&&!$('clientImportDialog').open){setTimeout(()=>{if(!busy&&!loading&&!$('clientDialog').open&&!$('clientImportDialog').open)load()},0)}}
async function autoSyncIap(){
 if(!autoEnabled()){autoPending=false;return}if(busy||loading||!loaded||!identity||$('clientDialog').open||$('clientImportDialog').open)return;autoPending=false;
 const token=epoch,uid=userId,plan=D.planSaved(D.savedRecords(localStorage,rows,userEmail),rows,identity).filter(p=>p.action==='update'&&(!p.row.payload.clientStatus||p.row.payload.clientStatus==='active'));if(!plan.length)return;
 busy=true;loadSeq++;setButtons(true);let saved=0,conflicts=0;
 try{for(const entry of plan){if(token!==epoch||uid!==userId||!autoEnabled())break;const current=rows.find(r=>r.id===entry.row.id);if(!current||current.updated_at!==entry.row.updated_at){conflicts++;continue}const payload={...entry.payload,changeHistory:[...(entry.payload.changeHistory||[]),{at:new Date().toISOString(),by:identity.id,from:entry.payload.clientStatus||'active',to:entry.payload.clientStatus||'active',reason:'저장된 IAP 자동 보완',summary:entry.changes.map(c=>c.label).join(', '),changes:[]}]};if(new TextEncoder().encode(JSON.stringify(payload)).length>=19500){conflicts++;continue}
  try{const next=await commitAuditedClientUpdate(current,payload,'iap_auto',uid,token);if(token!==epoch||uid!==userId)return;rows=rows.map(r=>r.id===entry.row.id?next:r);saved++;}
   catch(commitError){conflicts++;console.warn('IAP 날짜 및 변경 이력 원자 저장 보류',commitError?.message||'확인 필요')}}
 }catch(error){if(token===epoch)message('IAP 자동 보완을 완료하지 못했습니다. 기존 날짜는 유지했습니다.',true)}finally{if(token===epoch){busy=false;setButtons(false);paint();if(saved||conflicts)message('IAP·전산정보에서 '+saved+'명 일정 자동 보완'+(conflicts?' · '+conflicts+'명은 다시 확인해 주세요.':''),!!conflicts)}}
}


const A=root.ClientActivityModel;
async function loadClientActivity(uid,token){
 const all=[];
 try{
  for(let offset=0;offset<6000;offset+=200){
   const {data,error}=await client.from('schedule_client_activity')
    .select('id,user_id,client_id,reg_no,activity_type,activity_date,source_key,details,created_at')
    .eq('user_id',uid).order('activity_date',{ascending:false}).range(offset,offset+199);
   if(error)throw error;
   if(token!==epoch||uid!==userId)return;
   all.push(...(data||[]));
   if((data||[]).length<200)break;
  }
  if(token!==epoch||uid!==userId)return;
  activityRows=all;activityError=all.length>=6000?'상담 이력이 많아 일부만 조회되었습니다. 서버 기록을 확인하세요.':'';
 }catch(error){
  if(token!==epoch||uid!==userId)return;
  activityRows=[];activityError='상담 이력 서버에 접근하지 못했습니다. 일정표 관리자가 이력 테이블과 권한을 확인해야 합니다.';
 }
}
function renderConsultWatch(today=keyDate(new Date())){
 const host=$('clientConsultWatchBody');if(!host)return;
 if(activityError){host.innerHTML='<p class="consult-watch-error">'+escape(activityError)+'</p>';return}
 const data=A.attention(rows,activityRows,today),due=data.filter(e=>e.due),unknown=data.filter(e=>e.status==='unrecorded'),active=data.filter(e=>e.status!=='inactive');
 host.innerHTML='<div class="consult-watch-metrics"><b class="warn">21일 이상 '+due.length+'명</b><b>실제 상담일 미등록 '+unknown.length+'명</b><b>참여 중 '+active.length+'명</b></div>'
  +(due.length?'<div class="consult-watch-list">'+due.slice(0,16).map(e=>'<div class="consult-watch-person"><strong>'+escape(e.row.payload?.name||'이름 미입력')+'</strong><small>마지막 상담 '+escape(e.last)+' · '+e.days+'일 경과</small><button type="button" data-edit="'+escape(e.row.id)+'">이력·일정 확인</button></div>').join('')+'</div>':'<p>저장된 실제 상담일 기준으로 21일 이상 경과한 참여자가 없습니다.</p>')
  +(due.length>16?'<small>그 외 '+(due.length-16)+'명은 전체 내담자 목록에서 확인하세요.</small>':'')
  +(unknown.length?'<p class="client-queue-hint">미등록 '+unknown.length+'명은 상담을 실시하지 않았다는 뜻이 아닙니다. 과거 이력이 아직 연결되지 않았을 수 있습니다.</p>':'');
}
function openConsultWatch(event){
 const host=$('clientConsultWatchBody'),button=event.target?.closest?.('button[data-edit]');
 if(!host||!button||!host.contains(button))return;
 if(!userId||!identity||!loaded||loading||busy||activityError){message('상담 이력과 로그인 상태를 확인한 후 다시 시도하세요.',true);return}
 const id=button.dataset.edit,found=rows.filter(r=>r?.id===id);
 if(typeof id!=='string'||!id||found.length!==1||found[0].kind!=='iap'||(Object.prototype.hasOwnProperty.call(found[0],'user_id')&&found[0].user_id!==userId)||typeof found[0].payload?.regNo!=='string'||!A.validReg(found[0].payload.regNo)){
  message('본인 내담자 일정을 한 건으로 확인하지 못했습니다. 새로고침 후 다시 확인하세요.',true);return;
 }
 // Existing production history renderer accepts row ID alone. Do not open it through
 // this new action if any displayed evidence is not unambiguously this owner/registration.
 const row=found[0],reg=A.normalizeReg(row.payload.regNo),today=keyDate(new Date());
 try{
  const visible=activityRows.filter(x=>x&&(x.client_id?x.client_id===row.id:A.normalizeReg(x.reg_no)===reg));
  const legacy=visible.some(x=>!x.client_id);
  const uniqueReg=rows.filter(r=>r?.kind==='iap'&&A.normalizeReg(r.payload?.regNo)===reg).length===1;
  if((legacy&&!uniqueReg)||visible.some(x=>x.user_id!==userId||typeof x.reg_no!=='string'||!A.validReg(x.reg_no)||A.normalizeReg(x.reg_no)!==reg||!['consultation','date_change','status_change'].includes(x.activity_type)||!A.validDate(x.activity_date)||x.activity_date>today)){
   message('등록번호·담당자 또는 상담 이력 연결을 확인한 뒤 다시 시도하세요.',true);return;
  }
  const check=A.attention(rows,activityRows,today).find(x=>x.row===row),last=visible.filter(x=>x.activity_type==='consultation').reduce((d,x)=>x.activity_date>d?x.activity_date:d,'');
  if(!check?.due||!last||check.last!==last||A.daysBetween(last,today)<21){message('현재 21일 경과 확인 대상이 아닙니다. 목록을 다시 확인해 주세요.',true);return}
 }catch{message('상담 이력을 다시 불러온 뒤 확인하세요.',true);return}
 openEditor(row);
}
function renderConsultHistory(row){
 const list=$('consultHistoryList'),count=$('consultHistoryCount');if(!list||!count)return;
 if(activityError){count.textContent='· 조회 불가';list.textContent=activityError;return}
 const reg=A.normalizeReg(row?.payload?.regNo||'');
 const history=activityRows.filter(x=>x.client_id?x.client_id===row?.id:A.normalizeReg(x.reg_no)===reg)
  .sort((a,b)=>String(b.activity_date).localeCompare(String(a.activity_date))||String(b.created_at).localeCompare(String(a.created_at)));
 count.textContent=history.length?'· '+history.length+'건':'· 기록 없음';
 const labels={consultation:'실제 상담',date_change:'날짜 변경',status_change:'상태 변경'};
 list.innerHTML=history.length?history.slice(0,50).map(a=>{
  const changes=(Array.isArray(a.details?.changes)?a.details.changes:[]).slice(0,12)
   .map(c=>'<small> · '+escape(c.field)+': '+escape(c.from||'없음')+' → '+escape(c.to||'없음')+'</small>').join('');
  return '<li><strong>'+escape(a.activity_date)+'</strong> · '+escape(labels[a.activity_type]||'기록')
   +(a.activity_type==='consultation'?' · '+escape(a.details?.pageId||'상담'):'')+changes+'</li>';
 }).join(''):'<li>서버에 연결된 상담·변경 이력이 없습니다.</li>';
}
async function load(){
 if(!userId||!identity||busy)return;const token=epoch,seq=++loadSeq,uid=userId;loading=true;loaded=false;message('내담자 일정 불러오는 중…');
 try{let all=[];for(let start=0;;start+=200){const {data,error}=await client.from('schedule_private_items').select('id,kind,item_date,payload,updated_at').eq('user_id',uid).eq('kind','iap').order('id').range(start,start+199);if(error)throw error;if(token!==epoch||seq!==loadSeq)return;all=all.concat(data||[]);if((data||[]).length<200)break}rows=all;loaded=true;message('본인 전용 · 서버 저장 자료');await loadClientActivity(uid,token);if(token===epoch&&seq===loadSeq)paint()}catch(error){if(token===epoch&&seq===loadSeq)message('불러오기 실패: '+error.message,true)}finally{if(token===epoch&&seq===loadSeq)loading=false}
 if(token===epoch&&loaded)await autoSyncIap();
}
async function mutate(record){
 if(busy||loading||!loaded||!userId)throw Error('계정과 저장 상태를 확인한 후 다시 시도하세요.');const token=epoch,uid=userId,row=editing;busy=true;loadSeq++;setButtons(true);message('저장 중…');
 try{let data,error;const audit=!!(row&&record&&A.validReg(row.payload?.regNo)&&A.fieldChanges(row.payload,record.payload).length);
    if(audit){try{data=[await commitAuditedClientUpdate(row,record.payload,'calendar_manual',uid,token,record.item_date)]}catch(e){error=e}}
    else{let q=client.from('schedule_private_items');if(row){q=record?q.update({...record,updated_at:new Date().toISOString()}):q.delete();q=q.eq('id',row.id).eq('user_id',uid).eq('kind','iap').eq('updated_at',row.updated_at)}else q=q.insert({...record,user_id:uid});({data,error}=await q.select('id,kind,item_date,payload,updated_at'));}
    if(error)throw error;if(token!==epoch)throw Error('계정이 변경되어 작업을 중단했습니다.');if(!data?.length)throw Error('다른 기기에서 수정된 자료입니다. 취소 후 새로고침해 주세요.');if(row)rows=rows.filter(r=>r.id!==row.id);if(record)rows.push(data[0]);message('서버 저장 완료 ✓');paint();$('clientDialog').close()}catch(error){if(token===epoch)message('저장 실패: '+error.message,true);throw error}finally{if(token===epoch){busy=false;setButtons(false)}}
}

async function recordActivity(item,uid,token){
 if(token!==epoch||uid!==userId)throw Error('직원 계정이 변경되어 이력 저장을 중단했습니다.');
 const entry={...item,user_id:uid};
 const {error}=await client.from('schedule_client_activity').upsert(entry,{onConflict:'user_id,source_key',ignoreDuplicates:true});
 if(error)throw Error('상담·변경 이력 저장 실패: '+error.message);
 if(token!==epoch||uid!==userId)throw Error('로그아웃되어 이력 확인을 중단했습니다.');
 const {data, error:readError}=await client.from('schedule_client_activity')
  .select('id,user_id,client_id,reg_no,activity_type,activity_date,source_key,details,created_at')
  .eq('user_id',uid).eq('source_key',item.source_key);
 if(readError||data?.length!==1||A.normalizeReg(data[0].reg_no)!==A.normalizeReg(item.reg_no))
  throw Error('상담·변경 이력 서버 저장 확인에 실패했습니다.');
 activityRows=[data[0],...activityRows.filter(x=>x.id!==data[0].id)];
 return data[0];
}

async function commitAuditedClientUpdate(row,nextPayload,source,uid,token,nextItemDate=row.item_date){
 if(token!==epoch||uid!==userId)throw Error('직원 계정이 변경되어 저장을 중단했습니다.');
 if(!row?.id||!A.validReg(row.payload?.regNo)||!A.validReg(nextPayload?.regNo))
  throw Error('IAP 등록번호가 확인되지 않아 변경 이력을 남길 수 없습니다.');
 const changes=A.fieldChanges(row.payload,nextPayload);
 if(!changes.length)throw Error('기록할 중요 날짜 또는 상태 변경이 없습니다.');
 const summary=changes.slice(0,10).map(c=>({field:c.field,from:String(c.from||'').slice(0,120),to:String(c.to||'').slice(0,120)}));
 const {data,error}=await client.rpc('schedule_client_commit_and_audit',{
  p_client_id:row.id,p_expected_at:row.updated_at,p_payload:nextPayload,
  p_item_date:nextItemDate,p_source:source,p_changes:summary
 });
 if(error)throw Error('일정과 변경 이력의 원자 저장 실패: '+error.message);
 if(token!==epoch||uid!==userId)throw Error('계정이 변경되어 저장 확인을 중단했습니다.');
 if(!Array.isArray(data)||data.length!==1||data[0]?.id!==row.id)
  throw Error('일정과 변경 이력 저장을 확인하지 못했습니다. 새로고침 후 확인해 주세요.');
 // The SQL function commits the calendar change AND the immutable audit together.
 // Reload activity summaries on the next view; never report a failed audit as saved.
 return data[0];
}

async function recordScheduleChange(before,after,rowId,reg,source,uid,token,revision=''){
 const changes=A.fieldChanges(before,after);
 if(!changes.length||!A.validReg(reg))return;
 const previousKey=String(revision||crypto.randomUUID()).replace(/[^a-zA-Z0-9:_-]/g,'_');
 const details={source,changes:changes.slice(0,10).map(c=>({field:c.field,from:c.from.slice(0,150),to:c.to.slice(0,150)}))};
 const type=changes.some(c=>c.field==='clientStatus'||c.field==='statusDate')?'status_change':'date_change';
 await recordActivity({
  client_id:rowId,reg_no:A.normalizeReg(reg),activity_type:type,activity_date:keyDate(new Date()),
  source_key:('change:'+rowId+':'+previousKey).slice(0,180),details
 },uid,token);
}
function applyExplicitJournalStatus(before,payload,status){
 if(!status)return payload;
 const next=String(status.value||''),date=String(status.date||''),reason=String(status.reason||'').trim();
 if(status.confirmed!==true||!Object.hasOwn(states,next)||!A.validDate(date)||date>keyDate(new Date())||reason.length<4||reason.length>300)
  throw Error('상태 변경 확인·적용일·사유(4~300자)를 확인해 주세요.');
 if(!before?.regNo)throw Error('내담자 일정에 먼저 연결한 후 상태를 변경해 주세요.');
 const oldState=String(before.clientStatus||'active'),oldDate=String(before.statusDate||'');
 if(oldState===next&&oldDate===date)return payload;
 payload.clientStatus=next;payload.statusDate=date;payload.statusReason=reason;
 payload.changeHistory=[...(Array.isArray(before.changeHistory)?before.changeHistory:[]),
  {at:new Date().toISOString(),by:identity.id,from:oldState,to:next,effectiveDate:date,reason,summary:'상담일지에서 직접 확인한 상태 변경',changes:[]}];
 if(new TextEncoder().encode(JSON.stringify(payload)).length>=19500)
  throw Error('상태 변경 이력이 기존 저장 용량을 초과했습니다. 내담자 일정관리에서 확인해 주세요.');
 return payload;
}
let linking=false;
window.addEventListener('message',async e=>{
 const d=e.data;
 const profileMessage=d?.type==='goodjob:client-link:v1',consultMessage=d?.type==='goodjob:client-consultation:v1';
 if(e.source!==window.parent||window.parent===window||!['https://careercounselor1984-code.github.io','https://goodjob-north-journal.careercounselor1984.workers.dev'].includes(e.origin)||(!profileMessage&&!consultMessage)||typeof d.requestId!=='string'||d.requestId.length>100)return;
 const answer=(ok,message)=>e.source.postMessage({type:'goodjob:client-link-result:v1',requestId:d.requestId,ok,message},e.origin);
 if(linking){answer(false,'일정표가 다른 저장을 처리 중입니다.');return}linking=true;
 try{
  for(let n=0;n<40&&!loaded;n++)await new Promise(resolve=>setTimeout(resolve,200));
  if(!userId||!identity||!loaded||loading||busy)throw Error('일정표에서 직원 로그인 후 다시 시도해 주세요.');
  const token=epoch,uid=userId,{data:sessionData,error:sessionError}=await client.auth.getSession();
  if(sessionError)throw sessionError;
  const session=sessionData?.session;
  if(session?.user.id!==uid||String(session.user.email||'').toLowerCase()!==String(d.expectedEmail||'').toLowerCase())
   throw Error('통합본과 일정표의 로그인 직원이 다릅니다.');
  const {data:staff,error:staffError}=await client.rpc('schedule_claim_identity');
  if(staffError)throw staffError;
  if(!staff?.id||staff.id!==identity.id||staff.center!==identity.center||staff.mustChangePassword||token!==epoch)
   throw Error('직원 권한이 변경되어 중단했습니다.');
  const regNo=A.normalizeReg(profileMessage?d.profile?.regNo:(d.consultation?.regNo||d.regNo));
  if(!A.validReg(regNo))throw Error('IAP 등록번호가 올바르지 않습니다.');
  if(d.consultation&&A.normalizeReg(d.consultation.regNo)!==regNo)throw Error('상담 이력과 내담자 등록번호가 다릅니다.');
  const {data:found,error:findError}=await client.from('schedule_private_items')
   .select('id,kind,item_date,payload,updated_at').eq('user_id',uid).eq('kind','iap').eq('payload->>regNo',regNo);
  if(findError)throw findError;
  if(token!==epoch||uid!==userId)throw Error('로그인 계정이 변경되었습니다.');
  if(found?.length>1)throw Error('중복 등록번호가 있어 자동 반영을 중단했습니다.');
  const old=found?.[0];
  if(!profileMessage&&!old)throw Error('내담자 일정 미등록입니다. IAP 저장 또는 내담자 등록을 먼저 완료하세요.');
  let payload=profileMessage?root.ClientLinkSync.prepare(d.profile,old?.payload):{...old.payload};
  if(profileMessage&&!A.validDate(payload.iapDate||''))throw Error('IAP 수립일이 확인되지 않아 신규 등록을 보류했습니다.');
  if(d.status)payload=applyExplicitJournalStatus(old?.payload,payload,d.status);
  const changed=!old||JSON.stringify(old.payload)!==JSON.stringify(payload);
  let saved=old;
  if(changed&&old&&A.fieldChanges(old.payload,payload).length){
   saved=await commitAuditedClientUpdate(old,payload,'journal',uid,token,old.item_date);
   rows=rows.filter(r=>r.id!==saved.id);rows.push(saved);
  }else if(changed){
   const insertId=old?old.id:await root.ClientImport.stableId(uid,regNo);
   if(token!==epoch||uid!==userId)throw Error('로그인 계정이 변경되었습니다.');
   let query=client.from('schedule_private_items');
   query=old?query.update({payload,updated_at:new Date().toISOString()})
    .eq('id',old.id).eq('user_id',uid).eq('kind','iap').eq('updated_at',old.updated_at)
    :query.insert({id:insertId,kind:'iap',user_id:uid,item_date:payload.iapDate,payload});
   const {data,error}=await query.select('id,kind,item_date,payload,updated_at');
   if(error?.code==='23505'&&!old)throw Error('다른 창에서 먼저 등록되었습니다. 새로고침 후 확인해 주세요.');
   if(error)throw error;
   if(token!==epoch||uid!==userId)throw Error('로그인 계정이 변경되었습니다.');
   if(data?.length!==1)throw Error('다른 기기에서 수정되었습니다. 다시 확인해 주세요.');
   saved=data[0];rows=rows.filter(r=>r.id!==saved.id);rows.push(saved);
  }
  // Changed existing dates/states have already been committed with their immutable audit in one transaction.
  if(d.consultation)await recordActivity({...A.consultation(d.consultation),client_id:saved.id},uid,token);
  if(token!==epoch||uid!==userId)throw Error('로그아웃되어 완료 확인이 취소되었습니다.');
  paint();
  if(profileMessage&&autoEnabled())await autoSyncIap();
  answer(true,d.consultation?'내담자 정보·실제 상담일 서버 저장 확인':'내담자 연결 완료 · 날짜 자동 보완은 설정에 따라 적용');
 }catch(error){
  answer(false,error?.message||'일정표 저장 실패');
 }finally{linking=false;}
});

function setButtons(disabled){$('saveClient').disabled=disabled;$('saveLifecycle').disabled=disabled;$('deleteClient').disabled=disabled;$('cancelEditor').disabled=disabled;$('closeEditor').disabled=disabled;if(!disabled)resumeAuto()}
let customRange=null;function monthRange(){return customRange&&view==='list'?customRange:root.WorkPeriods.range(focusDate,view)}
function syncPeriodControls(){const monthView=view==='list'||view==='month';$('month').value=focusDate.slice(0,7);$('clientDay').value=focusDate;$('clientMonthWrap').hidden=!monthView;$('clientDayWrap').hidden=monthView;$('clientWeekday').hidden=monthView;$('clientWeekday').textContent='('+['일','월','화','수','목','금','토'][new Date(focusDate+'T12:00:00').getDay()]+')';$('clientRange').textContent=customRange&&view==='list'?customRange[0]+' ~ '+customRange[1]:root.WorkPeriods.periodLabel(focusDate,view);$('thisMonth').textContent=monthView?'이번 달':view==='week'?'이번 주':'오늘';const unit=monthView?'달':view==='week'?'주':'날짜';$('prevMonth').setAttribute('aria-label','이전 '+unit);$('nextMonth').setAttribute('aria-label','다음 '+unit);document.querySelectorAll('[data-client-view]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.clientView===view)));try{localStorage.setItem('goodjob_clients_view',view)}catch{}}
function matches(p,search){return [p?.name,p?.regNo].join(' ').toLowerCase().includes(search)}
function renderSyncHealth(){
 const saved=savedClientIaps(localStorage),norm=v=>String(v||'').replace(/\s/g,'').toLowerCase(),unlinked=saved.filter(s=>!rows.some(r=>norm(r.payload?.regNo)===norm(s.regNo))),plans=D.planSaved(D.savedRecords(localStorage,rows,userEmail),rows,identity),issues=plans.flatMap(p=>[...p.errors,...p.warnings].map(reason=>({name:p.row?.payload?.name||p.source.regNo,reason}))),box=$('clientSyncHealth');
 if(!box)return;box.replaceChildren();$('registerSavedIap').textContent='IAP에서 등록'+(unlinked.length?' · 미연결 '+unlinked.length+'건':'');
 const summary=document.createElement('p');summary.textContent='연결 점검 · 이 브라우저의 저장 IAP '+saved.length+'건 · 명단 미연결 '+unlinked.length+'건 · 확인할 내용 '+issues.length+'건';box.append(summary);
 if(unlinked.length){const note=document.createElement('p');note.textContent='명단에 연결되지 않은 IAP는 일정표에 자동 반영되지 않습니다. ‘IAP에서 등록’에서 본인 담당 자료인지 확인한 뒤 연결하세요.';box.append(note);}
 if(issues.length){const details=document.createElement('details'),heading=document.createElement('summary'),list=document.createElement('ul');heading.textContent='기존 정보와 다른 내용·반영 보류 사유 보기';for(const issue of issues.slice(0,30)){const li=document.createElement('li');li.textContent=issue.name+' · '+issue.reason;list.append(li);}if(issues.length>30){const li=document.createElement('li');li.textContent='그 외 '+(issues.length-30)+'건 · IAP 일정 보완에서 확인하세요.';list.append(li);}details.append(heading,list);box.append(details);}
 const limits=document.createElement('p');limits.textContent='초기상담 기한·상담사관리 엑셀·고용24의 공식 취업·종료 상태는 자동 조회하지 않습니다. 상담일지에서 실제 확인하고 명시적으로 선택한 상태만 이 일정관리에 연결합니다.';box.append(limits);
}
function paint(){
 if(!userId||!identity)return;renderSyncHealth();renderConsultWatch();const range=monthRange();if(!range)return;const today=keyDate(new Date()),search=$('search').value.trim().toLowerCase(),mine=rows.filter(r=>matches(r.payload,search)),events=eventsFor(mine),count=D.counts(events,today),needs=D.issues(mine);
 const consultChecks=new Map(!activityError?A.attention(mine,activityRows,today).map(x=>[x.row.id,x]):[]);
 const pendingIap=D.planSaved(D.savedRecords(localStorage,mine,userEmail),mine,identity).filter(p=>p.action==='update').length;$('openIapImport').textContent='IAP 일정 보완'+(pendingIap?' · '+pendingIap+'명':'');$('openIapImport').title='이 브라우저에 저장된 IAP와 본인 전산도우미 정보에서 날짜·훈련을 비교합니다.';
 const summary=[['soon','오늘부터 7일',count.soon],['today','오늘',count.today],['past','지난 날짜',count.past],['missing','정보 보완',needs.length],['period','기간별 조회',null]];
 $('clientOverview').innerHTML=summary.map(([key,label,n])=>'<button type="button" data-client-queue="'+key+'" class="overview-card '+(queue===key?'selected':'')+'" aria-pressed="'+(queue===key)+'"><span>'+label+'</span>'+(n===null?'<b>달력 →</b>':'<b>'+n+'<small>'+(key==='missing'?'명':'건')+'</small></b>')+'</button>').join('');
 $('clientAttention').hidden=queue!=='missing';$('clientAttention').innerHTML=queue==='missing'?(needs.length?needs.map(({row,reasons})=>'<div class="attention-row"><div><strong>'+escape(row.payload?.name||'이름 미입력')+'</strong><small>'+escape(reasons.join(' · '))+'</small></div><button type="button" data-edit="'+escape(row.id)+'">정보 보완</button></div>').join(''):'<p class="empty">기본 날짜 정보가 입력되어 있습니다.</p>'):'';
 $('clientPeriodTools').hidden=queue!=='period';$('resultSection').hidden=queue==='missing';const all=D.select(events,queue,today,range,true);
 const cards=[['all','전체'],...Object.entries(labels)];$('filters').innerHTML=cards.map(([kind,label])=>'<button type="button" class="filter-card '+(kind===filter?'active':'')+'" data-filter="'+kind+'" aria-pressed="'+(kind===filter)+'"><span>'+label+'</span><b>'+(kind==='all'?all.length:all.filter(e=>e.kind===kind).length)+'</b></button>').join('');
 const visible=filter==='all'?all:all.filter(e=>e.kind===filter),heading=queue==='highlighted'?'★ 표시한 일정 · 전체 기간':summary.find(x=>x[0]===queue)?.[1]||'중요한 날짜';$('resultTitle').textContent=(queue==='period'?(customRange&&view==='list'?customRange.join(' ~ '):root.WorkPeriods.periodLabel(focusDate,view)):heading)+(filter==='all'?'':' · '+labels[filter]);$('resultCount').textContent=visible.length+'건 · '+new Set(visible.map(e=>e.rowId)).size+'명';
 $('clientQueueHint').textContent=queue==='past'?'이미 지난 날짜를 보여 줍니다. 날짜 확인용이며 별도의 완료 처리는 필요하지 않습니다.':queue==='soon'?today+'부터 '+root.WorkPeriods.add(today,7)+'까지 · 등록한 모든 종류의 날짜를 보여 줍니다.':queue==='missing'?'입력된 정보의 빈칸을 확인하세요. 재진단·훈련 등 해당하지 않는 일정은 요구하지 않습니다.':'조회할 기간과 보기 방식을 선택하세요.';
 const origin=e=>{const p=mine.find(r=>r.id===e.rowId)?.payload||{},src=e.source||{source:p.importSource==='recipient'?'recipient':'legacy',calculated:e.kind==='due'&&p.dateBasis==='calculated'};return '<small class="event-origin">'+escape(D.sourceNames[src.source]||'등록된 일정')+(src.calculated?' · 계산일, 실제 날짜 확인':'')+'</small>'};
 let html='',day='';for(const e of visible){if(day!==e.date){if(day)html+='</div></section>';day=e.date;const date=new Date(day+'T12:00:00');html+='<section class="day-group '+(day<today?'is-past':'')+'"><div class="day-heading"><strong>'+Number(day.slice(5,7))+'/'+Number(day.slice(-2))+'</strong><small>'+['일','월','화','수','목','금','토'][date.getDay()]+'요일</small>'+(day===today?'<small class="today">오늘</small>':'')+'</div><div class="event-list">'}html+='<div class="client-event '+(e.highlighted?' is-highlighted':'')+'"><div class="event-kind"><span class="badge '+e.kind+'">'+labels[e.kind]+'</span><small class="event-relative">'+escape(D.progress(today,e))+'</small></div><div class="event-person"><strong>'+escape(e.name)+'</strong><small>'+escape(e.regNo||'등록번호 미입력')+'</small></div><div class="detail">'+escape(e.detail)+(e.note?'<small class="event-note">'+escape(e.note)+'</small>':'')+origin(e)+'</div><div class="event-actions"><label class="event-highlight"><input type="checkbox" data-highlight-event="'+escape(e.key)+'" data-check-row="'+escape(e.rowId)+'" data-check-date="'+e.date+'" aria-label="'+escape(e.name+' '+labels[e.kind])+' 별표 표시" '+(e.highlighted?'checked':'')+' '+(busy?'disabled':'')+'>★ 표시</label><button type="button" data-edit="'+escape(e.rowId)+'">상세·수정</button><button type="button" class="client-add-task" data-link-client="'+escape(e.rowId)+'" data-link-key="'+escape(e.key)+'" data-link-date="'+e.date+'">＋ 할 일</button></div></div>'}if(day)html+='</div></section>';
 if(queue==='period'&&(view==='month'||view==='week'))html=root.WorkPeriods.calendar(focusDate,view,(date,inside)=>inside?visible.filter(e=>e.date===date).map(e=>'<button type="button" class="period-event '+(e.highlighted?' is-highlighted':'')+'" data-edit="'+escape(e.rowId)+'"><span class="badge '+e.kind+'">'+labels[e.kind]+'</span><strong>'+escape(e.name)+'</strong><small>'+escape(e.detail)+'</small></button><button type="button" class="client-period-task" data-link-client="'+escape(e.rowId)+'" data-link-key="'+escape(e.key)+'" data-link-date="'+e.date+'">＋ 할 일</button>').join(''):'');
 $('timeline').innerHTML=html||'<div class="empty">'+(loaded?'해당하는 일정이 없습니다.<br>다른 기간을 보거나 내담자의 날짜를 추가해 주세요.':'저장 자료를 불러오는 중입니다.')+'</div>';
 $('rosterTitle').textContent='전체 내담자 · '+mine.length+'명';$('roster').innerHTML=mine.slice().sort((a,b)=>String(a.payload.name||'').localeCompare(String(b.payload.name||''),'ko')).map(r=>{const p=r.payload||{},next=events.filter(e=>e.rowId===r.id&&e.date>=today)[0],past=events.filter(e=>e.rowId===r.id&&e.date<today).length;return '<div class="person-row"><div><strong>'+escape(p.name||'이름 미입력')+'</strong> <span class="client-state">'+escape(states[p.clientStatus]||states.active)+'</span>'+((p.clientStatus||'active')!=='active'?'<small class="person-status-date">'+escape(p.statusDate||'적용일 미입력')+'부터'+(p.statusReason?' · '+escape(p.statusReason):'')+'</small>':'')+'<small>'+(p.regNo?'IAP '+escape(p.regNo):'등록번호 미입력')+'</small></div><span class="person-next">'+(next?escape(root.WorkPeriods.dateLabel(next.date,true)+' · '+labels[next.kind]):'다가오는 등록일 없음')+(past?'<small>지난 날짜 '+past+'건</small>':'')+'</span>'+(function(){if(activityError)return '';const check=consultChecks.get(r.id);return check?.status==='due'?'<span class="person-consult due">마지막 상담 '+escape(check.last)+' · '+check.days+'일 경과</span>':check?.last?'<span class="person-consult">마지막 상담 '+escape(check.last)+'</span>':'<span class="person-consult">실제 상담일 미등록</span>'})()+'<div class="person-actions"><button type="button" data-lifecycle="'+escape(r.id)+'">'+((p.clientStatus||'active')==='active'?'취업·중단 처리':'상태·일정 관리')+'</button><button type="button" data-edit="'+escape(r.id)+'">날짜·정보 수정</button></div></div>'}).join('')||'<div class="empty">수급자 목록을 가져오거나 내담자를 직접 등록해 주세요.</div>';
}
function addImportantDate(value={}){
 const box=document.createElement('div');box.className='important-date-row';box.dataset.dateId=value.id||crypto.randomUUID();
 box.innerHTML='<label>일정 종류<select class="important-kind"><option value="custom">기타 중요일</option><option value="workStart">출근 예정</option><option value="attendanceNotice">출석통보 지정일</option></select></label><label>내용<input class="important-title" maxlength="150" placeholder="예: 출근할 회사, 출석 장소, 준비할 서류" value="'+escape(value.title||'')+'"></label><label>날짜<input class="important-date" type="date" value="'+escape(validDate(value.date)?value.date:'')+'"></label><label>확인한 곳<select class="important-source"><option value="manual">직접 기록</option><option value="helper">전산도우미</option><option value="iap">IAP 상담</option><option value="other">기타 자료</option></select></label><label class="important-star"><input type="checkbox" class="important-flag"> ★ 표시</label><label class="important-note-label">준비·확인사항<input class="important-note" maxlength="300" placeholder="예: 출근 시간·준비물, 출석 확인 연락" value="'+escape(value.note||'')+'"></label><button class="remove-date" type="button" aria-label="중요일 삭제">삭제</button>';
 box.querySelector('.important-kind').value=['workStart','attendanceNotice'].includes(value.kind)?value.kind:'custom';box.querySelector('.important-source').value=value.source||'manual';box.querySelector('.important-flag').checked=typeof editing?.payload?.eventHighlights?.['custom:'+box.dataset.dateId]==='boolean'?editing.payload.eventHighlights['custom:'+box.dataset.dateId]:!!value.important;box.querySelector('button').onclick=()=>box.remove();$('importantDateRows').append(box);
}
function importantDates(){return [...$('importantDateRows').children].map(n=>({id:n.dataset.dateId,kind:n.querySelector('.important-kind').value,title:n.querySelector('.important-title').value.trim(),date:n.querySelector('.important-date').value,source:n.querySelector('.important-source').value,important:n.querySelector('.important-flag').checked,note:n.querySelector('.important-note').value.trim()})).filter(x=>x.title||x.date||x.note).map(x=>({...x,title:x.title||labels[x.kind]}))}
function addTraining(value={}){
 const box=document.createElement('div');box.className='training-row';box.dataset.trainingId=value.id||crypto.randomUUID();box.innerHTML='<button type="button" class="remove-training">삭제</button><label>훈련과정명<input class="training-name" maxlength="150" value="'+escape(value.name||'')+'" placeholder="훈련과정명"></label><div class="training-fields"><label>훈련 시작일<input type="date" class="training-start" value="'+escape(validDate(value.start)?value.start:'')+'"></label><label>훈련 종료일<input type="date" class="training-end" value="'+escape(validDate(value.end)?value.end:'')+'"></label></div>';box.querySelector('button').onclick=()=>box.remove();$('trainingRows').append(box);
}
function setCycles(dates){for(let i=0;i<6;i++)delete $('cycle'+i).dataset.calculatedDate;for(let i=0;i<6;i++)$('cycle'+i).value=validDate(dates?.[i])?dates[i]:'';cycleSummary()}
function cycleSummary(){$('dateSummary').textContent='· '+Array.from({length:6},(_,i)=>$('cycle'+i).value).filter(Boolean).length+'개 등록'}
function calculate(){const date=$('iapDate').value;if(!validDate(date)){$('formStatus').textContent='IAP 수립일을 먼저 입력하세요.';return}if($('clientType').value!=='1'){$('formStatus').textContent='Ⅱ유형은 지정일을 자동 계산하지 않습니다. 필요한 실제 날짜를 직접 입력하세요.';return}if(Array.from({length:6},(_,i)=>$('cycle'+i).value).some(Boolean)&&!confirm('입력한 지정일을 수립일 기준으로 다시 계산할까요?'))return;setCycles(Array.from({length:6},(_,i)=>root.PrivatePlanner.monthDate(date,i)));for(let i=0;i<6;i++)$('cycle'+i).dataset.calculatedDate=$('cycle'+i).value;$('formStatus').textContent='표준 주기로 계산했습니다. 변경된 지정일은 실제 날짜로 수정하세요.'}
function openEditor(row,showLifecycle=false){
 if(!loaded||loading||busy){message('자료를 불러온 뒤 다시 시도하세요.',true);return}for(const id of ['serviceEnd','rediagnosisStart','rediagnosisEnd']){delete $(id).dataset.iapSourceDate;delete $(id).dataset.iapSourceReg;}editing=row||null;$('clientForm').reset();$('trainingRows').innerHTML='';$('importantDateRows').innerHTML='';$('formStatus').textContent='';$('lifecycleSaveStatus').textContent='';setButtons(false);$('editorTitle').textContent=row?'내담자 일정 수정':'내담자 일정 등록';$('deleteClient').hidden=!row;
 const saved=savedClientIaps(localStorage);$('savedIap').innerHTML='<option value="">직접 입력 / 저장된 등록번호 선택</option>'+saved.map((r,i)=>'<option value="'+i+'">'+escape(r.regNo)+' · '+escape(r.iapDate)+'</option>').join('');
 $('savedIap').onchange=()=>{const n=$('savedIap').value;if(n==='')return;const data=saved[Number(n)];if(!data)return;if(editing&&String(editing.payload.regNo||'')!==data.regNo){$('formStatus').textContent='기존 내담자와 등록번호가 다릅니다. 다른 내담자의 자료는 적용하지 않습니다.';$('savedIap').value='';return}if(!confirm('선택한 IAP의 비어 있는 날짜와 없는 훈련을 보완할까요? 기존에 입력한 날짜와 내용은 유지됩니다.'))return;$('regNo').value=data.regNo;if(!$('iapDate').value)$('iapDate').value=data.iapDate;if(!editing)$('clientType').value=data.type;if(!$('serviceEnd').value&&validDate(data.serviceEnd)){$('serviceEnd').value=data.serviceEnd;$('serviceEnd').dataset.iapSourceDate=data.serviceEnd;$('serviceEnd').dataset.iapSourceReg=data.regNo;}let reassessmentWarning='';if(data.rediagnosisStart||data.rediagnosisEnd){const keys=['rediagnosisStart','rediagnosisEnd'];if(!validDate(data.rediagnosisStart)||!validDate(data.rediagnosisEnd)||data.rediagnosisStart>data.rediagnosisEnd)reassessmentWarning=' 저장된 IAP의 재진단 시작·종료일을 확인하세요.';else if(keys.some(k=>$(k).value&&$(k).value!==data[k]))reassessmentWarning=' 기존 재진단 기간과 달라 시작·종료일 모두 유지했습니다.';else for(const k of keys)if(!$(k).value){$(k).value=data[k];$(k).dataset.iapSourceDate=data[k];$(k).dataset.iapSourceReg=data.regNo;}}if(data.type==='1'&&!Array.from({length:6},(_,i)=>$('cycle'+i).value).some(Boolean)){setCycles(Array.from({length:6},(_,i)=>root.PrivatePlanner.monthDate(data.iapDate,i)));for(let i=0;i<6;i++)$('cycle'+i).dataset.calculatedDate=$('cycle'+i).value}for(const t of data.trainings){if(![...$('trainingRows').querySelectorAll('.training-name')].some(n=>n.value===t.name))addTraining(t)}$('formStatus').textContent='빈 날짜와 새 훈련만 보완했습니다. 실제 날짜를 확인하고 저장하세요.'+reassessmentWarning;};
 if(row){const p=row.payload||{};$('personName').value=p.name||'';$('regNo').value=p.regNo||'';$('iapDate').value=validDate(p.iapDate)?p.iapDate:'';$('clientType').value=p.type||'1';$('serviceEnd').value=validDate(p.serviceEnd)?p.serviceEnd:'';$('memo').value=p.memo||'';setCycles(p.dates||[]);(Array.isArray(p.trainings)?p.trainings:[]).forEach(addTraining)}else setCycles([]);
 (Array.isArray(row?.payload?.importantDates)?row.payload.importantDates:[]).forEach(addImportantDate);$('jobCertExpire').value=row?.payload?.jobCertExpire||'';$('rediagnosisDate').value=row?.payload?.rediagnosisDate||'';for(const k of ['rediagnosisStart','rediagnosisEnd'])$(k).value=validDate(row?.payload?.[k])?row.payload[k]:'';$('clientStatus').value=row?.payload?.clientStatus||'active';$('statusDate').value=row?.payload?.statusDate||keyDate(new Date());$('changeReason').value='';$('lifecycleSection').open=showLifecycle||!!(row&&row.payload?.clientStatus&&row.payload.clientStatus!=='active');$('remainingEvents').innerHTML='';renderLifecycle();renderConsultHistory(row);$('clientDialog').showModal();if(showLifecycle)$('clientStatus').focus();
}
function readForm(){
 const name=$('personName').value.trim(),regNo=$('regNo').value.trim(),iapDate=$('iapDate').value,serviceEnd=$('serviceEnd').value,type=$('clientType').value,dates=Array.from({length:6},(_,i)=>$('cycle'+i).value);
 if(!name)throw Error('내담자 이름을 입력하세요.');if([iapDate,serviceEnd,$('jobCertExpire').value,$('rediagnosisStart').value,$('rediagnosisEnd').value,...dates].some(v=>v&&!validDate(v)))throw Error('날짜를 확인하세요.');
 if($('rediagnosisStart').value&&$('rediagnosisEnd').value&&$('rediagnosisStart').value>$('rediagnosisEnd').value)throw Error('재진단 종료일은 시작일보다 빠를 수 없습니다.');
 if(regNo&&rows.some(r=>r.id!==editing?.id&&r.payload.regNo===regNo))throw Error('이미 등록한 IAP 번호입니다. 내담자 관리에서 수정하세요.');
 const trainings=[...$('trainingRows').querySelectorAll('.training-row')].map(box=>({id:box.dataset.trainingId,name:box.querySelector('.training-name').value.trim(),start:box.querySelector('.training-start').value,end:box.querySelector('.training-end').value})).filter(t=>t.name||t.start||t.end);
 if(trainings.some(t=>!t.name||!validDate(t.start)||!validDate(t.end)||t.start>t.end))throw Error('훈련과정명과 시작·종료일을 확인하세요.');
 const important=importantDates();if(important.some(x=>!x.title||!validDate(x.date)))throw Error('추가 중요일의 내용과 날짜를 모두 입력하세요.');
 if(!dates.some(Boolean)&&!trainings.length&&!serviceEnd&&!$('rediagnosisStart').value&&!$('rediagnosisEnd').value&&!$('rediagnosisDate').value&&!$('jobCertExpire').value&&!important.length)throw Error('지정일, 훈련일정, 기간만료 예정일 중 하나 이상 입력하세요.');
 const payload={...(editing?.payload||{}),name,regNo,iapDate,serviceEnd,jobCertExpire:$('jobCertExpire').value,rediagnosisStart:$('rediagnosisStart').value,rediagnosisEnd:$('rediagnosisEnd').value,rediagnosisDate:$('rediagnosisDate').value,type,dates,trainings,importantDates:important,memo:$('memo').value.trim()};applyLifecycle(payload);payload.eventSources={...(payload.eventSources||{})};payload.eventChecks={...(payload.eventChecks||{})};payload.eventHighlights={...(payload.eventHighlights||{})};for(const t of important)payload.eventHighlights['custom:'+t.id]=t.important;for(const e of eventsFor([{kind:'iap',payload}],true)){const old=eventsFor([{kind:'iap',payload:editing?.payload||{}}],true).find(x=>x.key===e.key);if(!old||old.date!==e.date||old.detail!==e.detail||old.kind!==e.kind||old.note!==e.note){const custom=important.find(t=>'custom:'+t.id===e.key);payload.eventSources[e.key]={date:e.date,source:custom?.source||(['serviceEnd','rediagnosisStart','rediagnosisEnd'].includes(e.key)&&$(e.key).dataset.iapSourceDate===e.date&&$(e.key).dataset.iapSourceReg?.replace(/\s/g,'').toLowerCase()===regNo.replace(/\s/g,'').toLowerCase()?'iap':'manual'),calculated:e.kind==='due'&&Number(e.key.split(':')[1])>1&&$('cycle'+(Number(e.key.split(':')[1])-1)).dataset.calculatedDate===e.date};delete payload.eventChecks?.[e.key];}}if(new TextEncoder().encode(JSON.stringify(payload)).length>=19500)throw Error('변경 이력과 메모의 저장 용량을 초과했습니다. 기존 기록은 유지됩니다. 관리자에게 이력 보관을 요청하세요.');return {kind:'iap',item_date:iapDate||serviceEnd||trainings[0]?.start||dates.find(Boolean)||payload.rediagnosisStart||payload.rediagnosisEnd||payload.rediagnosisDate||payload.jobCertExpire||important[0]?.date,payload};
}
function draftPayload(){return {...(editing?.payload||{}),name:$('personName').value,importantDates:importantDates(),dates:Array.from({length:6},(_,i)=>$('cycle'+i).value),serviceEnd:$('serviceEnd').value,jobCertExpire:$('jobCertExpire').value,rediagnosisStart:$('rediagnosisStart').value,rediagnosisEnd:$('rediagnosisEnd').value,rediagnosisDate:$('rediagnosisDate').value,trainings:[...$('trainingRows').querySelectorAll('.training-row')].map(box=>({id:box.dataset.trainingId,name:box.querySelector('.training-name').value,start:box.querySelector('.training-start').value,end:box.querySelector('.training-end').value}))}}
function lifecyclePreview(){const boxes=[...$('remainingEvents').querySelectorAll('[data-event-key]')],removed=boxes.filter(cb=>cb.checked).length;$('lifecycleState').textContent=states[$('clientStatus').value]||states.active;$('lifecyclePreview').textContent=boxes.length?'남은 일정 '+boxes.length+'건 · 목록에서 제외 '+removed+'건 · 계속 확인 '+(boxes.length-removed)+'건 · 저장하면 반영됩니다.':'정리할 남은 일정이 없습니다. 상태와 변경 사유는 저장됩니다.'}
function renderLifecycle(propose=false){
 const cutoff=$('statusDate').value||keyDate(new Date()),status=$('clientStatus').value,payload={...draftPayload(),clientStatus:status,statusDate:cutoff};
 const previous=new Map([...$('remainingEvents').querySelectorAll('[data-event-key]')].map(cb=>[cb.dataset.eventKey,cb.checked]));
 const events=eventsFor([{id:editing?.id||'draft',kind:'iap',payload}],true);
 const candidates=events.filter(e=>e.date>=cutoff||excluded(editing?.payload,e));
 $('remainingEvents').innerHTML=candidates.map(e=>{const checked=propose?(status!=='active'):previous.has(e.key)?previous.get(e.key):excluded(payload,e);return '<label class="lifecycle-event"><input type="checkbox" data-event-key="'+escape(e.key)+'" '+(checked?'checked':'')+'><span>'+escape(root.WorkPeriods.dateLabel(e.date))+' · '+escape(labels[e.kind])+'<small>'+escape(e.detail)+'</small></span><small class="lifecycle-exclude-label">목록에서 제외</small></label>'}).join('')||'<p>정리할 남은 일정이 없습니다.</p>';
 lifecyclePreview();$('lifecycleHistory').innerHTML=(Array.isArray(payload.changeHistory)?payload.changeHistory:[]).slice().reverse().map(h=>'<li><strong>'+escape(String(h.at||'').slice(0,10))+' · '+escape(states[h.to]||states.active)+'</strong><div>'+escape(h.reason||'일정 수정')+'</div><small>'+escape(h.summary||'')+'</small>'+((h.changes||[]).map(c=>'<div>'+escape(labels[c.kind]||c.kind)+' · '+escape(c.action)+' · '+escape(c.from||'없음')+' → '+escape(c.to||'없음')+'</div>').join(''))+'</li>').join('')||'<li>변경 이력이 없습니다.</li>';
}
function applyLifecycle(payload){
 const old=editing?.payload||{},next=$('clientStatus').value,date=$('statusDate').value,reason=$('changeReason').value.trim();
 if(!states[next]||!validDate(date)||payload.rediagnosisDate&&!validDate(payload.rediagnosisDate))throw Error('상태 적용일과 재진단 날짜를 확인하세요.');
 payload.clientStatus=next;payload.statusDate=date;if(next!==(old.clientStatus||'active')||date!==old.statusDate)payload.statusReason=reason;payload.eventRules={...(old.eventRules||{})};
 for(const cb of $('remainingEvents').querySelectorAll('[data-event-key]')){const previous=payload.eventRules[cb.dataset.eventKey];const originalEvent=eventsFor([{kind:'iap',payload}],true).find(e=>e.key===cb.dataset.eventKey);const implicit=originalEvent?excluded({...old,clientStatus:next,statusDate:date},originalEvent):false;if((previous&&previous.excluded!==cb.checked)||(!previous&&cb.checked!==implicit))payload.eventRules[cb.dataset.eventKey]={excluded:cb.checked,reason:reason||states[next],at:new Date().toISOString()}}
 const before=eventsFor([{kind:'iap',payload:old}],true),after=eventsFor([{kind:'iap',payload}],true);
 const snapshot=p=>JSON.stringify({state:p.clientStatus||'active',date:p.statusDate||'',rules:p.eventRules||{},events:eventsFor([{kind:'iap',payload:p}],true)});
 if(next!=='active'&&!reason&&!editing)throw Error('상태 변경 사유를 입력하세요.');
 if((editing||next!=='active')&&snapshot(old)!==snapshot(payload)){
  if((next!==(old.clientStatus||'active')||((next!=='active'||old.statusDate)&&date!==old.statusDate)||JSON.stringify(old.eventRules||{})!==JSON.stringify(payload.eventRules))&&!reason)throw Error('상태·일정 변경 사유를 입력하세요.');
  const removed=after.filter(e=>excluded(payload,e)).length,changes=[];for(const key of new Set([...before,...after].map(e=>e.key))){const a=before.find(e=>e.key===key),b=after.find(e=>e.key===key),was=a?excluded(old,a):false,now=b?excluded(payload,b):false;if(!a||!b||a.date!==b.date||a.detail!==b.detail||was!==now)changes.push({key,kind:(b||a).kind,from:a?.date||'',to:b?.date||'',action:!b?'일정 제거':now?'제외':was?'복구':a?'일정 변경':'일정 추가'})}
  payload.changeHistory=[...(Array.isArray(old.changeHistory)?old.changeHistory:[]),{at:new Date().toISOString(),by:identity?.id||'',from:old.clientStatus||'active',to:next,effectiveDate:date,reason:reason||'일정 날짜·내용 변경',summary:'전체 '+after.length+'건 중 제외 '+removed+'건',previousEffectiveDate:old.statusDate||'',changes}];
 }
}
async function saveEventHighlight(cb){
 const row=rows.find(r=>r.id===cb.dataset.checkRow),event=row&&eventsFor([row]).find(e=>e.key===cb.dataset.highlightEvent&&e.date===cb.dataset.checkDate);if(!row||!event||busy||loading||!loaded||!userId){paint();return}
 const token=epoch,uid=userId,payload={...row.payload,eventHighlights:{...(row.payload.eventHighlights||{}),[event.key]:cb.checked}};
 if(new TextEncoder().encode(JSON.stringify(payload)).length>=19500){message('저장 용량을 초과해 별표를 저장하지 못했습니다.',true);paint();return}busy=true;loadSeq++;setButtons(true);paint();
 try{const {data,error}=await client.from('schedule_private_items').update({payload,updated_at:new Date().toISOString()}).eq('id',row.id).eq('user_id',uid).eq('kind','iap').eq('updated_at',row.updated_at).select('id,kind,item_date,payload,updated_at');if(token!==epoch||uid!==userId)return;if(error)throw error;if(!data?.length)throw Error('다른 창에서 정보가 변경됐습니다. 새로고침 후 확인해 주세요.');rows=rows.map(r=>r.id===row.id?data[0]:r);message(cb.checked?'별표를 표시했습니다.':'별표 표시를 해제했습니다.');
 }catch(error){if(token===epoch)message('확인 상태 저장 실패: '+error.message,true)}finally{if(token===epoch){busy=false;setButtons(false);paint()}}
}
async function createClientTask(button){
 if(busy||loading||!loaded||!userId)return message('자료 확인 후 다시 시도하세요.',true);
 const row=rows.find(r=>r.id===button.dataset.linkClient),event=row&&eventsFor([row]).find(e=>e.key===button.dataset.linkKey&&e.date===button.dataset.linkDate);
 if(!event)return message('원본 날짜가 변경되었습니다. 새로고침 후 확인하세요.',true);
 const proposal=(event.name+' · '+labels[event.kind]+' 후속 확인').slice(0,300),text=prompt('할 일로 등록할 내용을 확인하세요. 취소하면 등록되지 않습니다.',proposal);
 if(text===null||!text.trim())return;
 const token=epoch,uid=userId,source={kind:'client',rowId:row.id,key:event.key,date:event.date};
 button.disabled=true;
 try{
  let exists=false;
  for(let offset=0;offset<2000;offset+=200){
   const {data,error}=await client.from('schedule_private_items').select('id,payload').eq('user_id',uid).eq('kind','todo').range(offset,offset+199);
   if(error)throw error;
   exists=(data||[]).some(r=>!r.payload?.done&&r.payload?.source?.kind==='client'&&r.payload.source.rowId===source.rowId&&r.payload.source.key===source.key);
   if(exists||(data||[]).length<200)break;
  }
  if(token!==epoch||uid!==userId)return;
  if(exists){message('이 일정에 연결된 미완료 할 일이 이미 있습니다. 내 할 일에서 확인하세요.');return;}
  const payload={text:text.trim(),entryType:'task',dueDate:event.date,done:false,reminderEnabled:false,remindAt:'',source};
  const {error}=await client.from('schedule_private_items').insert({kind:'todo',item_date:event.date,payload,user_id:uid});
  if(error)throw error;if(token!==epoch||uid!==userId)return;
  message('연결된 할 일을 등록했습니다. 내 할 일에서 기한·완료를 관리하세요.');
 }catch(error){if(token===epoch)message('할 일 등록 실패: '+error.message,true)}finally{button.disabled=false}
}
async function boot(){
 const workspace=$('workspace'),searchBar=workspace.querySelector('.client-search-bar'),filterPanel=workspace.querySelector('.filter-panel'),resultPanel=$('resultSection');
 workspace.insertBefore(searchBar,filterPanel);workspace.insertBefore(filterPanel,$('clientOverview'));workspace.insertBefore(resultPanel,$('clientOverview'));
 const tools=document.createElement('details');tools.className='client-source-fold';const title=document.createElement('summary');title.textContent='IAP 연동 · 내담자 등록 · 자료 보완 관리';tools.append(title,workspace.querySelector('.client-intake'));if($('clientSyncHealth'))tools.append($('clientSyncHealth'));workspace.insertBefore(tools,workspace.querySelector('.roster'));
 initImport();$('autoIap').onchange=()=>{if(!userId)return;try{localStorage.setItem('goodjob_client_iap_auto_v1:'+userId,$('autoIap').checked?'1':'0')}catch{}if($('autoIap').checked)autoSyncIap();};$('clientOverview').onclick=e=>{const b=e.target.closest('[data-client-queue]');if(b){queue=b.dataset.clientQueue;$('onlyHighlighted').checked=false;filter='all';paint()}};$('onlyHighlighted').onchange=()=>{queue=$('onlyHighlighted').checked?'highlighted':'soon';filter='all';paint()};$('clientAttention').onclick=e=>{const b=e.target.closest('[data-edit]');if(b)openEditor(rows.find(r=>r.id===b.dataset.edit))};$('clientConsultWatchBody')?.addEventListener('click',openConsultWatch);$('timeline').onchange=e=>{const star=e.target.closest('[data-highlight-event]');if(star)saveEventHighlight(star);};
 $('remainingEvents').onchange=lifecyclePreview;$('clientStatus').onchange=()=>renderLifecycle(true);$('statusDate').onchange=()=>renderLifecycle(true);$('lifecycleSection').addEventListener('toggle',()=>{if($('lifecycleSection').open)renderLifecycle()});$('restoreEvents').onclick=()=>{$('clientStatus').value='active';renderLifecycle(true);$('changeReason').focus()};$('clientForm').addEventListener('change',e=>{if(!e.target.closest('#lifecycleSection'))renderLifecycle()});
 $('month').value=keyDate(new Date()).slice(0,7);$('cycleFields').innerHTML=Array.from({length:6},(_,i)=>'<label>'+(i+1)+'회차'+(i===0?' · 수립일':' 지정일')+'<input type="date" id="cycle'+i+'"></label>').join('');
 for(let i=0;i<6;i++)$('cycle'+i).onchange=cycleSummary;
 $('filters').onclick=e=>{const b=e.target.closest('[data-filter]');if(b){filter=b.dataset.filter;paint()}};$('search').oninput=paint;
 $('clientViews').onclick=e=>{const button=e.target.closest('[data-client-view]');if(button){queue='period';customRange=null;view=button.dataset.clientView;syncPeriodControls();paint()}};
 $('month').onchange=()=>{queue='period';customRange=null;if(!/^\d{4}-\d{2}$/.test($('month').value)||!validDate($('month').value+'-01'))return;focusDate=$('month').value+'-01';syncPeriodControls();paint()};
 $('clientDay').onchange=()=>{queue='period';customRange=null;if(!validDate($('clientDay').value))return;focusDate=$('clientDay').value;syncPeriodControls();paint()};
 const move=n=>{queue='period';customRange=null;focusDate=root.WorkPeriods.shift(focusDate,view,n);syncPeriodControls();paint()};$('prevMonth').onclick=()=>move(-1);$('nextMonth').onclick=()=>move(1);$('thisMonth').onclick=()=>{queue='period';customRange=null;focusDate=keyDate(new Date());syncPeriodControls();paint()};$('clientRangeApply').onclick=()=>{const a=$('clientRangeStart').value,b=$('clientRangeEnd').value;if(!validDate(a)||!validDate(b)||a>b){message('조회 시작일과 종료일을 확인하세요.',true);return}if((Date.parse(b)-Date.parse(a))/86400000>366){message('최대 1년 범위로 조회해 주세요.',true);return}customRange=[a,b];focusDate=a;view='list';queue='period';syncPeriodControls();paint()};$('clientRangeClear').onclick=()=>{customRange=null;$('clientRangeStart').value='';$('clientRangeEnd').value='';view='month';focusDate=keyDate(new Date());queue='period';syncPeriodControls();paint()};$('refresh').onclick=()=>load();$('addClient').onclick=()=>openEditor();$('registerSavedIap').onclick=()=>{openEditor();if($('clientDialog').open){$('formStatus').textContent='저장된 IAP 등록번호를 선택하고 이름을 확인한 뒤 저장하세요. 재진단 기간도 함께 연결됩니다.';$('savedIap').focus();}};
 for(const node of [$('timeline'),$('roster')])node.onclick=e=>{const state=e.target.closest('[data-lifecycle]');if(state){openEditor(rows.find(r=>r.id===state.dataset.lifecycle),true);return}const link=e.target.closest('[data-link-client]');if(link){createClientTask(link);return}const day=e.target.closest('[data-period-day]');if(day){queue='period';focusDate=day.dataset.periodDay;view='day';syncPeriodControls();paint();return}const b=e.target.closest('[data-edit]');if(b)openEditor(rows.find(r=>r.id===b.dataset.edit))};
 syncPeriodControls();
 $('addImportantDate').onclick=()=>addImportantDate();$('addTraining').onclick=()=>addTraining();$('calculateDates').onclick=calculate;$('closeEditor').onclick=$('cancelEditor').onclick=()=>{if(!busy){$('clientDialog').close();resumeAuto()}};$('clientDialog').addEventListener('cancel',e=>{if(busy)e.preventDefault()});
 $('clientForm').onsubmit=async e=>{e.preventDefault();try{const record=readForm();await mutate(record)}catch(error){$('formStatus').textContent=error.message;$('lifecycleSaveStatus').textContent=error.message}};
 $('deleteClient').onclick=async()=>{if(!editing||!confirm('내담자 일정관리에서 삭제할까요? 원본 IAP와 상담 예약은 유지됩니다.'))return;try{await mutate(null)}catch(error){$('formStatus').textContent=error.message}};
 window.addEventListener('storage',e=>{if((e.key==='iap_participant_records_v1'||userEmail&&e.key==='goodjob_client_basic_dates_v1:'+userEmail)&&userId){if(!autoEnabled()){autoPending=false;paint();return}autoPending=true;if(!busy&&!loading&&!$('clientDialog').open&&!$('clientImportDialog').open)load()}});
 window.addEventListener('pageshow',e=>{if(e.persisted){clearPrivate();authenticate()}});
 window.addEventListener('beforeunload',e=>{if(busy){e.preventDefault();e.returnValue=''}});
 if(!root.supabase?.createClient){gate('로그인 모듈을 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 새로고침해 주세요.');return}
 const remember=()=>{try{return localStorage.getItem('goodjob_schedule_remember_v1')!=='0'}catch{return false}},storage={getItem:key=>{try{if(!remember())return sessionStorage.getItem(key);const pending=sessionStorage.getItem(key);if(pending!==null){localStorage.setItem(key,pending);if(localStorage.getItem(key)===pending)sessionStorage.removeItem(key);return pending}return localStorage.getItem(key)}catch{try{return sessionStorage.getItem(key)}catch{return null}}},setItem:(key,value)=>{try{(remember()?localStorage:sessionStorage).setItem(key,value)}catch{}},removeItem:key=>{try{localStorage.removeItem(key);sessionStorage.removeItem(key)}catch{}}};
 client=root.supabase.createClient('https://hnhccnyitrlzqprnredi.supabase.co','sb_publishable_3tzdh4GuDjdx9GX8K9B4dQ_4gUaZAds',{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false,storageKey:'sb-hnhccnyitrlzqprnredi-auth-token',storage}});
 client.auth.onAuthStateChange(event=>{if(event==='SIGNED_OUT'){clearPrivate();gate('로그아웃되었습니다. 상담일정표에서 다시 로그인해 주세요.')}else if(event==='SIGNED_IN')setTimeout(()=>authenticate(),0)});
 document.addEventListener('visibilitychange',async()=>{if(document.visibilityState!=='visible'||busy||$('clientDialog').open||$('clientImportDialog').open)return;const {data}=await client.auth.getSession();if(data?.session?.user.id!==userId){clearPrivate();authenticate()}else load()});
 await authenticate();
}
boot().catch(error=>{clearPrivate();gate('화면을 준비하지 못했습니다: '+error.message)});
})(typeof window==='undefined'?globalThis:window);
