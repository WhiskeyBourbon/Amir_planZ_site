(() => {
const el=id=>document.getElementById(id);
let activeRun=0, timer=null, ageTimer=null, lastUpdate=null, oldManual=null, eventList=[], history=new Map(), sessionKey='', busy=false, lastSnapshot=null, fuelClock=null, driverClock=null;
window.rmMode=false;window.rmReady=false;
const message=(state,detail)=>{el('rmState').textContent=state;el('rmMessage').textContent=detail;el('sourceStatus').textContent=state;el('modeTag').textContent=state};
async function get(path){const r=await fetch('/api/redmist/'+path,{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(17000)});let d;try{d=await r.json()}catch{throw Error('Server response unavailable. Sign in again or retry.')}if(!r.ok)throw Error(d.error||'Red Mist connection failed');return d}
function duration(v){if(typeof v!=='string'||!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(v.trim()))return null;const r=v.trim().split(':').reduce((t,n)=>t*60+Number(n),0);return Number.isFinite(r)?r:null}
const median=a=>{let s=[...a].sort((x,y)=>x-y);return s.length?s[Math.floor(s.length/2)]:null};
const numberOf=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
const validPace=s=>s!==null&&s>=20&&s<=1800;
function updateHistory(c,green){
 let h=history.get(c.number);if(!h){h={lap:null,pace:[],pitCount:null,pitLap:null,stints:[],stops:[],inPit:false};history.set(c.number,h)}
 const pace=duration(c.lastLap);
 if(c.laps!==h.lap){if(green&&!c.inPit&&!c.stale&&!c.lapIncludedPit&&validPace(pace)&&(!h.pace.length||pace<median(h.pace)*1.35)){h.pace.push(pace);h.pace=h.pace.slice(-7)}h.lap=c.laps}
 if(!c.inPit&&!c.stale&&c.pitCount!==null&&c.pitLap!==null&&c.pitCount!==h.pitCount){
  if(h.pitCount!==null&&c.pitCount===h.pitCount+1&&h.pitLap!==null&&c.pitLap>h.pitLap){h.stints.push(c.pitLap-h.pitLap);h.stints=h.stints.slice(-5)}
  if(c.pitDurationMs>0&&c.pitDurationMs<3600000){h.stops.push(c.pitDurationMs/1000);h.stops=h.stops.slice(-5)}
  h.pitCount=c.pitCount;h.pitLap=c.pitLap;
 }
 return h;
}
function disableManual(on){for(const id of ['switchRace','clear','demo','add','position','field','lap','pace','remaining','flag','series','eventChoice','eventName','session','carNumber','scope','sourceChoice','rmEvent','rmCar','rmScope','rmSeries','rmTest','rmSecret','rmSaveSecret','rmForget'])el(id).disabled=on;el('rmConnect').disabled=on||!eventList.length;el('rmStop').disabled=!on;for(const input of el('rivals').querySelectorAll('input,button'))input.disabled=on}
function invalidate(state,detail){window.rmReady=false;message(state,detail);calc()}
function freshness(s){const t=Date.parse(s.updated);return Number.isFinite(t)?Math.max(0,Date.now()-t):Infinity}
function gapTo(own,c,scope,pace){
 const p=scope==='In class'?'classPosition':'overall',dif=scope==='In class'?'classDifference':'overallDifference';
 if(c.laps===null||own.laps===null)return null;
 if(c.laps!==own.laps){const approx=(own.laps-c.laps)*pace;return Math.sign(approx)===Math.sign(c[p]-own[p])?approx:null}
 const a=own[p]===1?0:duration(own[dif]),b=c[p]===1?0:duration(c[dif]);
 if(a!==null&&b!==null&&Math.sign(b-a)===Math.sign(c[p]-own[p]))return b-a;
 return null;
}
function applySnapshot(s){
 lastSnapshot=s;lastUpdate=Date.now();const age=freshness(s);
 const label=s.simulation?'SIMULATION':s.practice?'PRACTICE / QUALIFYING':'LIVE TIMING';
 if(!s.live||s.archived){invalidate('NOT LIVE','The selected session is not live. Wait for another session or return to manual mode.');return}
 if(!Number.isFinite(age)||age>90000){invalidate('STALE / UNVERIFIED','The source timestamp is unavailable or older than 90 seconds. Predictions paused.');return}
 const key=s.eventId+':'+s.sessionId;if(sessionKey&&key!==sessionKey){history.clear();fuelClock=driverClock=null;el('fuel').value='';el('driver').value=''}sessionKey=key;
 const requested=el('rmCar').value.trim().toLowerCase(),scope=el('rmScope').value;
 const own=s.cars.find(c=>c.number.toLowerCase()===requested);
 if(!own){invalidate('CAR NOT FOUND','Car #'+requested+' is not in this session. Return to manual mode to choose another car.');return}
 const pos=scope==='In class'?'classPosition':'overall';
 if(scope==='In class'&&!own.class){invalidate('CLASS UNAVAILABLE','The timing feed does not identify this car’s class.');return}
 const field=s.cars.filter(c=>c[pos]>0&&(scope!=='In class'||c.class===own.class));
 if(!own[pos]||own[pos]<1||own.laps===null||new Set(field.map(c=>c.number)).size!==field.length){invalidate('INCOMPLETE TIMING','Positions or lap counts are unavailable.');return}
 const green=s.flag===1||String(s.flag).toLowerCase()==='green';
 for(const c of s.cars)updateHistory(c,green&&!s.practice);
 const ownH=history.get(own.number),ownPace=median(ownH?.pace||[]);
 if(!validPace(ownPace)||own.stale||own.inPit){invalidate(label+' / HOLD','Selected car has no reliable clean lap pace, is in the pit, or is stale.');return}
 const remaining=duration(s.remaining);
 const ranked=field.filter(c=>c.number!==own.number);
 rivals=ranked.map(c=>{
  const h=history.get(c.number),p=median(h?.pace||[]),gap=gapTo(own,c,scope,ownPace);
  const stint=h?.stints.length>=2?median(h.stints):null;
  // Convert observed competitor stint progress into our lap-index reference.
  const last=stint!==null&&c.pitLap!==null&&c.laps!==null?own.laps-Math.round((c.laps-c.pitLap)*(p||ownPace)/ownPace):'';
  const stop=median(h?.stops||[])??0;
  return {car:'#'+c.number+(c.team?' '+c.team:''),gap:!c.stale&&!c.inPit&&gap!==null?Math.round(gap*10)/10:'',pace:validPace(p)?Math.round(p*100)/100:'',last:last===''||last<0?'':last,stint:stint!==null&&validPace(p)&&stop>0?Math.max(1,Math.round(stint*p/ownPace)):'',stop:Math.round(stop)}
 });
 el('lap').value=own.laps;el('position').value=own[pos];el('field').value=field.length;el('pace').value=ownPace.toFixed(2);el('remaining').value=remaining===null?'':(remaining/60).toFixed(2);el('flag').value=green?'green':'yellow';
 // Treat user-entered remaining minutes as a countdown estimate, not telemetry.
 const now=Date.now();
 if(fuelClock)el('fuel').value=Math.max(0,fuelClock.minutes-(now-fuelClock.at)/60000).toFixed(2);
 if(driverClock)el('driver').value=Math.max(0,driverClock.minutes-(now-driverClock.at)/60000).toFixed(2);
 el('eventLabel').textContent=(s.eventName||'Red Mist')+' · '+s.sessionName+' · #'+own.number;
 window.rmReady=!s.practice;message(label, 'Read access verified · '+s.eventName+' / '+s.sessionName+' · '+field.length+' ranked cars. '+(green?'Green flag.':'Non-green or unknown flag: strategy paused.')+(s.simulation?' This is a provider simulation, not actual race data.':''));
 rivalTable();disableManual(true);calc();if(s.practice)invalidate(label,'Practice or qualifying: pit race-position predictions paused.');
}
async function poll(run){
 if(run!==activeRun||!window.rmMode)return;
 try{const d=await get('snapshot?eventId='+encodeURIComponent(el('rmEvent').value));if(run!==activeRun)return;applySnapshot(d.session)}
 catch(e){if(run!==activeRun)return;invalidate('TIMING ERROR / RETRYING',e.message+' Retrying in 10 seconds. Predictions paused.')}
 if(run===activeRun&&window.rmMode)timer=setTimeout(()=>poll(run),10000);
}
el('rmTest').onclick=async()=>{if(busy)return;busy=true;el('rmTest').disabled=true;el('rmConnect').disabled=true;el('rmState').textContent='TESTING';el('rmMessage').textContent='Checking server configuration and event-list permissions…';try{const status=await get('status');if(!status.configured)throw Error('Secret not configured. Open Secure setup below to save and test your Red Mist Client Secret.');const d=await get('events');eventList=d.events;el('rmEvent').replaceChildren();if(!eventList.length){el('rmEvent').append(new Option('No live events',''));el('rmState').textContent='EVENT ACCESS OK';el('rmMessage').textContent='Credentials accepted. Red Mist public event list is working but currently empty. Try again when a race or practice is live.'}else{for(const e of eventList)el('rmEvent').append(new Option((e.simulation?'[Simulation] ':'')+e.name+(e.organizer?' · '+e.organizer:'')+(e.date?' · '+e.date:''),String(e.id)));el('rmState').textContent='EVENT ACCESS OK';el('rmMessage').textContent='Credentials accepted and public event list loaded. Select an event to test the session snapshot.';el('rmConnect').disabled=false}}
 catch(e){eventList=[];el('rmState').textContent='NOT CONNECTED';el('rmMessage').textContent=e.message}
 finally{busy=false;el('rmTest').disabled=false}};
el('rmConnect').onclick=()=>{if(!el('rmEvent').value||!el('rmCar').value.trim())return;save();oldManual={rivals:JSON.parse(JSON.stringify(rivals)),fields:Object.fromEntries(ids.map(id=>[id,el(id).value]))};window.rmMode=true;window.rmReady=false;lastUpdate=null;lastSnapshot=null;history.clear();sessionKey='';fuelClock=driverClock=null;
 // Do not reuse demonstration fuel, service or driver assumptions.
 for(const id of ['fuel','reserve','driver','remaining','actual','bypass','lap','position','field','pace'])el(id).value='';el('series').value=el('rmSeries').value;el('minimum').value=el('rmSeries').value==='champ'?300:'';rivals=[];rivalTable();disableManual(true);invalidate('CONNECTING','Reading the selected session. Enter actual fuel, reserve, driver and pit parameters.');poll(++activeRun);
 ageTimer=setInterval(()=>{const sourceAge=lastSnapshot?freshness(lastSnapshot):Infinity;el('rmAge').textContent=Number.isFinite(sourceAge)?Math.floor(sourceAge/1000)+'s':'—';if(window.rmReady&&(!lastUpdate||Date.now()-lastUpdate>30000||sourceAge>90000))invalidate('STALE TIMING','Timing updates have stopped or aged out. Predictions paused.');},1000);
};
el('rmStop').onclick=()=>{activeRun++;clearTimeout(timer);clearInterval(ageTimer);window.rmMode=false;window.rmReady=false;lastSnapshot=null;if(oldManual)loadProfile(oldManual);oldManual=null;updateContext();el('sourceStatus').textContent='NO LIVE FEED';el('modeTag').textContent='MANUAL / SIMULATION';el('rmState').textContent='DISCONNECTED';el('rmMessage').textContent='Manual workspace restored. Reconnect when ready.';el('rmAge').textContent='—';rivalTable();disableManual(false);calc()};
for(const [id,set] of [['fuel',v=>fuelClock=v],['driver',v=>driverClock=v]])el(id).addEventListener('input',()=>{if(window.rmMode)set(el(id).value!==''&&Number.isFinite(+el(id).value)?{minutes:+el(id).value,at:Date.now()}:null)});
async function setupStatus(){try{const s=await get('status');el('rmSaveSecret').disabled=!s.setupAvailable||s.managed;el('rmSecret').disabled=!s.setupAvailable||s.managed;el('rmForget').disabled=!s.configured||s.managed||!s.setupAvailable;el('rmSetupStatus').textContent=s.configured?'Credential configured. Use Test connection / load events.':s.setupAvailable?'Ready. Paste your Red Mist Client Secret above.':'Secure storage unavailable. Try again later.';if(!s.configured){el('rmSetup').open=true;el('rmMessage').textContent='Paste your secret in Secure setup. Manual mode remains available.'}}catch(e){el('rmSetupStatus').textContent=e.message}}
async function configure(method,body){const r=await fetch('/api/redmist/configure',{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(30000)});let d;try{d=await r.json()}catch{throw Error('Secure setup response unavailable. Retry.')}if(!r.ok)throw Error(d.error||'Secure setup failed');return d}
el('rmSecretForm').onsubmit=async e=>{e.preventDefault();if(window.rmMode)return;const secret=el('rmSecret').value;el('rmSecret').value='';el('rmSaveSecret').disabled=true;el('rmSetupStatus').textContent='Verifying credentials with Red Mist…';try{const d=await configure('POST',{secret});el('rmSetupStatus').textContent='Saved securely. Credentials accepted; event list loaded ('+d.liveEventCount+' events).';el('rmForget').disabled=false;el('rmTest').click()}catch(e){el('rmSetupStatus').textContent=e.message}finally{el('rmSaveSecret').disabled=false}};
el('rmForget').onclick=async()=>{if(window.rmMode||!confirm('Remove the saved Red Mist secret from Pitwall?'))return;el('rmForget').disabled=true;try{await configure('DELETE');eventList=[];el('rmEvent').replaceChildren(new Option('Load live events first',''));el('rmConnect').disabled=true;el('rmState').textContent='NOT CONNECTED';await setupStatus()}catch(e){el('rmSetupStatus').textContent=e.message;el('rmForget').disabled=false}};
setupStatus();
})();
