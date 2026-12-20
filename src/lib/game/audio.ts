/**
 * Procedural Web Audio ambient, footstep, and vehicle soundscape.
 * Zero external audio assets, zero per-frame buffer allocations.
 */

export type DrivingKind = "none" | "bike" | "car";

export type AudioFrame = {
  dt: number;
  active: boolean;
  paused: boolean;
  muted: boolean;
  volume: number;
  speed: number;
  sprinting: boolean;
  drivingKind: DrivingKind;
  throttle: boolean;
  braking: boolean;
  treeDensity: number;
  nightFactor: number;
  onGrass: boolean;
  /** 0 = suburban (Old Westbury), 1 = urban (Manhattan). */
  urban?: number;
};

type AudioEngine = {
  ctx: AudioContext;
  master: GainNode;
  compressor: DynamicsCompressorNode;
  whiteBuf: AudioBuffer;
  pinkBuf: AudioBuffer;
  sources: AudioScheduledSourceNode[];

  // Wind (low-mid body + high airy speed rush)
  windFilter: BiquadFilterNode;
  windGain: GainNode;
  rushFilter: BiquadFilterNode;
  rushGain: GainNode;

  // Leaves / trees
  leafFilter: BiquadFilterNode;
  leafGain: GainNode;
  leafPan: StereoPannerNode | null;

  // Distant urban traffic / city hum
  cityFilter: BiquadFilterNode;
  cityGain: GainNode;

  // Car
  carOscSaw: OscillatorNode;
  carOscTri: OscillatorNode;
  carOscSub: OscillatorNode;
  carFilter: BiquadFilterNode;
  carEngineGain: GainNode;
  carRoadFilter: BiquadFilterNode;
  carRoadGain: GainNode;
  carBrakeFilter: BiquadFilterNode;
  carBrakeGain: GainNode;

  // Bicycle
  bikeTireFilter: BiquadFilterNode;
  bikeTireGain: GainNode;
  bikeChainOsc: OscillatorNode;
  bikeChainFilter: BiquadFilterNode;
  bikeChainGain: GainNode;

  // Continuous simulation state
  time: number;
  birdTimer: number;
  cricketTimer: number;
  sirenTimer: number;
  strideDist: number;
  stepSide: number;
  carGear: number;
  carRpm: number;
  bikeClickTimer: number;
};

const BUFFER_SECONDS = 3;
const TWO_PI = Math.PI * 2;
const CAR_GEARS: readonly (readonly [number, number])[] = [
  [0, 7.5],
  [5.5, 14.5],
  [12, 22],
  [19, 30],
];

let engine: AudioEngine | null = null;
let unsupported = false;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function buildNoiseBuffers(ctx: AudioContext): { whiteBuf: AudioBuffer; pinkBuf: AudioBuffer } {
  const length = Math.max(1, Math.floor(ctx.sampleRate * BUFFER_SECONDS));
  const whiteBuf = ctx.createBuffer(2, length, ctx.sampleRate);
  const pinkBuf = ctx.createBuffer(2, length, ctx.sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const w = whiteBuf.getChannelData(ch);
    const p = pinkBuf.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      w[i] = white;
      // Paul Kellet's refined pink-noise filter.
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      p[i] = clamp((b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11, -1, 1);
      b6 = white * 0.115926;
    }
  }

  return { whiteBuf, pinkBuf };
}

function makeLoop(
  ctx: AudioContext,
  buffer: AudioBuffer,
  offset: number,
  sources: AudioScheduledSourceNode[],
): AudioBufferSourceNode {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  src.start(0, offset % buffer.duration);
  sources.push(src);
  return src;
}

function makeOsc(
  ctx: AudioContext,
  type: OscillatorType,
  freq: number,
  sources: AudioScheduledSourceNode[],
): OscillatorNode {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  osc.start();
  sources.push(osc);
  return osc;
}

