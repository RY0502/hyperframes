import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyAudioExcerpts, verifyImageFrames } from "./asset-timing-verification.js";

test("image verification checks every frame, including one-frame timing errors and truncation", () => {
  const red = Buffer.from([255, 0, 0]), blue = Buffer.from([0, 0, 255]);
  const references = new Map([["red", red], ["blue", blue]]);
  const windows = [{ image: "red", start: 0, duration: 1 }, { image: "blue", start: 1, duration: 1 }];
  const correct = Buffer.concat([red, red, blue, blue]);
  assert.equal(verifyImageFrames(correct, references, windows, 3, 2, 2).frameCount, 4);
  assert.throws(() => verifyImageFrames(Buffer.concat([red, blue, blue, blue]), references, windows, 3, 2, 2), /Wrong image at frame 1/);
  assert.throws(() => verifyImageFrames(correct.subarray(0, 9), references, windows, 3, 2, 2), /exactly the requested frames/);
});

test("audio verification rejects incorrect source trims, timing, gain and audio in silent gaps", () => {
  const rate = 1000, duration = 2;
  const source = Float32Array.from({ length: 5000 }, (_, i) => 0.2 * Math.sin(i * 0.31 + i * i * 0.00008) + 0.05 * Math.sin(i * 0.117));
  const windows = [{ start: 0.25, duration: 0.5, sourceStart: 3, volume: 0.65 }, { start: 1.1, duration: 0.6, sourceStart: 0.5, volume: 0.65 }];
  const make = (sourceShift = 0, timeShift = 0, gain = 0.65) => {
    const output = new Float32Array(duration * rate);
    for (const window of windows) for (let i = 0; i < Math.round(window.duration * rate); i++) {
      output[Math.round(window.start * rate) + timeShift + i] = source[Math.round(window.sourceStart * rate) + sourceShift + i]! * gain;
    }
    return output;
  };
  const report = verifyAudioExcerpts(make(), source, windows, rate, duration);
  assert.equal(report.windows.length, 2);
  assert.equal(report.silence.length, 3);
  assert.ok(report.windows.every((window) => Math.abs(window.timelineLagSeconds) < 1e-9 && window.correlation > 0.999));
  assert.throws(() => verifyAudioExcerpts(make(400), source, windows, rate, duration));
  assert.throws(() => verifyAudioExcerpts(make(0, 10), source, windows, rate, duration), /shifted/);
  assert.throws(() => verifyAudioExcerpts(make(0, 0, 0.3), source, windows, rate, duration), /incorrect volume/);
  const unexpected = make();
  unexpected[100] = 0.8;
  assert.throws(() => verifyAudioExcerpts(unexpected, source, windows, rate, duration), /required silence/);
  const lateEnd = make();
  lateEnd[753] = 0.8;
  assert.throws(() => verifyAudioExcerpts(lateEnd, source, windows, rate, duration), /Audio cut/);
  assert.throws(() => verifyAudioExcerpts(new Float32Array(100), source, windows, rate, duration), /shorter than the video/);
  const fullLength = Float32Array.from(source.subarray(3000, 5000), (value) => value * 0.65);
  assert.equal(verifyAudioExcerpts(fullLength, source, [{ start: 0, duration: 2, sourceStart: 3, volume: 0.65 }], rate, duration).boundaries.length, 2);
});
