{
const $=s=>document.querySelector(s);
const stage=$('#stage'),rig=$('#rig'),tilt=$('#tilt'),flap=$('#flap'),body=$('#body'),ins=$('#ins'),back=$('#back'),base=$('#base'),hint=$('#hint');
const card=$('#card'),ctilt=$('#ctilt'),cta=$('#cta');
const FILM=location.hash.startsWith('#film'),SLOW=location.hash==='#filmslow'?.2:1;
if(FILM)document.documentElement.classList.add('film');
const R_FLAP=448/1123,R_W=786/1123,R_INS=1856/900;
let H,W,Hf,B,top0,baseTop,shift=0,state='load',muted=false,flipped=false,cw,ch,cx,cy;
const wait=ms=>new Promise(r=>setTimeout(r,ms/SLOW));

/* ---------- sound (synthesised, no files) ---------- */
let AC,NB;
function ac(){try{if(!AC){AC=new(window.AudioContext||window.webkitAudioContext)();NB=AC.createBuffer(1,AC.sampleRate*2,AC.sampleRate);const d=NB.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=Math.random()*2-1}if(AC.state==='suspended')AC.resume()}catch(e){}return AC}
function noise(t,dur,chain){const c=AC,s=c.createBufferSource();s.buffer=NB;let n=s;for(const f of chain){n.connect(f);n=f}n.connect(c.destination);s.start(t,Math.random(),dur+.05);s.stop(t+dur+.05)}
function filt(type,f,q){const b=AC.createBiquadFilter();b.type=type;b.frequency.value=f;b.Q.value=q||.7;return b}
function gain(){return AC.createGain()}
function clack(p=1){if(muted||!ac())return;const c=AC,t=c.currentTime;
  const o=c.createOscillator(),g=gain();o.frequency.setValueAtTime(150*p,t);o.frequency.exponentialRampToValueAtTime(48*p,t+.09);g.gain.setValueAtTime(.55,t);g.gain.exponentialRampToValueAtTime(.001,t+.14);o.connect(g).connect(c.destination);o.start(t);o.stop(t+.16);
  let g2=gain();g2.gain.setValueAtTime(.7,t);g2.gain.exponentialRampToValueAtTime(.001,t+.04);noise(t,.05,[filt('bandpass',2600,1.3),g2]);
  let g3=gain();g3.gain.setValueAtTime(.3,t+.013);g3.gain.exponentialRampToValueAtTime(.001,t+.03);noise(t+.013,.03,[filt('highpass',5200),g3])}
function velcro(d){if(muted||!ac())return;const t=AC.currentTime,g=gain();g.gain.setValueAtTime(0,t);
  for(let i=0;i<110;i++){const p=i/110,env=Math.sin(Math.PI*Math.min(1,p*1.15))**.6;g.gain.setValueAtTime(Math.random()**2*.42*env,t+p*d)}g.gain.setValueAtTime(0,t+d);
  noise(t,d,[filt('highpass',900),filt('bandpass',3200,.6),g])}
function slide(d,v=.13){if(muted||!ac())return;const t=AC.currentTime,f=filt('bandpass',2200,.9),g=gain();f.frequency.setValueAtTime(2400,t);f.frequency.exponentialRampToValueAtTime(800,t+d);g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(v,t+d*.25);g.gain.linearRampToValueAtTime(0,t+d);noise(t,d,[f,g])}
function tone(){if(muted||!ac())return;const t=AC.currentTime;for(const [f,v] of [[196,.05],[293.66,.035],[587.33,.018]]){const o=AC.createOscillator(),g=gain();o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(v,t+.04);g.gain.exponentialRampToValueAtTime(.0005,t+4.5);o.connect(g).connect(AC.destination);o.start(t);o.stop(t+4.6)}}
const buzz=p=>{try{navigator.vibrate&&navigator.vibrate(p)}catch(e){}};
$('#mute').onclick=e=>{muted=!muted;e.currentTarget.textContent=muted?'Sound off':'Sound on';e.currentTarget.setAttribute('aria-pressed',muted)};

/* ---------- layout ---------- */
function layout(){
  const vw=innerWidth,vh=innerHeight,film=FILM;
  H=Math.min((vh-(film?70:140))/(1+R_FLAP+1.12*R_W),vw*.6/R_W,480);W=H*R_W;Hf=H*R_FLAP;B=W*1.12;
  const total=B+40+Hf+H+(film?0:50);
  baseTop=Math.max(14,(vh-total)/2);
  top0=baseTop+B+40+Hf;
  Object.assign(rig.style,{width:W+'px',height:H+'px',marginLeft:-W/2+'px',top:top0+'px'});
  body.style.top='0px';body.style.height=H+'px';
  flap.style.height=Hf+'px';flap.style.top=-Hf+'px';back.style.height=Hf+'px';back.style.top=-Hf+'px';
  if(state==='load'||state==='idle')flap.style.transform='translateZ(1px) rotateX(0deg)';
  Object.assign(ins.style,{left:'19%',width:'62%',height:W*.62*R_INS+'px',top:H*.04+'px'});
  shift=Math.max(0,H*.58+12-top0);
  Object.assign(base.style,{top:baseTop+'px',width:B+'px',height:B+'px',marginLeft:-B/2+'px'});hint.style.top=top0+H+24+'px';
  if(state==='card'||state==='cardIn')placeCard(false);
}
function fitCard(){const vh=innerHeight,vw=innerWidth;ch=Math.min(vh*(FILM?.86:.76),vw*.84*R_INS);cw=ch/R_INS;cx=(vw-cw)/2;cy=FILM?(vh-ch)/2:Math.max(14,(vh-ch)/2-34)}
function placeCard(anim){fitCard();card.style.width=cw+'px';card.style.height=ch+'px';if(!anim)card.style.transition='none';card.style.transform=`translate(${cx}px,${cy}px)`}
addEventListener('resize',layout);

/* ---------- idle tilt + sheen ---------- */
let tiltOn=true;
addEventListener('pointermove',e=>{
  const nx=e.clientX/innerWidth-.5,ny=e.clientY/innerHeight-.5;
  if(state==='idle'&&!drag&&tiltOn){tilt.style.transform=`rotateY(${nx*12}deg) rotateX(${-ny*9}deg)`;rig.style.setProperty('--sx',50-nx*90+'%')}
  if(state==='card'){ctilt.style.transform=`rotateY(${(flipped?180:0)+nx*14}deg) rotateX(${-ny*10}deg)`;card.style.setProperty('--sx',50-nx*110+'%')}
});

/* ---------- drag to unlock ---------- */
let drag=null;
const setRig=(x,y,r=0)=>rig.style.transform=`translate3d(${x}px,${y}px,0) rotate(${r}deg)`;
const SNOW=.536,contactY=()=>baseTop+B*.8-(top0-Hf),dockY=()=>baseTop+B/2-(top0-Hf+SNOW*Hf);
rig.addEventListener('pointerdown',e=>{if(state!=='idle')return;ac();drag={x:e.clientX,y:e.clientY,moved:false,id:e.pointerId};rig.setPointerCapture(e.pointerId);rig.style.transition='none';tilt.style.transform='none'});
rig.addEventListener('pointermove',e=>{if(!drag||state!=='idle')return;let dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(Math.hypot(dx,dy)>6)drag.moved=true;if(dy>0)dy*=.25;dx*=.6;setRig(dx,dy,-dx*.035);if(dy<=contactY()+2&&Math.abs(dx)<W*.5)unlock(dx,dy)});
const end=()=>{if(!drag)return;const m=drag.moved;drag=null;if(state!=='idle')return;if(!m)autoTap();else{rig.style.transition='';setRig(0,0)}};
rig.addEventListener('pointerup',end);rig.addEventListener('pointercancel',end);
rig.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&state==='idle'){e.preventDefault();ac();autoTap()}});
async function autoTap(){state='unlocking';rig.style.transition='transform .7s cubic-bezier(.45,0,.75,.4)';tilt.style.transform='none';setRig(0,contactY());await wait(700);hit()}
function unlock(dx,dy){state='unlocking';drag=null;hit()}
async function hit(){
  /* magnet pulls the pouch onto the base and holds it */
  hint.style.opacity=0;
  rig.style.transition='transform .2s cubic-bezier(.3,1.6,.6,1)';setRig(0,dockY());
  await wait(170);clack(.7);buzz(14);base.classList.add('hold');$('#glow').classList.add('on');
  await wait(850);
  /* lock releases */
  clack(1.5);buzz(26);base.classList.add('hit');$('#glow').classList.remove('on');
  flap.style.transition='transform .16s ease-out';flap.style.transform='translateZ(1px) rotateX(-14deg)';
  await wait(320);
  rig.style.transition='transform .9s cubic-bezier(.5,0,.2,1)';setRig(0,shift);
  wait(150).then(()=>{base.classList.remove('hit','hold');base.style.opacity=0;base.style.transform='translateY(-50px) scale(.92)'});
  await wait(800);open()}

