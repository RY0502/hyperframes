import type { Actor, Bay, OfficeAction, OfficeScene, SceneCheck } from "./scene-schema.js";
import type { Composition } from "./schema.js";

export const actors = ["maya", "ben", "dev", "sam"] as const;
export const seats = { A: [145, 280, 415, 550], B: [800, 970, 1135, 1200] } as const;
const initialSeats = { maya: 0, ben: 1, dev: 2, sam: 3 } as const;
export function participants(action: OfficeAction): Actor[] {
  return action.type === "escort" ? [action.actor, action.companion] : [action.actor];
}
export function officeState(scene: OfficeScene, time: number) {
  const locations: Record<Actor, Bay> = { maya: "A", ben: "A", dev: "A", sam: "A" };
  const positions: Record<Actor, number> = { maya: seats.A[initialSeats.maya], ben: seats.A[initialSeats.ben], dev: seats.A[initialSeats.dev], sam: seats.A[initialSeats.sam] };
  const standing = new Set<Actor>(), surprised = new Set<Actor>();
  for (const action of [...scene.actions].sort((a, b) => a.start + a.duration - b.start - b.duration)) {
    if (action.start + action.duration > time + 1e-6) continue;
    if (action.type === "move" || action.type === "escort") {
      locations[action.actor] = action.to;
      positions[action.actor] = seats[action.to][action.seat];
      standing.delete(action.actor);
      if (action.type === "escort") {
        locations[action.companion] = action.to;
        positions[action.companion] = seats[action.to][action.companionSeat];
        standing.delete(action.companion);
      }
    }
    if (action.type === "stand") standing.add(action.actor);
    if (action.type === "surprise") surprised.add(action.actor);
  }
  return { locations, positions, standing: [...standing], surprised: [...surprised] };
}
export function sceneIssues(scene: OfficeScene, duration: number, checks: SceneCheck[] = []): string[] {
  const issues: string[] = [];
  const ordered = [...scene.actions].sort((a, b) => a.start - b.start);
  for (const [index, action] of ordered.entries()) {
    if (action.start + action.duration > duration + 1e-6) issues.push(`Action ${index} extends past video duration`);
    if ((action.type === "move" || action.type === "escort") && action.duration < 1) issues.push("Walking needs at least one second");
    const minimum = action.type === "work" ? 0.25 : action.type === "idea" || action.type === "phone" ? 0.5 : action.type === "surprise" ? 1 : 0;
    if (action.duration < minimum) issues.push(`${action.type} requires at least ${minimum}s for its template animation`);
    if ((action.type === "move" || action.type === "escort") && action.to === "B" &&
        (action.seat === 3 || (action.type === "escort" && action.companionSeat === 3))) issues.push("office-v1 supplies only three usable seats in bay B (0, 1, 2)");
    if (action.type === "phone" && action.actor !== "maya") issues.push("office-v1 currently supplies Maya's phone gesture only");
    if (action.type === "phone" && scene.actions.filter((item) => item.type === "phone").length > 1) issues.push("office-v1 currently supports one phone call per scene");
    if (action.type === "escort" && (action.actor === action.companion || action.seat === action.companionSeat)) issues.push("Escort needs distinct actors and destination seats");
    const state = officeState(scene, action.start);
    if (action.type === "escort" && state.locations[action.actor] !== state.locations[action.companion]) issues.push("Escort actors must start in the same bay");
    if (action.type === "look" && action.target === "behind" && !state.standing.includes(action.actor)) issues.push(`${action.actor} must stand before looking behind`);
    for (const previous of ordered.slice(0, index)) {
      if (previous.start + previous.duration <= action.start + 1e-6) continue;
      const shared = participants(action).some((actor) => participants(previous).includes(actor));
      if (shared) issues.push(`Overlapping actions for ${action.actor} at ${action.start}s`);
      if ((action.type === "move" || action.type === "escort") && (previous.type === "move" || previous.type === "escort") && action.to === previous.to) {
        const destinations = [action.seat, ...(action.type === "escort" ? [action.companionSeat] : [])];
        if ([previous.seat, ...(previous.type === "escort" ? [previous.companionSeat] : [])].some((seat) => destinations.includes(seat))) {
          issues.push("Simultaneous transfers cannot reserve the same destination seat");
        }
      }
    }
    if (action.type === "move" || action.type === "escort") {
      const moving = participants(action);
      const destinations: number[] = [seats[action.to][action.seat], ...(action.type === "escort" ? [seats[action.to][action.companionSeat]] : [])];
      for (const actor of actors) if (!moving.includes(actor) && destinations.includes(state.positions[actor])) {
        issues.push(`Destination seat is occupied by ${actor}`);
      }
    }
  }
  for (const check of checks) {
    if (check.time >= duration) issues.push("Scene checks must be inside the video");
    if (scene.actions.some((action) => action.type === "surprise" && check.time >= action.start && check.time < action.start + action.duration)) {
      issues.push("Decoded scene-position checks must be outside camera reaction effects");
    }
    if (scene.actions.some((action) => ["move", "escort"].includes(action.type) && action.start < check.time && action.start + action.duration > check.time)) {
      issues.push(`Scene check at ${check.time}s falls during a transfer`);
    }
    const actual = officeState(scene, check.time);
    for (const actor of actors) {
      if (actual.locations[actor] !== check.locations[actor]) issues.push(`${actor} must be in bay ${check.locations[actor]} at ${check.time}s`);
      if (check.standing.includes(actor) && !actual.standing.includes(actor)) issues.push(`${actor} must be standing at ${check.time}s`);
      if (check.surprised.includes(actor) && !actual.surprised.includes(actor)) issues.push(`${actor} must be surprised at ${check.time}s`);
      if (check.surprised.includes(actor) && !actual.standing.includes(actor)) issues.push("Decoded surprised-mouth checks currently require a standing actor");
    }
  }
  return issues;
}

export function sceneRenderIssues(composition: Composition): string[] {
  if (!composition.scene) return [];
  const issues = sceneIssues(composition.scene, composition.duration);
  for (const action of composition.scene.actions) if (action.type === "phone") {
    const voice = composition.audio.find((clip) => clip.id === action.audioClipId);
    if (!voice || Math.abs(voice.start - action.start) > 1e-6 || voice.duration > action.duration) {
      const candidates = composition.audio.filter((clip) => Math.abs(clip.start - action.start) < 1e-6 && clip.duration <= action.duration);
      issues.push(`Phone action requires composition.audio[].id exactly "${action.audioClipId}", start=${action.start}, duration<=${action.duration}. ` +
        `Same-time audio currently has IDs ${JSON.stringify(candidates.map((clip) => clip.id))}; rename the voice audio clip ID, not the confirmed phone action or timings.`);
    }
  }
  if (composition.clips.some((clip) => clip.type !== "text" || !clip.id.startsWith("caption-"))) {
    issues.push("office-v1 supports only text captions with IDs starting caption-");
  }
  const captions = [...composition.clips].sort((a, b) => a.start - b.start);
  for (let index = 1; index < captions.length; index++) {
    const previous = captions[index - 1]!, next = captions[index]!;
    if (previous.start + previous.duration > next.start + 1e-6) {
      issues.push(`Office captions share one fixed caption area: "${previous.id}" ends at ${previous.start + previous.duration}s and overlaps "${next.id}" starting at ${next.start}s. Combine or retime captions; never alter confirmed actions/audio.`);
    }
  }
  return issues;
}