function makeFilter(ctx: AudioContext, type: BiquadFilterType, freq: number, q: number): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  return f;
}

function maybePanner(ctx: AudioContext, pan = 0): StereoPannerNode | null {
  if (typeof ctx.createStereoPanner !== "function") return null;
  const p = ctx.createStereoPanner();
  p.pan.value = pan;
  return p;
}

function createEngine(): AudioEngine {
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) throw new Error("Web Audio API unavailable");

  const ctx = new AudioCtx();
  const sources: AudioScheduledSourceNode[] = [];

  const master = ctx.createGain();
  master.gain.value = 0;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 18;
  compressor.ratio.value = 3;
  compressor.attack.value = 0.01;
  compressor.release.value = 0.2;

  master.connect(compressor);
  compressor.connect(ctx.destination);

  const { whiteBuf, pinkBuf } = buildNoiseBuffers(ctx);

  // 1. Wind body & high-speed airy rush
  const windSrc = makeLoop(ctx, pinkBuf, 0.0, sources);
  const windFilter = makeFilter(ctx, "bandpass", 260, 0.9);
  const windGain = ctx.createGain();
  windGain.gain.value = 0;
  windSrc.connect(windFilter);
  windFilter.connect(windGain);
  windGain.connect(master);

  const rushSrc = makeLoop(ctx, pinkBuf, 1.37, sources);
  const rushFilter = makeFilter(ctx, "bandpass", 820, 0.85);
  const rushGain = ctx.createGain();
  rushGain.gain.value = 0;
  rushSrc.connect(rushFilter);
  rushFilter.connect(rushGain);
  rushGain.connect(master);

  // 2. Tree / leaf rustle (bandpass white noise softened by a gentle lowpass)
  const leafSrc = makeLoop(ctx, whiteBuf, 0.73, sources);
  const leafFilter = makeFilter(ctx, "bandpass", 2900, 0.65);
  const leafSoft = makeFilter(ctx, "lowpass", 6200, 0.7);
  const leafGain = ctx.createGain();
  leafGain.gain.value = 0;
  const leafPan = maybePanner(ctx, 0);
  leafSrc.connect(leafFilter);
  leafFilter.connect(leafSoft);
  if (leafPan) {
    leafSoft.connect(leafPan);
    leafPan.connect(leafGain);
  } else {
    leafSoft.connect(leafGain);
  }
  leafGain.connect(master);

  // 2b. Distant urban traffic / city hum (warm low-passed pink noise)
  const citySrc = makeLoop(ctx, pinkBuf, 0.57, sources);
  const cityHigh = makeFilter(ctx, "highpass", 45, 0.5);
  const cityFilter = makeFilter(ctx, "lowpass", 240, 0.65);
  const cityGain = ctx.createGain();
  cityGain.gain.value = 0;
  citySrc.connect(cityHigh);
  cityHigh.connect(cityFilter);
  cityFilter.connect(cityGain);
  cityGain.connect(master);

  // 5. Car engine (saw + triangle harmonic + sub sine -> resonant lowpass)
  const carOscSaw = makeOsc(ctx, "sawtooth", 55, sources);
  const carOscTri = makeOsc(ctx, "triangle", 110, sources);
  const carOscSub = makeOsc(ctx, "sine", 27.5, sources);
  const carSawMix = ctx.createGain();
  const carTriMix = ctx.createGain();
  const carSubMix = ctx.createGain();
  carSawMix.gain.value = 0.28;
  carTriMix.gain.value = 0.18;
  carSubMix.gain.value = 0.38;

  const carFilter = makeFilter(ctx, "lowpass", 180, 2.2);
  const carEngineGain = ctx.createGain();
  carEngineGain.gain.value = 0;

  carOscSaw.connect(carSawMix);
  carOscTri.connect(carTriMix);
  carOscSub.connect(carSubMix);
  carSawMix.connect(carFilter);
  carTriMix.connect(carFilter);
  carSubMix.connect(carFilter);
  carFilter.connect(carEngineGain);
  carEngineGain.connect(master);

  // Car road / tire hum
  const carRoadSrc = makeLoop(ctx, pinkBuf, 2.11, sources);
  const carRoadFilter = makeFilter(ctx, "bandpass", 240, 0.85);
  const carRoadGain = ctx.createGain();
  carRoadGain.gain.value = 0;
  carRoadSrc.connect(carRoadFilter);
  carRoadFilter.connect(carRoadGain);
  carRoadGain.connect(master);

  // Car brake scrub
  const carBrakeSrc = makeLoop(ctx, whiteBuf, 1.93, sources);
  const carBrakeFilter = makeFilter(ctx, "bandpass", 1200, 2.8);
  const carBrakeGain = ctx.createGain();
  carBrakeGain.gain.value = 0;
  carBrakeSrc.connect(carBrakeFilter);
  carBrakeFilter.connect(carBrakeGain);
  carBrakeGain.connect(master);

  // 6. Bicycle tire whirr & subtle chain hum
  const bikeTireSrc = makeLoop(ctx, whiteBuf, 0.41, sources);
  const bikeTireFilter = makeFilter(ctx, "bandpass", 900, 1.4);
  const bikeTireGain = ctx.createGain();
  bikeTireGain.gain.value = 0;
  bikeTireSrc.connect(bikeTireFilter);
  bikeTireFilter.connect(bikeTireGain);
  bikeTireGain.connect(master);

  const bikeChainOsc = makeOsc(ctx, "triangle", 72, sources);
  const bikeChainFilter = makeFilter(ctx, "bandpass", 420, 3.0);
  const bikeChainGain = ctx.createGain();
  bikeChainGain.gain.value = 0;
  bikeChainOsc.connect(bikeChainFilter);
  bikeChainFilter.connect(bikeChainGain);
  bikeChainGain.connect(master);

  return {
    ctx,
    master,
    compressor,
    whiteBuf,
    pinkBuf,
    sources,
    windFilter,
    windGain,
    rushFilter,
    rushGain,
    leafFilter,
    leafGain,
    leafPan,
    cityFilter,
    cityGain,
    carOscSaw,
    carOscTri,
    carOscSub,
    carFilter,
    carEngineGain,
    carRoadFilter,
    carRoadGain,
    carBrakeFilter,
    carBrakeGain,
    bikeTireFilter,
    bikeTireGain,
    bikeChainOsc,
    bikeChainFilter,
    bikeChainGain,
    time: 0,
    birdTimer: 2.0 + Math.random() * 2.5,
    cricketTimer: 1.2 + Math.random() * 2.0,
    sirenTimer: 10 + Math.random() * 14,
    strideDist: 0.55,
    stepSide: 1,
    carGear: 0,
    carRpm: 0,
    bikeClickTimer: 0.05,
  };
}

