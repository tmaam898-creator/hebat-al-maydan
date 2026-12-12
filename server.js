// سيرفر لعبة مناطحة الثيران + API لوحة التحكم والمزامنة السحابية
// التشغيل: ADMIN_KEY=ضع_كلمة_سر_قوية node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || 'change-me';
const DB_FILE = path.join(__dirname, 'data.json');
const ONLINE_WINDOW_MS = 30_000;
let db = { config:{maintenance:false,announcement:'',values:{difficulty:'normal',coinReward:10,maxPlayers:50}}, players:{}, versions:[] };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE,'utf8')) }; } catch {}
let saveTimer;
const save=()=>{clearTimeout(saveTimer);saveTimer=setTimeout(()=>{try{fs.writeFileSync(DB_FILE,JSON.stringify(db,null,2))}catch(e){console.error('تعذر حفظ قاعدة البيانات',e)}},200)};
const cmpVer=(a,b)=>{const x=String(a).split('.').map(Number),y=String(b).split('.').map(Number);for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]||0)-(y[i]||0);if(d)return d>0?1:-1}return 0};
const latest=()=>db.versions.slice().sort((a,b)=>cmpVer(b.version,a.version))[0]||null;
const send=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'content-type,x-admin-key','Access-Control-Allow-Methods':'GET,POST,PUT,OPTIONS'});res.end(JSON.stringify(obj))};
const readBody=req=>new Promise((resolve,reject)=>{let s='';req.on('data',c=>{s+=c;if(s.length>2_000_000){reject(new Error('الطلب كبير جداً'));req.destroy()}});req.on('end',()=>{try{resolve(JSON.parse(s||'{}'))}catch{resolve({})}});req.on('error',reject)});
const tokenHash=t=>crypto.createHash('sha256').update(String(t)).digest('hex');
const validCred=(pid,tok)=>typeof pid==='string'&&/^p[a-z0-9]+$/i.test(pid)&&typeof tok==='string'&&/^[a-f0-9]{48,128}$/i.test(tok);
const safeGameData=d=>{if(!d||typeof d!=='object'||Array.isArray(d))return null;const s=JSON.stringify(d);if(s.length>1_500_000)return null;const copy=JSON.parse(s);delete copy.pid;delete copy.tok;return copy};
const updateInfo=current=>{const l=latest();if(!l||!current||cmpVer(l.version,current)<=0)return{updateAvailable:false};return{updateAvailable:true,latest:l.version,notes:l.notes,url:l.url,forced:!!l.forced}};
async function handle(req,res){
 const url=new URL(req.url,'http://x'),p=url.pathname;if(req.method==='OPTIONS')return send(res,204,{});
 if(p==='/health'&&req.method==='GET')return send(res,200,{ok:true,service:'hebat-al-maydan'});
 if(p==='/api/sync'&&req.method==='POST'){
  const b=await readBody(req),{pid,tok,name,data}=b;if(!validCred(pid,tok))return send(res,400,{ok:false,error:'بيانات الحساب غير صحيحة'});
  const clean=safeGameData(data);if(!clean)return send(res,400,{ok:false,error:'بيانات اللعبة غير صالحة أو كبيرة'});
  const now=Date.now();let pl=db.players[pid];
  if(!pl){pl={firstSeen:now,banned:false,tokenHash:tokenHash(tok)};db.players[pid]=pl}
  else if(pl.tokenHash&&pl.tokenHash!==tokenHash(tok))return send(res,403,{ok:false,banned:false,error:'رمز الحساب غير صحيح'});
  else if(!pl.tokenHash)pl.tokenHash=tokenHash(tok);
  pl.name=name||pl.name||'Player';pl.lastSeen=now;
  if(pl.banned){save();return send(res,403,{ok:false,banned:true,error:pl.banReason||'هذا الحساب محظور'})}
  const clientTime=Number(clean._cloudUpdated)||0;
  if(pl.gameData&&Number(pl.gameSavedAt)>clientTime){save();return send(res,200,{ok:true,useServer:true,data:pl.gameData})}
  pl.gameData=clean;pl.gameSavedAt=Math.max(now,clientTime);pl.coins=Number(clean.coins)||0;save();return send(res,200,{ok:true,savedAt:pl.gameSavedAt});
 }
 if(p==='/api/restore'&&req.method==='POST'){
  const {pid,tok}=await readBody(req);if(!validCred(pid,tok))return send(res,400,{ok:false,error:'رمز الاستعادة غير صحيح'});
  const pl=db.players[pid];if(!pl||!pl.tokenHash||pl.tokenHash!==tokenHash(tok))return send(res,404,{ok:false,error:'الحساب غير موجود أو الرمز غير صحيح'});
  if(pl.banned)return send(res,403,{ok:false,error:'الحساب محظور'});if(!pl.gameData)return send(res,404,{ok:false,error:'لا توجد نسخة محفوظة لهذا الحساب'});
  pl.lastSeen=Date.now();save();return send(res,200,{ok:true,data:pl.gameData});
 }
 if(p==='/api/game/config'&&req.method==='GET')return send(res,200,{...db.config,...updateInfo(url.searchParams.get('version'))});
 if(p==='/api/game/join'&&req.method==='POST'){
  const {playerId,name,version}=await readBody(req);if(!playerId)return send(res,400,{error:'playerId مطلوب'});const now=Date.now(),pl=db.players[playerId]||{firstSeen:now,banned:false};Object.assign(pl,{name:name||pl.name||'Player',version:version||pl.version,lastSeen:now});db.players[playerId]=pl;save();if(pl.banned)return send(res,403,{banned:true,reason:pl.banReason||''});if(db.config.maintenance)return send(res,503,{maintenance:true,message:db.config.announcement});return send(res,200,{ok:true,config:db.config.values,...updateInfo(version)});
 }
 if(p==='/api/game/heartbeat'&&req.method==='POST'){
  const {playerId}=await readBody(req),pl=db.players[playerId];if(!pl)return send(res,404,{error:'غير مسجل'});pl.lastSeen=Date.now();save();return send(res,200,{ok:true,banned:pl.banned,announcement:db.config.announcement});
 }
 if(p.startsWith('/api/admin/')){
  if(req.headers['x-admin-key']!==ADMIN_KEY)return send(res,401,{error:'مفتاح غلط'});const now=Date.now();
  if(p==='/api/admin/stats') {const list=Object.values(db.players);return send(res,200,{totalPlayers:list.length,online:list.filter(x=>now-x.lastSeen<ONLINE_WINDOW_MS).length,banned:list.filter(x=>x.banned).length,latestVersion:latest()?.version||null,maintenance:db.config.maintenance,uptimeSec:Math.floor(process.uptime()),memoryMB:Math.round(process.memoryUsage().rss/1048576)})}
  if(p==='/api/admin/players')return send(res,200,Object.entries(db.players).map(([id,x])=>({id,...x,tokenHash:undefined,gameData:undefined,online:now-x.lastSeen<ONLINE_WINDOW_MS})).sort((a,b)=>b.lastSeen-a.lastSeen).slice(0,500));
  if(p==='/api/admin/ban'&&req.method==='POST'){const {playerId,reason}=await readBody(req);if(!db.players[playerId])return send(res,404,{error:'لاعب غير موجود'});Object.assign(db.players[playerId],{banned:true,banReason:reason||''});save();return send(res,200,{ok:true})}
  if(p==='/api/admin/unban'&&req.method==='POST'){const {playerId}=await readBody(req);if(!db.players[playerId])return send(res,404,{error:'لاعب غير موجود'});Object.assign(db.players[playerId],{banned:false,banReason:''});save();return send(res,200,{ok:true})}
  if(p==='/api/admin/config'){if(req.method==='GET')return send(res,200,db.config);const b=await readBody(req);if(typeof b.maintenance==='boolean')db.config.maintenance=b.maintenance;if(typeof b.announcement==='string')db.config.announcement=b.announcement;if(b.values&&typeof b.values==='object')db.config.values=b.values;save();return send(res,200,db.config)}
  if(p==='/api/admin/versions'){if(req.method==='GET')return send(res,200,db.versions.slice().sort((a,b)=>cmpVer(b.version,a.version)));const {version,notes,url:dl,forced}=await readBody(req);if(!/^\d+(\.\d+)*$/.test(version||''))return send(res,400,{error:'رقم النسخة غلط (مثال 1.2.0)'});if(db.versions.some(v=>v.version===version))return send(res,409,{error:'النسخة موجودة'});db.versions.push({version,notes:notes||'',url:dl||'',forced:!!forced,date:now});save();return send(res,200,{ok:true})}
  return send(res,404,{error:'مسار غير موجود'});
 }
 const allowed=new Set(['/','/index.html','/game.html']);if(!allowed.has(p))return send(res,404,{error:'غير موجود'});const file=path.join(__dirname,p==='/'?'index.html':p.slice(1));
 fs.readFile(file,(err,data)=>{if(err)return send(res,404,{error:'غير موجود'});res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':'application/octet-stream'});res.end(data)});
}
http.createServer((req,res)=>handle(req,res).catch(e=>{console.error(e);if(!res.headersSent)send(res,500,{error:'خطأ بالسيرفر'})})).listen(PORT,()=>{console.log('السيرفر شغال على المنفذ '+PORT);if(ADMIN_KEY==='change-me')console.warn('غيّر ADMIN_KEY قبل النشر أونلاين!')});
