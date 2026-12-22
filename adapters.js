/* La Table du Maître — version autonome.
   Ce fichier remplace les services de Claude par des services gratuits ou à très bas coût :
   - synchro des téléphones : Firebase Firestore (gratuit pour un groupe d'amis)
   - maître du jeu IA      : API d'Anthropic, appelée depuis la tablette du MJ avec SA clé (gardée sur la tablette seulement)
   - voix                  : la voix intégrée du navigateur (gratuite), ou la voix HD de Google si le MJ ajoute sa clé (facultatif)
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
      /* consignes fixes et outils gardés en mémoire par l'IA (cache) : réponses plus rapides et environ 10 fois moins chères à relire */
      body:JSON.stringify({model,max_tokens:2000,stream:true,messages,...(opts.systeme?{system:[{type:'text',text:opts.systeme,cache_control:{type:'ephemeral'}}]}:{}),...(tools.length?{tools}:{})})})}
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
sample.plus=true;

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
let lnCb=null,gen=0;const ligne=l=>{try{lnCb&&lnCb({line:l,id:l.id})}catch(e){}};
const hachis=t=>{let h=7;for(const c of String(t))h=(h*31+c.charCodeAt(0))>>>0;return h};
/* une voix par personnage : autre voix française du même genre si l'appareil en a une, sinon la même avec un autre ton */
const FEM=/sylvie|denise|eloise|vivienne|ariane|charline|audrey|am[ée]lie|aur[ée]lie|marie|hortense|julie|caroline|brigitte|c[ée]leste|coralie|jacqueline|jos[ée]phine|yvette|chantal|virginie|sandy|shelley|flo|grandma|female|femme/i,MAS=/antoine|jean|thierry|henri|r[ée]my|fabrice|g[ée]rard|paul|claude|thomas|nicolas|alain|j[ée]r[ôo]me|maurice|yves|lucien|daniel|eddy|reed|rocko|grandpa|jacques|male|homme/i;
function voixPerso(l,nar){if(!l.perso)return{v:nar,p:1};const g=l.genre==='f'?FEM:MAS,L=frSorted().filter(v=>v!==nar&&nar&&isNat(v)===isNat(nar)&&g.test(v.name));if(L.length)return{v:L[hachis(l.perso)%L.length],p:1+((l.pitch||1)-1)*.5};
  const autre=nar&&(l.genre==='f')!==FEM.test(nar.name);return{v:nar,p:Math.min(1.7,Math.max(.55,(l.pitch||1)*(autre?(l.genre==='f'?1.28:.76):1)))}}
/* de longs passages d'un seul souffle : la voix garde son élan d'une phrase à l'autre */
function morceaux(t,max){const P=String(t||'').match(/[^.!?…]+[.!?…»]*\s*|[.!?…»]+\s*/g)||[],o=[];P.forEach(p=>{if(!p.trim())return;if(o.length&&(o[o.length-1]+p).length<=max)o[o.length-1]+=p;else o.push(p)});return o.map(x=>x.trim())}
const garde=[];/* garde une référence : Chrome oublie parfois la fin d'une phrase sinon */
function sayLines(lines,replace){return new Promise((res,rej)=>{
  if(replace){gen++;try{SS.cancel()}catch(e){}pending=0}
  const g=gen,parts=[];lines.forEach(l=>{const nar=pickVoice(l.voice),q=voixPerso(l,nar);morceaux(l.text,q.v&&isNat(q.v)?260:170).forEach((p,k)=>parts.push({p,l,q,un:k===0}))});
  if(!parts.length)return res();pending+=parts.length;
  parts.forEach((x,i)=>{const u=new SpeechSynthesisUtterance(x.p),v=x.q.v;u.lang=v?v.lang:'fr-CA';if(v)u.voice=v;u.pitch=x.q.p;
    u.rate=Math.min(1.5,Math.max(.7,x.l.rate||1));garde.push(u);if(garde.length>40)garde.shift();
    u.onstart=()=>{if(g!==gen)return;setState('speaking');if(x.un)ligne(x.l)};
    const done=()=>{if(g!==gen)return;pending=Math.max(0,pending-1);if(!pending)setState('idle','completed')};
    u.onend=()=>{done();if(i===parts.length-1)res()};
    u.onerror=e=>{done();if(i===parts.length-1)rej({code:(e.error==='interrupted'||e.error==='canceled')?'interrupted':(e.error||'voix')})};
    SS.speak(u)})})}
const ttsNav=SS?{speak:(t,o={})=>sayLines(Array.isArray(t)?t:[{text:t,voice:o.voice,rate:o.rate}],true),add:l=>sayLines(l||[],false),
  stop:()=>{gen++;try{SS.cancel()}catch(e){}pending=0;setState('idle','viewer_stopped')},active:()=>pending>0&&(talking||!!SS.speaking||!!SS.pending)}:null;

