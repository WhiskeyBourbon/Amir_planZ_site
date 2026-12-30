const AUTH='https://auth.redmist.racing/realms/redmist/protocol/openid-connect/token';
const API='https://api.redmist.racing/status/v2/Events/';
const CLIENT='api-planz';
const tokenCache=new Map(),pendingTokens=new Map();
class ApiError extends Error {constructor(status,message){super(message);this.status=status}}
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const safeFetch=(url,opts={})=>fetch(url,{...opts,redirect:'error',signal:AbortSignal.timeout(12000)});
async function token(env,force=false){
 if(!env.REDMIST_CLIENT_SECRET)throw new ApiError(503,'Red Mist secret not configured. Use Secure setup in Pitwall.');
 const key=env.credentialKey||'configured-env',cached=tokenCache.get(key);
 if(!force&&cached&&Date.now()<cached.expiry)return cached.value;
 if(pendingTokens.has(key))return pendingTokens.get(key);
 const pending=(async()=>{const r=await safeFetch(AUTH,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',client_id:CLIENT,client_secret:env.REDMIST_CLIENT_SECRET})});
 if(!r.ok)throw new ApiError(r.status===401||r.status===400?403:502,'Red Mist rejected authentication (HTTP '+r.status+'). Check the registered client and secret.');
 const d=await r.json();if(typeof d.access_token!=='string')throw new ApiError(502,'Red Mist did not return an access token.');
 if(tokenCache.size>=32)tokenCache.delete(tokenCache.keys().next().value);tokenCache.set(key,{value:d.access_token,expiry:Date.now()+Math.max(0,Number(d.expires_in||0)-30)*1000});return d.access_token;})();
 pendingTokens.set(key,pending);try{return await pending}finally{pendingTokens.delete(key)}
}
const to64=b=>btoa(String.fromCharCode(...b));
const from64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function storageKey(env){if(!env.REDMIST_STORAGE_KEY||!env.DB)throw new ApiError(503,'Secure credential storage is not available yet.');const bytes=from64(env.REDMIST_STORAGE_KEY);if(bytes.length!==32)throw new ApiError(503,'Secure credential storage requires configuration.');return crypto.subtle.importKey('raw',bytes,{name:'AES-GCM'},false,['encrypt','decrypt'])}
async function credentialRow(env,user){return env.DB?env.DB.prepare('SELECT iv,ciphertext,credential_id FROM redmist_credentials WHERE user_id = ?').bind(user).first():null}
async function credentials(env,user){
 if(env.REDMIST_CLIENT_SECRET)return {REDMIST_CLIENT_SECRET:env.REDMIST_CLIENT_SECRET,credentialKey:'configured-env'};
 const row=await credentialRow(env,user);if(!row)throw new ApiError(503,'Red Mist secret not configured. Use Secure setup in Pitwall.');
 const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:from64(row.iv),additionalData:new TextEncoder().encode(user)},await storageKey(env),from64(row.ciphertext));
 return {REDMIST_CLIENT_SECRET:new TextDecoder().decode(plain),credentialKey:row.credential_id};
}
async function storeCredential(env,user,secret){
 if(env.REDMIST_CLIENT_SECRET)throw new ApiError(409,'A server environment secret is already configured; contact the site owner to change it.');
 if(typeof secret!=='string'||secret.length<1||secret.length>1024||secret!==secret.trim())throw new ApiError(400,'Enter just the Red Mist Client Secret with no surrounding spaces.');
 const key=await storageKey(env),credentialId=crypto.randomUUID();
 const iv=crypto.getRandomValues(new Uint8Array(12));
 // Confirm the read endpoint before saving. Do not expose the secret, token or provider response.
 const list=await events({REDMIST_CLIENT_SECRET:secret,credentialKey:credentialId});
 const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(user)},key,new TextEncoder().encode(secret));
 await env.DB.prepare('INSERT INTO redmist_credentials (user_id,iv,ciphertext,credential_id) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET iv=excluded.iv,ciphertext=excluded.ciphertext,credential_id=excluded.credential_id').bind(user,to64(iv),to64(new Uint8Array(ciphertext)),credentialId).run();
 return list.length;
}
async function upstream(env,endpoint,accept='application/json'){
 const call=async(force)=>safeFetch(API+endpoint,{headers:{Authorization:'Bearer '+await token(env,force),Accept:accept}});
 let r=await call(false);if(r.status===401)r=await call(true);
 if(!r.ok)throw new ApiError(r.status===401||r.status===403?403:502,'Red Mist '+endpoint.split('?')[0]+' returned HTTP '+r.status+'. '+(r.status===404?'The requested timing resource is unavailable.':r.status===401||r.status===403?'Check event permissions.':'Try again later.'));
 return r;
}
// MessagePack reader for documented numeric-key .NET objects; no external dependency.
export function decodeMessagePack(bytes){
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let p=0,nodes=0;
 const take=n=>{if(n<0||p+n>d.byteLength)throw Error('Truncated MessagePack');const x=p;p+=n;return x};
 const u8=()=>d.getUint8(take(1)),u16=()=>d.getUint16(take(2)),u32=()=>d.getUint32(take(4));
 const str=n=>new TextDecoder().decode(bytes.subarray(take(n),p));
 const arr=(n,depth)=>{if(n>100000)throw Error('Array too large');return Array.from({length:n},()=>read(depth+1))};
 const map=(n,depth)=>{if(n>100000)throw Error('Map too large');const o=Object.create(null);for(let i=0;i<n;i++){const k=read(depth+1),v=read(depth+1);if(typeof k==='string'||typeof k==='number')o[k]=v}return o};
 const ext=n=>{const type=d.getInt8(take(1)),i=take(n);if(type===-1){let ms;if(n===4)ms=d.getUint32(i)*1000;else if(n===8){const v=d.getBigUint64(i);ms=Number(v&0x3ffffffffn)*1000+Number(v>>34n)/1e6}else if(n===12)ms=Number(d.getBigInt64(i+4))*1000+d.getUint32(i)/1e6;return Number.isFinite(ms)?new Date(ms).toISOString():null}if(type===98||type===99)throw Error('Compressed MessagePack not supported');return null};
 function read(depth=0){if(depth>64||++nodes>500000)throw Error('MessagePack limit exceeded');const b=u8();if(b<=127)return b;if(b>=224)return b-256;if((b&240)===128)return map(b&15,depth);if((b&240)===144)return arr(b&15,depth);if((b&224)===160)return str(b&31);
 switch(b){case 192:return null;case 194:return false;case 195:return true;case 196:case 197:case 198:{const n=b===196?u8():b===197?u16():u32();return bytes.subarray(take(n),p)}case 199:return ext(u8());case 200:return ext(u16());case 201:return ext(u32());case 202:return d.getFloat32(take(4));case 203:return d.getFloat64(take(8));case 204:return u8();case 205:return u16();case 206:return u32();case 207:return Number(d.getBigUint64(take(8)));case 208:return d.getInt8(take(1));case 209:return d.getInt16(take(2));case 210:return d.getInt32(take(4));case 211:return Number(d.getBigInt64(take(8)));case 212:return ext(1);case 213:return ext(2);case 214:return ext(4);case 215:return ext(8);case 216:return ext(16);case 217:return str(u8());case 218:return str(u16());case 219:return str(u32());case 220:return arr(u16(),depth);case 221:return arr(u32(),depth);case 222:return map(u16(),depth);case 223:return map(u32(),depth);default:throw Error('Unknown MessagePack value')}}
 const value=read();if(p!==bytes.length)throw Error('Trailing MessagePack bytes');return value;
}
const get=(o,i,...keys)=>Array.isArray(o)?o[i]:keys.reduce((a,k)=>a??o?.[k],undefined)??o?.[i];
const str=v=>typeof v==='string'?v:'';
const int=v=>Number.isSafeInteger(v)?v:typeof v==='string'&&/^\d+$/.test(v)&&Number.isSafeInteger(Number(v))?Number(v):null;
const carNo=v=>Number.isInteger(v)?String(v):str(v).trim().replace(/^#\s*/, '');
const bool=v=>v===true;
const nilNumber=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
export function normalize(s){
 const cars=get(s,14,'carPositions','CarPositions'),entries=get(s,13,'eventEntries','EventEntries')||[];
 if(!Array.isArray(cars)||cars.length>500)throw Error('Unexpected session car positions');
 const names=new Map(entries.map(e=>[carNo(get(e,0,'no','number','Number')),{team:str(get(e,2,'t','team','Team'))||str(get(e,1,'nm','name','Name')),class:str(get(e,3,'c','class','Class'))}]));
 const normalized=cars.map(c=>{const g=(i,...k)=>get(c,i,...k);const number=carNo(g(2,'n','no','number','Number'));return {number,team:names.get(number)?.team||'',class:str(g(4,'c','class','Class')).trim()||names.get(number)?.class?.trim()||'',overall:int(g(20,'ovp','op','overallPosition','OverallPosition')),classPosition:int(g(21,'clp','cp','classPosition','ClassPosition')),laps:int(g(15,'llp','llc','lastLapCompleted','LastLapCompleted')),lastLap:str(g(14,'ltm','llt','lastLapTime','LastLapTime')),overallDifference:str(g(12,'od','overallDifference','OverallDifference')),classDifference:str(g(10,'cd','icd','inClassDifference','InClassDifference')),overallGap:str(g(11,'og','overallGap','OverallGap')),classGap:str(g(9,'cg','icg','inClassGap','InClassGap')),inPit:bool(g(34,'ip','iip','isInPit','IsInPit')),stale:bool(g(37,'st','isStale','IsStale')),pitLap:int(g(17,'lastLapPitted','LastLapPitted')),pitDurationMs:nilNumber(g(56,'pdm','pitDurationMs','PitDurationMs')),pitEntryTime:str(g(55,'pet','pitEntryTime','PitEntryTime')),driverName:str(g(44,'dn','driverName','DriverName')),pitCount:int(g(16,'psc','pitStopCount','PitStopCount')),lapIncludedPit:bool(g(35,'lip','lapIncludedPit','LapIncludedPit'))};}).filter(c=>c.number);
 return {eventId:int(get(s,0,'eventId','EventId')),eventName:str(get(s,1,'eventName','EventName')),sessionId:int(get(s,2,'sessionId','SessionId')),sessionName:str(get(s,3,'sessionName','SessionName')),remaining:str(get(s,5,'timeToGo','TimeToGo')),flag:get(s,15,'currentFlag','CurrentFlag'),live:bool(get(s,12,'isLive','IsLive')),practice:bool(get(s,8,'isPracticeQualifying','IsPracticeQualifying')),simulation:bool(get(s,30,'isSimulation','IsSimulation')),archived:bool(get(s,31,'isArchived','IsArchived')),updated:str(get(s,28,'lastUpdated','LastUpdated')),cars:normalized};
}
async function events(env){const r=await upstream(env,'LoadLiveEvents');const d=await r.json();if(!Array.isArray(d))throw Error('Unexpected live event list');return d.map(e=>({id:int(e.eid??e.eventId??e.EventId),name:e.en??e.eventName??e.EventName,organizer:e.on??e.organizationName??e.OrganizationName,track:e.t??e.trackName??e.TrackName,date:e.ed??e.eventDate??e.EventDate,simulation:e.sim===true})).filter(e=>Number.isInteger(e.id)&&typeof e.name==='string')}
export default {async fetch(req,env){
 const u=new URL(req.url),path=u.pathname;
 if(path.startsWith('/api/')){
  const user=req.headers.get('oai-authenticated-user-id');
  if(!user)return json({error:'Sign in to the private Pitwall site first.'},401);
  if(req.method!=='GET'&&!(path==='/api/redmist/configure'&&(req.method==='POST'||req.method==='DELETE')))return json({error:'Method not allowed'},405);
  try {
   if(path==='/api/redmist/status')return json({configured:!!env.REDMIST_CLIENT_SECRET||!!await credentialRow(env,user),clientId:CLIENT,setupAvailable:!!env.DB&&!!env.REDMIST_STORAGE_KEY,managed:!!env.REDMIST_CLIENT_SECRET});
   if(path==='/api/redmist/configure'){
    if(req.headers.get('Origin')!==u.origin)return json({error:'Open the private Pitwall site to configure credentials.'},403);
    if(req.method==='DELETE'){if(env.REDMIST_CLIENT_SECRET)throw new ApiError(409,'Managed credential cannot be removed here.');await storageKey(env);const prior=await credentialRow(env,user);await env.DB.prepare('DELETE FROM redmist_credentials WHERE user_id = ?').bind(user).run();if(prior)tokenCache.delete(prior.credential_id);return json({configured:false})}
    if(req.method!=='POST')return json({error:'Method not allowed'},405);
    if(!req.headers.get('Content-Type')?.startsWith('application/json'))return json({error:'Invalid input format'},415);
    const body=await req.text();if(body.length>2500)return json({error:'Input too large'},413);
    let parsed;try{parsed=JSON.parse(body)}catch{return json({error:'Invalid input'},400)}
    const count=await storeCredential(env,user,parsed?.secret);return json({configured:true,liveEventCount:count,permission:'Authentication succeeded; public live event list read succeeded'});
   }
   if(path==='/api/redmist/events')return json({events:await events(await credentials(env,user)),permission:'Authentication succeeded; public live event list read succeeded'});
   if(path==='/api/redmist/snapshot'){
    const id=u.searchParams.get('eventId');if(!id||!/^[1-9][0-9]{0,9}$/.test(id))return json({error:'Invalid event ID'},400);
    const r=await upstream(await credentials(env,user),'GetCurrentSessionStateJson?eventId='+id,'application/json');
    const content=r.headers.get('content-type')||'';let data;
    if(content.includes('json'))data=await r.json();else {const b=new Uint8Array(await r.arrayBuffer());if(b.length>10000000)throw Error('Snapshot too large');data=decodeMessagePack(b)}
    const session=normalize(data);if(session.eventId!==Number(id))throw Error('Event ID mismatch');
    return json({session,receivedAt:new Date().toISOString(),permission:'Session snapshot read succeeded'});
   }
   return json({error:'Not found'},404);
  }catch(e){return json({error:e instanceof ApiError?e.message:'Could not read or decode Red Mist response. Retry and verify API availability.'},e instanceof ApiError?e.status:502)}
 }
 if(req.method!=='GET'&&req.method!=='HEAD')return new Response('Method not allowed',{status:405});
 const file=path==='/'?'index.html':path.slice(1);if(!Object.hasOwn(ASSETS,file))return new Response('Not found',{status:404});
 const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',png:'image/png',webp:'image/webp',css:'text/css; charset=utf-8',webmanifest:'application/manifest+json'};
 return new Response(req.method==='HEAD'?null:Uint8Array.from(atob(ASSETS[file]),c=>c.charCodeAt(0)),{headers:{'Content-Type':types[file.split('.').pop()]||'application/octet-stream','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'}});
}};
