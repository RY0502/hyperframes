import { escapeHtml, scriptJson } from "./html.js";
import type { Composition, Clip } from "./schema.js";
import type { CustomEffect, MotionEffect, OverlayEffect } from "./effects-schema.js";

type Vars = Record<string, unknown>;
export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
export const frozenAssetName = (id: string) => `hf-fx-${id}-freeze.png`;
// Public IDs cannot contain colons, so generated nodes cannot collide with clips or other effects.
const effectId = (effect: CustomEffect) => `hf-fx:${effect.id}`;
const select = (id: string) => `[id=${scriptJson(id)}]`;
const identity = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, rotationY: 0, skewY: 0, opacity: 1 };
const frame = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";

function tween(selector: string, from: Vars, to: Vars, start: number, duration: number, ease = "none") {
  const pose = (values: Vars) => {
    const { scale, ...rest } = values;
    return typeof scale === "number" ? { ...rest, scaleX: scale, scaleY: scale } : values;
  };
  return `tl.fromTo(${scriptJson(selector)},${scriptJson(pose(from))},${scriptJson({ ...pose(to), duration, ease, immediateRender: false })},${start});`;
}
function set(selector: string, values: Vars, time?: number) {
  return time === undefined ? `gsap.set(${scriptJson(selector)},${scriptJson(values)});`
    : `tl.set(${scriptJson(selector)},${scriptJson(values)},${time});`;
}
function visible(selector: string, effect: CustomEffect) {
  return [
    set(selector, { autoAlpha: 0 }),
    set(selector, { autoAlpha: 1 }, effect.start),
    set(selector, { autoAlpha: 0 }, effect.start + effect.duration),
  ].join("\n");
}
function polygon(cx: number, cy: number, outer: number, inner: number, spokes: number) {
  return Array.from({ length: spokes * 2 }, (_, index) => {
    const angle = index * Math.PI / spokes - Math.PI / 2, radius = index % 2 ? inner : outer;
    return `${cx + Math.cos(angle) * radius},${cy + Math.sin(angle) * radius}`;
  }).join(" ");
}

