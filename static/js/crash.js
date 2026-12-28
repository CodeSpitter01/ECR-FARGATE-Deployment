// Crash Game Module — Real-Time SSE Multiplier Curve + Rocket Physics + Live Players
const CrashGame = (() => {
  const GROWTH_RATE = 0.085;
  let canvas, ctx, w = 700, h = 440;
  let es = null;
  let snap = {
    round_id: 0,
    phase: "betting",
    multiplier: 1.0,
    elapsed_ms: 0,
    countdown_ms: 5000,
    crash_point: 0,
    history: [],
    bets: [],
  };
  let anchorPerf = performance.now();
  let anchorElapsedMs = 0;
  let prevPhase = "";
  let myRoundID = 0;
  let myBetCents = 0;
  let myCashed = false;
  let myCashMult = 0;
  let explosion = [];
  let shockwave = 0;
  let shake = 0;
  let announcedCashouts = new Set();
  let floatingTags = []; // { name, mult, t, life }
  let lastFrame = performance.now();

  function init() {
    canvas = document.getElementById("crashCanvas");
    ctx = canvas.getContext("2d");
    resize();
    window.addEventListener("resize", resize);

    document.getElementById("crashActionBtn").addEventListener("click", handleAction);
    connectStream();
    requestAnimationFrame(loop);
  }

  function resize() {
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    if (rect.width < 20) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = rect.width;
    h = Math.max(440, rect.height);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function connectStream() {
    if (es) es.close();
    es = new EventSource("/api/stream/crash");
    es.onmessage = (evt) => {
      try {
        const next = JSON.parse(evt.data);
        onSnapshot(next);
      } catch (_) {}
    };
    es.onerror = () => {
      setTimeout(() => {
        if (!es || es.readyState === EventSource.CLOSED) connectStream();
      }, 2500);
    };
  }

  function onSnapshot(next) {
    const oldPhase = prevPhase;
    snap = next;
    anchorElapsedMs = next.elapsed_ms || 0;
    anchorPerf = performance.now();

    if (next.phase !== oldPhase) {
      if (next.phase === "betting") {
        if (myRoundID !== next.round_id) {
          myBetCents = 0;
          myCashed = false;
          myCashMult = 0;
        }
        announcedCashouts.clear();
        floatingTags = [];
        explosion = [];
        shockwave = 0;
      } else if (next.phase === "running") {
        WagerAudio.crashStart();
      } else if (next.phase === "crashed") {
        spawnExplosion();
        WagerAudio.boom();
        // Refresh account balance/history if player had an active bet that just resolved
        if (myRoundID === next.round_id && myBetCents > 0) {
          WagerApp.refreshMe();
        }
      }
      prevPhase = next.phase;
    }

    // Detect newly cashed-out bots/players for floating tags on curve
    const curSec = (next.elapsed_ms || 0) / 1000;
    (next.bets || []).forEach((b) => {
      const key = `${next.round_id}:${b.username}`;
      if (b.cashed_out && !announcedCashouts.has(key)) {
        announcedCashouts.add(key);
        floatingTags.push({
          text: `${b.username} ${b.cashout_mult.toFixed(2)}×`,
          tSec: curSec,
          mult: b.cashout_mult,
          life: 1.0,
          isMe: WagerApp.getUser() && b.username === WagerApp.getUser().username,
        });
        if (WagerApp.getUser() && b.username === WagerApp.getUser().username && !myCashed) {
          myCashed = true;
          myCashMult = b.cashout_mult;
          WagerAudio.cashout();
          WagerApp.refreshMe();
        }
      }
    });

    renderHistory();
    renderPlayers();
    syncActionButton();
  }

  function spawnExplosion() {
    shake = 1.0;
    shockwave = 1.0;
    const { px, py } = getTipCoords(getLiveElapsedSec(), getLiveMult());
    explosion = [];
    for (let i = 0; i < 28; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 70 + Math.random() * 210;
      explosion.push({
        x: px, y: py,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: 1,
        r: 2.5 + Math.random() * 4.5,
        c: Math.random() < 0.5 ? "#ed4163" : "#fde047",
      });
    }
  }

  function getLiveElapsedSec() {
    if (snap.phase === "running") {
      return Math.max(0, (anchorElapsedMs + (performance.now() - anchorPerf)) / 1000);
    }
    if (snap.phase === "crashed") {
      return Math.log(Math.max(1.0, snap.crash_point || 1.0)) / GROWTH_RATE;
    }
    return 0;
  }

  function getLiveMult() {
    if (snap.phase === "running") {
      return Math.max(1.0, Math.exp(GROWTH_RATE * getLiveElapsedSec()));
    }
    if (snap.phase === "crashed") return snap.crash_point || snap.multiplier || 1.0;
    return 1.0;
  }

  function renderHistory() {
    const el = document.getElementById("crashHistoryPills");
    el.innerHTML = (snap.history || []).slice(0, 12).map((m) =>
      `<span class="rpill ${m >= 10 ? "high" : m >= 2 ? "win" : "loss"}">${m.toFixed(2)}×</span>`
    ).join("");
  }

  function renderPlayers() {
    const list = snap.bets || [];
    document.getElementById("crashPlayersCount").textContent = list.length;
    const me = WagerApp.getUser();
    const sorted = [...list].sort((a, b) => b.bet_cents - a.bet_cents);
    document.getElementById("crashPlayersList").innerHTML = sorted.map((b) => {
      const isMe = me && b.username === me.username;
      const cls = `cp-row${isMe ? " me" : ""}${b.cashed_out ? " won" : ""}`;
      const status = b.cashed_out
        ? `${b.cashout_mult.toFixed(2)}×`
        : snap.phase === "crashed" ? "BUST" : "...";
      return `<div class="${cls}">
        <span class="cp-name">${escapeHTML(b.username)}</span>
        <span>${WagerApp.fmtMoney(b.betCents || b.bet_cents)}</span>
        <strong>${status}</strong>
      </div>`;
    }).join("");
  }

  function syncActionButton() {
    const btn = document.getElementById("crashActionBtn");
    const hasBet = myRoundID === snap.round_id && myBetCents > 0;
    if (snap.phase === "betting") {
      btn.classList.remove("cashout-mode");
      if (hasBet) {
        btn.disabled = true;
        btn.textContent = `Bet Placed (${WagerApp.fmtMoney(myBetCents)})`;
      } else {
        btn.disabled = false;
        btn.textContent = `Bet (${Math.max(0, snap.countdown_ms / 1000).toFixed(1)}s)`;
      }
    } else if (snap.phase === "running") {
      if (hasBet && !myCashed) {
        const cur = getLiveMult();
        btn.classList.add("cashout-mode");
        btn.disabled = false;
        btn.textContent = `Cashout (${WagerApp.fmtMoney(Math.floor(myBetCents * cur))})`;
      } else if (hasBet && myCashed) {
        btn.classList.remove("cashout-mode");
        btn.disabled = true;
        btn.textContent = `Cashed Out @ ${myCashMult.toFixed(2)}×`;
      } else {
        btn.classList.remove("cashout-mode");
        btn.disabled = true;
        btn.textContent = "Round in Progress...";
      }
    } else {
      btn.classList.remove("cashout-mode");
      btn.disabled = true;
      btn.textContent = "Next Round Soon...";
    }
  }

  async function handleAction() {
    if (!WagerApp.requireAuth("crash")) return;
    const hasBet = myRoundID === snap.round_id && myBetCents > 0;
    if (snap.phase === "betting" && !hasBet) {
      const bet = parseFloat(document.getElementById("crashBetInput").value);
      const auto = parseFloat(document.getElementById("crashAutoInput").value) || 0;
      if (!bet || bet < 0.1) return WagerApp.toast("Minimum bet is $0.10", "err");
      try {
        const data = await WagerApp.api("/api/crash/bet", "POST", { bet, auto_cashout: auto });
        WagerApp.setUser(data.user);
        myRoundID = data.round_id;
        myBetCents = data.bet_cents;
        myCashed = false;
        myCashMult = 0;
        WagerAudio.click();
        syncActionButton();
      } catch (e) {
        WagerApp.toast(e.message, "err");
      }
    } else if (snap.phase === "running" && hasBet && !myCashed) {
      try {
        const data = await WagerApp.api("/api/crash/cashout", "POST", {});
        WagerApp.setUser(data.user);
        myCashed = true;
        myCashMult = data.multiplier;
        WagerAudio.cashout();
        WagerApp.toast(`Cashed out @ ${data.multiplier.toFixed(2)}× (+${WagerApp.fmtMoney(data.payout_cents)})`, "ok");
        syncActionButton();
      } catch (e) {
        WagerApp.toast(e.message, "err");
      }
    }
  }

  let axisMaxT = 8;
  let axisMaxM = 2;

  function getPad() {
    return { l: 58, r: 28, t: 30, b: 42 };
  }

  function getTipCoords(tSec, mult) {
    const P = getPad();
    const gw = w - P.l - P.r;
    const gh = h - P.t - P.b;
    const px = P.l + (tSec / axisMaxT) * gw;
    const py = h - P.b - ((mult - 1) / Math.max(0.1, axisMaxM - 1)) * gh;
    return { px, py, P, gw, gh };
  }

  function loop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;

    if (ctx && w > 0 && h > 0) {
      const liveSec = getLiveElapsedSec();
      const liveMult = getLiveMult();

      // Dynamic smooth axis scaling
      const targetMaxT = Math.max(8, liveSec * 1.18);
      const targetMaxM = Math.max(2, liveMult * 1.24);
      if (snap.phase === "betting") {
        axisMaxT += (8 - axisMaxT) * 0.1;
        axisMaxM += (2 - axisMaxM) * 0.1;
      } else {
        axisMaxT += (targetMaxT - axisMaxT) * 0.15;
        axisMaxM += (targetMaxM - axisMaxM) * 0.15;
      }

      // HUD update
      const multEl = document.getElementById("crashMultText");
      const statEl = document.getElementById("crashStatusText");
      if (snap.phase === "betting") {
        multEl.className = "crash-mult";
        multEl.textContent = `${Math.max(0, snap.countdown_ms / 1000).toFixed(1)}s`;
        statEl.textContent = `Round #${snap.round_id} • Place your bets`;
      } else if (snap.phase === "running") {
        multEl.className = myCashed ? "crash-mult cashed" : "crash-mult running";
        multEl.textContent = `${liveMult.toFixed(2)}×`;
        statEl.textContent = myCashed ? `CASHED @ ${myCashMult.toFixed(2)}×` : `Round #${snap.round_id} • Live`;
        if (myRoundID === snap.round_id && myBetCents > 0 && !myCashed) {
          syncActionButton();
        }
      } else {
        multEl.className = "crash-mult crashed";
        multEl.textContent = `${(snap.crash_point || liveMult).toFixed(2)}×`;
        statEl.textContent = `CRASHED • Next round in ${Math.max(0, snap.countdown_ms / 1000).toFixed(1)}s`;
      }

      ctx.save();
      if (shake > 0.01) {
        const s = shake * 8;
        ctx.translate((Math.random() - 0.5) * s, (Math.random() - 0.5) * s);
        shake *= 0.88;
      }
      ctx.clearRect(-20, -20, w + 40, h + 40);

      const { P, gw, gh } = getTipCoords(liveSec, liveMult);

      // Grid lines
      ctx.strokeStyle = "rgba(177, 186, 211, 0.1)";
      ctx.lineWidth = 1;
      ctx.fillStyle = "#7b8ba1";
      ctx.font = "700 11px Plus Jakarta Sans, sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      const ySteps = 4;
      for (let i = 0; i <= ySteps; i++) {
        const mv = 1 + ((axisMaxM - 1) * i) / ySteps;
        const y = h - P.b - (gh * i) / ySteps;
        ctx.beginPath();
        ctx.moveTo(P.l, y);
        ctx.lineTo(w - P.r, y);
        ctx.stroke();
        ctx.fillText(`${mv.toFixed(1)}×`, P.l - 10, y);
      }

      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const xSteps = 4;
      for (let i = 0; i <= xSteps; i++) {
        const tv = (axisMaxT * i) / xSteps;
        const x = P.l + (gw * i) / xSteps;
        ctx.fillText(`${tv.toFixed(0)}s`, x, h - P.b + 10);
      }

      // Draw exponential trajectory curve
      if (snap.phase === "running" || snap.phase === "crashed") {
        const crashed = snap.phase === "crashed";
        const lineColor = crashed ? "#ed4163" : myCashed ? "#00e701" : liveMult >= 5 ? "#facc15" : "#00e701";

        const samples = 48;
        ctx.beginPath();
        ctx.moveTo(P.l, h - P.b);
        for (let i = 0; i <= samples; i++) {
          const ts = (liveSec * i) / samples;
          const m = Math.exp(GROWTH_RATE * ts);
          const pt = getTipCoords(ts, m);
          ctx.lineTo(pt.px, pt.py);
        }
        const tip = getTipCoords(liveSec, liveMult);

        // Gradient fill under curve
        const fillG = ctx.createLinearGradient(0, tip.py, 0, h - P.b);
        fillG.addColorStop(0, crashed ? "rgba(237,65,99,0.34)" : "rgba(0,231,1,0.32)");
        fillG.addColorStop(1, "rgba(0,0,0,0)");
        ctx.save();
        ctx.lineTo(tip.px, h - P.b);
        ctx.closePath();
        ctx.fillStyle = fillG;
        ctx.fill();
        ctx.restore();

        // Stroke curve
        ctx.beginPath();
        ctx.moveTo(P.l, h - P.b);
        for (let i = 0; i <= samples; i++) {
          const ts = (liveSec * i) / samples;
          const m = Math.exp(GROWTH_RATE * ts);
          const pt = getTipCoords(ts, m);
          ctx.lineTo(pt.px, pt.py);
        }
        ctx.strokeStyle = lineColor;
        ctx.lineWidth = 4.5;
        ctx.lineCap = "round";
        ctx.shadowColor = lineColor;
        ctx.shadowBlur = 14;
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Animated Rocket / Arrow head oriented along curve tangent
        if (!crashed) {
          const prevT = Math.max(0, liveSec - 0.08);
          const p0 = getTipCoords(prevT, Math.exp(GROWTH_RATE * prevT));
          const angle = Math.atan2(tip.py - p0.py, tip.px - p0.px);
          ctx.save();
          ctx.translate(tip.px, tip.py);
          ctx.rotate(angle);
          // Thruster glow
          ctx.fillStyle = "#fde047";
          ctx.beginPath();
          ctx.moveTo(-10, -4);
          ctx.lineTo(-22 - Math.random() * 9, 0);
          ctx.lineTo(-10, 4);
          ctx.closePath();
          ctx.fill();
          // Arrowhead ship
          ctx.fillStyle = "#ffffff";
          ctx.shadowColor = lineColor;
          ctx.shadowBlur = 16;
          ctx.beginPath();
          ctx.moveTo(13, 0);
          ctx.lineTo(-9, -8);
          ctx.lineTo(-5, 0);
          ctx.lineTo(-9, 8);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }

      // Shockwave ring on crash
      if (shockwave > 0.01) {
        const tip = getTipCoords(liveSec, liveMult);
        ctx.beginPath();
        ctx.arc(tip.px, tip.py, (1 - shockwave) * 140, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(237, 65, 99, ${shockwave * 0.85})`;
        ctx.lineWidth = 4;
        ctx.stroke();
        shockwave *= 0.9;
      }

      // Explosion sparks
      const aliveE = [];
      for (const p of explosion) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 240 * dt;
        p.life -= dt * 1.6;
        if (p.life > 0) {
          ctx.globalAlpha = p.life;
          ctx.fillStyle = p.c;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
          aliveE.push(p);
        }
      }
      ctx.globalAlpha = 1;
      explosion = aliveE;

      // Floating cashout badges along curve
      const aliveTags = [];
      for (const tg of floatingTags) {
        tg.life -= dt * 0.55;
        if (tg.life > 0) {
          const pt = getTipCoords(tg.tSec, tg.mult);
          const yOff = (1 - tg.life) * 32;
          ctx.globalAlpha = Math.min(1, tg.life * 1.5);
          ctx.font = "800 11px Plus Jakarta Sans, sans-serif";
          const tw = ctx.measureText(tg.text).width + 14;
          ctx.fillStyle = tg.isMe ? "#00e701" : "rgba(7,24,36,0.88)";
          ctx.strokeStyle = tg.isMe ? "#ffffff" : "rgba(0,231,1,0.55)";
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(pt.px - tw / 2, pt.py - 28 - yOff, tw, 20, 6)
                        : ctx.rect(pt.px - tw / 2, pt.py - 28 - yOff, tw, 20);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = tg.isMe ? "#052212" : "#00e701";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(tg.text, pt.px, pt.py - 18 - yOff);
          aliveTags.push(tg);
        }
      }
      ctx.globalAlpha = 1;
      floatingTags = aliveTags;

      ctx.restore();
    }
    requestAnimationFrame(loop);
  }

  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  return { init, resize };
})();