/* ---------- open: flap peels, insert rises, hands off to card ---------- */
async function open(){
  state='opening';
  velcro(1.1);buzz([8,30,8,30,8]);
  flap.style.transition='transform 1.35s cubic-bezier(.55,0,.25,1)';flap.style.transform='translateZ(1px) rotateX(-180deg)';
  await wait(1450);
  slide(1.4);
  ins.style.transition='transform 1.5s cubic-bezier(.22,.7,.12,1)';ins.style.transform=`translateZ(-2px) translateY(${-H*.62}px)`;
  await wait(1900);
  handoff();
}
async function handoff(){
  state='cardIn';
  const r=ins.getBoundingClientRect(),seam=body.getBoundingClientRect().top;
  fitCard();
  const hid=Math.max(0,Math.min(100,(r.bottom-seam)/r.height*100));
  Object.assign(card.style,{display:'block',width:cw+'px',height:ch+'px',transition:'none',transform:`translate(${r.left}px,${r.top}px) scale(${r.width/cw})`,clipPath:`inset(0 0 ${hid}% 0)`});
  ins.style.visibility='hidden';
  card.offsetWidth;
  slide(.9,.07);
  card.style.transition='transform 1.4s cubic-bezier(.6,0,.15,1),clip-path .75s cubic-bezier(.45,0,.2,1)';
  card.style.transform=`translate(${cx}px,${cy}px) scale(1)`;card.style.clipPath='inset(0 0 0% 0)';
  rig.style.transition='transform 1.3s cubic-bezier(.55,0,.3,1),opacity .9s .25s';rig.style.transform=`translate3d(0,${innerHeight*.75}px,-200px) rotateX(24deg)`;rig.style.opacity=0;
  
  $('#light').style.opacity=.6;
  await wait(1450);
  card.style.clipPath='none';state='card';window.__filmDone=true;
  if(!FILM)setTimeout(()=>cta.classList.add('on'),3200);
}
card.addEventListener('click',()=>{if(state!=='card')return;flipped=!flipped;slide(.35,.06);ctilt.style.transform=`rotateY(${flipped?180:0}deg)`;$('#fliphint').style.opacity=0});
card.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();card.click()}});

