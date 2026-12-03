import assert from "node:assert/strict";

export interface ImageWindow { image: string; start: number; duration: number }
export interface AudioWindow { start: number; duration: number; sourceStart: number; volume: number }

export function verifyImageFrames(
  frames: Uint8Array, references: ReadonlyMap<string, Uint8Array>, windows: readonly ImageWindow[],
  frameBytes: number, fps: number, duration: number,
) {
  const count = Math.round(duration * fps);
  assert.equal(frames.length, count * frameBytes, "Decoded video must contain exactly the requested frames");
  for (const reference of references.values()) assert.equal(reference.length, frameBytes);
  const observed = windows.map((window) => ({ ...window, frames: 0, maxRmse: 0 }));
  for (let frame = 0; frame < count; frame++) {
    const time = frame / fps;
    const index = windows.findIndex((window) => time >= window.start && time < window.start + window.duration);
    assert.ok(index >= 0, `No expected image at frame ${frame}`);
    const expected = windows[index]!;
    let nearest = "", best = Infinity;
    for (const [name, reference] of references) {
      let error = 0;
      for (let pixel = 0; pixel < frameBytes; pixel++) error += (frames[frame * frameBytes + pixel]! - reference[pixel]!) ** 2;
      const rmse = Math.sqrt(error / frameBytes);
      if (rmse < best) { nearest = name; best = rmse; }
    }
    assert.equal(nearest, expected.image, `Wrong image at frame ${frame}, video time ${time.toFixed(6)}s`);
    assert.ok(best < 12, `Image changed, blanked, cropped or overlaid at frame ${frame}: RMSE=${best}`);
    observed[index]!.frames++;
    observed[index]!.maxRmse = Math.max(observed[index]!.maxRmse, best);
  }
  for (const window of observed) assert.equal(window.frames, Math.round(window.duration * fps));
  return { frameCount: count, allFramesMatched: true, windows: observed };
}

export function pcmFloats(bytes: Buffer): Float32Array {
  assert.equal(bytes.length % 4, 0, "Decoded PCM is truncated");
  const samples = new Float32Array(bytes.length / 4);
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readFloatLE(i * 4);
  return samples;
}

export function correlation(
  output: Float32Array, source: Float32Array, outStart: number, sourceStart: number, count: number, stride = 1,
) {
  assert.ok(outStart >= 0 && sourceStart >= 0 && outStart + count <= output.length && sourceStart + count <= source.length, "PCM excerpt is out of bounds");
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < count; i += stride) {
    const x = output[outStart + i]!, y = source[sourceStart + i]!;
    xy += x * y; xx += x * x; yy += y * y;
  }
  assert.ok(xx > 0 && yy > 0, "Expected audio is missing or silent");
  return { correlation: xy / Math.sqrt(xx * yy), gain: xy / yy };
}

export function measureAudioLag(output: Float32Array, source: Float32Array, outStart: number, sourceStart: number, count: number, rate: number) {
  const radius = Math.round(0.02 * rate), step = Math.max(1, Math.round(rate / 6000));
  let lag = 0, best = -Infinity;
  for (let offset = -radius; offset <= radius; offset += step) {
    const candidate = correlation(output, source, outStart, sourceStart + offset, count, step);
    if (candidate.correlation > best) { best = candidate.correlation; lag = offset; }
  }
  const coarse = lag;
  for (let offset = Math.max(-radius, coarse - step); offset <= Math.min(radius, coarse + step); offset++) {
    const candidate = correlation(output, source, outStart, sourceStart + offset, count, step);
    if (candidate.correlation > best) { best = candidate.correlation; lag = offset; }
  }
  return lag;
}

export function verifyAudioExcerpts(
  output: Float32Array, source: Float32Array, windows: readonly AudioWindow[], rate: number, duration: number,
) {
  assert.ok(output.length >= Math.round(duration * rate), "Decoded soundtrack is shorter than the video");
  const ordered = [...windows].sort((a, b) => a.start - b.start);
  const results = ordered.map((window, index) => {
    assert.ok(window.start >= 0 && window.start + window.duration <= duration);
    if (index) assert.ok(window.start >= ordered[index - 1]!.start + ordered[index - 1]!.duration, "Test audio windows overlap");
    const pad = Math.round(0.06 * rate);
    const outStart = Math.round(window.start * rate) + pad;
    const sourceStart = Math.round(window.sourceStart * rate) + pad;
    const count = Math.round(window.duration * rate) - 2 * pad;
    assert.ok(count > 0);
    const lag = measureAudioLag(output, source, outStart, sourceStart, count, rate);
    assert.ok(Math.abs(lag) / rate <= 0.002, `Audio ${index + 1} is shifted from its requested source/timeline position by ${lag / rate}s`);
    const measured = correlation(output, source, outStart, sourceStart + lag, count);
    assert.ok(measured.correlation > 0.97, `Audio ${index + 1} uses the wrong source excerpt: correlation=${measured.correlation}`);
    assert.ok(Math.abs(measured.gain - window.volume) < 0.03, `Audio ${index + 1} has incorrect volume: ${measured.gain}`);
    let minimumChunkCorrelation = 1;
    const chunk = Math.round(0.2 * rate);
    for (let i = 0; i < count; i += chunk) {
      const value = correlation(output, source, outStart + i, sourceStart + lag + i, Math.min(chunk, count - i)).correlation;
      minimumChunkCorrelation = Math.min(minimumChunkCorrelation, value);
    }
    assert.ok(minimumChunkCorrelation > 0.95, `Audio ${index + 1} contains a wrong, missing or looped subsection`);
    return { ...window, ...measured, minimumChunkCorrelation, timelineLagSeconds: -lag / rate };
  });
  const silence: { start: number; end: number; rms: number }[] = [];
  let end = 0;
  for (const window of [...ordered, { start: duration, duration: 0 }]) {
    if (window.start > end) {
      const startSample = Math.round((end + 0.05) * rate);
      const endSample = Math.round((window.start - 0.05) * rate);
      assert.ok(endSample > startSample, "Silence test window is too short");
      let sum = 0;
      for (let i = startSample; i < endSample; i++) sum += output[i]! ** 2;
      const rms = Math.sqrt(sum / (endSample - startSample));
      assert.ok(rms < 0.002, `Unexpected audio in required silence ${end}-${window.start}s: RMS=${rms}`);
      silence.push({ start: end, end: window.start, rms });
    }
    end = window.start + window.duration;
  }
  const expected = new Float32Array(Math.round(duration * rate));
  for (const window of ordered) {
    const start = Math.round(window.start * rate), sourceStart = Math.round(window.sourceStart * rate);
    const count = Math.round(window.duration * rate);
    assert.ok(sourceStart + count <= source.length, "Selected audio exceeds the decoded supplied source");
    for (let i = 0; i < count; i++) expected[start + i] = source[sourceStart + i]! * window.volume;
  }
  const boundaries = ordered.flatMap((window) => [window.start, window.start + window.duration]).map((time) => {
    const center = Math.round(time * rate), radius = Math.round(0.01 * rate);
    const first = Math.max(0, center - radius), last = Math.min(expected.length, center + radius);
    let squaredError = 0;
    for (let i = first; i < last; i++) squaredError += (output[i]! - expected[i]!) ** 2;
    const rmsError = Math.sqrt(squaredError / (last - first));
    assert.ok(rmsError < 0.008, `Audio cut at ${time}s starts early, stops late or differs from the exact requested mix: RMS error=${rmsError}`);
    return { time, rmsError };
  });
  return { windows: results, silence, boundaries, maxTimingErrorSeconds: 0.002 };
}
