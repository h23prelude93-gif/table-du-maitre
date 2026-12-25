/* La Table du Maître — version autonome.
   Ce fichier remplace les services de Claude par des services gratuits ou à très bas coût :
   - synchro des téléphones : Firebase Firestore (gratuit pour un groupe d'amis)
   - maître du jeu IA      : API d'Anthropic, appelée depuis la tablette du MJ avec SA clé (gardée sur la tablette seulement)
   - voix                  : la voix intégrée du navigateur (gratuite), ou une voix HD (Microsoft Azure ou Google) si le MJ ajoute sa clé (facultatif)
   - micro                 : la reconnaissance vocale intégrée du navigateur (gratuite, Chrome / Android / Safari récent)
   Le reste du jeu (index.html) n'a pas besoin de savoir d'où viennent ces services. */
window.TDM_SEUL=1;/* version autonome : la table surveille les mises à jour */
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
/* Sans consigne, les modèles récents réfléchissent en silence avant CHAQUE réponse : la table attendait pour rien.
   Haiku : réflexion coupée (rythmes rapide et équilibré) ou légère (conteur) ; Sonnet ne sait pas la couper : effort bas. */
let sansReglage=false;
const reglage=(model,pense)=>sansReglage?{}:/haiku-5/.test(model)?(pense?{output_config:{effort:pense>1?'medium':'low'}}:{thinking:{type:'disabled'}}):/(sonnet|opus)-5/.test(model)?{output_config:{effort:pense>1?'medium':'low'}}:{};
const joint=(a,b)=>!a?b:!b?a:a.trim()+'\n\n'+b.trim();
/* opts.recit : le récit est écrit avant les outils ; s'il est complet, on n'a pas besoin de rappeler l'IA après */
async function sample(conv,opts={}){
  const key=LS.get(KEY);if(!key)throw{code:'not_granted',message:'clé d\'IA manquante'};
  const model=LS.get(MODEL)||CFG.model||'claude-haiku-5-5';
  const messages=typeof conv==='string'?[{role:'user',content:conv}]:conv.map(m=>({role:m.role,content:m.content}));
  /* l'histoire déjà racontée reste en mémoire chez l'IA d'une réponse à l'autre : elle la relit plus vite et environ 10 fois moins cher */
  {const k=messages.length-2;if(opts.systeme&&k>=1&&messages[k].role==='assistant'&&typeof messages[k].content==='string'&&messages[k].content.trim())messages[k]={role:'assistant',content:[{type:'text',text:messages[k].content.replace(/\s+$/,''),cache_control:{type:'ephemeral'}}]}}
  const defs=opts.tools||[];
  const tools=defs.map(t=>({name:t.name,description:t.description,input_schema:t.inputSchema||{type:'object',properties:{}}}));
  let dit='',lastText='';
  for(let turn=0;turn<8;turn++){
    let res;
    const envoi=()=>fetch('https://api.anthropic.com/v1/messages',{method:'POST',signal:opts.signal,
      headers:{'content-type':'application/json','x-api-key':key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},
      /* consignes fixes et outils gardés en mémoire par l'IA (cache) : réponses plus rapides et environ 10 fois moins chères à relire */
      body:JSON.stringify({model,max_tokens:opts.pense?4000:2600,stream:true,messages,...reglage(model,opts.pense),...(opts.systeme?{system:[{type:'text',text:opts.systeme,cache_control:{type:'ephemeral'}}]}:{}),...(tools.length?{tools,...(opts.toolChoice&&turn===0?{tool_choice:opts.toolChoice}:{})}:{})})});
    try{res=await envoi()}
    catch(e){if(opts.signal&&opts.signal.aborted)throw e;throw{code:'reseau',message:String(e&&e.message||e)}}
    if(!res.ok){let t='';try{t=await res.text()}catch(e){}
      /* un autre modèle ne connaît pas ce réglage : on recommence sans lui */
      if(res.status===400&&!sansReglage&&/thinking|output_config|effort/i.test(t)){sansReglage=true;turn--;continue}
      if(res.status===400&&opts.toolChoice&&/tool_choice/i.test(t)){opts=Object.assign({},opts,{toolChoice:null});turn--;continue}
      throw{code:res.status===401||res.status===403?'not_granted':res.status===429?'rate_limited':res.status===529||res.status===503?'overloaded':res.status===400&&/credit/i.test(t)?'credit':'http_'+res.status,message:t.slice(0,300)}}
    const blocks=[];let stop='',text='';
    const rd=res.body.getReader(),dec=new TextDecoder();let buf='';
    const handle=ev=>{
      if(ev.type==='content_block_start'){const b=ev.content_block||{};blocks[ev.index]=b.type==='tool_use'?{type:'tool_use',id:b.id,name:b.name,json:''}:b.type==='thinking'?{type:'thinking',thinking:b.thinking||'',signature:b.signature||''}:b.type==='redacted_thinking'?{type:'redacted_thinking',data:b.data||''}:{type:'text',text:''}}
      else if(ev.type==='content_block_delta'){const b=blocks[ev.index];if(!b)return;const d=ev.delta||{};
        if(d.type==='text_delta'){b.text+=d.text;text+=d.text;try{opts.onText&&opts.onText({text:joint(dit,text)})}catch(e){console.warn(e)}}
        else if(d.type==='input_json_delta')b.json+=d.partial_json||'';else if(d.type==='thinking_delta')b.thinking+=d.thinking||'';else if(d.type==='signature_delta')b.signature+=d.signature||''}
      else if(ev.type==='message_delta'){stop=(ev.delta&&ev.delta.stop_reason)||stop}
      else if(ev.type==='error'){throw{code:(ev.error&&ev.error.type)==='overloaded_error'?'overloaded':'erreur',message:ev.error&&ev.error.message}}};
    try{for(;;){const{value,done}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});let i;
      while((i=buf.indexOf('\n\n'))>=0){const chunk=buf.slice(0,i);buf=buf.slice(i+2);
        const line=chunk.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('');if(!line)continue;let ev;try{ev=JSON.parse(line)}catch(e){continue}handle(ev)}}}
    catch(e){if((opts.signal&&opts.signal.aborted)||(e&&e.code&&typeof e.code==='string'))throw e;throw{code:'reseau',message:String(e&&e.message||e)}}
    if(stop==='refusal'&&!text.trim()&&!dit)throw{code:'refus',message:'réponse refusée'};
    /* les blocs de réflexion doivent être rendus tels quels à l'IA avec le résultat des outils */
    const content=blocks.filter(Boolean).map(b=>b.type==='text'?{type:'text',text:b.text}:b.type==='tool_use'?{type:'tool_use',id:b.id,name:b.name,input:(()=>{try{return b.json?JSON.parse(b.json):{}}catch(e){return{}}})()}:b).filter(b=>b.type!=='text'||b.text.trim());
    if(text.trim())lastText=text;
    const uses=content.filter(b=>b.type==='tool_use'),complet=opts.recit?joint(dit,text):text.trim()?text:lastText;
    if(stop!=='tool_use'||!uses.length)return{text:complet};
    messages.push({role:'assistant',content});
    const results=[];let rate=false,suite=false;
    for(const u of uses){const d=defs.find(x=>x.name===u.name);let out;
      try{out=d?await d.execute(u.input||{}):{erreur:'outil inconnu : '+u.name}}catch(e){out={erreur:String(e&&e.message||e)}}
      if(out&&out.erreur)rate=true;if(d&&d.suite)suite=true;
      results.push({type:'tool_result',tool_use_id:u.id,...(out&&out.erreur?{is_error:true}:{}),content:JSON.stringify(out===undefined?{ok:true}:out).slice(0,8000)})}
    if(opts.unTour)return{text:lastText};
    if(opts.recit){const fait=complet.trim().length>=24&&/[.!?…»"”)\]]\s*$/.test(complet.trim());
      /* le récit est déjà dit et les outils ont marché : c'est fini, sans deuxième aller-retour */
      if(fait&&!rate&&!suite)return{text:complet};
      if(fait&&rate)results.push({type:'text',text:'Ton récit est déjà lu aux joueurs, ne le répète pas. Corrige seulement l\'outil qui a échoué, sans rien écrire de plus.'});dit=complet}
    messages.push({role:'user',content:results})}
  return{text:opts.recit?dit:lastText};
}
sample.plus=true;

