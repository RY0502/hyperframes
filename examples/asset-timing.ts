import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../src/config.js";
import { runCommand } from "../src/process.js";

export const assetNames = ["mountains", "ocean", "city", "soundtrack"] as const;
export type AssetName = typeof assetNames[number];
export const assetTimingScenes = [
  { image: "mountains", start: 0, duration: 3, audioStart: 0.25, audioDuration: 2.5, sourceStart: 6.25 },
  { image: "ocean", start: 3, duration: 4, audioStart: 3.25, audioDuration: 3.5, sourceStart: 0.5 },
  { image: "city", start: 7, duration: 5, audioStart: 7.25, audioDuration: 4.5, sourceStart: 13.125 },
  { image: "mountains", start: 12, duration: 3, audioStart: 12.5, audioDuration: 2, sourceStart: 9.5 },
] as const;
export const timingVideo = { width: 640, height: 360, fps: 24, duration: 15, volume: 0.65 };

export function assetTimingPrompt(): string {
  return `Make a 15-second, 640x360, 24 FPS video using ONLY the four uploaded assets.
Identify each asset by its uploaded filename: mountains.png, ocean.png, city.png, soundtrack.mp3.
Show mountains.png full-screen from video time 0 up to 3 seconds (3 seconds).
Show ocean.png full-screen from 3 up to 7 seconds (4 seconds).
Show city.png full-screen from 7 up to 12 seconds (5 seconds).
Show the SAME mountains.png again from 12 up to 15 seconds (3 seconds).
Use hard cuts: no transitions, fades, motion, crops, filters, text, shapes or extra visuals.
Keep all images unchanged and fully visible. Exactly four image clips, with no overlaps or gaps.

Use ONLY soundtrack.mp3 for background audio, at normal speed and volume 0.65.
During the first mountain scene, play source audio 6.25 up to 8.75 seconds
at VIDEO time 0.25 up to 2.75 seconds (2.5 seconds).
During the ocean scene, play source audio 0.5 up to 4 seconds
at VIDEO time 3.25 up to 6.75 seconds (3.5 seconds).
During the city scene, play source audio 13.125 up to 17.625 seconds
at VIDEO time 7.25 up to 11.75 seconds (4.5 seconds).
During the final mountain scene, play source audio 9.5 up to 11.5 seconds
at VIDEO time 12.5 up to 14.5 seconds (2 seconds).
Exactly four audio clips. No audio anywhere outside these four video-time windows.
Do not loop the soundtrack, add fades or narration, or generate images/audio.
Source time is a position in the original MP3; video time is a position in the finished video.
Use the exact asset UUIDs from the supplied asset metadata, reusing the mountain UUID.
Choose a short title. Return your plan in the director's required JSON format.`;
}

function illustration(name: Exclude<AssetName, "soundtrack">): Buffer {
  const { width, height } = timingVideo;
  const pixels = Buffer.alloc(width * height * 3);
  type Color = readonly [number, number, number];
  const pixel = (x: number, y: number, color: Color) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const offset = (Math.floor(y) * width + Math.floor(x)) * 3;
    pixels[offset] = color[0]; pixels[offset + 1] = color[1]; pixels[offset + 2] = color[2];
  };
  const rectangle = (x: number, y: number, w: number, h: number, color: Color) => {
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) pixel(col, row, color);
  };
  const circle = (cx: number, cy: number, radius: number, color: Color) => {
    for (let y = cy - radius; y <= cy + radius; y++) for (let x = cx - radius; x <= cx + radius; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) pixel(x, y, color);
    }
  };
  const triangle = (left: number, right: number, base: number, topX: number, topY: number, color: Color) => {
    for (let y = topY; y <= base; y++) {
      const fraction = (y - topY) / (base - topY);
      const a = Math.round(topX + (left - topX) * fraction);
      const b = Math.round(topX + (right - topX) * fraction);
      for (let x = a; x <= b; x++) pixel(x, y, color);
    }
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const t = y / height;
    pixel(x, y, name === "mountains" ? [250, Math.round(205 + 25 * t), Math.round(178 + 30 * t)]
      : name === "ocean" ? [Math.round(100 + 65 * t), Math.round(205 + 25 * t), 245]
        : [Math.round(71 + 58 * t), Math.round(40 + 21 * t), Math.round(114 + 43 * t)]);
  }
  if (name === "mountains") {
    circle(515, 73, 34, [255, 179, 55]);
    triangle(0, 400, 290, 165, 109, [137, 122, 156]);
    triangle(265, 660, 290, 470, 94, [163, 126, 157]);
    triangle(45, 440, 300, 250, 54, [56, 86, 105]);
    triangle(191, 307, 126, 250, 54, [252, 248, 235]);
    rectangle(0, 290, width, 70, [59, 134, 151]);
    for (let x = 25; x < width; x += 110) rectangle(x, 321, 62, 3, [138, 197, 190]);
    for (const x of [20, 72, 560, 612]) {
      rectangle(x - 3, 255, 6, 65, [36, 65, 57]);
      triangle(x - 25, x + 25, 292, x, 217, [39, 85, 65]);
      triangle(x - 19, x + 19, 271, x, 207, [39, 85, 65]);
    }
  } else if (name === "ocean") {
    circle(108, 72, 31, [255, 219, 101]);
    rectangle(0, 160, width, 200, [24, 121, 179]);
    for (let y = 182; y < 315; y += 27) for (let x = 0; x < width; x++) {
      pixel(x, y + Math.round(4 * Math.sin(x / 28)), [89, 195, 212]);
    }
    rectangle(0, 314, width, 46, [249, 218, 163]);
    rectangle(0, 307, width, 7, [211, 246, 232]);
    rectangle(396, 116, 4, 133, [248, 241, 215]);
    triangle(400, 485, 227, 400, 118, [255, 210, 87]);
    triangle(335, 394, 227, 394, 151, [255, 249, 230]);
    rectangle(342, 239, 135, 11, [63, 62, 83]);
    rectangle(355, 250, 107, 8, [63, 62, 83]);
  } else {
    circle(513, 70, 30, [255, 226, 162]);
    circle(526, 58, 28, [78, 43, 120]);
    for (const [x, top, w] of [[18, 177, 84], [112, 100, 86], [211, 155, 70], [295, 62, 98], [408, 142, 77], [505, 122, 115]] as const) {
      rectangle(x, top, w, 318 - top, [31, 42, 69]);
      for (let y = top + 15; y < 300; y += 25) for (let col = x + 13; col < x + w - 8; col += 22) {
        rectangle(col, y, 8, 12, [(col + y) % 3 ? 250 : 106, (col + y) % 3 ? 199 : 141, 112]);
      }
    }
    rectangle(0, 318, width, 42, [19, 29, 49]);
    for (let x = 10; x < width; x += 90) rectangle(x, 340, 46, 4, [231, 196, 151]);
  }
  return Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels]);
}

