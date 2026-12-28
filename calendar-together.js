/* Read-only personal dates alongside the consultation calendar. */
(()=>{'use strict';
if(new URLSearchParams(location.search).get('mini')==='1')return;
function init(){
 const api=window.GoodJobCalendarWorkspace,calendar=document.getElementById('calendar');
 if(!api||!calendar)return;
 const bar=document.createElement('div');bar.className='calendar-together no-print';bar.hidden=true;
 const title=document.createElement('strong');title.textContent='함께 보기';bar.append(title);
 const checks={};let rows=[],scope='',generation=0,loadedAt=0,loading=false,message='';
 for(const [kind,label] of [['todo','내 할 일'],['iap','내담자 일정']]){
  const wrap=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.checked=false;
  input.onchange=()=>{if(!Object.values(checks).some(x=>x.checked)){generation++;loading=false;rows=[];loadedAt=0;message='';paint()}else refresh(true)};
  checks[kind]=input;wrap.append(input,document.createTextNode(label));bar.append(wrap);
 }
 const status=document.createElement('span');status.className='together-status';status.setAttribute('role','status');bar.append(status);
 calendar.closest('.sheet').querySelector('.sheet-head').after(bar);
 const labels={due:'지정일',trainingStart:'훈련 시작',trainingEnd:'훈련 종료',serviceEnd:'기간만료',jobCertExpire:'구직인증 만료',rediagnosisStart:'재진단 시작',rediagnosisEnd:'재진단 종료',rediagnosis:'재진단 지정일',workStart:'출근 예정',attendanceNotice:'출석통보',custom:'중요일'};
 function snapshot(){return api.snapshot()}
 function eligible(s){return s.authenticated&&!s.team&&!s.aux&&api.togetherScope()}
 function clear(){generation++;rows=[];loadedAt=0;loading=false;message='';scope='';}
 function items(){
  const out=[];
  if(checks.todo.checked)for(const r of rows){const p=r.payload||{};if(r.kind==='todo'&&!p.done&&p.entryType!=='memo'&&window.PrivatePlanner.validDate(p.dueDate))out.push({date:p.dueDate,kind:'todo',text:'할 일 · '+String(p.text||'내용 없음')});}
  if(checks.iap.checked)for(const e of window.ClientTimeline.eventsFor(rows)){out.push({date:e.date,kind:'iap',text:'내담자 · '+e.name+' · '+(labels[e.kind]||e.kind)+(e.detail?' · '+e.detail:'')});}
  return out.sort((a,b)=>a.date.localeCompare(b.date)||a.kind.localeCompare(b.kind));
 }
 function box(list){const div=document.createElement('div');div.className='together-items together-added no-print';for(const item of list){const n=document.createElement('div');n.className='together-item together-'+item.kind;n.textContent=item.text;div.append(n);}return div;}
 function paint(){
  calendar.querySelectorAll('.together-added').forEach(n=>n.remove());
  const s=snapshot(),allowed=eligible(s);bar.hidden=!allowed;
  status.textContent=allowed?message:'';
  if(!allowed||!Object.values(checks).some(x=>x.checked))return;
  const all=items(),forDay=date=>all.filter(x=>x.date===date);
  // The consultation grid has five columns. Keep weekend deadlines visible
  // under their actual dates rather than silently moving them to a weekday.
  if(['personalWeek','personalMonth'].includes(s.view)&&s.dates?.length){
   const dates=[...s.dates].sort(),start=dates[0];let end=dates.at(-1);
   if(s.view==='personalWeek'){const day=new Date(end+'T12:00:00');day.setDate(day.getDate()+2);end=day.getFullYear()+'-'+String(day.getMonth()+1).padStart(2,'0')+'-'+String(day.getDate()).padStart(2,'0');}
   const weekend=all.filter(item=>item.date>=start&&item.date<=end&&[0,6].includes(new Date(item.date+'T12:00:00').getDay()));
   if(weekend.length){
    const section=document.createElement('section');section.className='together-weekend together-added no-print';
    const heading=document.createElement('strong');heading.textContent='주말 일정';section.append(heading);
    for(const date of [...new Set(weekend.map(item=>item.date))]){
     const group=document.createElement('div'),label=document.createElement('div');group.className='together-weekend-day';label.className='together-weekend-date';label.textContent=date+' ('+['일','월','화','수','목','금','토'][new Date(date+'T12:00:00').getDay()]+')';group.append(label,box(forDay(date)));section.append(group);
    }
    calendar.prepend(section);
   }
  }
  // Date-only items stay above the time slots and never occupy appointment time.
  calendar.querySelectorAll('.desktop-week').forEach((week,index)=>{const head=week.querySelector('thead');if(!head)return;const tr=document.createElement('tr');tr.className='together-added no-print';tr.append(document.createElement('td'));let count=0;
   for(let i=0;i<5;i++){const td=document.createElement('td'),list=forDay(s.dates[index*5+i]);count+=list.length;td.append(box(list));tr.append(td);}if(count)head.append(tr);
  });
  calendar.querySelectorAll('.monthday[data-date]').forEach(day=>{const list=forDay(day.dataset.date);if(list.length)day.append(box(list))});
  // Mobile day/week has previous/current/next pages at the same time.
  // The page's own date is the only authority; never fall back to the focus date.
  calendar.querySelectorAll('.day-agenda').forEach(agenda=>{
   const header=agenda.querySelector('.agenda-head'),date=(header?.querySelector('strong')?.textContent||'').slice(0,10);
   if(!header||!window.PrivatePlanner.validDate(date))return;
   const list=forDay(date);if(list.length)header.after(box(list));
  });
  // The mobile month grid is separate from the desktop monthday markup.
  // Counts identify dates without exposing client names in the small grid.
  if(s.view==='personalMonth'){
   calendar.querySelectorAll('.mobile-month-cell[data-mobile-month-date]').forEach(cell=>{
    const date=cell.dataset.mobileMonthDate;if(!window.PrivatePlanner.validDate(date))return;
    const list=forDay(date);if(!list.length)return;
    const count=document.createElement('small');count.className='together-added no-print';count.textContent='함께 '+list.length+'건';cell.append(count);
   });
   calendar.querySelectorAll('.mobile-month-detail').forEach(detail=>{
    const date=detail.querySelector('[data-mobile-month-open]')?.dataset.mobileMonthOpen;
    if(!window.PrivatePlanner.validDate(date))return;
    const list=forDay(date);if(list.length)detail.querySelector('.mobile-month-events')?.after(box(list));
   });
  }
 }
 async function refresh(force=false){
  const s=snapshot(),next=eligible(s);
  if(!next){if(scope)clear();paint();return;}
  if(next!==scope){clear();scope=next;}
  if(!Object.values(checks).some(x=>x.checked)){paint();return;}
  if(loading||!force&&Date.now()-loadedAt<30000){paint();return;}
  const request=++generation;loading=true;message='불러오는 중…';paint();
  try{const result=await api.togetherRows();if(request!==generation||next!==eligible(snapshot()))return;rows=result;loadedAt=Date.now();message='';}
  catch(error){if(request!==generation)return;rows=[];message='불러오지 못했습니다. 체크를 다시 선택해 주세요.';}
  finally{if(request===generation){loading=false;paint();}}
 }
 window.addEventListener('goodjob:mini-update',()=>refresh());
 window.addEventListener('focus',()=>refresh(true));
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh(true)});
 refresh();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