/* ---------- voix : synthèse vocale du navigateur ---------- */
const SS=('speechSynthesis' in window)?window.speechSynthesis:null;
let stCb=null,talking=false;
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
let lnCb=null;const ligne=l=>{try{lnCb&&lnCb({line:l,id:l.id})}catch(e){}};
const hachis=t=>{let h=7;for(const c of String(t))h=(h*31+c.charCodeAt(0))>>>0;return h};
const borne=(v,a,b)=>Math.min(b,Math.max(a,v));
/* une voix par personnage : autre voix française du même genre si l'appareil en a une, sinon la même avec un autre ton */
const FEM=/sylvie|denise|eloise|vivienne|ariane|charline|audrey|am[ée]lie|aur[ée]lie|marie|hortense|julie|caroline|brigitte|c[ée]leste|coralie|jacqueline|jos[ée]phine|yvette|chantal|virginie|sandy|shelley|flo|grandma|female|femme/i,MAS=/antoine|jean|thierry|henri|r[ée]my|fabrice|g[ée]rard|paul|claude|thomas|nicolas|alain|j[ée]r[ôo]me|maurice|yves|lucien|daniel|eddy|reed|rocko|grandpa|jacques|male|homme/i;
function voixPerso(l,nar){if(!l.perso)return{v:nar,p:1};const g=l.genre==='f'?FEM:MAS,T=frSorted().filter(v=>v!==nar&&nar&&isNat(v)===isNat(nar)),L=T.filter(v=>g.test(v.name));if(L.length)return{v:L[hachis(l.perso)%L.length],p:1};
  /* voix sans nom (Android) : une autre voix française, plus haute ou plus basse selon le personnage */
  const S=T.filter(v=>!FEM.test(v.name)&&!MAS.test(v.name)),connu=nar&&(FEM.test(nar.name)||MAS.test(nar.name)),autre=connu&&(l.genre==='f')!==FEM.test(nar.name),dec=autre||!connu?(l.genre==='f'?1.24:.8):1;return{v:S.length&&hachis(l.perso)%3?S[hachis(l.perso)%S.length]:nar,p:dec}}
