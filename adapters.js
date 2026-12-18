/* La Table du Maître — version autonome.
   Ce fichier remplace les services de Claude par des services gratuits ou à très bas coût :
   - synchro des téléphones : Firebase Firestore (gratuit pour un groupe d'amis)
   - maître du jeu IA      : API d'Anthropic, appelée depuis la tablette du MJ avec SA clé (gardée sur la tablette seulement)
   - voix                  : la voix intégrée du navigateur (gratuite)
   - micro                 : la reconnaissance vocale intégrée du navigateur (gratuite, Chrome / Android / Safari récent)
   Le reste du jeu (index.html) n'a pas besoin de savoir d'où viennent ces services. */
(()=>{
const CFG=window.TDM_CONFIG||{};
const LS={get:k=>{try{return localStorage.getItem(k)}catch(e){return null}},set:(k,v)=>{try{v==null||v===''?localStorage.removeItem(k):localStorage.setItem(k,v)}catch(e){}}};
const KEY='tdm_ai_key',MODEL='tdm_ai_model',VOICE='tdm_voice';
const isSeat=()=>/^#s-/.test(location.hash);
const fbOK=()=>!!(window.firebase&&CFG.firebase&&CFG.firebase.projectId&&CFG.firebase.projectId!=='A_REMPLIR');

/* ---------- synchro : Firestore ---------- */
let DB=null;
function mkdb(){if(DB)return DB;if(!fbOK())return null;
  try{if(!firebase.apps.length)firebase.initializeApp(CFG.firebase)}catch(e){console.warn(e);return null}
  const fs=firebase.firestore();
  const snap=s=>({docs:s.docs.map(d=>({id:d.id,data:()=>d.data()}))});
  const Q=q=>({orderBy:(f,d)=>Q(q.orderBy(f,d||'asc')),limit:n=>Q(q.limit(n)),onSnapshot:(cb,err)=>q.onSnapshot(s=>cb(snap(s)),err)});
  return DB={collection:p=>Q(fs.collection(p)),doc:p=>{const r=fs.doc(p);return{set:o=>r.set(o),update:o=>r.update(o),delete:()=>r.delete(),get:()=>r.get()}}}}

/* ---------- maître du jeu : API d'Anthropic, en continu ---------- */
async function sample(conv,opts={}){
  const key=LS.get(KEY);if(!key)throw{code:'not_granted',message:'clé d\'IA manquante'};
  const model=LS.get(MODEL)||CFG.model||'claude-haiku-5-5';
  const messages=typeof conv==='string'?[{role:'user',content:conv}]:conv.map(m=>({role:m.role,content:m.content}));
  const defs=opts.tools||[];
  const tools=defs.map(t=>({name:t.name,description:t.description,input_schema:t.inputSchema||{type:'object',properties:{}}}));
  let lastText='';
  for(let turn=0;turn<10;turn++){
    let res;
    try{res=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',signal:opts.signal,
      headers:{'content-type':'application/json','x-api-key':key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},
      body:JSON.stringify({model,max_tokens:2000,stream:true,messages,...(tools.length?{tools}:{})})})}
    catch(e){if(opts.signal&&opts.signal.aborted)throw e;throw{code:'reseau',message:String(e&&e.message||e)}}
    if(!res.ok){let t='';try{t=await res.text()}catch(e){}
      throw{code:res.status===401||res.status===403?'not_granted':res.status===429?'rate_limited':res.status===529||res.status===503?'overloaded':res.status===400&&/credit/i.test(t)?'credit':'http_'+res.status,message:t.slice(0,300)}}
    const blocks=[];let stop='',text='';
    const rd=res.body.getReader(),dec=new TextDecoder();let buf='';
    const handle=ev=>{
      if(ev.type==='content_block_start'){const b=ev.content_block||{};blocks[ev.index]=b.type==='tool_use'?{type:'tool_use',id:b.id,name:b.name,json:''}:{type:'text',text:''}}
      else if(ev.type==='content_block_delta'){const b=blocks[ev.index];if(!b)return;const d=ev.delta||{};
        if(d.type==='text_delta'){b.text+=d.text;text+=d.text;try{opts.onText&&opts.onText({text})}catch(e){console.warn(e)}}
        else if(d.type==='input_json_delta')b.json+=d.partial_json||''}
      else if(ev.type==='message_delta'){stop=(ev.delta&&ev.delta.stop_reason)||stop}
      else if(ev.type==='error'){throw{code:(ev.error&&ev.error.type)==='overloaded_error'?'overloaded':'erreur',message:ev.error&&ev.error.message}}};
    for(;;){const{value,done}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});let i;
      while((i=buf.indexOf('\n\n'))>=0){const chunk=buf.slice(0,i);buf=buf.slice(i+2);
        const line=chunk.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('');if(!line)continue;let ev;try{ev=JSON.parse(line)}catch(e){continue}handle(ev)}}
    const content=blocks.filter(Boolean).map(b=>b.type==='text'?{type:'text',text:b.text}:{type:'tool_use',id:b.id,name:b.name,input:(()=>{try{return b.json?JSON.parse(b.json):{}}catch(e){return{}}})()}).filter(b=>b.type!=='text'||b.text.trim());
    if(text.trim())lastText=text;
    const uses=content.filter(b=>b.type==='tool_use');
    if(stop!=='tool_use'||!uses.length)return{text:text.trim()?text:lastText};
    messages.push({role:'assistant',content});
    const results=[];
    for(const u of uses){const d=defs.find(x=>x.name===u.name);let out;
      try{out=d?await d.execute(u.input||{}):{erreur:'outil inconnu : '+u.name}}catch(e){out={erreur:String(e&&e.message||e)}}
      results.push({type:'tool_result',tool_use_id:u.id,content:JSON.stringify(out===undefined?{ok:true}:out).slice(0,8000)})}
    messages.push({role:'user',content:results})}
  return{text:lastText};
}