function triggerBird(e: AudioEngine, now: number, gainScale: number): void {
  const { ctx, master } = e;
  const notes = Math.random() < 0.55 ? 2 : 3;
  const baseFreq = 2500 + Math.random() * 1450;
  const pan = maybePanner(ctx, (Math.random() * 2 - 1) * 0.75);
  const dest: AudioNode = pan ?? master;
  if (pan) pan.connect(master);

  let t = now + 0.01;
  let lastOsc: OscillatorNode | null = null;
  for (let i = 0; i < notes; i++) {
    const dur = 0.055 + Math.random() * 0.055;
    const f0 = clamp(baseFreq + (Math.random() * 2 - 1) * 320, 2400, 4400);
    const sweepUp = Math.random() < 0.65;
    const f1 = clamp(f0 + (sweepUp ? 1 : -1) * (320 + Math.random() * 580), 2400, 4800);
    const peak = Math.max(0.0002, (0.012 + Math.random() * 0.012) * gainScale);

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + dur);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(peak, t + dur * 0.28);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    osc.connect(env);
    env.connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.015);
    lastOsc = osc;
    t += dur + 0.045 + Math.random() * 0.05;
  }

  if (lastOsc && pan) {
    lastOsc.onended = () => {
      try {
        pan.disconnect();
      } catch {
        /* ignore */
      }
    };
  }
}