/* de longs passages d'un seul souffle : la voix garde son élan d'une phrase à l'autre */
function morceaux(t,max){const P=String(t||'').match(/[^.!?…]+[.!?…»]*\s*|[.!?…»]+\s*/g)||[],o=[];P.forEach(p=>{if(!p.trim())return;if(o.length&&(o[o.length-1]+p).length<=max)o[o.length-1]+=p;else o.push(p)});return o.map(x=>x.trim())}
/* des phrases dites de suite, par la même personne et sur le même ton, forment une seule prise */
function prises(L,max){const o=[];L.forEach(l=>{const cle=(l.perso||'')+'|'+(l.ton||'')+'|'+(l.fx||''),g=o[o.length-1];if(g&&g.cle===cle&&(l.av||0)<300&&(g.L[g.L.length-1].ap||0)<300&&g.t.length+l.text.length<max){g.L.push(l);g.pos.push(g.t.length+1);g.t+=' '+l.text}else o.push({cle,t:l.text,L:[l],pos:[0]})});return o.map(g=>{const n=g.L.length,m=k=>g.L.reduce((a,l)=>a+(l[k]==null?1:l[k]),0)/n;return Object.assign(g,{r:m('rate'),p:m('pitch'),v:m('vol'),av:g.L[0].av||0,ap:g.L[n-1].ap||0,l:g.L[0]})})}

/* ---- la voix de l'appareil joue une prise à la fois, avec ses silences ; elle se relance si le navigateur la perd ---- */
let nQ=[],nOn=false,nGen=0,nU=null;const attend=ms=>new Promise(r=>setTimeout(r,ms));
function dis(x,g){return new Promise(fin=>{const nar=pickVoice(x.l.voice),q=voixPerso(x.l,nar),nat=q.v&&isNat(q.v),t=x.t;let essai=0,dep=false,ok=false,tm=0;const clos=e=>{if(ok)return;ok=true;clearTimeout(tm);nU=null;fin(e||'')};
  const lance=()=>{const u=nU=new SpeechSynthesisUtterance(t),v=q.v;u.lang=v?v.lang:'fr-CA';if(v)u.voice=v;
    /* une voix robotique a besoin d'écarts plus marqués ; une voix naturelle joue déjà la ponctuation */
    const k=nat?.7:1.15;u.pitch=borne(1+((x.p||1)-1)*k*(x.l.perso?1:.9)+(q.p-1),.35,1.95);u.rate=borne(1+((x.r||1)-1)*(nat?.9:1.05),.6,1.6);u.volume=borne(x.v==null?1:x.v,.3,1);
    /* la voix s'est perdue en route : on n'attend pas plus que la durée normale de ce qui reste à dire */
    const perdue=()=>{try{SS.cancel()}catch(e){}clos('long')};let k0=-1;const dit=i=>{if(i!==k0&&x.L[i]){k0=i;ligne(x.L[i])}};u.onstart=()=>{if(g!==nGen)return clos();dep=true;clearTimeout(tm);setState('speaking');dit(0);tm=setTimeout(perdue,4000+t.length*150/u.rate)};
    u.onboundary=e=>{let i=0;while(i+1<x.pos.length&&x.pos[i+1]<=(e.charIndex||0))i++;dit(i);if(dep&&!ok&&e.charIndex>0){clearTimeout(tm);tm=setTimeout(perdue,4000+Math.max(0,t.length-e.charIndex)*150/u.rate)}};u.onend=()=>clos();u.onerror=e=>{const c=e&&e.error||'voix';if(g!==nGen||c==='interrupted'||c==='canceled')return clos(c);if(!dep&&essai++<1)return setTimeout(lance,200);clos(c)};
    tm=setTimeout(()=>{if(dep||ok)return;if(essai++<1){try{SS.cancel()}catch(e){}setTimeout(lance,150)}else clos('muet')},4000);try{SS.speak(u)}catch(e){clos('voix')}};lance()})}
async function nJoue(){if(nOn)return;nOn=true;const g=nGen;let err='',n=0;while(nQ.length&&g===nGen){const x=nQ.shift();if(x.av&&(n||x.av>600))await attend(Math.min(2200,x.av));if(g!==nGen)return;const e=await dis(x,g);if(g!==nGen)return;n++;if(e&&!['long','interrupted','canceled'].includes(e))err=e;if(x.ap&&nQ.length)await attend(Math.max(0,x.ap-(x.l&&isNat(pickVoice(x.l.voice)||{name:''})?160:60)))}
  if(g!==nGen)return;nOn=false;if(nQ.length)return nJoue();setState('idle','completed');if(err&&n)nErr=err}
let nErr='';
const nAdd=L=>{const nar=pickVoice((L[0]||{}).voice),nat=!!nar&&isNat(nar);(nat?prises(L,240):L.flatMap(l=>morceaux(l.text,190).map((t,i,A)=>({t,L:[l],pos:[0],r:l.rate,p:l.pitch,v:l.vol,av:i?0:l.av||0,ap:i===A.length-1?l.ap||0:60,l})))).forEach(x=>nQ.push(x));nErr='';const p=nJoue();return Promise.resolve(p).then(()=>{if(nErr&&['not-allowed','synthesis-failed','muet','language-unavailable','voice-unavailable'].includes(nErr)){const c=nErr;nErr='';throw{code:c}}})};
const nStop=()=>{nGen++;nQ=[];nOn=false;try{SS&&SS.cancel()}catch(e){}};
/* certains navigateurs perdent une phrase lancée juste après une coupure : on attend un souffle */
const ttsNav=SS?{speak:(t,o={})=>{const parlait=SS.speaking||SS.pending;nStop();const g=nGen,L=Array.isArray(t)?t:[{text:t,voice:o.voice,rate:o.rate}];return parlait?attend(130).then(()=>g===nGen?nAdd(L):undefined):nAdd(L)},add:l=>nAdd(l||[]),stop:()=>{nStop();setState('idle','viewer_stopped')},active:()=>nOn||nQ.length>0}:null;