/* ---------- voix : synthèse vocale du navigateur ---------- */
const SS=('speechSynthesis' in window)?window.speechSynthesis:null;
let stCb=null,pending=0,talking=false;
const voices=()=>{try{return SS.getVoices()||[]}catch(e){return[]}};
const frVoices=()=>voices().filter(v=>/^fr/i.test(v.lang));
/* voix réalistes : les voix « Natural / Online / Premium » (Microsoft Edge, Windows, Android, Apple) passent en premier */
const isNat=v=>/natural|neural|online|premium|enhanced|amélior|siri/i.test(v.name);
const rankV=v=>(isNat(v)?0:2)+(/fr[-_]CA/i.test(v.lang)?0:1);
const frSorted=()=>frVoices().sort((a,b)=>rankV(a)-rankV(b)||a.name.localeCompare(b.name));
const bestVoice=()=>frSorted()[0]||null;
function niceV(v){const m=v.name.match(/Microsoft (\S+) Online \(Natural\) - \S+ \(([^)]+)\)/);return(isNat(v)?'★ ':'')+(m?m[1]+' · '+m[2]+' · naturelle':v.name)}
function pickVoice(name){const vs=voices(),fr=frVoices();
  /* une seule fois : si une voix naturelle existe et que la voix choisie est robotique, on passe à la naturelle */
  if(!LS.get('tdm_vnat')&&fr.some(isNat)){const sv=vs.find(v=>v.name===LS.get(VOICE));if(!sv||!isNat(sv)){const b=bestVoice();if(b)LS.set(VOICE,b.name)}LS.set('tdm_vnat','1')}
  return vs.find(v=>v.name===name)||vs.find(v=>v.name===LS.get(VOICE))||bestVoice()}
function setState(s,reason){const on=s==='speaking';if(on===talking)return;talking=on;try{stCb&&stCb({state:s,reason})}catch(e){}}
function sayLines(lines,replace){return new Promise((res,rej)=>{
  if(replace){try{SS.cancel()}catch(e){}pending=0}
  const parts=[];lines.forEach(l=>(String(l.text||'').match(/[^.!?…]+[.!?…»]*/g)||[]).forEach(p=>{p=p.trim();if(p)parts.push({p,l})}));
  if(!parts.length)return res();pending+=parts.length;
  parts.forEach((x,i)=>{const u=new SpeechSynthesisUtterance(x.p),v=pickVoice(x.l.voice);u.lang=v?v.lang:'fr-CA';if(v)u.voice=v;
    u.rate=Math.min(1.5,Math.max(.7,(x.l.rate||1)*1.05));
    u.onstart=()=>setState('speaking');
    const done=()=>{pending=Math.max(0,pending-1);if(!pending)setState('idle','completed')};
    u.onend=()=>{done();if(i===parts.length-1)res()};
    u.onerror=e=>{done();if(i===parts.length-1)rej({code:(e.error==='interrupted'||e.error==='canceled')?'interrupted':(e.error||'voix')})};
    SS.speak(u)})})}
