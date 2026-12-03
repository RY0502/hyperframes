import { escapeHtml } from "../src/html.js";
import { compositionSchema } from "../src/schema.js";
import { buildCustomEffects } from "../src/effects.js";

export const bandwidthDuration = 34;
export const bossLine = "Hi, do you have bandwidth?";
export const thoughtLine = "What should I say now?";

export function bandwidthOfficeHtml(audioHtml: string, bossDuration: number) {
  const custom = buildCustomEffects(compositionSchema.parse({
    width: 1280, height: 720, fps: 24, duration: bandwidthDuration,
    clips: [{ id: "artwork", type: "shape", start: 0, duration: bandwidthDuration }],
    effects: [
      { id: "impact", preset: "shake", start: 21.3, duration: 0.25, intensity: 0.32, seed: 71 },
      { id: "reaction", preset: "speed-lines", start: 21.35, duration: 0.85, count: 14, intensity: 0.25, color: "#ffe7a8", position: { x: 0.48, y: 0.47 } },
    ],
  }), new Map());
  const world = `<div id="camera" style="position:absolute;inset:0;transform-origin:0 0">
<svg id="office-art" viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg" style="width:1280px;height:720px;display:block">
<defs>
 <linearGradient id="wall" x2="0" y2="1"><stop stop-color="#243d50"/><stop offset="1" stop-color="#547986"/></linearGradient>
 <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#bfd9dc"/><stop offset="1" stop-color="#f3d5ae"/></linearGradient>
 <linearGradient id="floor" x2="0" y2="1"><stop stop-color="#283d4a"/><stop offset="1" stop-color="#13242f"/></linearGradient>
 <linearGradient id="desk" x2="1" y2=".3"><stop stop-color="#dfb789"/><stop offset="1" stop-color="#ac7c55"/></linearGradient>
 <linearGradient id="glass" x2="1" y2="1"><stop stop-color="#c2e3e4" stop-opacity=".2"/><stop offset="1" stop-color="#80c0cc" stop-opacity=".06"/></linearGradient>
 <radialGradient id="vignette"><stop offset=".4" stop-color="#071320" stop-opacity="0"/><stop offset="1" stop-color="#071320" stop-opacity=".55"/></radialGradient>
 <clipPath id="game-crop"><path d="M4 1L202-9L199 94L28 101Z"/></clipPath>
 <clipPath id="dev-face-crop"><ellipse cx="361" cy="366" rx="47" ry="57"/></clipPath>
</defs>
<rect width="1280" height="720" fill="url(#wall)"/>
<rect y="530" width="1280" height="190" fill="url(#floor)"/>
<g fill="url(#sky)" stroke="#162d3b" stroke-width="10">
 <rect x="62" y="120" width="640" height="290" rx="4"/><rect x="929" y="136" width="275" height="205" rx="4"/>
</g>
<g fill="#527988" opacity=".43">
 <path d="M68 405V294H99V247H143V279H187V219H229V331H268V265H321V405ZM352 405V292H389V203H431V307H475V259H519V188H559V286H600V235H662V405Z"/>
 <path d="M935 335V252H959V213H985V250H1021V180H1057V264H1096V210H1132V273H1169V233H1197V335Z"/>
</g>
<g stroke="#fff4d9" stroke-width="6" opacity=".65"><path d="M276 125V405M491 125V405M64 258H699M1066 138V336"/></g>
<path d="M85 411L587 720H950L425 411Z" fill="#ffc989" opacity=".055"/>
<path d="M0 609H1280M0 668H1280M770 531L1080 720M180 531L5 720" stroke="#a8c3c9" stroke-width="2" opacity=".08"/>
<g fill="#f4d9b5" opacity=".9"><rect x="157" y="78" width="247" height="5" rx="2"/><rect x="844" y="79" width="281" height="5" rx="2"/></g>
<path d="M280 54V78M980 54V79" stroke="#0f2533" stroke-width="4"/>
<g id="boss-area">
 <path d="M834 119H1252V594H834Z" fill="url(#glass)" stroke="#173644" stroke-width="8"/>
 <path d="M861 134L1240 510M930 134L1240 437" stroke="#cee9e9" stroke-width="9" opacity=".07"/>
 <path d="M847 578H1239M844 355H1240" stroke="#90bcc5" stroke-width="2" opacity=".25"/>
 <rect x="816" y="377" width="17" height="48" rx="6" fill="#b9d7d9"/>
 <ellipse cx="1060" cy="595" rx="123" ry="14" fill="#06141d" opacity=".28"/>
 <g fill="#253c4c" stroke="#132b39" stroke-width="5"><rect x="1022" y="341" width="104" height="159" rx="28"/><rect x="1008" y="487" width="128" height="22" rx="10"/><path d="M1068 509V582M1005 592L1068 575L1131 592" fill="none" stroke-width="9"/></g>
 <g id="boss" transform="translate(1070 425)">
  <path d="M-43 25Q0 42 44 24L49 92H-42Z" fill="#142f42"/>
  <path d="M-42-57Q-62-114-32-142Q-2-171 30-142Q63-109 45-50Z" fill="#272834"/>
  <ellipse cx="48" cy="-129" rx="20" ry="27" fill="#272834"/>
  <path d="M-32-52Q0-73 32-52L52 61H-52Z" fill="#284d65" stroke="#123143" stroke-width="3"/>
  <path d="M-18-55L-3-10L21-55" fill="#e9e3dc"/><path d="M-26-57L-42-20L-17-11L-29 24M26-57L43-20L17-11L30 24" fill="#355e76" stroke="#18384a" stroke-width="2"/>
  <rect x="-10" y="-72" width="20" height="23" rx="7" fill="#dba57f"/>
  <g id="boss-head">
   <ellipse cy="-110" rx="39" ry="47" fill="#edbc96" stroke="#493847" stroke-width="2.5"/>
   <path d="M-38-112Q-53-161-6-165Q29-166 39-122Q16-118-3-145Q-17-117-38-112Z" fill="#272834"/>
   <g fill="#fff8ee"><ellipse cx="-15" cy="-111" rx="9" ry="7"/><ellipse cx="15" cy="-111" rx="9" ry="7"/></g>
   <g id="boss-pupils" fill="#213d49"><circle cx="-18" cy="-111" r="3.8"/><circle cx="12" cy="-111" r="3.8"/></g>
   <path id="boss-brows" d="M-26-124Q-17-130-7-124M6-124Q15-129 25-125" fill="none" stroke="#272834" stroke-width="3.5" stroke-linecap="round"/>
   <path d="M-2-109L-5-96L3-94" fill="none" stroke="#bd886a" stroke-width="2"/>
   <path id="boss-smirk" d="M-13-82Q1-74 16-87" fill="none" stroke="#a0545f" stroke-width="3.5" stroke-linecap="round"/>
   <ellipse id="boss-mouth" cy="-83" rx="9" ry="5" fill="#803f49" opacity="0"/>
   <circle cx="-39" cy="-91" r="4" fill="#e9b96a"/><circle cx="39" cy="-91" r="4" fill="#e9b96a"/>
  </g>
 </g>
 <path id="boss-arm" d="M1100 383Q1142 415 1129 438" fill="none" stroke="#284d65" stroke-width="23" stroke-linecap="round"/>
 <circle id="boss-hand" cx="1129" cy="438" r="11" fill="#edbc96"/>
 <g><path d="M899 458H1232L1247 480H880Z" fill="url(#desk)" stroke="#3b4a4f" stroke-width="3"/><path d="M900 480V582M1225 480V581" stroke="#18333f" stroke-width="12"/><rect x="927" y="498" width="231" height="58" rx="5" fill="#294656"/><path d="M1027 530H1050" stroke="#7a929b" stroke-width="5"/></g>
 <g transform="translate(902 400)"><path d="M0 0H100L114 61H14Z" fill="#173243" stroke="#4a6c7a" stroke-width="3"/><path d="M8 7H93L101 47H19Z" fill="#2e6174"/><path d="M22 16H77M26 24H68M28 32H80" stroke="#7dbbc7" stroke-width="3" opacity=".5"/><path d="M8 62H127L113 70H16Z" fill="#547784"/></g>
 <g transform="translate(1083 451)"><path d="M0 0H92L102 22H-11Z" fill="#18333f" stroke="#77939e" stroke-width="2"/><g fill="#77939e">${Array.from({ length: 9 }, (_, i) => `<rect x="${38 + i % 3 * 10}" y="${6 + Math.floor(i / 3) * 5}" width="6" height="3" rx="1"/>`).join("")}</g></g>
 <path id="boss-cord" d="M1135 460q-24-22-11-10t-6-15" fill="none" stroke="#0f2735" stroke-width="4"/>
 <g transform="translate(1123 440)"><g id="boss-phone" transform="rotate(-4)"><path d="M-34-1Q0-17 34-1L29 12Q0 0-29 12Z" fill="#193443" stroke="#6c919f" stroke-width="2"/></g></g>
</g>
<g transform="translate(761 562)"><rect x="-30" y="-27" width="60" height="55" rx="6" fill="#b09078"/><path d="M0-24V-151M0-58Q-64-73-53-100Q-10-106 0-58M0-96Q55-126 51-147Q13-151 0-96M0-129Q-38-139-34-165Q-8-175 0-129" fill="#2c7275" stroke="#1b505a" stroke-width="4"/></g>
<ellipse cx="391" cy="653" rx="231" ry="23" fill="#07131e" opacity=".4"/>
<g id="chair" fill="#294a5c" stroke="#112b3b" stroke-width="5">
 <rect x="284" y="407" width="131" height="190" rx="35"/><path d="M292 419Q339 400 397 419" fill="none" stroke="#4c7484" stroke-width="8"/>
 <rect x="267" y="581" width="177" height="28" rx="12"/><path d="M352 609V649M282 658L352 643L423 658" fill="none" stroke-width="11"/><circle cx="281" cy="661" r="10"/><circle cx="423" cy="661" r="10"/>
</g>
</svg>
<img id="comic-impact" src="assets/burst.png" alt="" style="position:absolute;left:207px;top:219px;width:310px;height:310px;opacity:0">
<svg viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg" style="position:absolute;inset:0;width:1280px;height:720px;display:block">
<g id="developer">
 <path d="M347 545Q417 548 448 579L518 610L499 630L423 607L352 601Z" fill="#233748" stroke="#122737" stroke-width="3"/>
 <path d="M352 565L397 583L374 641L336 646L326 631Z" fill="#263f50" stroke="#142b3b" stroke-width="3"/>
 <path d="M493 616L522 628Q535 645 507 649L477 640Z" fill="#e1d8c5" stroke="#142b3b" stroke-width="3"/><path d="M337 637L375 639Q391 656 363 662L319 656Z" fill="#e1d8c5" stroke="#142b3b" stroke-width="3"/>
 <path d="M324 424Q365 407 402 433L437 557Q382 584 311 558Z" fill="#428c91" stroke="#183e4c" stroke-width="4"/>
 <path d="M348 423L366 451L383 424" fill="#d5ede7"/><path d="M365 452L381 552" stroke="#82b7b4" stroke-width="3"/>
 <rect x="348" y="405" width="27" height="29" rx="9" fill="#b98265"/>
 <g id="dev-head">
  <ellipse id="dev-face" cx="361" cy="366" rx="47" ry="57" fill="#d79a72" stroke="#433744" stroke-width="3"/>
  <path id="dev-hair" d="M316 361Q300 306 341 300L350 289L365 301Q419 294 409 353L393 346L381 324Q357 349 322 340Z" fill="#202c38"/>
  <g id="dev-face-details" clip-path="url(#dev-face-crop)">
  <g id="dev-eyes" fill="#fff8ee"><ellipse cx="344" cy="366" rx="10" ry="8"/><ellipse cx="380" cy="366" rx="10" ry="8"/></g>
  <g id="dev-pupils" fill="#213743"><circle cx="347" cy="367" r="4"/><circle cx="383" cy="367" r="4"/></g>
  <path id="dev-brows" d="M332 350Q344 345 354 350M370 350Q382 345 392 351" fill="none" stroke="#202c38" stroke-width="4" stroke-linecap="round"/>
  <path id="dev-nose" d="M362 368L358 386L366 388" fill="none" stroke="#a56d52" stroke-width="2.5"/>
  <path id="dev-smile" d="M338 397Q361 422 386 395Q360 406 338 397Z" fill="#fff3df" stroke="#6f4142" stroke-width="2.5"/>
  <ellipse id="dev-gasp" cx="362" cy="404" rx="12" ry="17" fill="#633c42" stroke="#8f5553" stroke-width="2" opacity="0"/>
  <path id="dev-awkward" d="M341 404Q362 400 383 404" fill="none" stroke="#6f4142" stroke-width="3" opacity="0"/>
  </g>
  <path id="sweat" d="M414 337Q401 359 414 365Q427 359 414 337Z" fill="#9ae3ef" stroke="#daf7f7" stroke-width="2" opacity="0"/>
 </g>
 <path id="dev-left-arm" d="M323 446Q317 511 450 538" fill="none" stroke="#428c91" stroke-width="28" stroke-linecap="round"/>
 <path id="dev-right-arm" d="M396 448Q440 486 498 524" fill="none" stroke="#428c91" stroke-width="27" stroke-linecap="round"/>
 <ellipse id="dev-left-hand" cx="451" cy="536" rx="16" ry="11" fill="#d79a72"/>
 <ellipse id="dev-right-hand" cx="498" cy="524" rx="17" ry="11" fill="#d79a72"/>
</g>
<g id="dev-desk">
 <path d="M238 514L672 494L724 555L254 590L217 561Z" fill="url(#desk)" stroke="#324653" stroke-width="4"/>
 <path d="M256 589V666M679 558V652" stroke="#163544" stroke-width="17"/>
 <path d="M265 590L265 608L678 576L678 558" fill="#704f41" opacity=".75"/>
</g>
<g id="laptop" transform="translate(440 412)">
 <path d="M-6-5L208-17L219 104L23 119Z" fill="#152d3d" stroke="#78a3ad" stroke-width="4"/>
 <g clip-path="url(#game-crop)">
  <path d="M4 1L202-9L199 94L28 101Z" fill="#10203b"/>
  <g fill="#c2e9ee" opacity=".6">${Array.from({ length: 22 }, (_, i) => `<circle cx="${14 + i * 37 % 183}" cy="${8 + i * 23 % 84}" r="${i % 3 ? 1 : 1.7}"/>`).join("")}</g>
  <g id="enemies">${[0, 1, 2, 3].map((i) => `<g transform="translate(${42 + i * 42} ${21 + i % 2 * 8})"><path d="M-9 0L-5-6H5L9 0L5 6H-5Z" fill="${i % 2 ? "#ffa87d" : "#dd86ca"}"/><path d="M-4-1H-1M2-1H5" stroke="#142b3b" stroke-width="2"/></g>`).join("")}</g>
  <path id="game-shot" d="M114 70V45" stroke="#ffe595" stroke-width="3" stroke-linecap="round"/>
  <g transform="translate(112 78)"><g id="spaceship"><path d="M0-12L13 9L0 4L-13 9Z" fill="#78e3d4" stroke="#b8fff0" stroke-width="2"/><path d="M-4 10L0 20L4 10" fill="#ffb57a"/></g></g>
  <g transform="translate(113 23)"><g id="game-spark" opacity="0"><path d="M0-13L4-4L13 0L4 4L0 13L-4 4L-13 0L-4-4Z" fill="#fff1af"/></g></g>
 </g>
 <path d="M23 120L219 104L260 141L-4 159Z" fill="#60808d" stroke="#243e50" stroke-width="3"/>
 <g stroke="#173443" stroke-width="5" opacity=".72"><path d="M41 127L211 113M31 139L224 122M56 121L50 143M79 119L73 142M103 117L98 139M128 116L124 138M152 114L151 136M178 112L178 134M202 111L204 132"/></g>
 <path d="M116 143L161 139L178 149L127 153Z" fill="#95afb6"/>
</g>
<g id="typing-hands"><ellipse cx="489" cy="540" rx="17" ry="10" fill="#d79a72"/><ellipse cx="545" cy="528" rx="17" ry="10" fill="#d79a72"/></g>
<g transform="translate(619 500)">
 <ellipse cy="22" rx="34" ry="10" fill="#302d30" opacity=".25"/>
 <ellipse cy="17" rx="34" ry="8" fill="#e0d6c8"/>
 <g id="coffee">
 <path d="M-22-19H22L18 15Q0 29-18 15Z" fill="#fff1d9" stroke="#bca889" stroke-width="2"/>
 <path d="M22-12Q48-15 39 6Q34 15 19 8" fill="none" stroke="#fff1d9" stroke-width="8"/>
 <ellipse cy="-18" rx="22" ry="6" fill="#7c4c34" stroke="#f9e7c8" stroke-width="4"/>
 <g id="steam" fill="none" stroke="#f4e7cb" stroke-width="2.5" opacity=".55"><path d="M-9-26Q-18-37-8-48T-9-69"/><path d="M7-27Q17-40 5-51T9-76"/></g>
</g></g>
<g id="dev-phone-base" transform="translate(291 548)">
 <path d="M-34-7L25-12L47 13L-40 21Z" fill="#223d4b" stroke="#85a4af" stroke-width="2"/>
 <g fill="#aec0c6">${Array.from({ length: 9 }, (_, i) => `<rect x="${i % 3 * 10 - 1}" y="${Math.floor(i / 3) * 6 - 4}" width="6" height="4" rx="1" transform="rotate(-5)"/>`).join("")}</g>
 <circle id="phone-light" cx="-23" cy="5" r="4" fill="#ffa95f"/>
</g>
<path id="dev-cord" d="M277 552q-18 21-17 0t-7-20" fill="none" stroke="#112b3b" stroke-width="4"/>
<g transform="translate(285 535)"><g id="dev-receiver" transform="rotate(-5)"><path d="M-37-2Q0-17 37-2L32 12Q0 1-32 12Z" fill="#223d4b" stroke="#82a5af" stroke-width="2"/></g></g>
<rect width="1280" height="720" fill="url(#vignette)" pointer-events="none"/>
</svg>
</div>`;
  const visuals = custom.stage(world);
  return `<!doctype html><html><head><meta charset="utf-8"><title>Bandwidth</title>
<style>
html,body{margin:0;width:1280px;height:720px;overflow:hidden;background:#101e2a}
*{box-sizing:border-box}#main{position:relative;width:1280px;height:720px;overflow:hidden}
.dialogue{position:absolute;bottom:72px;width:1120px;left:80px;text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:39px;font-weight:700;line-height:1.25;color:#fff5df;text-shadow:0 2px 6px #06111f,0 1px 14px #06111f;z-index:210}
.dialogue span{display:inline-block;background:#0a172ce0;border:1px solid #c9b99966;padding:13px 27px;border-radius:13px}
#thought-caption{font-style:italic;color:#ffe2a0}
.letterbox{position:absolute;left:0;width:1280px;height:53px;background:#07121c;z-index:220;pointer-events:none}
</style></head><body>
<div id="main" data-composition-id="main" data-start="0" data-duration="${bandwidthDuration}" data-width="1280" data-height="720" data-fps="24">
${visuals}
<div id="boss-caption" class="dialogue clip" data-start="18.4" data-duration="3" data-track-index="210"><span>${escapeHtml(bossLine)}</span></div>
<div id="thought-caption" class="dialogue clip" data-start="24.2" data-duration="5.3" data-track-index="210"><span>${escapeHtml(thoughtLine)}</span></div>
<div class="letterbox" style="top:0"></div><div class="letterbox" style="bottom:0"></div>
${audioHtml}
</div>
<script src="lib/gsap.min.js"></script><script>
const tl=gsap.timeline({paused:true});
function shot(cx,cy,scale,start,duration=.55){
 const x=Math.max(1280-1280*scale,Math.min(0,640-cx*scale));
 const y=Math.max(720-720*scale,Math.min(0,360-cy*scale));
 tl.to("#camera",{x,y,scale,duration,ease:"power2.inOut"},start);
}
function pose(selector,from,to,start,duration,ease="power2.inOut"){
 tl.fromTo(selector,from,{...to,duration,ease,immediateRender:false},start);
}
function show(selector,start,end){
 gsap.set(selector,{autoAlpha:0});tl.set(selector,{autoAlpha:1},start);tl.set(selector,{autoAlpha:0},end);
}
gsap.set("#camera",{x:0,y:0,scale:1});
gsap.set("#boss-phone",{x:0,y:0,rotation:-4,svgOrigin:"0 0",smoothOrigin:false});
shot(640,370,1.06,0,3.4);
shot(468,416,1.55,3.5);
shot(427,403,1.85,8.5);
shot(1040,358,2.05,12.9);
shot(436,442,1.55,15.5,.3);
shot(1050,357,2.05,18,.35);
shot(368,384,2.13,21.2,.22);
shot(407,405,1.83,24.15,.45);
shot(640,365,1.03,29.6,.85);
shot(640,367,1.08,30.5,3.5);
pose("#dev-head",{y:0,rotation:0},{y:-2,rotation:3,svgOrigin:"361 415",repeat:13,yoyo:true},0,.5,"sine.inOut");
pose("#typing-hands",{y:0},{y:-3,repeat:95,yoyo:true},0,.11,"sine.inOut");
tl.set("#typing-hands",{opacity:0},8.7);
tl.set("#typing-hands",{opacity:1},13.4);
pose("#typing-hands",{y:0},{y:-3,repeat:27,yoyo:true},13.4,.11,"sine.inOut");
tl.set("#typing-hands",{opacity:0},16.6);
pose("#spaceship",{x:0},{x:49,repeat:14,yoyo:true},0,1.4,"sine.inOut");
pose("#enemies",{y:0},{y:8,x:-13,repeat:24,yoyo:true},0,.8,"sine.inOut");
pose("#game-shot",{y:0,opacity:1},{y:-74,opacity:.3,repeat:46},0,.45,"none");
pose("#game-spark",{opacity:0,scale:.4},{opacity:1,scale:1.3,svgOrigin:"0 0",repeat:13,yoyo:true},.65,1.5,"none");
pose("#steam",{y:0,opacity:.55},{y:-10,opacity:.2,repeat:33,yoyo:true},0,1,"sine.inOut");
pose("#dev-right-hand",{x:0,y:0},{x:121,y:-13},8.7,.4);
tl.to("#dev-right-arm",{attr:{d:"M396 448Q504 523 619 511"},duration:.4},8.7);
pose("#coffee",{x:0,y:0,rotation:0},{x:-238,y:-85,rotation:-13,svgOrigin:"0 0"},9.2,.7);
pose("#dev-right-hand",{x:121,y:-13},{x:-104,y:-100},9.2,.7);
tl.to("#dev-right-arm",{attr:{d:"M396 448Q447 450 394 424"},duration:.7},9.2);
tl.to("#dev-head",{rotation:-5,duration:.4,svgOrigin:"361 415"},9.6);
tl.to("#coffee",{x:0,y:0,rotation:0,duration:.65},12);
tl.to("#dev-right-hand",{x:0,y:0,duration:.65},12);
tl.to("#dev-right-arm",{attr:{d:"M396 448Q440 486 498 524"},duration:.65},12);
tl.to("#dev-head",{rotation:0,duration:.4},12.2);
pose("#boss-head",{rotation:0},{rotation:-6,svgOrigin:"0 -55"},13,.55);
pose("#boss-brows",{y:0},{y:-3,repeat:1,yoyo:true},13.8,.5);
tl.to("#boss-arm",{attr:{d:"M1100 383Q1138 363 1104 328"},duration:.55},15.15);
tl.to("#boss-hand",{x:-25,y:-110,duration:.55},15.15);
tl.to("#boss-phone",{x:-16,y:-113,rotation:82,duration:.55},15.15);
tl.to("#boss-cord",{attr:{d:"M1135 460Q1191 407 1110 338"},duration:.55},15.15);
pose("#dev-receiver",{rotation:-5},{rotation:2,repeat:8,yoyo:true,svgOrigin:"0 0"},16,.15,"none");
pose("#phone-light",{opacity:1},{opacity:.2,repeat:8,yoyo:true},16,.15,"none");
tl.to("#dev-left-arm",{attr:{d:"M323 446Q256 454 293 379"},duration:.55},17);
tl.to("#dev-left-hand",{x:-151,y:-158,duration:.55},17);
tl.to("#dev-receiver",{x:18,y:-165,rotation:80,duration:.55},17);
tl.to("#dev-cord",{attr:{d:"M277 552Q196 460 299 383"},duration:.55},17);
show("#boss-caption span",18.4,21.4);show("#thought-caption span",24.2,29.5);
show("#boss-mouth",18.5,${18.5 + bossDuration});
tl.set("#boss-smirk",{opacity:0},18.5);tl.set("#boss-smirk",{opacity:1},${18.5 + bossDuration});
tl.set("#dev-smile",{opacity:0},21.3);tl.set("#dev-gasp",{opacity:1},21.3);
tl.to("#dev-eyes",{scaleY:1.65,duration:.15,svgOrigin:"361 366"},21.3);
tl.to("#dev-pupils",{scale:.7,duration:.15,svgOrigin:"361 366"},21.3);
tl.to("#dev-brows",{y:-9,duration:.15},21.3);
pose("#comic-impact",{opacity:0,scale:.5},{opacity:.92,scale:1},21.28,.2,"back.out(2)");
tl.to("#comic-impact",{opacity:0,duration:.2},22.7);
pose("#dev-head",{y:0},{y:-8,repeat:1,yoyo:true},21.3,.11,"none");
pose("#sweat",{opacity:0,y:-10},{opacity:1,y:5},23.8,.7);
tl.set("#dev-gasp",{opacity:0},24.1);tl.set("#dev-awkward",{opacity:1},24.1);
tl.to("#dev-eyes",{scaleY:1,duration:.3},24.1);
tl.to("#dev-pupils",{x:-4,scale:1,duration:.3},24.1);
tl.to("#dev-brows",{y:-3,duration:.3},24.1);
tl.to("#boss-head",{rotation:0,duration:.45},29.8);
tl.to("#boss-pupils",{x:-2,duration:.35},30.1);
tl.to("#dev-head",{rotation:8,svgOrigin:"361 415",duration:.4},30);
tl.to("#dev-pupils",{x:5,duration:.4},30);
tl.to("#sweat",{opacity:0,duration:.45},32.5);
tl.to("#camera",{opacity:0,duration:.6},33.4);
${custom.script()}
tl.to({}, {duration:${bandwidthDuration},ease:"none"},0);
window.__timelines=window.__timelines||{};window.__timelines.main=tl;
</script></body></html>`;
}
