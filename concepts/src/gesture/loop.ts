// A sampling loop for scroll-as-sensor input. Safari caps requestAnimationFrame at 60 Hz, so
// samples run on a MessageChannel hop scheduled by setTimeout, phase-locked to the rAF
// timestamps so each read lands just after a display tick. An empty rAF loop runs alongside
// because Safari flushes scroll positions without waiting when a rendering update is queued.
import { holdHighRefresh } from "./refresh";

type Sampler = (now: number) => void;

const SAMPLE_INTERVAL = 1000 / 120;
const samplers = new Set<Sampler>();
const channel = new MessageChannel();
let phase = 0;
let running = false;
let frame = 0;
let release: (() => void) | undefined;

function onFrame(time: number) {
  phase = time;
  if (running) frame = requestAnimationFrame(onFrame);
}

function tick() {
  if (!running) return;
  const now = performance.now();
  for (const sample of samplers) sample(now);
  if (!running) return;
  // iOS rounds performance.now() to whole milliseconds, so the next target comes from the phase.
  const next = phase + Math.ceil((now - phase + 1) / SAMPLE_INTERVAL) * SAMPLE_INTERVAL;
  window.setTimeout(() => channel.port2.postMessage(0), Math.max(0, next - performance.now()));
}

channel.port1.onmessage = tick;

function start() {
  if (running) return;
  running = true;
  phase = performance.now();
  frame = requestAnimationFrame(onFrame);
  release = holdHighRefresh();
  channel.port2.postMessage(0);
}

function stop() {
  running = false;
  cancelAnimationFrame(frame);
  release?.();
  release = undefined;
}

/** Runs the sampler at up to 120 Hz until the returned function removes it. */
export function addSampler(sampler: Sampler) {
  samplers.add(sampler);
  start();
  return () => {
    samplers.delete(sampler);
    if (samplers.size === 0) stop();
  };
}