/* ---------- voix HD de Google (facultatif) : clé du MJ, gardée sur cet appareil ---------- */
const GKEY='tdm_gtts_key',GVOX='tdm_gtts_voix',GCPT='tdm_gtts_compte',GMAX=950000;
const GV={h:['Charon','Sadaltager','Algieba','Schedar','Algenib','Alnilam','Achird','Umbriel','Iapetus','Orus','Fenrir','Puck','Enceladus','Rasalgethi','Zubenelgenubi','Sadachbia'],f:['Sulafat','Kore','Aoede','Gacrux','Vindemiatrix','Achernar','Autonoe','Leda','Zephyr','Despina','Erinome','Laomedeia','Callirrhoe','Pulcherrima']};
const GNAR=[['Charon','grave et posé'],['Sadaltager','conteur'],['Algieba','doux'],['Schedar','calme'],['Algenib','rocailleux'],['Sulafat','chaleureuse'],['Gacrux','mûre'],['Aoede','légère'],['Kore','ferme']];
const compte=()=>{const m=new Date().toISOString().slice(0,7);let c={};try{c=JSON.parse(LS.get(GCPT)||'{}')}catch(e){}return c.m===m?c:{m,n:0}};
const gOK=()=>!!LS.get(GKEY)&&!gPanne&&compte().n<GMAX;
let gPanne='',ac=null,gQ=[],gOn=false,gGen=0,gFin=0,gSrc=[];const gCache=new Map();
const audio=()=>{if(!ac){const A=window.AudioContext||window.webkitAudioContext;if(A)ac=new A()}if(ac&&ac.state==='suspended')ac.resume().catch(()=>{});return ac};
document.addEventListener('pointerdown',()=>{if(LS.get(GKEY))audio()},true);
const gVoix=l=>{const n=LS.get(GVOX)||'Charon';if(!l.perso)return n;const L=GV[l.genre==='f'?'f':'h'].filter(x=>x!==n);return L[hachis(l.perso)%L.length]};
async function gSynth(text,voix,rate,cle){const id=voix+'|'+rate+'|'+text;if(gCache.has(id))return gCache.get(id);
  const p=(async()=>{const res=await fetch('https://texttospeech.googleapis.com/v1/text:synthesize',{method:'POST',headers:{'Content-Type':'application/json','X-Goog-Api-Key':cle||LS.get(GKEY)},
      body:JSON.stringify({input:{text},voice:{languageCode:'fr-CA',name:'fr-CA-Chirp3-HD-'+voix},audioConfig:{audioEncoding:'MP3',speakingRate:rate}})});
    if(!res.ok){let t='';try{t=(JSON.parse(await res.text()).error||{}).message||''}catch(e){}throw{code:'http_'+res.status,message:t.slice(0,220)}}
    const c=compte();c.n+=text.length;LS.set(GCPT,JSON.stringify(c));const b=atob((await res.json()).audioContent),u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return audio().decodeAudioData(u.buffer)})();
  gCache.set(id,p);p.catch(()=>gCache.delete(id));if(gCache.size>50)gCache.delete(gCache.keys().next().value);return p}
/* prépare les trois prochains passages d'avance : aucun silence entre deux phrases */
const gAvance=()=>gQ.slice(0,3).forEach(x=>{x.a=x.a||gSynth(x.t,x.v,x.r);x.a.catch(()=>{})});
async function gJoue(){if(gOn)return;gOn=true;const g=gGen;let qui='';
  while(gQ.length&&g===gGen){gAvance();const x=gQ.shift();gAvance();let buf;try{buf=await x.a}catch(e){if(g!==gGen)return;console.warn('voix HD',e);if(/http_4(00|01|03)/.test(e&&e.code||''))gPanne=(e.message||e.code);
      /* panne : la voix du navigateur prend la suite, personne n'attend */
      const reste=[x,...gQ].map(q=>Object.assign({},q.l,{text:q.t}));gQ=[];gOn=false;if(ttsNav)ttsNav.add(reste).catch(()=>{});else setState('idle','erreur');return}
    if(g!==gGen)return;const A=audio(),t0=Math.max(A.currentTime+.03,gFin+(qui&&qui!==x.v?.28:.1)),s=A.createBufferSource();s.buffer=buf;s.connect(A.destination);s.start(t0);gSrc.push(s);qui=x.v;gFin=t0+buf.duration;
    setTimeout(()=>{if(g===gGen){setState('speaking');if(x.un)ligne(x.l)}},Math.max(0,(t0-A.currentTime)*1000));
    /* on lance la suite un peu avant la fin, pour enchaîner sans trou */
    await new Promise(r=>setTimeout(r,Math.max(60,(gFin-A.currentTime)*1000-350)))}
  if(g!==gGen)return;await new Promise(r=>setTimeout(r,Math.max(0,(gFin-audio().currentTime)*1000)));if(g!==gGen)return;gOn=false;gSrc=[];if(gQ.length)return gJoue();setState('idle','completed')}