const tts=SS?{speak:(t,o={})=>sayLines([{text:t,voice:o.voice,rate:o.rate}],true),add:l=>sayLines(l||[],false),
  stop:()=>{try{SS.cancel()}catch(e){}pending=0;setState('idle','viewer_stopped')},onState:c=>{stCb=c},active:()=>talking||!!SS.speaking}:null;

/* ---------- micro : reconnaissance vocale du navigateur ---------- */
const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
const dict=SR?(()=>{let r=null,P=null,F=null,S=null,on=false;
  return{start:()=>new Promise((res,rej)=>{try{
      r=new SR();r.lang='fr-CA';r.interimResults=true;r.continuous=true;
      r.onstart=()=>{on=true;try{S&&S({state:'listening'})}catch(e){}res()};
      r.onresult=e=>{let interim='';for(let i=e.resultIndex;i<e.results.length;i++){const x=e.results[i];if(x.isFinal){try{F&&F({text:x[0].transcript})}catch(er){}}else interim+=x[0].transcript}if(interim){try{P&&P({text:interim})}catch(er){}}};
      r.onerror=e=>{if(!on)rej({code:(e.error==='not-allowed'||e.error==='service-not-allowed')?'not_granted':(e.error||'micro')})};
      r.onend=()=>{const was=on;on=false;if(was){try{S&&S({state:'idle',reason:'stopped'})}catch(e){}}};
      r.start()}catch(e){rej({code:'micro',message:String(e&&e.message||e)})}}),
    stop:()=>new Promise(res=>{if(!r||!on)return res();const end=r.onend;r.onend=()=>{end&&end();res()};try{r.stop()}catch(e){res()}setTimeout(res,1500)}),
    onPartial:c=>{P=c},onFinal:c=>{F=c},onState:c=>{S=c}}})():null;

/* ---------- qui est le MJ : l'appareil où la clé d'IA a été mise ---------- */
const user={isOwner:()=>!!LS.get(KEY),canEdit:()=>!!LS.get(KEY)};

window.claude={use:async name=>{await new Promise(r=>setTimeout(r,0));
  if(name==='db')return mkdb();if(name==='sample')return LS.get(KEY)?sample:null;if(name==='tts')return tts;if(name==='dictation')return dict;if(name==='user')return user;return null}};

