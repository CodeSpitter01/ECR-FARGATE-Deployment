// Limbo Game Module (Odometer Multiplier + Kinetic Starfield Canvas)
const LimboGame = (() => {
  let busy = false;
  let recent = [];
  let canvas, ctx, w = 600, h = 440;
  let stars = [];
  let speedBoost = 1;
  let flashColor = null;
  let flashAlpha = 0;

  function init() {
    canvas = document.getElementById("limboCanvas");
    ctx = canvas.getContext("2d");
    resize();
    window.addEventListener("resize", resize);

    for (let i = 0; i < 65; i++) {
      stars.push({
        x: Math.random(),
        y: Math.random(),
        len: 8 + Math.random() * 24,
        speed: 0.002 + Math.random() * 0.006,
        alpha: 0.12 + Math.random() * 0.35,
      });
    }
    requestAnimationFrame(loop);

    document.getElementById("limboBetInput").addEventListener("input", renderMeta);
    document.getElementById("limboTargetInput").addEventListener("input", renderMeta);
    document.getElementById("limboBetBtn").addEventListener("click", launch);
    renderMeta();
  }

  function resize() {
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = rect.width;
    h = rect.height;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function loop() {
    if (ctx && w > 0 && h > 0) {
      ctx.clearRect(0, 0, w, h);
      speedBoost += (1 - speedBoost) * 0.06;
      if (flashAlpha > 0.01) {
        ctx.fillStyle = `rgba(${flashColor}, ${flashAlpha})`;
        ctx.fillRect(0, 0, w, h);
        flashAlpha *= 0.9;
      }
      ctx.strokeStyle = "rgba(177, 186, 211, 0.38)";
      ctx.lineWidth = 1.5;
      for (const s of stars) {
        s.y += s.speed * speedBoost;
        if (s.y > 1.08) { s.y = -0.05; s.x = Math.random(); }
        ctx.globalAlpha = s.alpha * Math.min(1.6, 0.7 + speedBoost * 0.16);
        ctx.beginPath();
        ctx.moveTo(s.x * w, s.y * h);
        ctx.lineTo(s.x * w, s.y * h + s.len * (0.6 + speedBoost * 0.3));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    requestAnimationFrame(loop);
  }

  function renderMeta() {
    const bet = Math.max(0, parseFloat(document.getElementById("limboBetInput").value) || 0);
    const target = Math.max(1.01, parseFloat(document.getElementById("limboTargetInput").value) || 2);
    const profit = bet * target - bet;
    const chance = Math.min(99, 99 / target);
    document.getElementById("limboProfitHint").textContent = `$${profit.toFixed(2)}`;
    document.getElementById("limboChanceReadout").textContent = `${chance.toFixed(2)}% Win Chance`;
  }

  function renderRecent() {
    document.getElementById("limboRecentPills").innerHTML = recent.map((r) =>
      `<span class="rpill ${r.won ? (r.result >= 10 ? "high" : "win") : "loss"}">${r.result.toFixed(2)}×</span>`
    ).join("");
  }

  async function launch() {
    if (!WagerApp.requireAuth("limbo")) return;
    if (busy) return;
    const bet = parseFloat(document.getElementById("limboBetInput").value);
    const target = parseFloat(document.getElementById("limboTargetInput").value);
    if (!bet || bet < 0.1) return WagerApp.toast("Minimum bet is $0.10", "err");
    if (!target || target < 1.01) return WagerApp.toast("Target multiplier must be ≥ 1.01×", "err");

    busy = true;
    const btn = document.getElementById("limboBetBtn");
    const readout = document.getElementById("limboReadout");
    const sub = document.getElementById("limboSub");
    const stage = document.getElementById("limboStage");
    btn.disabled = true;
    readout.className = "limbo-readout";
    speedBoost = 12;

    try {
      const data = await WagerApp.api("/api/limbo/play", "POST", {
        bet, target_multiplier: target
      });
      WagerApp.setUser(data.user);

      // Animate rapid odometer climb toward exact result
      const startTime = performance.now();
      const dur = 520;
      const finalVal = data.result;
      await new Promise((resolve) => {
        function step(now) {
          const t = Math.min(1, (now - startTime) / dur);
          const ease = 1 - Math.pow(1 - t, 3);
          const displayVal = 1.0 + (finalVal - 1.0) * ease;
          readout.textContent = `${displayVal.toFixed(2)}×`;
          if (t < 1) requestAnimationFrame(step);
          else resolve();
        }
        requestAnimationFrame(step);
      });

      readout.textContent = `${finalVal.toFixed(2)}×`;
      if (data.won) {
        readout.classList.add("win");
        sub.textContent = `HIT! Paid ${WagerApp.fmtMoney(data.payout_cents)} (Target ${target.toFixed(2)}×)`;
        flashColor = "0, 231, 1";
        flashAlpha = 0.22;
        WagerAudio.win();
      } else {
        readout.classList.add("loss");
        sub.textContent = `Missed target ${target.toFixed(2)}× — landed at ${finalVal.toFixed(2)}×`;
        flashColor = "237, 65, 99";
        flashAlpha = 0.22;
        stage.classList.add("shake");
        setTimeout(() => stage.classList.remove("shake"), 420);
        WagerAudio.loss();
      }

      recent.unshift({ result: finalVal, won: data.won });
      if (recent.length > 10) recent.pop();
      renderRecent();
    } catch (e) {
      WagerApp.toast(e.message, "err");
    } finally {
      busy = false;
      btn.disabled = false;
    }
  }

  return { init, resize, renderMeta };
})();