function triggerCricket(e: AudioEngine, now: number, gainScale: number): void {
  const { ctx, master } = e;
  const pulses = 3 + Math.floor(Math.random() * 3);
  const freq = 4080 + Math.random() * 340;
  const peak = Math.max(0.0002, (0.008 + Math.random() * 0.007) * gainScale);
  const pulseLen = 0.021;
  const gapLen = 0.022;
  const totalDur = pulses * (pulseLen + gapLen);

  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, now);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, now);

  let t = now + 0.01;
  for (let i = 0; i < pulses; i++) {
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(peak, t + 0.005);
    env.gain.exponentialRampToValueAtTime(0.0001, t + pulseLen);
    t += pulseLen + gapLen;
  }

  const pan = maybePanner(ctx, (Math.random() * 2 - 1) * 0.8);
  osc.connect(env);
  if (pan) {
    env.connect(pan);
    pan.connect(master);
  } else {
    env.connect(master);
  }

  osc.start(now + 0.005);
  osc.stop(now + totalDur + 0.03);
  osc.onended = () => {
    try {
      osc.disconnect();
      env.disconnect();
      pan?.disconnect();
    } catch {
      /* ignore */
    }
  };
}

function triggerSiren(e: AudioEngine, now: number, gainScale: number): void {
  const { ctx, master } = e;
  // Distant Manhattan police/ambulance siren: wail (slow sweep) optionally shifting briefly into yelp.
  const isYelpBurst = Math.random() < 0.35;
  const dur = 5.5 + Math.random() * 3.8;
  const startPan = (Math.random() < 0.5 ? -1 : 1) * (0.45 + Math.random() * 0.45);
  const endPan = -startPan * (0.35 + Math.random() * 0.5);

  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  osc1.type = "triangle";
  osc2.type = "sine";

  // Program smooth wail/yelp pitch contour
  const lo = 610 + Math.random() * 55;
  const hi = 1280 + Math.random() * 140;
  const step = 0.08;
  let phase = Math.random() * TWO_PI;
  osc1.frequency.setValueAtTime(lo, now);
  osc2.frequency.setValueAtTime(lo * 1.006, now);
  for (let t = step; t <= dur; t += step) {
    const useYelp = isYelpBurst && t > dur * 0.42 && t < dur * 0.68;
    const rate = useYelp ? 3.2 : 0.28 + 0.04 * Math.sin(t * 0.5); // Hz cycle
    phase += rate * step * TWO_PI;
    const wave = 0.5 - 0.5 * Math.cos(phase);
    // Gentle Doppler droop as the distant vehicle passes
    const doppler = 1 - 0.05 * (t / dur);
    const f = (lo + (hi - lo) * wave) * doppler;
    osc1.frequency.linearRampToValueAtTime(f, now + t);
    osc2.frequency.linearRampToValueAtTime(f * 1.006, now + t);
  }

  // Distance low-pass muffling (sounds blocks away between skyscrapers, never piercing)
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.setValueAtTime(820 + Math.random() * 340, now);
  lp.Q.value = 0.8;

  // Gentle fade-in / swell / fade-out envelope
  const peak = (0.014 + Math.random() * 0.01) * gainScale;
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, now);
  env.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), now + dur * 0.36);
  env.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.85), now + dur * 0.64);
  env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

  // Subtle single-tap street-canyon echo
  const delay = ctx.createDelay(0.4);
  delay.delayTime.value = 0.17 + Math.random() * 0.06;
  const echoGain = ctx.createGain();
  echoGain.gain.value = 0.28;

  const pan = maybePanner(ctx, startPan);
  if (pan) {
    pan.pan.linearRampToValueAtTime(endPan, now + dur);
    env.connect(pan);
    echoGain.connect(pan);
    pan.connect(master);
  } else {
    env.connect(master);
    echoGain.connect(master);
  }

  const mix = ctx.createGain();
  mix.gain.value = 0.55;
  osc1.connect(mix);
  osc2.connect(mix);
  mix.connect(lp);
  lp.connect(env);
  env.connect(delay);
  delay.connect(echoGain);

  osc1.start(now + 0.01);
  osc2.start(now + 0.01);
  const stopAt = now + dur + 0.35;
  osc1.stop(stopAt);
  osc2.stop(stopAt);
  osc1.onended = () => {
    try {
      osc1.disconnect();
      osc2.disconnect();
      mix.disconnect();
      lp.disconnect();
      env.disconnect();
      delay.disconnect();
      echoGain.disconnect();
      pan?.disconnect();
    } catch {
      /* ignore */
    }
  };
}