function overlay(effect: OverlayEffect, width: number, height: number) {
  const id = effectId(effect), selector = select(id), random = seededRandom(effect.seed);
  const unit = Math.min(width, height), strength = effect.intensity;
  const colors: Partial<Record<OverlayEffect["preset"], string>> = {
    lightning: "#b9e8ff", flash: "#ffffff", rain: "#b8ddff", snow: "#ffffff",
    clouds: "#ffffff", fog: "#e5edf5", smoke: "#82909f", hearts: "#ff5f87",
    "sweat-drop": "#55c8ff", "anger-symbol": "#ff455c",
  };
  const color = effect.color ?? colors[effect.preset] ?? "#ffd45b";
  const cx = (effect.position?.x ?? 0.5) * width, cy = (effect.position?.y ?? 0.45) * height;
  const markup: string[] = [], script: string[] = [visible(selector, effect)];
  const animate = (suffix: string, content: string, from: Vars, to: Vars, ease = "none", cycles = 1) => {
    const child = `${id}:${suffix}`;
    markup.push(`<g id="${child}">${content}</g>`);
    script.push(set(select(child), from), tween(select(child), from, { ...to, repeat: cycles - 1 }, effect.start, effect.duration / cycles, ease));
  };
  if (effect.preset === "flash") {
    markup.push(`<rect width="${width}" height="${height}" fill="${color}"/>`);
    script.push(tween(selector, { opacity: strength * 0.85 }, { opacity: 0 }, effect.start, effect.duration, "power2.out"));
  } else if (effect.preset === "lightning") {
    const points = Array.from({ length: 11 }, (_, i) => [
      cx + (i ? (random() - 0.5) * width * 0.22 : 0), i * height / 11,
    ]);
    const paths = [points, ...[3, 5, 7].map((index) => {
      const origin = points[index]!;
      return [origin, [origin[0]! + width * (random() - 0.5) * 0.4, origin[1]! + height * 0.12],
        [origin[0]! + width * (random() - 0.5) * 0.6, origin[1]! + height * 0.24]];
    })];
    paths.forEach((path, index) => {
      const d = path.map((point, i) => `${i ? "L" : "M"}${point.join(" ")}`).join("");
      const content = `<path d="${d}" fill="none" stroke="${color}" stroke-width="${unit * 0.025}" opacity=".28"/>
<path d="${d}" fill="none" stroke="${color}" stroke-width="${unit * 0.009}"/>
<path id="${id}:bolt-${index}" d="${d}" fill="none" stroke="#ffffff" stroke-width="${unit * 0.0035}" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/>`;
      animate(`branch-${index}`, content, { opacity: 0 }, { opacity: 0.4 + strength * 0.6 }, "power4.out");
      script.push(tween(select(`${id}:bolt-${index}`), { attr: { "stroke-dashoffset": 1 } }, { attr: { "stroke-dashoffset": 0 } }, effect.start, effect.duration * 0.35));
    });
    markup.push(`<rect id="${id}:flash" width="${width}" height="${height}" fill="#ffffff"/>`);
    script.push(tween(select(`${id}:flash`), { opacity: strength * 0.35 }, { opacity: 0 }, effect.start, effect.duration * 0.3));
  } else if (effect.preset === "electric-outline") {
    markup.push(`<rect x="5" y="5" width="${Math.max(1, width - 10)}" height="${Math.max(1, height - 10)}" rx="8" fill="none" stroke="${color}" stroke-width="${unit * 0.03}" opacity=".2"/>
<rect id="${id}:line" x="5" y="5" width="${Math.max(1, width - 10)}" height="${Math.max(1, height - 10)}" rx="8" fill="none" stroke="${color}" stroke-width="${unit * 0.008}" stroke-dasharray="17 6 3 6"/>`);
    script.push(tween(select(`${id}:line`), { attr: { "stroke-dashoffset": 0 }, opacity: 0.4 + strength * 0.6 },
      { attr: { "stroke-dashoffset": -160 }, opacity: 1 }, effect.start, effect.duration));
  } else if (effect.preset === "glowing-trail") {
    const d = `M${-width * 0.1} ${height * 0.7}Q${cx} ${-height * 0.25} ${width * 1.1} ${cy}`;
    markup.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${unit * 0.025}" opacity=".16"/>
<path id="${id}:trail" d="${d}" fill="none" stroke="${color}" stroke-width="${unit * 0.012}" stroke-linecap="round" pathLength="1" stroke-dasharray=".22 .78"/>`);
    script.push(tween(select(`${id}:trail`), { attr: { "stroke-dashoffset": 1 } }, { attr: { "stroke-dashoffset": -1 } }, effect.start, effect.duration));
  } else if (effect.preset === "surprise-burst") {
    animate("burst", `<polygon points="${polygon(cx, cy, unit * 0.4, unit * 0.23, 14)}" fill="${color}" stroke="#ffffff" stroke-width="3"/>`,
      { scale: 0.25, opacity: 0, svgOrigin: `${cx} ${cy}` },
      { scale: 1, opacity: 0.5 + strength * 0.5, svgOrigin: `${cx} ${cy}` }, "back.out(2)");
  } else if (effect.preset === "speed-lines") {
    for (let i = 0; i < effect.count; i++) {
      const angle = i * Math.PI * 2 / effect.count, inner = unit * (0.18 + random() * 0.2), outer = Math.max(width, height);
      animate(`line-${i}`, `<path d="M${cx + Math.cos(angle) * inner} ${cy + Math.sin(angle) * inner}L${cx + Math.cos(angle) * outer} ${cy + Math.sin(angle) * outer}" stroke="${color}" stroke-width="${1 + random() * unit * 0.016}" stroke-linecap="round"/>`,
        { opacity: 0.15 }, { opacity: 0.4 + strength * 0.6 });
    }
  } else if (["sweat-drop", "question-mark", "anger-symbol"].includes(effect.preset)) {
    const size = unit * 0.22, x = effect.position ? cx : width * 0.75, y = effect.position ? cy : height * 0.25;
    const drawing = effect.preset === "sweat-drop"
      ? `<path d="M0-1C-.15-.5-.65.05-.65.45A.65.65 0 0 0 .65.45C.65.05.15-.5 0-1Z" fill="${color}" stroke="#ffffff" stroke-width=".08"/>`
      : effect.preset === "question-mark"
        ? `<path d="M-.5-.5C-.5-1 .55-1 .55-.45C.55-.05 0-.1 0 .35" fill="none" stroke="${color}" stroke-width=".25" stroke-linecap="round"/><circle cy=".8" r=".14" fill="${color}"/>`
        : `<path d="M-.8-.8Q-.15-.8-.15-.15M.8-.8Q.15-.8.15-.15M-.8.8Q-.15.8-.15.15M.8.8Q.15.8.15.15" fill="none" stroke="${color}" stroke-width=".2" stroke-linecap="round"/>`;
    animate("symbol", `<g transform="translate(${x} ${y}) scale(${size / 2})">${drawing}</g>`,
      { y: -unit * 0.08, scale: 0.8, opacity: 0.4, svgOrigin: `${x} ${y}` },
      { y: unit * 0.04, scale: 1, opacity: 1, svgOrigin: `${x} ${y}` }, "sine.inOut");
  } else {
    const palette = [color, "#ff6d8d", "#55d9e8", "#a99bff", "#ffffff"];
    for (let i = 0; i < effect.count; i++) {
      const x = random() * width, y = random() * height;
      const radius = unit * (0.006 + random() * 0.012), tint = palette[i % palette.length]!;
      let drawing = `<circle r="${radius}" fill="${color}"/>`;
      let from: Vars = { x, y, opacity: 0.25 + strength * 0.65 };
      let to: Vars = { x: x + (random() - 0.5) * width * 0.2, y: y - height, opacity: 0 };
      let cycles = 1;
      switch (effect.preset) {
        case "rain":
          drawing = `<path d="M0 0L${-radius * 1.5} ${radius * 7}" stroke="${color}" stroke-width="${Math.max(1, radius * 0.3)}"/>`;
          from = { x, y: y - height, opacity: 0.25 + strength * 0.65 };
          to = { x: x - width * 0.2, y: y + height, opacity: 0.25 + strength * 0.65 };
          cycles = Math.min(20, Math.max(1, Math.ceil(effect.duration / 0.8)));
          break;
        case "snow":
          from = { x, y: y - height, opacity: 0.35 + strength * 0.6 };
          to = { x: x + width * 0.15, y: y + height, opacity: 0.35 + strength * 0.6 };
          cycles = Math.min(10, Math.max(1, Math.ceil(effect.duration / 4)));
          break;
        case "clouds":
        case "fog":
        case "smoke": {
          const fog = effect.preset === "fog", smoke = effect.preset === "smoke";
          const size = unit * (fog ? 0.22 : 0.09 + random() * 0.09);
          drawing = `<g fill="${color}"><ellipse rx="${size * 1.7}" ry="${size * 0.65}"/><circle cx="${-size * 0.6}" cy="${-size * 0.3}" r="${size * 0.7}"/><circle cy="${-size * 0.55}" r="${size * 0.85}"/></g>`;
          from = { x: smoke ? cx + (random() - 0.5) * unit * 0.2 : x - width * 0.2, y: smoke ? height : y, scale: 0.7, opacity: (fog ? 0.035 : 0.08) + strength * 0.09 };
          to = { x: x + width * 0.2, y: smoke ? -unit * 0.2 : y - unit * 0.05, scale: smoke ? 2 : 1.2, opacity: smoke ? 0 : (fog ? 0.035 : 0.08) + strength * 0.09 };
          break;
        }
        case "wind":
          drawing = `<path d="M0 0q${unit * 0.12} ${-unit * 0.08} ${unit * 0.25} 0t${unit * 0.2} 0" fill="none" stroke="${color}" stroke-width="${Math.max(1, radius * 0.4)}"/>`;
          from = { x: x - width, y, opacity: 0.15 + strength * 0.5 };
          to = { x: x + width, y: y - unit * 0.1, opacity: 0.15 + strength * 0.5 };
          break;
        case "confetti":
        case "leaves":
          drawing = effect.preset === "leaves"
            ? `<path d="M0 ${-radius * 2}Q${radius * 3} 0 0 ${radius * 2}Q${-radius * 3} 0 0 ${-radius * 2}" fill="${effect.color ?? "#c9873a"}"/>`
            : `<rect x="${-radius}" y="${-radius}" width="${radius * 2}" height="${radius * 3}" fill="${tint}"/>`;
          from = { x, y: y - height, rotation: random() * 360, opacity: 1 };
          to = { x: x + (random() - 0.5) * width * 0.5, y: y + height, rotation: random() * 720, opacity: 0.5 + strength * 0.5 };
          break;
        case "fireworks":
        case "sparks": {
          const angle = random() * Math.PI * 2, distance = unit * (0.15 + random() * 0.45);
          drawing = `<circle r="${radius * 0.7}" fill="${effect.preset === "fireworks" ? tint : color}"/>`;
          from = { x: cx, y: cy, scale: 1.5, opacity: 1 };
          to = { x: cx + Math.cos(angle) * distance, y: cy + Math.sin(angle) * distance + unit * 0.12, scale: 0.2, opacity: 0 };
          break;
        }
        case "bubbles":
          drawing = `<circle r="${radius * 2.5}" fill="none" stroke="${color}" stroke-width="1.5"/><circle cx="${-radius}" cy="${-radius}" r="${radius * 0.5}" fill="#ffffff"/>`;
          from = { x, y: height + y * 0.3, opacity: 0.35 + strength * 0.6 };
          to = { x: x + unit * 0.1, y: -radius * 4, opacity: 0.2 };
          break;
        case "hearts":
          drawing = `<path d="M0 1C-2-.2-1-2 0-1C1-2 2-.2 0 1Z" transform="scale(${radius * 1.4})" fill="${color}"/>`;
          from = { x, y: height + y * 0.3, opacity: 1, rotation: -12 };
          to = { x: x + unit * 0.12, y: -radius * 4, opacity: 0.3, rotation: 12 };
          break;
        case "glitter":
          drawing = `<polygon points="${polygon(0, 0, radius * 2, radius * 0.4, 4)}" fill="${tint}"/>`;
          from = { x, y, scale: 0.15, rotation: 0, opacity: 0.1 };
          to = { x, y: y - radius * 3, scale: 1, rotation: 90, opacity: 1, yoyo: true };
          cycles = Math.min(20, Math.max(2, Math.ceil(effect.duration * 3)));
          break;
        case "dust":
          from = { x, y, opacity: 0.15 + strength * 0.35 };
          to = { x: x + unit * 0.15, y: y - unit * 0.1, opacity: 0.1 };
          break;
        default: {
          throw new Error(`Unsupported overlay preset: ${effect.preset}`);
        }
      }
      animate(`particle-${i}`, drawing, from, to, "none", cycles);
    }
  }
  return {
    markup: `<svg id="${id}" data-custom-effect="${effect.preset}" aria-hidden="true" viewBox="0 0 ${width} ${height}" style="${frame}z-index:101;overflow:hidden;visibility:hidden" xmlns="http://www.w3.org/2000/svg">${markup.join("")}</svg>`,
    script: script.join("\n"),
  };
}

