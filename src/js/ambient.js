/*
 * WillDo — Offline Web Audio API Ambient Sound Mixer (Zero Dependencies)
 * Synthesizes rain, brown noise, and quiet library room tone locally with
 * smooth gain ramps and lazy AudioContext lifecycle management.
 */

const CHANNELS = ['rain', 'brown', 'library'];
const RAMP_SECONDS = 0.08;
const BUFFER_SECONDS = 4;

function clampVolume(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function getAudioContextCtor() {
  if (typeof globalThis === 'undefined') return null;
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

function createWhiteNoiseBuffer(ctx, seconds = BUFFER_SECONDS) {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

function createPinkNoiseBuffer(ctx, seconds = BUFFER_SECONDS) {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  for (let i = 0; i < length; i += 1) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    data[i] = pink * 0.11;
  }
  return buffer;
}

function createBrownNoiseBuffer(ctx, seconds = BUFFER_SECONDS) {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let lastOut = 0;
  for (let i = 0; i < length; i += 1) {
    const white = Math.random() * 2 - 1;
    lastOut = (lastOut + 0.02 * white) / 1.02;
    data[i] = Math.max(-1, Math.min(1, lastOut * 3.5));
  }
  return buffer;
}

function smoothRamp(param, target, now, duration = RAMP_SECONDS) {
  if (!param) return;
  try {
    if (typeof param.cancelScheduledValues === 'function') {
      param.cancelScheduledValues(now);
    }
    if (typeof param.setValueAtTime === 'function') {
      param.setValueAtTime(param.value, now);
    }
    if (typeof param.linearRampToValueAtTime === 'function') {
      param.linearRampToValueAtTime(target, now + duration);
    } else {
      param.value = target;
    }
  } catch {
    param.value = target;
  }
}

export function createAmbientMixer() {
  const volumes = {
    rain: 0,
    brown: 0,
    library: 0,
  };
  let masterEnabled = true;
  let disposed = false;

  let ctx = null;
  let masterGain = null;
  let suspendTimer = null;
  const channelNodes = {};
  const activeSources = [];

  function hasAnyVolume() {
    return CHANNELS.some((ch) => volumes[ch] > 0);
  }

  function clearSuspendTimer() {
    if (suspendTimer !== null) {
      clearTimeout(suspendTimer);
      suspendTimer = null;
    }
  }

  function scheduleSuspend() {
    clearSuspendTimer();
    if (!ctx || ctx.state !== 'running') return;
    suspendTimer = setTimeout(() => {
      suspendTimer = null;
      if (ctx && !disposed && (!masterEnabled || !hasAnyVolume()) && ctx.state === 'running') {
        ctx.suspend().catch(() => {});
      }
    }, Math.round((RAMP_SECONDS + 0.05) * 1000));
  }

  function buildRainChannel(audioCtx, dest) {
    const pinkSource = audioCtx.createBufferSource();
    pinkSource.buffer = createPinkNoiseBuffer(audioCtx);
    pinkSource.loop = true;

    const whiteSource = audioCtx.createBufferSource();
    whiteSource.buffer = createWhiteNoiseBuffer(audioCtx);
    whiteSource.loop = true;

    const whiteMix = audioCtx.createGain();
    whiteMix.gain.value = 0.14;

    const bandFilter = audioCtx.createBiquadFilter();
    bandFilter.type = 'lowpass';
    bandFilter.frequency.value = 2600;
    bandFilter.Q.value = 0.45;

    const highShelf = audioCtx.createBiquadFilter();
    highShelf.type = 'highshelf';
    highShelf.frequency.value = 3200;
    highShelf.gain.value = -7;

    const shimmerGain = audioCtx.createGain();
    shimmerGain.gain.value = 0.9;

    const lfo = audioCtx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.17;
    const lfoDepth = audioCtx.createGain();
    lfoDepth.gain.value = 0.09;

    const gain = audioCtx.createGain();
    gain.gain.value = 0;

    pinkSource.connect(bandFilter);
    whiteSource.connect(whiteMix);
    whiteMix.connect(bandFilter);
    bandFilter.connect(highShelf);
    highShelf.connect(shimmerGain);
    lfo.connect(lfoDepth);
    lfoDepth.connect(shimmerGain.gain);
    shimmerGain.connect(gain);
    gain.connect(dest);

    pinkSource.start();
    whiteSource.start();
    lfo.start();
    activeSources.push(pinkSource, whiteSource, lfo);

    return gain;
  }

  function buildBrownChannel(audioCtx, dest) {
    const brownSource = audioCtx.createBufferSource();
    brownSource.buffer = createBrownNoiseBuffer(audioCtx);
    brownSource.loop = true;

    const lowpass = audioCtx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 420;
    lowpass.Q.value = 0.5;

    const gain = audioCtx.createGain();
    gain.gain.value = 0;

    brownSource.connect(lowpass);
    lowpass.connect(gain);
    gain.connect(dest);

    brownSource.start();
    activeSources.push(brownSource);

    return gain;
  }

  function buildLibraryChannel(audioCtx, dest) {
    // Soft low room/ventilation hum
    const roomSource = audioCtx.createBufferSource();
    roomSource.buffer = createBrownNoiseBuffer(audioCtx);
    roomSource.loop = true;

    const roomFilter = audioCtx.createBiquadFilter();
    roomFilter.type = 'lowpass';
    roomFilter.frequency.value = 165;
    roomFilter.Q.value = 0.7;

    const roomGain = audioCtx.createGain();
    roomGain.gain.value = 0.72;

    // Gentle airy murmur
    const murmurSource = audioCtx.createBufferSource();
    murmurSource.buffer = createPinkNoiseBuffer(audioCtx);
    murmurSource.loop = true;

    const murmurFilter = audioCtx.createBiquadFilter();
    murmurFilter.type = 'bandpass';
    murmurFilter.frequency.value = 880;
    murmurFilter.Q.value = 1.4;

    const murmurGain = audioCtx.createGain();
    murmurGain.gain.value = 0.18;

    const lfo = audioCtx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.11;
    const lfoDepth = audioCtx.createGain();
    lfoDepth.gain.value = 0.05;

    const gain = audioCtx.createGain();
    gain.gain.value = 0;

    roomSource.connect(roomFilter);
    roomFilter.connect(roomGain);
    roomGain.connect(gain);

    murmurSource.connect(murmurFilter);
    murmurFilter.connect(murmurGain);
    lfo.connect(lfoDepth);
    lfoDepth.connect(murmurGain.gain);
    murmurGain.connect(gain);

    gain.connect(dest);

    roomSource.start();
    murmurSource.start();
    lfo.start();
    activeSources.push(roomSource, murmurSource, lfo);

    return gain;
  }

  function ensureGraph() {
    if (disposed) return null;
    if (ctx) return ctx;
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) return null;
    try {
      ctx = new AudioCtx();
    } catch {
      ctx = null;
      return null;
    }

    masterGain = ctx.createGain();
    masterGain.gain.value = 0;
    masterGain.connect(ctx.destination);

    channelNodes.rain = buildRainChannel(ctx, masterGain);
    channelNodes.brown = buildBrownChannel(ctx, masterGain);
    channelNodes.library = buildLibraryChannel(ctx, masterGain);
    return ctx;
  }

  function applyGains() {
    if (disposed) return;
    const shouldPlay = masterEnabled && hasAnyVolume();

    if (shouldPlay) {
      clearSuspendTimer();
      const audioCtx = ensureGraph();
      if (!audioCtx) return;
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      const now = audioCtx.currentTime;
      smoothRamp(masterGain.gain, 1, now);
      for (const ch of CHANNELS) {
        smoothRamp(channelNodes[ch]?.gain, volumes[ch] * 0.55, now);
      }
      return;
    }

    if (!ctx) return;
    const now = ctx.currentTime;
    smoothRamp(masterGain.gain, 0, now);
    for (const ch of CHANNELS) {
      smoothRamp(channelNodes[ch]?.gain, volumes[ch] * 0.55, now);
    }
    scheduleSuspend();
  }

  return {
    setVolume(channel, value) {
      if (disposed || !CHANNELS.includes(channel)) return;
      volumes[channel] = clampVolume(value);
      applyGains();
    },

    getVolumes() {
      return { ...volumes };
    },

    setMasterEnabled(enabled) {
      if (disposed) return;
      masterEnabled = Boolean(enabled);
      applyGains();
    },

    isEnabled() {
      return masterEnabled;
    },

    stop() {
      if (disposed) return;
      masterEnabled = false;
      clearSuspendTimer();
      if (!ctx) return;
      const now = ctx.currentTime;
      smoothRamp(masterGain.gain, 0, now);
      scheduleSuspend();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      clearSuspendTimer();
      for (const src of activeSources) {
        try {
          src.stop();
        } catch {
          // ignore already stopped nodes
        }
        try {
          src.disconnect();
        } catch {
          // ignore
        }
      }
      activeSources.length = 0;
      for (const ch of CHANNELS) {
        try {
          channelNodes[ch]?.disconnect();
        } catch {
          // ignore
        }
        delete channelNodes[ch];
      }
      try {
        masterGain?.disconnect();
      } catch {
        // ignore
      }
      masterGain = null;
      if (ctx) {
        const closing = ctx;
        ctx = null;
        try {
          closing.close().catch(() => {});
        } catch {
          // ignore
        }
      }
    },
  };
}