function triggerFootstep(e: AudioEngine, now: number, onGrass: boolean, speed: number, sprinting: boolean): void {
  const { ctx, master, whiteBuf } = e;
  const pitchJitter = 0.88 + Math.random() * 0.24;
  const gainJitter = 0.88 + Math.random() * 0.24;
  const speedGain = clamp01(0.55 + (speed / 7) * 0.45) * (sprinting ? 1.15 : 1);
  const scale = speedGain * gainJitter;

  e.stepSide = -e.stepSide;
  const pan = maybePanner(ctx, e.stepSide * 0.12);
  const dest: AudioNode = pan ?? master;
  if (pan) pan.connect(master);

  // Filtered noise brush / tap
  const dur = onGrass ? 0.065 : 0.04;
  const noise = ctx.createBufferSource();
  noise.buffer = whiteBuf;
  const offset = Math.random() * Math.max(0.1, whiteBuf.duration - dur - 0.05);
  const filter = makeFilter(
    ctx,
    "bandpass",
    (onGrass ? 780 : 1550) * pitchJitter,
    onGrass ? 1.1 : 1.6,
  );
  const nEnv = ctx.createGain();
  const nPeak = Math.max(0.0002, (onGrass ? 0.065 : 0.055) * scale);
  nEnv.gain.setValueAtTime(0.0001, now);
  nEnv.gain.linearRampToValueAtTime(nPeak, now + (onGrass ? 0.008 : 0.003));
  nEnv.gain.exponentialRampToValueAtTime(0.0001, now + dur);

  noise.connect(filter);
  filter.connect(nEnv);
  nEnv.connect(dest);
  noise.start(now, offset, dur + 0.02);

  // Low heel thump
  const thumpDur = onGrass ? 0.06 : 0.045;
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime((onGrass ? 85 : 115) * pitchJitter, now);
  osc.frequency.exponentialRampToValueAtTime(onGrass ? 50 : 60, now + thumpDur);

  const oEnv = ctx.createGain();
  const oPeak = Math.max(0.0002, (onGrass ? 0.045 : 0.055) * scale);
  oEnv.gain.setValueAtTime(0.0001, now);
  oEnv.gain.linearRampToValueAtTime(oPeak, now + 0.004);
  oEnv.gain.exponentialRampToValueAtTime(0.0001, now + thumpDur);

  osc.connect(oEnv);
  oEnv.connect(dest);
  osc.start(now);
  osc.stop(now + thumpDur + 0.015);

  const cleanup = () => {
    try {
      noise.disconnect();
      filter.disconnect();
      nEnv.disconnect();
      osc.disconnect();
      oEnv.disconnect();
      pan?.disconnect();
    } catch {
      /* ignore */
    }
  };
  if (dur >= thumpDur) noise.onended = cleanup;
  else osc.onended = cleanup;
}