const gStop=()=>{gGen++;gQ=[];gOn=false;gFin=0;gSrc.forEach(s=>{try{s.stop()}catch(e){}});gSrc=[]};
const gAdd=L=>{L.forEach(l=>morceaux(l.text,420).forEach((t,k)=>gQ.push({t,l,v:gVoix(l),r:Math.min(1.3,Math.max(.8,l.rate||1)),un:k===0})));gAvance();gJoue();return Promise.resolve()};
const tts=(ttsNav||LS.get(GKEY))?{plus:true,
  speak:(t,o={})=>{const L=Array.isArray(t)?t:[{text:t,voice:o.voice,rate:o.rate}];gStop();if(gOK()&&!isSeat()){try{SS&&SS.cancel()}catch(e){}return gAdd(L)}return ttsNav?ttsNav.speak(L):Promise.resolve()},
  add:L=>gOK()&&!isSeat()&&!(ttsNav&&ttsNav.active()&&!gOn)?gAdd(L||[]):ttsNav?ttsNav.add(L):Promise.resolve(),
  stop:()=>{gStop();if(ttsNav)ttsNav.stop();setState('idle','viewer_stopped')},onState:c=>{stCb=c},onLine:c=>{lnCb=c},active:()=>gOn||!!(ttsNav&&ttsNav.active())}:null;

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
    '<label class="lbl" for="sModel">Modèle</label><select class="inp" id="sModel"><option value="claude-haiku-5-5">Claude Haiku 5.5 · rapide et très économique</option><option value="claude-sonnet-5-6">Claude Sonnet 5.6 · plus beau récit, 10 à 20 fois plus cher</option></select>'+
    '<p id="sVox" style="margin:10px 0 0;font-size:14px;line-height:1.45"></p>'+
    '<label class="lbl" for="sG">Voix humaine HD de Google (facultatif)</label><input class="inp" id="sG" type="password" autocomplete="off" placeholder="Clé d\'API Google Cloud">'+
    '<p id="sGi" style="margin:8px 0 0;font-size:14px;line-height:1.45"></p><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button type="button" class="pbtn" id="sGt">Essayer la voix HD</button><button type="button" class="pbtn" id="sGd">Retirer cette clé</button></div>'+
    '<p class="err" id="sMsg" hidden></p>'+
    '<div class="acts"><button type="button" class="pbtn" id="sDel">Retirer la clé</button><span style="flex:1"></span><button type="button" class="pbtn" id="sX">Fermer</button><button type="button" class="pbtn p" id="sOk">Tester et enregistrer</button></div>';
    document.body.appendChild(d);
    d.querySelector('#sX').onclick=()=>d.close();
    d.querySelector('#sGd').onclick=()=>{LS.set(GKEY,null);location.reload()};
    d.querySelector('#sGt').onclick=async()=>{const k=d.querySelector('#sG').value.trim()||LS.get(GKEY),i=d.querySelector('#sGi');if(!k){i.textContent='Colle d\'abord ta clé Google.';return}audio();i.textContent='Essai…';
      try{const b=await gSynth('Bienvenue à la table. La nuit tombe sur la forêt, et quelque chose vous observe.',LS.get(GVOX)||'Charon',1,k),s=audio().createBufferSource();s.buffer=b;s.connect(audio().destination);s.start();LS.set(GKEY,k);gPanne='';i.textContent='✓ La voix HD marche. Elle est enregistrée sur cet appareil : ferme cette fenêtre et recharge la page.'}
      catch(e){i.textContent='Google a refusé : '+(e&&(e.message||e.code)||'erreur')+'. Vérifie que « Cloud Text-to-Speech API » est activée et que la facturation est ouverte dans ton projet.'}};
    d.querySelector('#sDel').onclick=()=>{LS.set(KEY,null);location.reload()};
    d.querySelector('#sOk').onclick=async()=>{const k=d.querySelector('#sKey').value.trim()||LS.get(KEY),m=d.querySelector('#sModel').value,msg=d.querySelector('#sMsg');
      if(!k){msg.textContent='Colle ta clé d\'IA.';msg.hidden=false;return}
      msg.textContent='Test de la clé…';msg.hidden=false;const old=LS.get(KEY);LS.set(KEY,k);LS.set(MODEL,m);
      try{const r=await sample('Réponds uniquement par le mot : prêt');if(!r||!r.text)throw{code:'vide'};msg.textContent='✓ Clé valide. Rechargement…';setTimeout(()=>location.reload(),600)}
      catch(e){LS.set(KEY,old);msg.textContent=e&&e.code==='not_granted'?'Clé refusée : vérifie-la sur console.anthropic.com.':e&&e.code==='credit'?'Plus de crédit sur ton compte Anthropic (Billing).':'Échec du test ('+(e&&(e.code||e.message)||'erreur')+').'}}}
  d.querySelector('#sKey').value='';d.querySelector('#sKey').placeholder=LS.get(KEY)?'•••• clé enregistrée (laisse vide pour la garder)':'sk-ant-…';
  {const m=LS.get(MODEL)||CFG.model||'';d.querySelector('#sModel').value=/sonnet/.test(m)?'claude-sonnet-5-6':'claude-haiku-5-5'}d.querySelector('#sMsg').hidden=true;
  d.querySelector('#sG').value='';d.querySelector('#sG').placeholder=LS.get(GKEY)?'•••• clé enregistrée':'Clé d\'API Google Cloud';d.querySelector('#sGd').hidden=!LS.get(GKEY);
  d.querySelector('#sGi').textContent=LS.get(GKEY)?(gPanne?'⚠ '+gPanne+' La voix du navigateur prend la relève.':'Ce mois-ci : '+compte().n.toLocaleString('fr-CA')+' caractères sur '+GMAX.toLocaleString('fr-CA')+'. Au-delà, l\'app revient seule à la voix du navigateur.'):'La plus proche d\'une vraie voix, avec une voix par personnage. Google offre 1 million de caractères par mois, mais demande une carte de crédit pour ouvrir le compte. L\'app s\'arrête d\'elle-même avant la limite.';
  {const fr=frVoices(),n=fr.filter(isNat).length;d.querySelector('#sVox').textContent=n?'🎙 '+n+' voix réaliste'+(n>1?'s':'')+' trouvée'+(n>1?'s':'')+' (★ dans le menu des voix).':'🎙 Ce navigateur n\'a que des voix robotiques. Pour des voix réalistes gratuites, ouvre la table dans Microsoft Edge : ses voix « naturelles » (ex. Sylvie, Antoine, Thierry) apparaîtront avec une ★.'}
  d.showModal()}