function motion(effect: MotionEffect, width: number, height: number) {
  const selector = select(effectId(effect)), intensity = effect.intensity, random = seededRandom(effect.seed);
  const initial = { ...identity, transformOrigin: "50% 50%", transformPerspective: 1000 };
  const steps: string[] = [set(selector, initial)];
  const sequence = (poses: Vars[], ease = "sine.inOut") => {
    let from: Vars = identity;
    poses.forEach((pose, index) => {
      const to = { ...identity, ...pose };
      steps.push(tween(selector, from, to, effect.start + index * effect.duration / poses.length, effect.duration / poses.length, ease));
      from = to;
    });
  };
  switch (effect.preset) {
    case "zoom":
    case "pan":
    case "whip-pan":
    case "track-region":
    case "push-in":
    case "pull-out": {
      let from = effect.from ?? { x: 0, y: 0, scale: effect.preset === "pull-out" ? 1 + intensity : 1 };
      let to = effect.to ?? { x: effect.preset === "whip-pan" ? -width * 0.25 : 0, y: 0, scale: effect.preset === "pull-out" ? 1 : 1 + intensity * 0.6 };
      if (effect.preset === "track-region" && effect.region) {
        const region = effect.region, scale = Math.min(width / region.width, height / region.height);
        to = { x: (width / 2 - region.x - region.width / 2) * scale, y: (height / 2 - region.y - region.height / 2) * scale, scale };
      }
      if (effect.preset === "whip-pan" && !effect.from) from = { x: width * 0.25, y: 0, scale: 1.15 };
      steps.push(tween(selector, { ...identity, ...from }, { ...identity, ...to }, effect.start, effect.duration,
        effect.preset === "whip-pan" ? "expo.inOut" : "sine.inOut"));
      break;
    }
    case "shake": {
      const count = Math.min(120, Math.max(2, Math.ceil(effect.duration * 24)));
      sequence(Array.from({ length: count }, (_, index) => index === count - 1 ? identity : ({
        x: (random() - 0.5) * width * 0.035 * intensity,
        y: (random() - 0.5) * height * 0.035 * intensity,
        rotation: (random() - 0.5) * 2 * intensity,
      })), "none");
      break;
    }
    case "float": sequence([{ y: -height * 0.05 * intensity }, { y: height * 0.025 * intensity }, identity]); break;
    case "bounce": sequence([{ y: -height * 0.16 * intensity }, identity, { y: -height * 0.07 * intensity }, identity], "power2.inOut"); break;
    case "spin": sequence([{ rotation: 360 }], "none"); break;
    case "flip": sequence([{ rotationY: 180 }, { rotationY: 360 }], "power1.inOut"); break;
    case "swing": sequence([{ rotation: -18 * intensity }, { rotation: 18 * intensity }, identity]); break;
    case "elastic":
      steps.push(tween(selector, { ...identity, scale: 0.35, opacity: 0 }, identity, effect.start, effect.duration, "elastic.out(1,0.35)"));
      break;
    case "page-turn": sequence([{ rotationY: -82, skewY: -8 }, { rotationY: 0, skewY: 0 }]); break;
    case "squash-stretch": sequence([{ scaleX: 1 + intensity * 0.35, scaleY: 1 - intensity * 0.25 }, { scaleX: 1 - intensity * 0.2, scaleY: 1 + intensity * 0.3 }, identity]); break;
    case "photo-stack":
    case "freeze-frame": break;
    default: {
      const never: never = effect.preset;
      throw new Error(`Unsupported motion preset: ${never}`);
    }
  }
  steps.push(set(selector, identity, effect.start + effect.duration));
  return steps.join("\n");
}

