import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { z } from "zod";
import { AppError } from "./errors.js";
import { gsapFile, Hyperframes } from "./hyperframes.js";
import { validateMedia } from "./media.js";
import type { Clip, Composition, NativeRequest, Output } from "./schema.js";
import { Store } from "./store.js";
import { escapeHtml, scriptJson } from "./html.js";
import { officeComedyHtml } from "./office-template.js";
import { buildCustomEffects, frozenAssetName } from "./effects.js";
export { escapeHtml } from "./html.js";

function timing(clip: { start: number; duration: number; track: number }, className = "clip") {
  return `class="${className}" data-start="${clip.start}" data-duration="${clip.duration}" data-track-index="${clip.track}"`;
}
function frameStyle(clip: Clip, composition: Composition) {
  return `position:absolute;left:${clip.x}px;top:${clip.y}px;width:${clip.width ?? composition.width}px;height:${clip.height ?? composition.height}px;z-index:${clip.track + 1};`;
}

export function compositionHtml(composition: Composition, assetNames: Map<string, string>): string {
  const custom = buildCustomEffects(composition, assetNames);
  const assetSrc = (id: string) => {
    const name = assetNames.get(id);
    if (!name) throw new Error(`Asset ${id} was not staged`);
    return `assets/${name}`;
  };
  const markup = composition.clips.map((clip) => {
    const frame = frameStyle(clip, composition);
    const motionId = `hf-${clip.id}-motion`;
    const mediaStyle = `width:100%;height:100%;object-fit:${clip.fit};`;
    if (clip.type === "image" || clip.type === "video") {
      const tag = clip.type === "image" ? "img" : "video";
      const attributes = clip.type === "video"
        ? `playsinline ${clip.includeAudio ? 'data-has-audio="true"' : "muted"} data-media-start="${clip.sourceStart}" data-playback-rate="${clip.playbackRate}" data-volume="${clip.volume}"`
        : `alt=""`;
      const element = `<${tag} id="${clip.id}" ${timing(clip)} src="${assetSrc(clip.assetId)}" style="${mediaStyle}" ${attributes}></${tag}>`;
      if (custom.enabled) return `<div style="${frame}">${custom.clip(clip, `<div id="${motionId}" style="position:relative;width:100%;height:100%">${element}</div>`)}</div>`;
      return `<div style="${frame}" id="${motionId}">${element}</div>`;
    }
    const content = clip.type === "text"
      ? `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:${clip.align === "left" ? "flex-start" : clip.align === "right" ? "flex-end" : "center"};white-space:pre-wrap;font-family:'${clip.fontFamily}';font-weight:${clip.fontWeight};font-size:${clip.fontSize}px;color:${clip.color};text-align:${clip.align};${clip.background ? `background:${clip.background};` : ""}">${escapeHtml(clip.text)}</div>`
      : `<div style="width:100%;height:100%;background:${clip.color};border-radius:${clip.shape === "ellipse" ? "50%" : `${clip.borderRadius}px`};"></div>`;
    const inner = `<div id="${motionId}" style="width:100%;height:100%">${content}</div>`;
    return `<div id="${clip.id}" ${timing(clip)} style="${frame}">${custom.enabled ? custom.clip(clip, inner) : inner}</div>`;
  }).join("\n");
  const audio = composition.audio.map((clip) =>
    `<audio id="${clip.id}" ${timing(clip)} src="${assetSrc(clip.assetId)}" data-media-start="${clip.sourceStart}" data-playback-rate="${clip.playbackRate}" data-volume="${clip.volume}" data-fade-in="${clip.fadeIn}" data-fade-out="${clip.fadeOut}"></audio>`,
  ).join("\n");
  const animations = composition.clips.map((clip) => {
    const selector = `#hf-${clip.id}-motion`;
    const initial = { x: 0, y: 0, scale: 1, rotation: clip.rotation };
    const from = { ...initial };
    const to = { ...initial };
    switch (clip.motion) {
      case "slide-left": from.x = -composition.width; break;
      case "slide-right": from.x = composition.width; break;
      case "slide-up": from.y = -composition.height; break;
      case "slide-down": from.y = composition.height; break;
      case "zoom-in": from.scale = 0.5; break;
      case "zoom-out": from.scale = 1.5; break;
      case "ken-burns": to.scale = 1.15; to.x = -20; break;
      case "rotate": from.rotation -= 90; break;
    }
    const continuous = clip.motion === "ken-burns" || clip.motion === "rotate";
    const motionDuration = continuous ? clip.duration : Math.min(0.6, clip.duration);
    const fadeIn = clip.fadeIn || (clip.motion === "fade" ? Math.min(0.25, clip.duration / 2) : 0);
    const fadeOut = clip.fadeOut || (clip.motion === "fade" ? Math.min(0.25, clip.duration / 2) : 0);
    const steps = [
      `tl.fromTo(${scriptJson(selector)},${scriptJson(from)},${scriptJson({ ...to, duration: motionDuration, ease: continuous ? "none" : "power2.out", immediateRender: false })},${clip.start});`,
      `gsap.set(${scriptJson(selector)},${scriptJson({ ...from, opacity: fadeIn ? 0 : clip.opacity })});`,
    ];
    if (fadeIn) steps.push(`tl.fromTo(${scriptJson(selector)},{opacity:0},{opacity:${clip.opacity},duration:${fadeIn},immediateRender:false,ease:"none"},${clip.start});`);
    if (fadeOut) steps.push(`tl.fromTo(${scriptJson(selector)},{opacity:${clip.opacity}},{opacity:0,duration:${fadeOut},immediateRender:false,ease:"none"},${clip.start + clip.duration - fadeOut});`);
    return steps.join("\n");
  }).join("\n");
  if (composition.scene) {
    const phone = composition.scene.actions.find((action) => action.type === "phone");
    const voice = phone?.type === "phone" ? composition.audio.find((clip) => clip.id === phone.audioClipId) : undefined;
    const marker = "<!-- custom-effect-content -->";
    const [before = "", after = ""] = custom.enabled ? custom.stage(marker).split(marker) : [];
    return officeComedyHtml({
      title: composition.title, captions: {}, voiceDuration: voice?.duration ?? 0,
      scene: composition.scene, duration: composition.duration, fps: composition.fps, audioHtml: audio,
      captionHtml: composition.clips.map((clip) => clip.type === "text"
        ? `<div id="${clip.id}" ${timing(clip, "caption clip")} style="position:absolute;left:55px;top:636px;width:1170px;height:64px;z-index:30">${escapeHtml(clip.text)}</div>` : "").join("\n"),
      visualEffects: custom.enabled ? { before, after, script: custom.script() } : undefined,
    });
  }
  const background = `<div id="hf-background" style="position:absolute;inset:0;background:${composition.background};z-index:0"></div>`;
  const visuals = `${background}
${markup}`;
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(composition.title)}</title>
<style>html,body{margin:0;width:${composition.width}px;height:${composition.height}px;overflow:hidden}
#main{position:relative;width:100%;height:100%;overflow:hidden}
*{box-sizing:border-box}</style></head><body>
<div id="main" data-composition-id="main" data-start="0" data-duration="${composition.duration}" data-width="${composition.width}" data-height="${composition.height}" data-fps="${composition.fps}">
${custom.enabled ? `${background}\n${custom.stage(markup)}` : visuals}
${audio}
</div>
<script src="lib/gsap.min.js"></script>
<script>
const tl = gsap.timeline({paused:true});
${animations}
${custom.enabled ? `${custom.script()}\n` : ""}tl.to({}, {duration:${composition.duration}, ease:"none"}, 0);
window.__timelines = window.__timelines || {};
window.__timelines.main = tl;
</script></body></html>`;
}

export function validateOutput(output: Output, duration: number) {
  const start = output.start ?? 0;
  const end = output.end ?? duration;
  if (start >= end || end > duration) throw new AppError(422, "Output range must satisfy 0 <= start < end <= duration");
}

export class CompositionBuilder {
  constructor(private readonly store: Store, private readonly hyperframes: Hyperframes) {}
  private async prepare(directory: string) {
    await mkdir(join(directory, "assets"), { recursive: true });
    await mkdir(join(directory, "lib"), { recursive: true });
    await copyFile(gsapFile, join(directory, "lib/gsap.min.js"));
  }
  async build(composition: Composition, directory: string, signal?: AbortSignal, logPath?: string) {
    validateMedia(composition, this.store);
    await this.prepare(directory);
    const names = new Map<string, string>();
    const ids = new Set([...composition.clips, ...composition.audio].flatMap((clip) => "assetId" in clip ? [clip.assetId] : []));
    for (const id of ids) {
      const asset = this.store.getAsset(id);
      const name = `${id}${extname(asset.path)}`;
      names.set(id, name);
      await copyFile(asset.path, join(directory, "assets", name));
    }
    for (const effect of composition.effects ?? []) if (effect.preset === "freeze-frame" && effect.intensity > 0) {
      const clip = composition.clips.find((clip) => clip.id === effect.target);
      if (clip?.type === "video") await this.hyperframes.freezeFrame(
        this.store.getAsset(clip.assetId).path, join(directory, "assets", frozenAssetName(effect.id)),
        clip.sourceStart + (effect.start - clip.start) * clip.playbackRate, signal,
      );
    }
    await writeFile(join(directory, "index.html"), compositionHtml(composition, names));
    if (composition.scene) {
      const burst = join(directory, "assets", "burst.png");
      await this.hyperframes.imageBurst(burst, signal);
      await this.hyperframes.command([
        "media-treatment", "--file", "index.html", "--selector", "#comic-burst",
        "--grading", JSON.stringify({ effects: { halftone: 0.7, halftoneSize: 0.28, bloom: 0.12 } }), "--apply", "--json",
      ], { cwd: directory, signal, logPath });
    }
    for (const clip of composition.clips) {
      if (!("treatment" in clip) || !clip.treatment) continue;
      const treatment = structuredClone(clip.treatment);
      if (treatment.lut) {
        const lut = z.object({ assetId: z.uuid(), intensity: z.number().optional() }).parse(treatment.lut);
        const asset = this.store.getAsset(lut.assetId);
        const name = `${asset.id}.cube`;
        await copyFile(asset.path, join(directory, "assets", name));
        treatment.lut = { src: `assets/${name}`, intensity: lut.intensity ?? 1 };
      }
      await this.hyperframes.command([
        "media-treatment", "--file", "index.html", "--selector", `#${clip.id}`,
        "--grading", JSON.stringify(treatment), "--apply", "--json",
      ], { cwd: directory, signal, logPath });
    }
  }
  async native(request: NativeRequest, directory: string, signal?: AbortSignal, logPath?: string) {
    await this.prepare(directory);
    for (const [path, source] of Object.entries(request.files)) {
      const target = join(directory, path);
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, source);
    }
    for (const asset of request.assets) {
      await copyFile(this.store.getAsset(asset.assetId).path, join(directory, "assets", asset.name));
    }
    for (const item of request.registryItems) {
      await this.hyperframes.command(["add", item, "--dir", directory, "--no-clipboard", "--json"], { signal, logPath });
    }
  }
}
