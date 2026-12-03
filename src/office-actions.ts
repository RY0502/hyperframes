import { scriptJson } from "./html.js";
import { officeState, seats } from "./scenes.js";
import type { OfficeScene } from "./scene-schema.js";

export function officeCounters(scene: OfficeScene, duration: number) {
  const times = [...new Set([0, ...scene.actions.filter((action) => action.type === "move" || action.type === "escort").map((action) => action.start + action.duration)])].sort((a, b) => a - b);
  return times.map((time, index) => {
    const state = officeState(scene, time);
    const a = Object.values(state.locations).filter((bay) => bay === "A").length;
    return [time, (times[index + 1] ?? duration) - time, a, 4 - a];
  }).filter(([, length]) => length! > 0);
}
export function compileOfficeActions(scene: OfficeScene, voiceDuration: number, duration: number): string {
  const lines: string[] = [];
  for (const action of [...scene.actions].sort((a, b) => a.start - b.start)) {
    const id = action.actor, start = action.start, end = start + action.duration;
    const selector = (part = "") => scriptJson(`#${id}${part}`);
    switch (action.type) {
      case "work": lines.push(`typing(${scriptJson(id)},${start},${end});`); break;
      case "move":
      case "escort":
        lines.push(`walk(${scriptJson(id)},${seats[action.to][action.seat]},${start},${action.duration});`);
        if (action.type === "escort") lines.push(`walk(${scriptJson(action.companion)},${seats[action.to][action.companionSeat]},${start + 0.2},${action.duration - 0.2});`);
        lines.push(`tl.to("#aisle-arrow",{opacity:.8,duration:.15},${start});tl.to("#aisle-arrow",{opacity:0,duration:.15},${end - 0.15});`);
        break;
      case "idea": {
        const x = officeState(scene, start).positions[id] - 50;
        lines.push(`tl.set("#idea",{left:${x}},${start});pop("#idea",${start},${end});`);
        lines.push(`tl.to(${selector("-head")},{rotation:-13,transformOrigin:"50% 50%",duration:.25,yoyo:true,repeat:1},${start});`);
        break;
      }
      case "stand":
        lines.push(`tl.to(${selector("-laptop")},{opacity:0,duration:.15},${start});
tl.to(${selector(" .upper-body")},{y:-26,duration:${action.duration},ease:"back.out(1.7)"},${start});
tl.to(${selector(" .leg-left path:first-child")},{attr:{d:"M-15-65L-24-5L-9-3"},duration:${action.duration}},${start});
tl.to(${selector(" .leg-right path:first-child")},{attr:{d:"M15-65L24-5L9-3"},duration:${action.duration}},${start});`);
        break;
      case "look":
        if (action.target === "behind") {
          lines.push(`tl.to(${selector("-head")},{rotation:-28,scaleX:.38,transformOrigin:"50% 50%",duration:${action.duration / 3}},${start});
tl.to(${selector("-head")},{rotation:0,scaleX:1,duration:${action.duration / 3}},${end - action.duration / 3});pop("#where",${start},${end});`);
        } else {
          lines.push(`tl.to(${selector(" .pupil")},{attr:{cx:${action.target === "B" ? 3 : -3}},duration:.25},${start});
tl.to(${selector("-head")},{rotation:${action.target === "B" ? 12 : -12},transformOrigin:"50% 50%",duration:.25},${start});`);
        }
        break;
      case "surprise":
        lines.push(`tl.to(${selector(" .eye")},{scaleY:1.5,duration:.2},${start});
tl.to(${selector(" .smile")},{opacity:0,duration:.1},${start});
tl.to(${selector(" .gasp")},{opacity:1,duration:.1},${start});
tl.to(${selector(" .eyebrows")},{y:-5,duration:.2},${start});
tl.to("#camera",{scale:1.18,x:85,y:-30,duration:.3,ease:"power2.inOut"},${start});
pop("#comic-burst",${start},${end});pop("#reaction-text",${start},${end});
tl.to("#camera",{x:96,duration:.06,repeat:7,yoyo:true,ease:"none"},${start + 0.3});
tl.to("#camera",{scale:1,x:0,y:0,duration:.4,ease:"power2.inOut"},${end - 0.4});`);
        break;
      case "phone": {
        lines.push(`tl.to(["#maya .arm-right","#maya .hand-right"],{opacity:0,duration:.15},${start});
tl.to("#phone-arm",{opacity:1,duration:.15},${start});pop("#phone-bubble",${start},${end});
tl.to("#maya .smile",{opacity:0,duration:.05},${start});
tl.to("#maya .talking-mouth",{opacity:1,scaleY:.38,duration:.1,repeat:${Math.max(1, Math.floor(voiceDuration / 0.1) - 1)},yoyo:true,ease:"none"},${start});
tl.to("#maya .talking-mouth",{opacity:0,duration:.05},${start + voiceDuration});
tl.to("#maya .smile",{opacity:1,duration:.05},${start + voiceDuration});`);
        if (end < duration) lines.push(`tl.to("#phone-arm",{opacity:0,duration:${Math.min(0.15, duration - end)}},${end});
tl.to(["#maya .arm-right","#maya .hand-right"],{opacity:1,duration:${Math.min(0.15, duration - end)}},${end});`);
        if (duration - end >= 1) lines.push(`pop("#ending",${end},${duration});`);
        break;
      }
    }
  }
  lines.push(`tl.to({}, {duration:${duration}}, 0);`);
  return lines.join("\n");
}
