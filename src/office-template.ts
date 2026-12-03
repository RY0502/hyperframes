import { escapeHtml } from "./html.js";
import type { OfficeScene } from "./scene-schema.js";
import { compileOfficeActions, officeCounters } from "./office-actions.js";

interface OfficeStory {
  title: string;
  captions: Record<string, string>;
  voiceDuration: number;
  scene?: OfficeScene;
  duration?: number;
  fps?: number;
  captionHtml?: string;
  audioHtml?: string;
  visualEffects?: { before: string; after: string; script: string };
}

function employee(id: string, name: string, x: number, shirt: string, skin: string, hair: string, woman = false, glasses = false) {
  return `<g id="${id}" transform="translate(${x} 535)">
    <ellipse class="shadow" cy="8" rx="38" ry="8" fill="#192b49" opacity=".17"/>
    <g class="leg-left"><path d="M-15-39L-24-5L-9-3" fill="none" stroke="#304058" stroke-width="13" stroke-linecap="round"/><path d="M-25 1H-7" stroke="#202e46" stroke-width="10" stroke-linecap="round"/></g>
    <g class="leg-right"><path d="M15-39L24-5L9-3" fill="none" stroke="#304058" stroke-width="13" stroke-linecap="round"/><path d="M25 1H7" stroke="#202e46" stroke-width="10" stroke-linecap="round"/></g>
    <g class="upper-body">
      ${woman ? `<path d="M-29-150Q-32-179 0-179Q36-179 31-136L37-103L-29-106Z" fill="${hair}"/><ellipse cx="32" cy="-137" rx="13" ry="29" fill="${hair}"/>` : ""}
      <path d="M-17-109Q0-117 18-109L29-47Q0-35-29-47Z" fill="${shirt}" stroke="#263952" stroke-width="2.4"/>
      <path d="M-6-112L0-92L8-112" fill="#fff" opacity=".9"/>
      <path d="M0-94L3-57" stroke="#fff" stroke-width="2" opacity=".35"/>
      <rect x="-7" y="-122" width="14" height="19" rx="6" fill="${skin}"/>
      <g id="${id}-head" class="head">
        <circle cy="-143" r="26" fill="${skin}" stroke="#263952" stroke-width="2.4"/>
        ${woman
          ? `<path d="M-25-147Q-29-175-4-177Q21-180 27-154Q5-156-6-169Q-10-153-25-147Z" fill="${hair}"/>`
          : `<path d="M-25-148Q-28-175-5-173L4-179L9-171Q30-176 26-148L15-154L13-161Q-4-156-19-163L-19-149Z" fill="${hair}"/>`}
        <g transform="translate(-9 -143)"><ellipse class="eye" rx="5.6" ry="6.8" fill="#fff"/><circle class="pupil" cy="1" r="2.8" fill="#202c43"/></g>
        <g transform="translate(9 -143)"><ellipse class="eye" rx="5.6" ry="6.8" fill="#fff"/><circle class="pupil" cy="1" r="2.8" fill="#202c43"/></g>
        <path class="eyebrows" d="M-16-154Q-10-158-4-154M4-154Q10-158 16-154" fill="none" stroke="${hair}" stroke-width="2.5" stroke-linecap="round"/>
        ${glasses ? `<g fill="none" stroke="#283752" stroke-width="2.5"><rect x="-20" y="-151" width="17" height="15" rx="4"/><rect x="3" y="-151" width="17" height="15" rx="4"/><path d="M-3-145H3"/></g>` : ""}
        <path class="smile" d="M-7-128Q0-122 7-128" fill="none" stroke="#8c423d" stroke-width="2.4" stroke-linecap="round"/>
        <ellipse class="gasp" cy="-127" rx="6" ry="8" fill="#6a333a" opacity="0"/>
        <ellipse class="talking-mouth" cy="-128" rx="6" ry="4" fill="#893e46" opacity="0"/>
        <circle cx="-18" cy="-133" r="4" fill="#d87976" opacity=".35"/><circle cx="18" cy="-133" r="4" fill="#d87976" opacity=".35"/>
      </g>
      <path class="arm-left" d="M-24-97Q-44-71-17-48" fill="none" stroke="${shirt}" stroke-width="13" stroke-linecap="round"/>
      <path class="arm-right" d="M24-97Q45-71 17-48" fill="none" stroke="${shirt}" stroke-width="13" stroke-linecap="round"/>
      <ellipse class="hand-left" cx="-15" cy="-47" rx="8" ry="6" fill="${skin}"/>
      <ellipse class="hand-right" cx="15" cy="-47" rx="8" ry="6" fill="${skin}"/>
      <g id="${id}-laptop"><path d="M-38-81H33L29-43H-32Z" fill="#657c9b" stroke="#263952" stroke-width="3"/><path d="M-33-76H28L25-48H-28Z" fill="#9dc7df"/><path d="M-43-42H39L33-35H-36Z" fill="#dde7f3" stroke="#263952" stroke-width="2"/><circle cy="-62" r="4" fill="#eaf4fb"/></g>
      <g class="carried" opacity="0" transform="translate(38 -63) rotate(-12)"><rect x="-4" y="-15" width="32" height="43" rx="3" fill="#657c9b" stroke="#263952" stroke-width="2"/><circle cx="12" cy="6" r="3" fill="#eaf4fb"/></g>
      ${woman ? `<g id="phone-arm" opacity="0"><path d="M25-98Q49-117 27-139" fill="none" stroke="${shirt}" stroke-width="13" stroke-linecap="round"/><circle cx="28" cy="-139" r="7" fill="${skin}"/><g transform="translate(29 -144) rotate(9)"><rect x="-4" y="-20" width="15" height="34" rx="4" fill="#21324b" stroke="#162238" stroke-width="2"/><rect x="-1" y="-14" width="9" height="20" rx="1" fill="#94e5cb"/></g></g>` : ""}
      <rect x="-25" y="-26" width="50" height="17" rx="6" fill="#fff" stroke="${shirt}" stroke-width="1.5"/>
      <text y="-14" text-anchor="middle" fill="#263952" font-size="9" font-weight="800" letter-spacing="1">${name}</text>
    </g>
  </g>`;
}