function originalMusic(): Buffer {
  const rate = 48000, seconds = 24;
  const output = Buffer.alloc(44 + rate * seconds * 4);
  output.write("RIFF"); output.writeUInt32LE(output.length - 8, 4); output.write("WAVE", 8);
  output.write("fmt ", 12); output.writeUInt32LE(16, 16); output.writeUInt16LE(1, 20);
  output.writeUInt16LE(2, 22); output.writeUInt32LE(rate, 24); output.writeUInt32LE(rate * 4, 28);
  output.writeUInt16LE(4, 32); output.writeUInt16LE(16, 34); output.write("data", 36);
  output.writeUInt32LE(output.length - 44, 40);
  const pitches = [60, 64, 67, 74, 69, 65, 62, 71, 72, 67, 76, 64, 65, 69, 74, 62];
  for (let i = 0; i < rate * seconds; i++) {
    const t = i / rate;
    const beat = Math.floor(t * 4), local = t - beat / 4;
    const midi = pitches[beat % pitches.length]! + Math.floor(t / 4) % 3 * 12;
    const f = 440 * 2 ** ((midi - 69) / 12);
    const envelope = Math.min(1, local / 0.008) * Math.exp(-local * 9);
    const melody = envelope * (Math.sin(2 * Math.PI * f * local) + 0.2 * Math.sin(4 * Math.PI * f * local));
    const bass = Math.sin(2 * Math.PI * (65.406 + Math.floor(t / 2) * 0.35) * t);
    // The continuous chirp makes even repeated musical phrases distinguishable by source time.
    const marker = Math.sin(2 * Math.PI * (280 * t + 7 * t * t));
    const sample = Math.round(32767 * (0.22 * melody + 0.07 * bass + 0.035 * marker));
    output.writeInt16LE(sample, 44 + i * 4); output.writeInt16LE(sample, 46 + i * 4);
  }
  return output;
}

export async function createTimingAssets(directory: string, config: Config): Promise<Record<AssetName, string>> {
  await mkdir(directory, { recursive: true });
  const paths = {
    mountains: join(directory, "mountains.png"), ocean: join(directory, "ocean.png"),
    city: join(directory, "city.png"), soundtrack: join(directory, "soundtrack.mp3"),
  };
  await Promise.all(assetNames.filter((name) => name !== "soundtrack").map(async (name) => {
    const ppm = join(directory, `${name}.ppm`);
    await writeFile(ppm, illustration(name));
    try {
      await runCommand(config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", "-i", ppm, "-frames:v", "1", paths[name]]);
    } finally { await rm(ppm, { force: true }); }
  }));
  const wav = join(directory, "original-soundtrack.wav");
  await writeFile(wav, originalMusic());
  await runCommand(config.FFMPEG_PATH, [
    "-v", "error", "-nostdin", "-y", "-i", wav, "-c:a", "libmp3lame", "-b:a", "192k", paths.soundtrack,
  ]);
  return paths;
}