function triggerFreewheelClick(e: AudioEngine, now: number, speed: number): void {
  const { ctx, master, whiteBuf } = e;
  const dur = 0.0045;
  const src = ctx.createBufferSource();
  src.buffer = whiteBuf;
  const offset = Math.random() * Math.max(0.1, whiteBuf.duration - 0.05);

  const filter = makeFilter(ctx, "bandpass", 3650 + Math.random() * 350, 5.5);
  const env = ctx.createGain();
  const peak = Math.max(0.0002, 0.018 + clamp01(speed / 12) * 0.014);
  env.gain.setValueAtTime(0.0001, now);
  env.gain.linearRampToValueAtTime(peak, now + 0.0008);
  env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

  src.connect(filter);
  filter.connect(env);
  env.connect(master);
  src.start(now, offset, dur + 0.01);
  src.onended = () => {
    try {
      src.disconnect();
      filter.disconnect();
      env.disconnect();
    } catch {
      /* ignore */
    }
  };
}

/** Create or resume the shared AudioContext inside a user gesture. */
export function unlockAudio(): void {
  if (unsupported || typeof window === "undefined") return;
  try {
    if (!engine) engine = createEngine();
    if (engine.ctx.state === "suspended") {
      engine.ctx.resume().catch(() => {});
    }
  } catch {
    unsupported = true;
  }
}