function chair(x: number, color: string) {
  return `<g transform="translate(${x} 535)" fill="${color}" stroke="#71839a" stroke-width="2">
    <rect x="-34" y="-101" width="68" height="65" rx="17"/><rect x="-38" y="-39" width="76" height="13" rx="6"/>
    <path d="M0-26V8M-30 13L0 6L30 13" fill="none" stroke-width="5"/><circle cx="-28" cy="14" r="5"/><circle cx="28" cy="14" r="5"/>
  </g>`;
}

export function officeComedyHtml(story: OfficeStory): string {
  const duration = story.duration ?? 50;
  const surprise = story.scene?.actions.find((action) => action.type === "surprise");
  const phone = story.scene?.actions.find((action) => action.type === "phone");
  const captions = [
    ["intro", 0, 4], ["setup", 4, 5], ["idea", 9, 5], ["recruit-one", 14, 8],
    ["recruit-two", 22, 8], ["lonely", 30, 6], ["reveal", 36, 3], ["phone", 39, 7], ["ending", 46, 4],
  ] as const;
  const caption = (id: string, start: number, duration: number, index: number, text: string) =>
    `<div id="caption-${id}" class="caption clip ${id === "phone" ? "phone" : ""}" data-start="${start}" data-duration="${duration}" data-track-index="30"><span style="color:#a6b0bd;font-size:14px;letter-spacing:2px;margin-right:20px">${String(index + 1).padStart(2, "0")}</span>${escapeHtml(text)}</div>`;
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(story.title)}</title>
<style>
*{box-sizing:border-box}html,body{margin:0;width:1280px;height:720px;overflow:hidden;background:#eaf0f6}
body{font-family:Arial,Helvetica,sans-serif;color:#20304a}
#main{width:1280px;height:720px;position:relative;overflow:hidden;background:#edf3f8}
#camera{position:absolute;inset:0;transform-origin:640px 440px}
svg{display:block;width:1280px;height:720px}svg text{font-family:Arial,Helvetica,sans-serif}
.header{position:absolute;left:0;top:0;width:1280px;height:106px;background:#1e2d46;border-bottom:6px solid #ffc546;padding:13px 38px;z-index:10}
.eyebrow{font-size:12px;letter-spacing:3.3px;font-weight:800;color:#9eb2cc;margin-bottom:8px}
.title{font-size:34px;line-height:38px;letter-spacing:-.7px;font-weight:900;color:#fff;max-width:970px;white-space:nowrap;overflow:hidden}
.genre{position:absolute;right:35px;top:30px;background:#ffc546;color:#20304a;padding:10px 15px;border-radius:20px;font-size:12px;letter-spacing:1px;font-weight:900;transform:rotate(3deg)}
.caption{position:absolute;left:55px;top:636px;width:1170px;height:64px;background:#fff;border:2px solid #d5dfeb;border-radius:16px;box-shadow:0 6px 0 #dce5ef;z-index:30;display:flex;align-items:center;justify-content:center;text-align:center;padding:8px 26px;font-size:25px;line-height:29px;font-weight:800}
.caption.phone{font-size:25px;color:#6641a9;border-color:#c5afe9}
.counter{position:absolute;top:325px;width:102px;height:32px;border-radius:16px;background:#fff;box-shadow:0 3px 0 #ccd8e7;z-index:5;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:900}
.bubble{position:absolute;opacity:0;z-index:15;border:3px solid #243952;box-shadow:4px 5px 0 #24395218;background:#fff;border-radius:21px;padding:12px 19px;font-weight:900;font-size:24px;text-align:center}
.bubble:after{content:"";position:absolute;bottom:-13px;left:32px;border-top:13px solid #243952;border-right:15px solid transparent}
#beckon-one{left:150px;top:300px}#beckon-two{left:245px;top:300px}
#where{left:295px;top:280px;font-size:29px}
#phone-bubble{left:745px;top:122px;width:465px;font-size:25px;line-height:31px;background:#fff8df;border-color:#9c79d4}
#phone-bubble:after{left:40px;border-top-color:#9c79d4}
#idea{position:absolute;left:91px;top:240px;width:105px;height:100px;opacity:0;z-index:8}
#comic-burst{position:absolute;left:192px;top:225px;width:310px;height:310px;object-fit:contain;opacity:0;z-index:21}
#reaction-text{position:absolute;left:219px;top:320px;width:257px;opacity:0;z-index:22;color:#5d2d3e;text-align:center;font-size:42px;line-height:43px;font-weight:900;transform:rotate(-9deg)}
#transfer{position:absolute;left:851px;top:219px;opacity:0;z-index:8;color:#7041b5;background:#fff;border:3px solid #a68ad5;padding:8px 19px;border-radius:30px;font-size:22px;font-weight:900}
#ending{position:absolute;top:157px;left:240px;width:800px;background:#fff8e4;color:#263952;border:4px solid #ffc546;border-radius:21px;padding:17px 15px;text-align:center;font-size:31px;font-weight:900;opacity:0;z-index:18;box-shadow:0 7px 0 #21324b14}
.footer{position:absolute;left:43px;top:612px;font-size:11px;letter-spacing:1.9px;color:#6b7b90;font-weight:800}
</style></head><body>
<div id="main" data-composition-id="main" data-width="1280" data-height="720" data-duration="${duration}" data-fps="${story.fps ?? 24}">
${story.visualEffects?.before ?? ""}<div id="camera">
<svg class="clip" data-start="0" data-duration="${duration}" data-track-index="0" viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg">
<defs>
 <linearGradient id="wall" x2="0" y2="1"><stop stop-color="#f8fbff"/><stop offset="1" stop-color="#e2ecf6"/></linearGradient>
 <linearGradient id="floor" x2="0" y2="1"><stop stop-color="#d5e0ec"/><stop offset="1" stop-color="#edf2f7"/></linearGradient>
 <linearGradient id="glass" x2="1" y2="1"><stop stop-color="#c1deec"/><stop offset="1" stop-color="#e6f4f9"/></linearGradient>
</defs>
<rect width="1280" height="720" fill="url(#wall)"/><rect y="380" width="1280" height="340" fill="url(#floor)"/>
<path d="M0 380H1280M0 572H1280M640 380L640 720M225 380L35 720M1055 380L1245 720" fill="none" stroke="#c3d0df" stroke-width="2"/>
<g stroke="#9fb4ca" stroke-width="5" fill="url(#glass)">
 <rect x="61" y="130" width="250" height="110" rx="4"/><rect x="339" y="130" width="250" height="110" rx="4"/>
 <rect x="691" y="130" width="250" height="110" rx="4"/><rect x="969" y="130" width="250" height="110" rx="4"/>
</g>
<g fill="#9ab8cd" opacity=".42">
 <path d="M66 233V188H94V155H125V202H148V174H180V234ZM343 234V190H371V162H402V205H429V181H462V234ZM696 234V199H724V163H753V189H787V145H820V234ZM973 234V198H1001V169H1036V200H1074V158H1107V234Z"/>
</g>
<g stroke="#fff" stroke-width="5" opacity=".8"><path d="M187 133V238M464 133V238M817 133V238M1093 133V238M65 186H307M343 186H585M696 186H937M974 186H1215"/></g>
<rect x="600" y="141" width="80" height="104" rx="6" fill="#fff" stroke="#b2c2d4" stroke-width="2"/>
<text x="640" y="167" text-anchor="middle" font-size="10" font-weight="800" fill="#7d8ca0">Q4 GOAL</text>
<text x="640" y="190" text-anchor="middle" font-size="13" font-weight="900" fill="#263952">DO MORE</text>
<text x="640" y="209" text-anchor="middle" font-size="13" font-weight="900" fill="#263952">WITH LESS</text>
<path d="M617 224H663" stroke="#ffc546" stroke-width="5" stroke-linecap="round"/>
<g id="bay-a"><rect x="38" y="306" width="566" height="227" rx="12" fill="#d9e7f2" stroke="#b0c5d8" stroke-width="3"/><rect x="155" y="263" width="330" height="57" rx="13" fill="#358bb9"/><text x="320" y="300" text-anchor="middle" font-size="31" font-weight="900" fill="#fff" letter-spacing="3">PROJECT A</text><path d="M52 330H590" stroke="#eef6fc" stroke-width="4"/></g>
<g id="bay-b"><rect x="676" y="306" width="566" height="227" rx="12" fill="#e6def3" stroke="#c0b0d7" stroke-width="3"/><rect x="795" y="263" width="330" height="57" rx="13" fill="#8a60bd"/><text x="960" y="300" text-anchor="middle" font-size="31" font-weight="900" fill="#fff" letter-spacing="3">PROJECT B</text><path d="M690 330H1228" stroke="#f4effb" stroke-width="4"/></g>
<g id="chairs-a">${[145, 280, 415, 550].map((x) => chair(x, "#c2d4e5")).join("")}</g>
<g id="chairs-b">${[800, 970, 1135].map((x) => chair(x, "#d4c4e7")).join("")}</g>
<g id="desks"><path d="M65 505H594L580 516H70Z" fill="#8298b0"/><rect x="62" y="492" width="532" height="15" rx="5" fill="#faf7ec" stroke="#92a7bd" stroke-width="2"/><path d="M82 516V563M574 516V563" stroke="#8298b0" stroke-width="10" stroke-linecap="round"/>
<path d="M696 505H1219L1205 516H701Z" fill="#9483ac"/><rect x="694" y="492" width="525" height="15" rx="5" fill="#faf7ec" stroke="#b09cc6" stroke-width="2"/><path d="M714 516V563M1199 516V563" stroke="#9483ac" stroke-width="10" stroke-linecap="round"/></g>
${employee("maya", "MAYA", 145, "#8d62c5", "#e7ae89", "#2f2c49", true)}
${employee("ben", "BEN", 280, "#3288bb", "#b97653", "#273148")}
${employee("dev", "DEV", 415, "#e88460", "#dfa376", "#3c3031")}
${employee("sam", "SAM", 550, "#e9b348", "#edbc9a", "#80543b", false, true)}
<g id="aisle-arrow" opacity="0" fill="none" stroke="#8c6ab5" stroke-width="6" stroke-linecap="round" stroke-dasharray="10 13"><path d="M432 593H837"/><path d="M817 575L839 593L817 611" stroke-dasharray="none"/></g>
</svg>
</div>
<div class="header"><div class="eyebrow">A VERY CORPORATE COMEDY</div><div class="title">${escapeHtml(story.title)}</div><div class="genre">${duration} SECONDS OF OFFICE LOGIC</div></div>
${(story.scene ? officeCounters(story.scene, duration) : [[0, 13.4, 4, 0], [13.4, 7.9, 3, 1], [21.3, 7.9, 2, 2], [29.2, 20.8, 1, 3]]).map(([start, duration, a, b], i) => `
<div id="count-a-${i}" class="counter clip" data-start="${start}" data-duration="${duration}" data-track-index="6" style="left:71px">TEAM: ${a}</div>
<div id="count-b-${i}" class="counter clip" data-start="${start}" data-duration="${duration}" data-track-index="6" style="left:1107px">TEAM: ${b}</div>`).join("")}
<div id="idea"><svg viewBox="0 0 105 100" style="width:105px;height:100px"><g stroke="#d3991c" stroke-width="4" stroke-linecap="round"><path d="M38 61C12 32 48 10 64 29C79 43 63 58 61 64" fill="#ffe17b"/><path d="M38 62H61V75H38Z" fill="#d8e0ec"/><path d="M42 81H57M50 4V12M13 21L20 27M83 20L76 27M6 48H17M84 48H95" fill="none"/></g></svg></div>
<div id="beckon-one" class="bubble">Psst. New project.</div><div id="beckon-two" class="bubble">You too. Bring the laptop.</div>
<div id="where" class="bubble">Guys...?</div>
<div id="phone-bubble" class="bubble">${phone?.type === "phone" ? escapeHtml(phone.text) : "Hi, HR department,<br>how can I get<br>more resources?"}</div>
<div id="transfer">TRANSFER +1</div>
<img id="comic-burst" class="clip" data-start="${surprise?.start ?? (story.scene ? 0 : 33.2)}" data-duration="${surprise?.duration ?? (story.scene ? duration : 2.8)}" data-track-index="20" src="assets/burst.png" alt="Comic surprise burst">
<div id="reaction-text">WAIT.<br>WHAT?!</div>
<div id="ending">PROJECT B: STILL &ldquo;UNDERSTAFFED&rdquo;.</div>
<div class="footer">ONE OFFICE. TWO BAYS. VERY CREATIVE RESOURCE PLANNING.</div>
${story.captionHtml ?? captions.map(([id, start, duration], index) => id === "lonely"
  ? caption(id, start, 1.7, index, story.captions[id]!) + caption("reaction", 31.7, 4.3, index, "Sam looks up. His team has left the chat.")
  : caption(id, start, duration, index, story.captions[id]!)).join("")}
${story.visualEffects?.after ?? ""}${story.audioHtml ?? `<audio id="music-main" class="clip" data-start="0" data-duration="38" data-track-index="40" src="assets/music.wav" data-media-start="0" data-volume="0.28" data-fade-in=".6" data-fade-out=".25"></audio>
<audio id="music-duck" class="clip" data-start="38" data-duration="8" data-track-index="40" src="assets/music.wav" data-media-start="38" data-volume=".055" data-fade-in=".15" data-fade-out=".15"></audio>
<audio id="music-outro" class="clip" data-start="46" data-duration="4" data-track-index="40" src="assets/music.wav" data-media-start="46" data-volume=".28" data-fade-in=".2" data-fade-out=".8"></audio>
<audio id="hr-line" class="clip" data-start="39" data-duration="${story.voiceDuration}" data-track-index="41" src="assets/voice.wav" data-volume="1" data-fade-in=".035" data-fade-out=".06"></audio>`}
<script src="lib/gsap.min.js"></script>
<script>
const tl=gsap.timeline({paused:true});
function typing(id,start,end){
 const repeats=Math.max(0,Math.floor((end-start-.06)/.13)-1);
 tl.fromTo("#"+id+" .hand-left",{y:0},{y:-3,duration:.13,repeat:repeats,yoyo:true,ease:"sine.inOut",immediateRender:false},start);
 tl.fromTo("#"+id+" .hand-right",{y:0},{y:-3,duration:.13,repeat:repeats,yoyo:true,ease:"sine.inOut",immediateRender:false},start+.06);
 tl.set(["#"+id+" .hand-left","#"+id+" .hand-right"],{y:0},end);
}
function walk(id,to,start,duration){
 tl.to("#"+id+"-laptop",{opacity:0,duration:.13},start);
 tl.to("#"+id+" .carried",{opacity:1,duration:.13},start);
 tl.to("#"+id,{y:590,duration:.35,ease:"power1.inOut"},start);
 tl.to("#"+id,{x:to,duration:duration-.65,ease:"power1.inOut"},start+.3);
 tl.to("#"+id,{y:535,duration:.35,ease:"power1.inOut"},start+duration-.35);
 const steps=Math.max(1,Math.floor((duration-.2)/.24)*2-1);
 tl.to("#"+id+" .upper-body",{y:-9,duration:.12,repeat:steps,yoyo:true,ease:"sine.inOut"},start+.05);
 tl.fromTo("#"+id+" .leg-left",{rotation:-13},{rotation:13,transformOrigin:"60% 0%",duration:.12,repeat:steps,yoyo:true,ease:"none",immediateRender:false},start);
 tl.fromTo("#"+id+" .leg-right",{rotation:13},{rotation:-13,transformOrigin:"40% 0%",duration:.12,repeat:steps,yoyo:true,ease:"none",immediateRender:false},start);
 tl.to("#"+id+" .upper-body",{y:0,duration:.15},start+duration-.15);
 tl.to(["#"+id+" .leg-left","#"+id+" .leg-right"],{rotation:0,duration:.1},start+duration-.1);
 tl.to("#"+id+" .carried",{opacity:0,duration:.1},start+duration-.1);
 tl.to("#"+id+"-laptop",{opacity:1,duration:.15},start+duration);
}
function pop(selector,start,end){
 tl.fromTo(selector,{opacity:0,scale:.4},{opacity:1,scale:1,duration:.35,ease:"back.out(2)"},start);
 tl.to(selector,{opacity:0,scale:.9,duration:.2},end-.2);
}
${story.scene ? compileOfficeActions(story.scene, story.voiceDuration, duration) : `for(const id of ["maya","ben","dev","sam"])typing(id,0,9);
typing("ben",9,18.4);typing("dev",9,26.2);typing("sam",9,31.5);
typing("maya",13.5,14.4);typing("maya",21.2,22.4);typing("maya",29,38);
typing("ben",21.5,50);typing("dev",29.4,50);
pop("#idea",9.1,11.3);
tl.to("#maya-head",{rotation:-13,transformOrigin:"50% 50%",duration:.25,yoyo:true,repeat:1},9.3);
walk("maya",800,11,2.4);
pop("#transfer",13.4,14.5);
walk("maya",170,14.8,2.4);
pop("#beckon-one",17.1,18.7);
tl.to("#maya .arm-right",{rotation:-32,transformOrigin:"20% 5%",duration:.2,yoyo:true,repeat:3},17.1);
walk("maya",800,18.5,2.4);walk("ben",970,18.85,2.4);
pop("#transfer",21.3,22.3);
walk("maya",312,22.5,2.4);
pop("#beckon-two",24.9,26.4);
tl.to("#maya .arm-right",{rotation:-32,transformOrigin:"20% 5%",duration:.2,yoyo:true,repeat:3},24.8);
walk("maya",800,26.4,2.4);walk("dev",1135,26.75,2.4);
pop("#transfer",29.2,30.2);
for(const start of [11.1,18.6,26.5]){tl.to("#aisle-arrow",{opacity:.8,duration:.2},start);tl.to("#aisle-arrow",{opacity:0,duration:.2},start+1.9);}
tl.to("#sam-laptop",{opacity:0,duration:.2},31.5);
tl.to("#sam .upper-body",{y:-26,duration:.45,ease:"back.out(1.7)"},31.7);
tl.to("#sam .leg-left path:first-child",{attr:{d:"M-15-65L-24-5L-9-3"},duration:.45},31.7);
tl.to("#sam .leg-right path:first-child",{attr:{d:"M15-65L24-5L9-3"},duration:.45},31.7);
tl.to("#sam-head",{rotation:-28,scaleX:.38,transformOrigin:"50% 50%",duration:.4},32.3);
pop("#where",32.1,33.5);
tl.to("#sam-head",{rotation:0,scaleX:1,duration:.3,ease:"back.out(2)"},33.4);
tl.to("#sam .eye",{scaleY:1.5,duration:.2},33.7);
tl.to("#sam .smile",{opacity:0,duration:.1},33.7);
tl.to("#sam .gasp",{opacity:1,duration:.1},33.7);
tl.to("#sam .eyebrows",{y:-5,duration:.2},33.7);
tl.to("#camera",{scale:1.18,x:85,y:-30,duration:.55,ease:"power2.inOut"},31.8);
pop("#comic-burst",33.2,36);pop("#reaction-text",33.3,36);
tl.to("#camera",{x:96,duration:.06,repeat:9,yoyo:true,ease:"none"},33.7);
tl.to("#camera",{scale:1,x:0,y:0,duration:.65,ease:"power2.inOut"},35.7);
tl.to("#sam .pupil",{attr:{cx:3},duration:.3},36.3);
tl.to("#sam-head",{rotation:12,transformOrigin:"50% 50%",duration:.3},36.3);
tl.to("#sam .arm-right",{rotation:-62,transformOrigin:"20% 5%",duration:.3},36.6);
tl.to("#bay-b",{opacity:.72,duration:.15,repeat:3,yoyo:true},36.3);
tl.to("#maya-laptop",{opacity:.35,duration:.25},38.7);
tl.to(["#maya .arm-right","#maya .hand-right"],{opacity:0,duration:.2},38.7);
tl.to("#phone-arm",{opacity:1,duration:.2},38.7);
pop("#phone-bubble",38.9,46);
tl.to("#maya .smile",{opacity:0,duration:.05},39);
tl.to("#maya .talking-mouth",{opacity:1,scaleY:.38,duration:.1,repeat:${Math.max(1, Math.floor(story.voiceDuration / 0.1) - 1)},yoyo:true,ease:"none"},39);
tl.to("#maya .talking-mouth",{opacity:0,duration:.05},${39 + story.voiceDuration});
tl.to("#maya .smile",{opacity:1,duration:.05},${39 + story.voiceDuration});
pop("#ending",46,50);
tl.to("#sam-head",{rotation:-9,duration:.3,yoyo:true,repeat:3},46.2);
tl.to({}, {duration:50}, 0);`}
${story.visualEffects?.script ?? ""}window.__timelines=window.__timelines||{};window.__timelines.main=tl;
</script>
</div></body></html>`;
}