function gear(){if(isSeat()){const g=document.getElementById('bSet');if(g)g.hidden=true;return}
  const top=document.getElementById('top');if(!top||document.getElementById('bSet'))return;
  const b=document.createElement('button');b.type='button';b.id='bSet';b.className='btn ic';b.title='Réglages du maître du jeu';b.setAttribute('aria-label','Réglages du maître du jeu');
  b.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
  b.onclick=settings;top.appendChild(b);
  /* sans clé : un bouton clair sur l'écran d'accueil pour configurer le MJ */
  if(!LS.get(KEY)){const t=setInterval(()=>{const L=document.getElementById('vLock');if(!L||L.querySelector('.setmj'))return;const x=document.createElement('button');x.type='button';x.className='big setmj';x.style.marginTop='18px';x.textContent='Je suis le maître du jeu : configurer cette tablette';x.onclick=settings;L.appendChild(x);clearInterval(t)},300)}
  /* les voix françaises de l'appareil dans le menu des voix */
  const vox=document.getElementById('vox');const fill=()=>{if(LS.get(GKEY)){vox.innerHTML=GNAR.map(v=>'<option value="'+v[0]+'">★ '+v[0]+' · '+v[1]+'</option>').join('');vox.value=LS.get(GVOX)||'Charon';return}const fr=frSorted();if(!vox||!fr.length)return;pickVoice();const cur=vox.value;vox.innerHTML=fr.map(v=>'<option value="'+v.name.replace(/"/g,'&quot;')+'">'+niceV(v).replace(/</g,'&lt;')+'</option>').join('');const want=LS.get(VOICE);if(want&&fr.some(v=>v.name===want))vox.value=want;else if(fr.some(v=>v.name===cur))vox.value=cur};
  if(vox){vox.addEventListener('change',()=>LS.set(LS.get(GKEY)?GVOX:VOICE,vox.value),true);fill();if(SS)SS.onvoiceschanged=fill}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',gear);else gear();
window.addEventListener('hashchange',gear);
if(!fbOK())console.warn('Firebase non configuré : le jeu marche sur un seul appareil. Remplis config.js pour jouer avec des téléphones.');
})();