/** Advance all continuous sound parameters and schedule subtle one-shots for the frame. */
export function updateAudio(frame: AudioFrame): void {
  const e = engine;
  if (!e) return;

  const dt = Number.isFinite(frame.dt) ? clamp(frame.dt, 0, 0.1) : 0;
  const now = e.ctx.currentTime;
  const audible = frame.active && !frame.paused && !frame.muted;
  const targetMaster = audible ? clamp01(frame.volume) * 0.55 : 0;
  e.master.gain.setTargetAtTime(targetMaster, now, audible ? 0.08 : 0.05);

  if (!audible || e.ctx.state !== "running") return;

  e.time += dt;
  const t = e.time;
  const speed = Number.isFinite(frame.speed) ? Math.max(0, frame.speed) : 0;
  const speedNorm = clamp01(speed / 28);
  const treeDensity = clamp01(frame.treeDensity);
  const nightFactor = clamp01(frame.nightFactor);
  const inCar = frame.drivingKind === "car";
  const onBike = frame.drivingKind === "bike";
  const onFoot = frame.drivingKind === "none";

  // Overlapping slow wind gusts (0.09 Hz + 0.17 Hz)
  const gust = clamp01(0.5 + 0.3 * Math.sin(t * TWO_PI * 0.09) + 0.2 * Math.sin(t * TWO_PI * 0.17 + 1.3));
  const shimmer = 0.5 + 0.5 * Math.sin(t * 1.13 + 0.7) * Math.sin(t * 0.47);

  // 1. Wind
  const windFreq = 180 + gust * 220 + speedNorm * 120;
  const windLevel = (0.085 + gust * 0.13 + speedNorm * 0.075) * (inCar ? 0.65 : 1);
  e.windFilter.frequency.setTargetAtTime(windFreq, now, 0.12);
  e.windGain.gain.setTargetAtTime(windLevel, now, 0.14);

  const rushFreq = 700 + speedNorm * 700;
  const rushLevel = 0.008 + gust * 0.014 + Math.pow(speedNorm, 1.35) * (inCar ? 0.15 : 0.22);
  e.rushFilter.frequency.setTargetAtTime(rushFreq, now, 0.1);
  e.rushGain.gain.setTargetAtTime(rushLevel, now, 0.12);

  // 2. Trees / leaf rustle
  const densityScale = 0.12 + 0.88 * treeDensity;
  const leafGust = 0.22 + 0.78 * gust * gust;
  const leafFreq = 2200 + gust * 1600 + shimmer * 600;
  const leafLevel = 0.11 * densityScale * leafGust * (inCar ? 0.42 : 1);
  e.leafFilter.frequency.setTargetAtTime(leafFreq, now, 0.12);
  e.leafGain.gain.setTargetAtTime(leafLevel, now, 0.18);
  if (e.leafPan) {
    e.leafPan.pan.setTargetAtTime(Math.sin(t * 0.31) * 0.28, now, 0.2);
  }

  // 2b. Distant urban city / traffic hum (silent when urban === 0)
  const urban = clamp01(frame.urban ?? 0);
  if (urban > 0.001) {
    const swell = 0.5 + 0.3 * Math.sin(t * TWO_PI * 0.045 + 0.8) + 0.2 * Math.sin(t * TWO_PI * 0.11 + 2.4);
    const cityFreq = 180 + swell * 140;
    const cityDay = 1 - nightFactor * 0.55;
    const cityLevel = urban * (0.095 + swell * 0.045) * cityDay * (inCar ? 0.45 : 1);
    e.cityFilter.frequency.setTargetAtTime(cityFreq, now, 0.25);
    e.cityGain.gain.setTargetAtTime(cityLevel, now, 0.3);
    // Occasional distant drifting NYC siren
    e.sirenTimer -= dt;
    if (e.sirenTimer <= 0) {
      triggerSiren(e, now, urban * (inCar ? 0.35 : 1) * (0.85 + 0.25 * (1 - nightFactor)));
      e.sirenTimer = 24 + Math.random() * 28;
    }
  } else {
    e.cityGain.gain.setTargetAtTime(0, now, 0.25);
    e.sirenTimer = Math.min(e.sirenTimer, 14);
  }

  // 3. Daytime birdsong & nighttime crickets
  const interiorAtten = inCar ? 0.35 : 1;
  // In urban scenes, silence street birdsong except a gentle whisper in lush parks (>= 6 nearby trees => treeDensity >= 0.6)
  const birdUrbanScale = urban > 0 ? 1 - urban + urban * (treeDensity >= 0.6 ? 0.28 : 0) : 1;
  const cricketUrbanScale = 1 - urban;
  if (nightFactor < 0.55 && birdUrbanScale > 0.01) {
    e.birdTimer -= dt;
    if (e.birdTimer <= 0) {
      const dayWeight = clamp01((0.55 - nightFactor) / 0.35);
      triggerBird(e, now, dayWeight * (0.55 + 0.65 * treeDensity) * interiorAtten * birdUrbanScale);
      e.birdTimer = ((2.8 + Math.random() * 5.2) / (0.65 + 0.75 * treeDensity)) * (1 + urban * 0.9);
    }
  }
  if (nightFactor > 0.35 && cricketUrbanScale > 0.01) {
    e.cricketTimer -= dt;
    if (e.cricketTimer <= 0) {
      const nightWeight = clamp01((nightFactor - 0.35) / 0.35);
      triggerCricket(e, now, nightWeight * (0.65 + 0.45 * treeDensity) * interiorAtten * cricketUrbanScale);
      e.cricketTimer = Math.random() < 0.22 ? 0.28 + Math.random() * 0.18 : 1.0 + Math.random() * 2.4;
    }
  }

  // 4. Footsteps
  if (onFoot && speed > 0.4) {
    const strideLen = frame.sprinting ? 1.45 : 1.05;
    e.strideDist += speed * dt;
    if (e.strideDist >= strideLen) {
      e.strideDist = Math.min(e.strideDist - strideLen, strideLen * 0.5);
      triggerFootstep(e, now, frame.onGrass, speed, frame.sprinting);
    }
  } else {
    e.strideDist = 0.55;
  }

  // 5. Car
  if (inCar) {
    const [gMin, gMax] = CAR_GEARS[e.carGear];
    if (e.carGear < CAR_GEARS.length - 1 && speed > gMax - 0.6) e.carGear++;
    else if (e.carGear > 0 && speed < gMin + 0.4) e.carGear--;

    const [curMin, curMax] = CAR_GEARS[e.carGear];
    const gearRpm = clamp01((speed - curMin) / Math.max(1, curMax - curMin));
    const targetRpm = clamp01(gearRpm * 0.88 + (frame.throttle ? 0.14 : 0));
    e.carRpm += (targetRpm - e.carRpm) * (1 - Math.exp(-dt * (frame.throttle ? 7.5 : 4.2)));

    const baseFreq = 55 + e.carRpm * 100;
    e.carOscSaw.frequency.setTargetAtTime(baseFreq, now, 0.05);
    e.carOscTri.frequency.setTargetAtTime(baseFreq * 2, now, 0.05);
    e.carOscSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.05);

    const cutoff = clamp(140 + e.carRpm * 520 + (frame.throttle ? 260 : 0), 140, 950);
    e.carFilter.frequency.setTargetAtTime(cutoff, now, 0.06);

    const engLevel = 0.065 + e.carRpm * 0.055 + (frame.throttle ? 0.035 : 0);
    e.carEngineGain.gain.setTargetAtTime(engLevel, now, 0.06);

    const roadNorm = clamp01(speed / 30);
    e.carRoadFilter.frequency.setTargetAtTime(180 + roadNorm * 300, now, 0.08);
    e.carRoadGain.gain.setTargetAtTime(clamp01(speed / 26) * 0.14, now, 0.08);

    const brakeLevel = frame.braking && speed > 4 ? clamp01((speed - 4) / 14) * 0.055 : 0;
    e.carBrakeFilter.frequency.setTargetAtTime(1050 + roadNorm * 450, now, 0.05);
    e.carBrakeGain.gain.setTargetAtTime(brakeLevel, now, 0.04);
  } else {
    e.carGear = 0;
    e.carRpm = 0;
    e.carEngineGain.gain.setTargetAtTime(0, now, 0.07);
    e.carRoadGain.gain.setTargetAtTime(0, now, 0.07);
    e.carBrakeGain.gain.setTargetAtTime(0, now, 0.05);
  }

  // 6. Bicycle
  if (onBike) {
    const bikeNorm = clamp01(speed / 12);
    e.bikeTireFilter.frequency.setTargetAtTime(650 + bikeNorm * 1250, now, 0.07);
    e.bikeTireGain.gain.setTargetAtTime(clamp01(speed / 10) * 0.048, now, 0.07);

    const pedaling = frame.throttle && speed > 0.5;
    e.bikeChainOsc.frequency.setTargetAtTime(48 + speed * 8, now, 0.06);
    e.bikeChainFilter.frequency.setTargetAtTime(320 + speed * 35, now, 0.06);
    e.bikeChainGain.gain.setTargetAtTime(pedaling ? 0.012 + bikeNorm * 0.018 : 0, now, 0.06);

    if (!frame.throttle && speed > 1.2) {
      const clickRate = 6 + clamp01((speed - 1.2) / 9.5) * 18;
      e.bikeClickTimer -= dt;
      if (e.bikeClickTimer <= 0) {
        triggerFreewheelClick(e, now, speed);
        e.bikeClickTimer = 1 / clickRate;
      }
    } else {
      e.bikeClickTimer = 0.05;
    }
  } else {
    e.bikeTireGain.gain.setTargetAtTime(0, now, 0.06);
    e.bikeChainGain.gain.setTargetAtTime(0, now, 0.05);
    e.bikeClickTimer = 0.05;
  }
}

/** Tear down and close the shared AudioContext. */
export function disposeAudio(): void {
  const e = engine;
  if (!e) return;
  engine = null;
  try {
    for (const src of e.sources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        /* ignore */
      }
    }
    e.master.disconnect();
    e.compressor.disconnect();
    e.ctx.close().catch(() => {});
  } catch {
    /* ignore */
  }
}
