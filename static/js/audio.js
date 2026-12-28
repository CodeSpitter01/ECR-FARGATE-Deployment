// Synthesized Stake-style Web Audio SFX (zero external audio files needed)
const WagerAudio = (() => {
  let ctx = null;
  let muted = false;

  try {
    muted = localStorage.getItem("wager_muted") === "1";
  } catch (_) {}

  function ensure() {
    if (muted) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  function tone(freq, dur, type = "sine", vol = 0.08, endFreq = null, delay = 0) {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime + delay;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + dur);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  function noiseBurst(dur = 0.25, vol = 0.12, cutoff = 600) {
    const c = ensure();
    if (!c) return;
    const sampleRate = c.sampleRate;
    const len = Math.floor(sampleRate * dur);
    const buf = c.createBuffer(1, len, sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const filter = c.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(cutoff, c.currentTime);
    filter.frequency.exponentialRampToValueAtTime(80, c.currentTime + dur);
    const gain = c.createGain();
    gain.gain.setValueAtTime(vol, c.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(c.destination);
    src.start();
  }

  return {
    isMuted: () => muted,
    toggleMute() {
      muted = !muted;
      try { localStorage.setItem("wager_muted", muted ? "1" : "0"); } catch (_) {}
      if (!muted) tone(520, 0.07, "triangle", 0.06, 680);
      return muted;
    },
    cardPop() {
      tone(290, 0.09, "triangle", 0.08, 620);
      tone(580, 0.11, "sine", 0.05, 860, 0.04);
    },
    click() { tone(440, 0.04, "triangle", 0.04, 340); },
    win() {
      tone(523.25, 0.14, "triangle", 0.09, 523.25, 0);
      tone(659.25, 0.16, "triangle", 0.09, 659.25, 0.06);
      tone(783.99, 0.24, "sine", 0.1, 1046.5, 0.12);
    },
    loss() {
      tone(220, 0.18, "sawtooth", 0.045, 110, 0);
    },
    gem(count) {
      const base = 520 + Math.min(count, 16) * 48;
      tone(base, 0.13, "sine", 0.09, base * 1.32);
      tone(base * 1.5, 0.18, "triangle", 0.05, base * 1.75, 0.03);
    },
    boom() {
      noiseBurst(0.38, 0.18, 900);
      tone(120, 0.34, "sawtooth", 0.09, 32);
    },
    diceTick() {
      tone(780 + Math.random() * 180, 0.035, "square", 0.025, 420);
    },
    pegTick(rowNorm) {
      const f = 920 + rowNorm * 320 + (Math.random() - 0.5) * 90;
      tone(f, 0.032, "sine", 0.022, f * 0.72);
    },
    bucket(edgeNorm, isWin) {
      const f = 320 + edgeNorm * 680;
      tone(f, isWin ? 0.22 : 0.12, isWin ? "triangle" : "sine", isWin ? 0.095 : 0.05, f * (isWin ? 1.12 : 0.92));
      if (edgeNorm > 0.72) {
        tone(f * 1.5, 0.26, "sine", 0.07, f * 1.5, 0.06);
      }
    },
    crashStart() {
      tone(210, 0.18, "triangle", 0.06, 480);
    },
    cashout() {
      tone(587.33, 0.12, "triangle", 0.09, 587.33, 0);
      tone(880, 0.22, "sine", 0.09, 1174, 0.06);
    },
  };
})();
