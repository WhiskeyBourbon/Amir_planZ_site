export const time=v=>{if(v===null||v===undefined||!Number.isFinite(v))return '—';const sign=v<0?'−':'';let n=Math.round(Math.abs(v));return sign+(n>=3600?Math.floor(n/3600)+':':'')+String(Math.floor(n/60)%60).padStart(2,'0')+':'+String(n%60).padStart(2,'0')};
export const lapTime=v=>Number.isFinite(v)?time(Math.floor(v))+'.'+String(Math.floor((Math.abs(v)%1)*1000+0.00001)).padStart(3,'0'):'—';
export function parse(s){if(typeof s==='number')return Number.isFinite(s)?s:null;let a=String(s??'').trim().replace('−','-');if(!a)return null;const sign=a.startsWith('-')?-1:1;a=a.replace(/^[+-]/,'');if(!/^\d+(?::\d{1,2}){1,2}(?:\.\d+)?$/.test(a))return null;const p=a.split(':').map(Number);if(p.slice(1).some(n=>n>=60))return null;return sign*p.reduce((n,v)=>n*60+v,0)}
export function feedTime(s){if(s===null||s===undefined||s==='')return null;let n=parse(s);if(n!==null)return n;return /^\+?\d+(\.\d+)?$/.test(String(s))?Number(s):null}
export const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
export const clean=(h,n=Infinity)=>h.filter(x=>x.clean&&x.pace>0).slice(-n).map(x=>x.pace);
export const green=f=>f===1||String(f).toLowerCase()==='green';
export function gap(own,r,scope,pace){if(!own||!r)return null;if(own.number===r.number)return 0;const rank=scope==='class'?'classPosition':'overall',diff=scope==='class'?'classDifference':'overallDifference';if(!own[rank]||!r[rank])return null;const a=own[rank]===1?0:feedTime(own[diff]),b=r[rank]===1?0:feedTime(r[diff]);if(own.laps===r.laps&&a!==null&&b!==null)return b-a;if(own.laps!==null&&r.laps!==null&&own.laps!==r.laps&&pace>0)return Math.sign(r[rank]-own[rank])*Math.max(1,Math.abs(own.laps-r.laps))*pace;return null}
export function predict({own,rivals,settings,remaining,ready,pace,scope}){
 const rank=scope==='class'?'classPosition':'overall';const fuel=parse(settings.fuel),reserve=parse(settings.reserve),actual=parse(settings.actual),minimum=parse(settings.minimum),bypass=parse(settings.bypass);const mandatory=settings.type==='fuel'?minimum:0;
 const invalid=!own?.[rank]||!Number.isInteger(own.laps)||own.laps<0||!(pace>0)||fuel===null||reserve===null||fuel<0||reserve<0||actual===null||actual<0||mandatory===null||mandatory<0||bypass===null||bypass<0||remaining===null||remaining<0;
 if(invalid||!ready||own.inPit)return {reason:!ready?'Strategy paused · timing or track status not confirmed':own?.inPit?'Car is in pit lane':'Enter valid fuel, reserve, service time, bypass and race time; confirm car timing.'};
 const stop=Math.max(actual,mandatory),loss=Math.max(0,stop-bypass),latest=Math.floor(Math.min(fuel-reserve,remaining-stop)/pace);
 function scenario(minutes){const laps=Math.ceil(minutes*60/pace);if(laps>latest||latest<0)return {laps,valid:false};let p=1,low=1,high=1,known=0;for(const r of rivals){let g=r.gap;if(!r[rank]||!Number.isFinite(g)||!(r.pace>0)||r.inPit){p+=r[rank]<own[rank]?1:0;high++;continue}known++;let base=g+laps*(r.pace-pace)-loss;let shift=0;const next=r.nextPit,at=own.laps+laps+stop/pace;if(Number.isFinite(next)&&r.pitLoss>0&&next<=at)shift=r.pitLoss;const center=base+shift;p+=center<0?1:0;const uncertain=Number.isFinite(next)&&Math.abs(next-at)<=2?r.pitLoss:0;low+=center+uncertain<0?1:0;high+=center-uncertain<=0?1:0}return {valid:true,laps,at:own.laps+laps,wait:laps*pace,p,low,high,known,delta:own[rank]-p}}
 const options=Array.from({length:7},(_,i)=>scenario(i*5));const best=options.filter(x=>x.valid).sort((a,b)=>a.p-b.p||a.laps-b.laps)[0];return {options,best,latest,stop,loss,reason:best?'':'No feasible pit window within entered fuel and race time.'}
}

export function preferredEvent(events) {
  const matches = events.filter(e => !e.simulation && String(e.id).endsWith('627')
    && /rival\s*rampage/i.test(e.name)
    && /\bcota\b|circuit of the americas/i.test(e.name+' '+(e.track||'')));
  const ec = matches.filter(e => /\bEC\b/i.test(e.name));
  if (ec.length === 1) return ec[0];
  return matches.length === 1 ? matches[0] : null;
}

export function migrateTeam(store) {
  if (store.teamRevision >= 2) return store;
  const red = store.cars.find(c => c.number === '310' && /370z/i.test(c.model));
  if (red && !store.cars.some(c => c.number === '317')) {
    red.number = '317';
    if (store.settings['310'] && !store.settings['317']) {
      store.settings['317'] = {...store.settings['310']};
    }
    for (const rival of store.sessions?.manual?.manual || []) {
      if (rival.gap310 != null) rival.gap317 ??= rival.gap310;
    }
  }
  // Keep recorded laps and completed stints keyed to their original numbers.
  for (const number of ['317','311']) {
    if (store.settings[number]) store.settings[number].scope = 'class';
  }
  store.teamRevision = 2;
  return store;
}