/* ================= voix HD (facultatif) : la clé du MJ reste sur cet appareil =================
   Deux moteurs : Microsoft Azure (gratuit jusqu'à 500 000 caractères par mois, sait jouer les émotions) ou Google (1 million par mois). */
const GKEY='tdm_gtts_key',GVOX='tdm_gtts_voix',GCPT='tdm_gtts_compte',GMAX=950000,ZKEY='tdm_az_key',ZREG='tdm_az_region',ZVOX='tdm_az_voix',ZCPT='tdm_az_compte',ZMAX=480000;
const GV={h:['Charon','Sadaltager','Algieba','Schedar','Algenib','Alnilam','Achird','Umbriel','Iapetus','Orus','Fenrir','Puck','Enceladus','Rasalgethi','Zubenelgenubi','Sadachbia'],f:['Sulafat','Kore','Aoede','Gacrux','Vindemiatrix','Achernar','Autonoe','Leda','Zephyr','Despina','Erinome','Laomedeia','Callirrhoe','Pulcherrima']};
const GNAR=[['Charon','grave et posé'],['Sadaltager','conteur'],['Algieba','doux'],['Schedar','calme'],['Algenib','rocailleux'],['Sulafat','chaleureuse'],['Gacrux','mûre'],['Aoede','légère'],['Kore','ferme']];
const ZNAR=[['fr-FR-HenriNeural','Henri · France · joue les émotions'],['fr-FR-DeniseNeural','Denise · France · joue les émotions'],['fr-CA-ThierryNeural','Thierry · Québec'],['fr-CA-AntoineNeural','Antoine · Québec'],['fr-CA-JeanNeural','Jean · Québec'],['fr-CA-SylvieNeural','Sylvie · Québec'],['fr-CA-Thierry:DragonHDLatestNeural','Thierry HD · Québec · très expressif (peut être payant)'],['fr-CA-Sylvie:DragonHDLatestNeural','Sylvie HD · Québec · très expressive (peut être payant)']];
const ZV={h:['fr-FR-HenriNeural','fr-CA-JeanNeural','fr-CA-AntoineNeural','fr-CA-ThierryNeural','fr-FR-AlainNeural','fr-FR-ClaudeNeural','fr-FR-JeromeNeural','fr-FR-MauriceNeural','fr-FR-YvesNeural','fr-BE-GerardNeural','fr-CH-FabriceNeural'],f:['fr-FR-DeniseNeural','fr-CA-SylvieNeural','fr-FR-BrigitteNeural','fr-FR-CelesteNeural','fr-FR-CoralieNeural','fr-FR-JacquelineNeural','fr-FR-JosephineNeural','fr-FR-YvetteNeural','fr-BE-CharlineNeural','fr-CH-ArianeNeural'],e:['fr-FR-EloiseNeural']};
const compte=(k=GCPT)=>{const m=new Date().toISOString().slice(0,7);let c={};try{c=JSON.parse(LS.get(k)||'{}')}catch(e){}return c.m===m?c:{m,n:0}};
const ajoute=(k,n)=>{const c=compte(k);c.n+=n;LS.set(k,JSON.stringify(c))};
let gPanne='',zPanne='',ac=null,hQ=[],hOn=false,hGen=0,hFin=0,hSrc=[],echo=null;const hCache=new Map();
const zOK=()=>!!LS.get(ZKEY)&&!!LS.get(ZREG)&&!zPanne&&compte(ZCPT).n<ZMAX,gOK=()=>!!LS.get(GKEY)&&!gPanne&&compte().n<GMAX,moteur=()=>zOK()?'azure':gOK()?'google':'';
const audio=()=>{if(!ac){const A=window.AudioContext||window.webkitAudioContext;if(A)ac=new A()}if(ac&&ac.state==='suspended')ac.resume().catch(()=>{});return ac};
document.addEventListener('pointerdown',()=>{if(LS.get(GKEY)||LS.get(ZKEY))audio()},true);
const gVoix=l=>{const n=LS.get(GVOX)||'Charon';if(!l.perso)return n;const L=GV[l.genre==='f'?'f':'h'].filter(x=>x!==n);return L[hachis(l.perso)%L.length]};
const zVoix=l=>{const n=LS.get(ZVOX)||ZNAR[0][0];if(!l.perso)return n;const x=(l.pitch||1)>1.3?ZV.e.concat(ZV.f):ZV[l.genre==='f'?'f':'h'],L=x.filter(v=>v!==n);/* un personnage qui joue une émotion prend de préférence une voix qui sait la jouer */return L[hachis(l.perso)%L.length]};
async function gSynth(text,voix,rate,cle){const res=await fetch('https://texttospeech.googleapis.com/v1/text:synthesize',{method:'POST',headers:{'Content-Type':'application/json','X-Goog-Api-Key':cle||LS.get(GKEY)},
    body:JSON.stringify({input:{text},voice:{languageCode:'fr-CA',name:'fr-CA-Chirp3-HD-'+voix},audioConfig:{audioEncoding:'MP3',speakingRate:Math.round(borne(rate||1,.75,1.35)*100)/100}})});
  if(!res.ok){let t='';try{t=(JSON.parse(await res.text()).error||{}).message||''}catch(e){}throw{code:'http_'+res.status,message:t.slice(0,220)}}
  ajoute(GCPT,text.length);const b=atob((await res.json()).audioContent),u=new Uint8Array(b.length);for(let i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return audio().decodeAudioData(u.buffer)}
/* Azure : le texte est joué avec un style (chuchoté, triste, excité…), un débit, une hauteur et un volume */
const xml=t=>String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c])),pc=(v,k)=>{const n=Math.round((v-1)*100*(k||1));return(n>=0?'+':'')+n+'%'};
const STYLES_FR={'fr-FR-HenriNeural':['cheerful','sad','excited','whispering'],'fr-FR-DeniseNeural':['cheerful','sad','excited','whispering']},PROCHE={terrified:'sad',angry:'excited',shouting:'excited',urgent:'excited',gentle:'cheerful',unfriendly:'',serious:'',cheerful:'cheerful',excited:'excited',sad:'sad',whispering:'whispering'};
function zSSML(x,voix){const hd=/:Dragon/.test(voix),S=STYLES_FR[voix],st=x.l.st||'',s=!st?'':hd?st:S?(S.includes(st)?st:PROCHE[st]||''):'';const p='<prosody rate="'+pc(borne(x.r||1,.65,1.5))+'"'+(hd?'':' pitch="'+pc(borne(x.p||1,.6,1.6),.55)+'"')+' volume="'+Math.round(borne(x.v==null?1:x.v,.35,1)*100)+'">'+xml(x.t)+'</prosody>';
  return'<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="'+voix.slice(0,5)+'"><voice name="'+voix+'">'+(s?'<mstts:express-as style="'+s+'" styledegree="'+(x.l.sd||1)+'">'+p+'</mstts:express-as>':p)+'</voice></speak>'}