/* ---------- réglages du maître du jeu (⚙) ---------- */
function settings(){let d=document.getElementById('dSet');
  if(!d){d=document.createElement('dialog');d.id='dSet';d.setAttribute('aria-labelledby','dsT');
    d.innerHTML='<h2 id="dsT">Réglages du maître du jeu</h2>'+
    '<p style="margin:0 0 10px;font-size:14px">Ces réglages restent sur <b>cet appareil seulement</b>. Mets-les uniquement sur la tablette du maître du jeu.</p>'+
    '<label class="lbl" for="sKey">Clé d\'IA (console.anthropic.com → API Keys)</label><input class="inp" id="sKey" type="password" autocomplete="off" placeholder="sk-ant-…">'+
    '<label class="lbl" for="sModel">Modèle</label><select class="inp" id="sModel"><option value="claude-haiku-5-5">Claude Haiku 5.5 · très économique</option><option value="claude-sonnet-5-5">Claude Sonnet 5.5 · meilleur récit, environ 20 fois plus cher</option></select>'+
    '<p class="hint" id="sVox" style="margin:10px 0 0;font-size:13px;line-height:1.4"></p>'+
    '<p class="err" id="sMsg" hidden></p>'+
    '<div class="acts"><button type="button" class="pbtn" id="sDel">Retirer la clé</button><span style="flex:1"></span><button type="button" class="pbtn" id="sX">Fermer</button><button type="button" class="pbtn p" id="sOk">Tester et enregistrer</button></div>';
    document.body.appendChild(d);
    d.querySelector('#sX').onclick=()=>d.close();
    d.querySelector('#sDel').onclick=()=>{LS.set(KEY,null);location.reload()};
    d.querySelector('#sOk').onclick=async()=>{const k=d.querySelector('#sKey').value.trim()||LS.get(KEY),m=d.querySelector('#sModel').value,msg=d.querySelector('#sMsg');
      if(!k){msg.textContent='Colle ta clé d\'IA.';msg.hidden=false;return}
      msg.textContent='Test de la clé…';msg.hidden=false;const old=LS.get(KEY);LS.set(KEY,k);LS.set(MODEL,m);
      try{const r=await sample('Réponds uniquement par le mot : prêt');if(!r||!r.text)throw{code:'vide'};msg.textContent='✓ Clé valide. Rechargement…';setTimeout(()=>location.reload(),600)}
      catch(e){LS.set(KEY,old);msg.textContent=e&&e.code==='not_granted'?'Clé refusée : vérifie-la sur console.anthropic.com.':e&&e.code==='credit'?'Plus de crédit sur ton compte Anthropic (Billing).':'Échec du test ('+(e&&(e.code||e.message)||'erreur')+').'}}}
  d.querySelector('#sKey').value='';d.querySelector('#sKey').placeholder=LS.get(KEY)?'•••• clé enregistrée (laisse vide pour la garder)':'sk-ant-…';
  d.querySelector('#sModel').value=LS.get(MODEL)||CFG.model||'claude-haiku-5-5';d.querySelector('#sMsg').hidden=true;
  {const fr=frVoices(),n=fr.filter(isNat).length;d.querySelector('#sVox').textContent=n?'🎙 '+n+' voix réaliste'+(n>1?'s':'')+' trouvée'+(n>1?'s':'')+' (marquées ★ dans le menu des voix).':'🎙 Ce navigateur n\'a que des voix robotiques. Pour des voix réalistes gratuites, ouvre la table dans Microsoft Edge : ses voix « naturelles » (ex. Sylvie, Antoine, Thierry) apparaîtront avec une ★.'}
  d.showModal()}
function gear(){if(isSeat()){const g=document.getElementById('bSet');if(g)g.hidden=true;return}
  const top=document.getElementById('top');if(!top||document.getElementById('bSet'))return;
  const b=document.createElement('button');b.type='button';b.id='bSet';b.className='btn ic';b.title='Réglages du maître du jeu';b.setAttribute('aria-label','Réglages du maître du jeu');
  b.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
  b.onclick=settings;top.appendChild(b);
  /* sans clé : un bouton clair sur l'écran d'accueil pour configurer le MJ */
  if(!LS.get(KEY)){const t=setInterval(()=>{const L=document.getElementById('vLock');if(!L||L.querySelector('.setmj'))return;const x=document.createElement('button');x.type='button';x.className='big setmj';x.style.marginTop='18px';x.textContent='Je suis le maître du jeu : configurer cette tablette';x.onclick=settings;L.appendChild(x);clearInterval(t)},300)}
  /* les voix françaises de l'appareil dans le menu des voix */
  const vox=document.getElementById('vox');const fill=()=>{const fr=frSorted();if(!vox||!fr.length)return;pickVoice();const cur=vox.value;vox.innerHTML=fr.map(v=>'<option value="'+v.name.replace(/"/g,'&quot;')+'">'+niceV(v).replace(/</g,'&lt;')+'</option>').join('');const want=LS.get(VOICE);if(want&&fr.some(v=>v.name===want))vox.value=want;else if(fr.some(v=>v.name===cur))vox.value=cur};
  if(vox){vox.addEventListener('change',()=>LS.set(VOICE,vox.value));fill();if(SS)SS.onvoiceschanged=fill}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',gear);else gear();
window.addEventListener('hashchange',gear);
if(!fbOK())console.warn('Firebase non configuré : le jeu marche sur un seul appareil. Remplis config.js pour jouer avec des téléphones.');
})();