export function buildCustomEffects(composition: Composition, assetNames: Map<string, string>) {
  const effects = (composition.effects ?? []).filter((effect) => effect.intensity > 0), scripts: string[] = [];
  const source = (clip: Clip) => {
    if (!("assetId" in clip)) throw new Error(`${clip.id}: expected a media clip`);
    const name = assetNames.get(clip.assetId);
    if (!name) throw new Error(`${clip.id}: effect source asset was not staged`);
    return `assets/${escapeHtml(name)}`;
  };
  const decorate = (content: string, target?: Clip): string => {
    const width = target?.width ?? composition.width, height = target?.height ?? composition.height;
    const selected = effects.filter((effect) => effect.target === target?.id);
    for (const effect of selected) {
      if ("count" in effect) {
        const result = overlay(effect, width, height);
        content += result.markup;
        scripts.push(result.script);
      } else if (effect.preset === "photo-stack" || effect.preset === "freeze-frame") {
        if (!target) throw new Error(`${effect.id}: missing effect target`);
        const id = `${effectId(effect)}:poster`;
        const src = effect.preset === "freeze-frame" && target.type === "video" ? `assets/${frozenAssetName(effect.id)}` : source(target);
        const copies = effect.preset === "photo-stack"
          ? [-1, 1].map((side) => {
            const copyId = `${id}:copy-${side < 0 ? "left" : "right"}`;
            scripts.push(tween(select(copyId), { x: 0, y: 0, rotation: 0 },
              { x: side * width * 0.04 * effect.intensity, y: height * 0.04 * effect.intensity, rotation: side * 10 * effect.intensity },
              effect.start, Math.min(0.35, effect.duration), "power2.out"));
            return `<img id="${copyId}" alt="" src="${src}" style="${frame}object-fit:${target.fit};border:3px solid white;box-shadow:0 3px 8px #0005">`;
          }).join("")
          : `<img alt="" src="${src}" style="${frame}object-fit:${target.fit}">`;
        const layer = `<div id="${id}" data-custom-effect="${effect.preset}" style="${frame}visibility:hidden;z-index:${effect.preset === "freeze-frame" ? 100 : -1}">${copies}</div>`;
        content = effect.preset === "photo-stack" ? layer + content : content + layer;
        scripts.push(visible(select(id), effect));
      }
    }
    for (const effect of [...selected].reverse()) if (!("count" in effect)) {
      content = `<div id="${effectId(effect)}" data-custom-effect="${effect.preset}" style="${frame}isolation:isolate">${content}</div>`;
      scripts.push(motion(effect, width, height));
    }
    return content;
  };
  return {
    enabled: effects.length > 0,
    clip: (clip: Clip, content: string) => decorate(content, clip),
    stage: (content: string) => decorate(content),
    script: () => scripts.join("\n"),
  };
}