const FORMAT='audio-24khz-96kbitrate-mono-mp3';
async function zREST(ssml,key,reg){const res=await fetch('https://'+reg+'.tts.speech.microsoft.com/cognitiveservices/v1',{method:'POST',headers:{'Ocp-Apim-Subscription-Key':key,'Content-Type':'application/ssml+xml','X-Microsoft-OutputFormat':FORMAT},body:ssml});if(!res.ok)throw{code:'http_'+res.status,message:res.status===401||res.status===403?'clé ou région refusée':res.status===429?'trop de demandes ou quota gratuit atteint':'erreur '+res.status};return res.arrayBuffer()}
/* la même chose par connexion directe (méthode du module officiel pour les navigateurs), si la première est bloquée */
function zWS(ssml,key,reg){return new Promise((ok,ko)=>{const id=[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join(''),P=[];let ws,fini=false;const fin=(f,v)=>{if(fini)return;fini=true;clearTimeout(tm);try{ws.close()}catch(e){}f(v)},tm=setTimeout(()=>fin(ko,{code:'delai',message:'pas de réponse d\'Azure'}),15000);
  try{ws=new WebSocket('wss://'+reg+'.tts.speech.microsoft.com/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key='+encodeURIComponent(key)+'&X-ConnectionId='+id)}catch(e){return fin(ko,{code:'reseau',message:'région invalide'})}ws.binaryType='arraybuffer';const env=(p,ct,b)=>ws.send('Path: '+p+'\r\nX-RequestId: '+id+'\r\nX-Timestamp: '+new Date().toISOString()+'\r\nContent-Type: '+ct+'\r\n\r\n'+b);
  ws.onopen=()=>{env('speech.config','application/json',JSON.stringify({context:{system:{name:'SpeechSDK',version:'1.40.0',build:'JavaScript',lang:'JavaScript'},os:{platform:'Browser',name:'web',version:'1'}}}));env('synthesis.context','application/json',JSON.stringify({synthesis:{audio:{metadataOptions:{sentenceBoundaryEnabled:false,wordBoundaryEnabled:false},outputFormat:FORMAT}}}));env('ssml','application/ssml+xml',ssml)};
  ws.onmessage=e=>{if(typeof e.data==='string'){if(/Path:\s*turn\.end/i.test(e.data)){const n=P.reduce((a,x)=>a+x.length,0),u=new Uint8Array(n);let i=0;P.forEach(x=>{u.set(x,i);i+=x.length});n?fin(ok,u.buffer):fin(ko,{code:'vide',message:'aucun son reçu'})}return}const n=new DataView(e.data).getUint16(0),h=new TextDecoder().decode(new Uint8Array(e.data,2,n));if(/Path:\s*audio/i.test(h))P.push(new Uint8Array(e.data.slice(2+n)))};
  ws.onerror=()=>fin(ko,{code:'http_ws',message:'connexion refusée : vérifie la clé et la région'});ws.onclose=e=>fin(ko,{code:'http_ws',message:e.reason||'connexion fermée : vérifie la clé et la région'})})}
let zMode='';
async function zSon(ssml,key,reg){if(zMode!=='ws')try{const b=await zREST(ssml,key,reg);zMode='rest';return b}catch(e){if(e&&e.code)throw e;/* bloqué par le navigateur : on passe par la connexion directe */}const b=await zWS(ssml,key,reg);zMode='ws';return b}
async function zSynth(x,voix,key,reg){const m=zSSML(x,voix),b=await zSon(m,key||LS.get(ZKEY),reg||LS.get(ZREG));ajoute(ZCPT,m.length-(m.indexOf('<voice')+60));return audio().decodeAudioData(b)}
/* prépare les prochaines prises d'avance : aucun trou entre deux phrases */
function hPrepare(x){if(x.a)return x.a;const id=x.m+'|'+x.vx+'|'+x.r.toFixed(2)+'|'+(x.l.st||'')+'|'+x.t;if(hCache.has(id))return x.a=hCache.get(id);x.a=x.m==='azure'?zSynth(x,x.vx):gSynth(x.t,x.vx,x.r);x.a.catch(()=>hCache.delete(id));hCache.set(id,x.a);if(hCache.size>60)hCache.delete(hCache.keys().next().value);return x.a}
const hAvance=()=>hQ.slice(0,4).forEach(x=>hPrepare(x).catch(()=>{}));
/* une salle d'écho pour les esprits et les dieux ; les démons parlent plus grave */
function salle(A){if(echo)return echo;const n=Math.floor(A.sampleRate*2.2),b=A.createBuffer(2,n,A.sampleRate);for(let c=0;c<2;c++){const d=b.getChannelData(c);for(let i=0;i<n;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/n,2.6)}echo=A.createConvolver();echo.buffer=b;const g=A.createGain();g.gain.value=.5;echo.connect(g);g.connect(A.destination);return echo}
async function hJoue(){if(hOn)return;hOn=true;const g=hGen;let n=0;
  while(hQ.length&&g===hGen){hAvance();const x=hQ.shift();hAvance();let buf;try{buf=await hPrepare(x)}catch(e){if(g!==hGen)return;console.warn('voix HD',e);const mot=(e&&(e.message||e.code))||'erreur';if(/http_4(00|01|03|04|29)|http_ws/.test(e&&e.code||'')){if(x.m==='azure')zPanne=mot;else gPanne=mot}
      /* panne : une autre voix prend la suite, personne n'attend */
      const reste=[x,...hQ].flatMap(q=>q.L);hQ=[];hOn=false;const m=moteur();if(m&&m!==x.m)return hAdd(reste);if(ttsNav)ttsNav.add(reste).catch(()=>{});else setState('idle','erreur');return}
    if(g!==hGen)return;const A=audio(),dem=x.l.fx==='demon',vit=dem?.86:1,t0=Math.max(A.currentTime+.03,hFin+(n?borne((x.av||0)/1000,.04,2.2):0)),s=A.createBufferSource(),v=A.createGain();s.buffer=buf;s.playbackRate.value=vit;v.gain.value=x.m==='azure'?1:borne(x.v==null?1:.35+.65*x.v,.4,1);s.connect(v);v.connect(A.destination);if(x.l.fx)v.connect(salle(A));s.start(t0);hSrc.push(s);n++;const du=buf.duration/vit;hFin=t0+du+borne((x.ap||0)/1000-.12,0,.7);
    /* la phrase en cours s'illumine : on suit la longueur du texte */
    x.L.forEach((l,i)=>setTimeout(()=>{if(g===hGen){setState('speaking');ligne(l)}},Math.max(0,(t0+du*x.pos[i]/Math.max(1,x.t.length)-A.currentTime)*1000)));
    await attend(Math.max(60,(t0+du-A.currentTime)*1000-350))}
  if(g!==hGen)return;await attend(Math.max(0,(hFin-audio().currentTime)*1000));if(g!==hGen)return;hOn=false;hSrc=[];if(hQ.length)return hJoue();setState('idle','completed')}
const hStop=()=>{hGen++;hQ=[];hOn=false;hFin=0;hSrc.forEach(s=>{try{s.stop()}catch(e){}});hSrc=[]};
function hAdd(L){const m=moteur();prises(L,360).forEach(x=>{x.m=m;x.vx=m==='azure'?zVoix(x.l):gVoix(x.l);hQ.push(x)});hAvance();hJoue();return Promise.resolve()}
const tts=(ttsNav||LS.get(GKEY)||LS.get(ZKEY))?{plus:true,
  speak:(t,o={})=>{const L=Array.isArray(t)?t:[{text:t,voice:o.voice,rate:o.rate}];hStop();if(ttsNav)nStop();if(moteur()&&!isSeat())return hAdd(L);return ttsNav?ttsNav.speak(L):Promise.resolve()},
  add:L=>moteur()&&!isSeat()&&!(ttsNav&&ttsNav.active()&&!hOn)?hAdd(L||[]):ttsNav?ttsNav.add(L):Promise.resolve(),
  stop:()=>{hStop();if(ttsNav)ttsNav.stop();setState('idle','viewer_stopped')},onState:c=>{stCb=c},onLine:c=>{lnCb=c},active:()=>hOn||!!(ttsNav&&ttsNav.active())}:null;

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

/* ---------- réglages du maître du jeu : clé d'IA et voix HD ---------- */
const ESSAI=[{text:'La nuit tombe sur la forêt…',rate:.88,pitch:.95,vol:.8,ap:500,st:'whispering',sd:.7,ton:'mystere'},{text:'Vous n\'êtes pas seuls.',rate:.84,pitch:.9,vol:.55,ap:420,st:'whispering',sd:1.5,ton:'murmure'},{text:'Derrière vous, courez !',rate:1.22,pitch:1.14,vol:1,ap:380,st:'excited',sd:1.6,ton:'urgent'},{text:'Voilà. C\'est ma voix.',rate:.96,pitch:1.03,vol:.85,ap:0,st:'cheerful',sd:1,ton:'doux'}];
function settings(){let d=document.getElementById('dSet');const $=q=>d.querySelector(q);
  if(!d){d=document.createElement('dialog');d.id='dSet';d.setAttribute('aria-labelledby','dsT');
    d.innerHTML='<h2 id="dsT">Clé d\'IA et voix</h2>'+
    '<p class="oInf">Ces réglages restent sur <b>cet appareil seulement</b>. Mets-les uniquement sur la tablette du maître du jeu.</p>'+
    '<h3 class="oT">Le maître du jeu</h3><label class="lbl" for="sKey">Clé d\'IA (console.anthropic.com → API Keys)</label><input class="inp" id="sKey" type="password" autocomplete="off" placeholder="sk-ant-…">'+
    '<label class="lbl" for="sModel">Modèle</label><select class="inp" id="sModel"><option value="claude-haiku-5-5">Claude Haiku 5.5 · rapide et très économique</option><option value="claude-sonnet-5-6">Claude Sonnet 5.6 · plus beau récit, 10 à 20 fois plus cher</option></select>'+
    '<p class="err" id="sMsg" hidden></p><div class="oRow"><button type="button" class="pbtn p" id="sOk">Tester et enregistrer</button><button type="button" class="pbtn" id="sDel">Retirer la clé</button></div>'+
    '<h3 class="oT">Sa voix</h3><p class="oInf" id="sVox"></p>'+
    '<details class="oD" id="sDz"><summary>Voix Microsoft Azure : elle joue les émotions</summary><p class="oInf">Chuchotée, triste, excitée… une voix par personnage. Gratuit jusqu\'à 500 000 caractères par mois (offre F0), l\'app s\'arrête d\'elle-même avant. Il faut un compte Azure et une ressource « Speech » : copie sa clé et sa région.</p><label class="lbl" for="sZ">Clé de la ressource Speech</label><input class="inp" id="sZ" type="password" autocomplete="off" placeholder="Clé Azure"><label class="lbl" for="sZr">Région</label><input class="inp" id="sZr" autocomplete="off" placeholder="canadacentral"><p class="oInf" id="sZi"></p><div class="oRow"><button type="button" class="pbtn p" id="sZt">Essayer et enregistrer</button><button type="button" class="pbtn" id="sZd">Retirer cette clé</button></div></details>'+
    '<details class="oD" id="sDg"><summary>Voix HD de Google</summary><p class="oInf">Très naturelle, une voix par personnage, mais elle ne joue pas les émotions. Google offre 1 million de caractères par mois et demande une carte de crédit pour ouvrir le compte. L\'app s\'arrête d\'elle-même avant la limite.</p><label class="lbl" for="sG">Clé d\'API Google Cloud</label><input class="inp" id="sG" type="password" autocomplete="off" placeholder="Clé d\'API Google Cloud"><p class="oInf" id="sGi"></p><div class="oRow"><button type="button" class="pbtn p" id="sGt">Essayer et enregistrer</button><button type="button" class="pbtn" id="sGd">Retirer cette clé</button></div></details>'+
    '<div class="acts"><span></span><button type="button" class="pbtn" id="sX">Fermer</button></div>';
    document.body.appendChild(d);
    $('#sX').onclick=()=>d.close();
    const joue=async L=>{const A=audio();let t=A.currentTime+.1;for(const[b,ap]of L){const s=A.createBufferSource();s.buffer=b;s.connect(A.destination);s.start(t);t+=b.duration+ap}};
    $('#sGd').onclick=()=>{LS.set(GKEY,null);location.reload()};$('#sZd').onclick=()=>{LS.set(ZKEY,null);LS.set(ZREG,null);location.reload()};
    $('#sGt').onclick=async()=>{const k=$('#sG').value.trim()||LS.get(GKEY),i=$('#sGi');if(!k){i.textContent='Colle d\'abord ta clé Google.';return}audio();i.textContent='Essai…';
      try{const b=await gSynth('Bienvenue à la table. La nuit tombe sur la forêt… et quelque chose vous observe !',LS.get(GVOX)||'Charon',1,k);await joue([[b,0]]);LS.set(GKEY,k);gPanne='';i.textContent='✓ La voix HD marche. Elle est enregistrée sur cet appareil : ferme cette fenêtre et recharge la page.'}
      catch(e){i.textContent='Google a refusé : '+(e&&(e.message||e.code)||'erreur')+'. Vérifie que « Cloud Text-to-Speech API » est activée et que la facturation est ouverte dans ton projet.'}};
    $('#sZt').onclick=async()=>{const k=$('#sZ').value.trim()||LS.get(ZKEY),reg=($('#sZr').value.trim()||LS.get(ZREG)||'canadacentral').toLowerCase().replace(/[^a-z0-9]/g,''),i=$('#sZi');if(!k){i.textContent='Colle d\'abord ta clé Azure.';return}audio();i.textContent='Essai…';
      try{const vx=LS.get(ZVOX)||ZNAR[0][0],P=prises(ESSAI,10),B=await Promise.all(P.map(x=>zSynth(x,vx,k,reg)));await joue(B.map((b,n)=>[b,(P[n].ap||0)/1000]));LS.set(ZKEY,k);LS.set(ZREG,reg);zPanne='';i.textContent='✓ La voix d\'Azure marche. Elle est enregistrée sur cet appareil : ferme cette fenêtre et recharge la page.'}
      catch(e){i.textContent='Azure a refusé : '+(e&&(e.message||e.code)||'erreur')+'. Vérifie la clé et la région de ta ressource « Speech » (ex. canadacentral).'}};
    $('#sDel').onclick=()=>{LS.set(KEY,null);location.reload()};
    $('#sOk').onclick=async()=>{const k=$('#sKey').value.trim()||LS.get(KEY),m=$('#sModel').value,msg=$('#sMsg');
      if(!k){msg.textContent='Colle ta clé d\'IA.';msg.hidden=false;return}
      msg.textContent='Test de la clé…';msg.hidden=false;const old=LS.get(KEY);LS.set(KEY,k);LS.set(MODEL,m);
      try{const r=await sample('Réponds uniquement par le mot : prêt');if(!r||!r.text)throw{code:'vide'};msg.textContent='✓ Clé valide. Rechargement…';setTimeout(()=>location.reload(),600)}
      catch(e){LS.set(KEY,old);msg.textContent=e&&e.code==='not_granted'?'Clé refusée : vérifie-la sur console.anthropic.com.':e&&e.code==='credit'?'Plus de crédit sur ton compte Anthropic (Billing).':'Échec du test ('+(e&&(e.code||e.message)||'erreur')+').'}}}
  $('#sKey').value='';$('#sKey').placeholder=LS.get(KEY)?'•••• clé enregistrée (laisse vide pour la garder)':'sk-ant-…';$('#sDel').hidden=!LS.get(KEY);
  {const m=LS.get(MODEL)||CFG.model||'';$('#sModel').value=/sonnet/.test(m)?'claude-sonnet-5-6':'claude-haiku-5-5'}$('#sMsg').hidden=true;
  const nb=(k,mx)=>'Ce mois-ci : '+compte(k).n.toLocaleString('fr-CA')+' caractères sur '+mx.toLocaleString('fr-CA')+'. Au-delà, l\'app revient seule à la voix de l\'appareil.';
  $('#sG').value='';$('#sG').placeholder=LS.get(GKEY)?'•••• clé enregistrée':'Clé d\'API Google Cloud';$('#sGd').hidden=!LS.get(GKEY);$('#sGi').textContent=LS.get(GKEY)?(gPanne?'⚠ '+gPanne+'. La voix de l\'appareil prend la relève.':nb(GCPT,GMAX)):'';
  $('#sZ').value='';$('#sZ').placeholder=LS.get(ZKEY)?'•••• clé enregistrée':'Clé Azure';$('#sZr').value=LS.get(ZREG)||'';$('#sZd').hidden=!LS.get(ZKEY);$('#sZi').textContent=LS.get(ZKEY)?(zPanne?'⚠ '+zPanne+'. Une autre voix prend la relève.':nb(ZCPT,ZMAX)):'';$('#sDz').open=!!LS.get(ZKEY);$('#sDg').open=!!LS.get(GKEY);
  {const fr=frVoices(),n=fr.filter(isNat).length,m=moteur();$('#sVox').textContent=m==='azure'?'🎙 Voix d\'Azure en service.':m==='google'?'🎙 Voix HD de Google en service.':n?'🎙 '+n+' voix réaliste'+(n>1?'s':'')+' trouvée'+(n>1?'s':'')+' sur cet appareil (★ dans le menu des voix).':'🎙 Ce navigateur n\'a que des voix robotiques. Gratuit et sans clé : ouvre la table dans Microsoft Edge sur un ordinateur, ses voix « naturelles » (Sylvie, Antoine, Thierry, Jean…) apparaissent avec une ★.'}
  d.showModal()}
function gear(){const o=document.getElementById('dOpt');if(isSeat()||!o||document.getElementById('bSet'))return;
  const z=document.getElementById('oPlus'),b=document.createElement('button');b.type='button';b.id='bSet';b.className='pbtn p';b.textContent=LS.get(KEY)?'Clé d\'IA et voix HD':'Ajouter ma clé d\'IA';b.onclick=()=>{o.close();settings()};z.appendChild(b);
  /* sans clé : un bouton clair sur l'écran d'accueil pour configurer le MJ */
  if(!LS.get(KEY)){const t=setInterval(()=>{const L=document.getElementById('vLock');if(!L||L.querySelector('.setmj'))return;const x=document.createElement('button');x.type='button';x.className='big setmj';x.style.marginTop='18px';x.textContent='Je suis le maître du jeu : configurer cette tablette';x.onclick=settings;L.appendChild(x);clearInterval(t)},300)}
  /* les voix françaises de l'appareil, ou celles du moteur HD, dans le menu des voix */
  const vox=document.getElementById('vox'),HD=()=>LS.get(ZKEY)&&LS.get(ZREG)?[ZNAR,ZVOX]:LS.get(GKEY)?[GNAR.map(v=>[v[0],v[0]+' · '+v[1]]),GVOX]:null;
  const fill=()=>{const h=HD();if(h){vox.innerHTML=h[0].map(v=>'<option value="'+v[0]+'">★ '+v[1]+'</option>').join('');vox.value=LS.get(h[1])||h[0][0][0];return}const fr=frSorted();if(!vox||!fr.length)return;pickVoice();const cur=vox.value;vox.innerHTML=fr.map(v=>'<option value="'+v.name.replace(/"/g,'&quot;')+'">'+niceV(v).replace(/</g,'&lt;')+'</option>').join('');const want=LS.get(VOICE);if(want&&fr.some(v=>v.name===want))vox.value=want;else if(fr.some(v=>v.name===cur))vox.value=cur};
  if(vox){vox.addEventListener('change',()=>{const h=HD();LS.set(h?h[1]:VOICE,vox.value)},true);fill();if(SS)SS.onvoiceschanged=fill}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',gear);else gear();
window.addEventListener('hashchange',gear);
if(!fbOK())console.warn('Firebase non configuré : le jeu marche sur un seul appareil. Remplis config.js pour jouer avec des téléphones.');
})();