/* ---------- 10 seconds of holiday reflection ---------- */
// Owner, 3 Dec 2026: a simple 10-second countdown (no phone-down or hands-off detection), a Skip button, then the message.
const SECONDS=10;
$('#next').onclick=async()=>{
  state='prompt';cta.classList.remove('on');slide(.8,.06);
  card.style.transition='transform 1.1s cubic-bezier(.6,0,.4,1),opacity .9s';card.style.transform=`translate(${cx}px,${innerHeight+40}px) rotate(-4deg)`;card.style.opacity=0;
  await wait(800);$('#prompt').classList.add('on');$('#start').focus({preventScroll:true});
};
let tick=null;
function goAway(){
  state='away';$('#prompt').classList.remove('on');$('#away').classList.add('on');
  const count=$('#count');let left=SECONDS;count.textContent=left;
  const end=performance.now()+SECONDS*1000;
  tick=setInterval(()=>{const n=Math.max(0,Math.ceil((end-performance.now())/1000));
    if(n!==left){left=n;count.textContent=n}
    if(n<=0)reveal()},100);
  $('#skipAway').focus({preventScroll:true});
}
$('#start').onclick=()=>{ac();goAway()};
function skip(){if(state==='prompt'){$('#prompt').classList.remove('on');state='away'}reveal()}
$('#skip').onclick=skip;$('#skipAway').onclick=skip;
function reveal(){
  if(state!=='away')return;state='reveal';clearInterval(tick);buzz(14);
  $('#away').classList.remove('on');$('#light').style.opacity=1;
  setTimeout(()=>{$('#reveal').classList.add('on');tone();$('#again').focus({preventScroll:true})},500);
}
/* snowflake drawn as single strokes */
{let h='';for(let i=0;i<6;i++){const a=i*60,d=(i*.08).toFixed(2);h+=`<g transform="rotate(${a})"><path pathLength="1" style="transition-delay:${d}s" d="M0 -8V-52"/><path pathLength="1" style="transition-delay:${(+d+.35).toFixed(2)}s" d="M-11 -34L0 -23L11 -34"/><path pathLength="1" style="transition-delay:${(+d+.5).toFixed(2)}s" d="M-8 -48L0 -40L8 -48"/></g>`}
 $('#flake').innerHTML=h+'<circle pathLength="1" r="6" style="transition-delay:.8s"/>'}
$('#again').onclick=()=>location.reload();
$('#copy').onclick=async e=>{const b=e.currentTarget;try{await navigator.clipboard.writeText(location.href.replace(/#.*$/,''));b.textContent='Link copied'}catch(err){b.textContent='Copy failed'}};

/* ---------- optional line: ?to=<first name> (max 40) and ?from=<name> (max 60), text only ---------- */
{const q=new URLSearchParams(location.search),c=(k,n)=>(q.get(k)||'').replace(/[\u0000-\u001f\u007f-\u009f<>]/g,'').replace(/\s+/g,' ').trim().slice(0,n);
 const t=c('to',40),f=c('from',60),line=[t&&'For '+t,f&&'From '+f+' at Yondr'].filter(Boolean).join(' · ');
 if(line){const el=$('#from');el.textContent=line;el.style.transitionDelay='4.1s';el.hidden=false}}

/* ---------- boot ---------- */
layout();
Promise.all(['base.png','frontclosed.webp','flap.webp','flapinner.webp','flapback.webp','insert1.jpg','insert2.jpg','signoff.png'].map(src=>new Promise(r=>{const i=new Image();i.onload=i.onerror=r;i.src=src})).concat(document.fonts?Promise.all([document.fonts.load('600 14px "Inter Tight"'),document.fonts.load('500 72px Fraunces')]).catch(()=>0):[]))
 .then(async()=>{stage.classList.add('on');state='idle';if(FILM){await wait(900);tilt.style.transition='transform 1.2s ease-in-out';tilt.style.transform='rotateY(-8deg) rotateX(4deg)';rig.style.setProperty('--sx','80%');await wait(1100);tilt.style.transform='none';autoTap()}});
}
