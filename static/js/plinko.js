// Plinko Game Module — HiDPI 2D Canvas Peg Physics (Verified Stake 99% RTP Tables)
const PlinkoGame = (() => {
  let tables = null;
  let rows = 16;
  let risk = "medium";
  let canvas, ctx, w = 680, h = 520;
  let balls = [];
  let pegFlashes = new Map(); // "r,c" -> { t: 0..1 }
  let bucketBounce = [];      // per-bucket spring offset
  let particles = [];
  let railHistory = [];
  let autoTimer = null;
  let autoRemaining = 0;
  let lastFrame = performance.now();

  const RISK_BALL_COLOR = {
    low: ["#00e701", "#86efac"],
    medium: ["#facc15", "#fef08a"],
    high: ["#f43f5e", "#fda4af"],
  };

  function bucketColor(idx, total) {
    const center = (total - 1) / 2;
    const d = Math.abs(idx - center) / Math.max(1, center); // 0 = center, 1 = edge
    if (d > 0.8) return { bg: "#ef4444", shadow: "#991b1b", text: "#fff" };
    if (d > 0.55) return { bg: "#f97316", shadow: "#9a3412", text: "#fff" };
    if (d > 0.3) return { bg: "#f59e0b", shadow: "#92400e", text: "#0f172a" };
    return { bg: "#facc15", shadow: "#a16207", text: "#0f172a" };
  }

  function layout() {
    const padX = Math.max(38, w * 0.08);
    const topY = 48;
    const bottomY = h - 64;
    const usableH = bottomY - topY;
    const usableW = Math.min(w - padX * 2, usableH * 1.18);
    const stepY = usableH / Math.max(1, rows);
    const stepX = usableW / Math.max(1, rows);
    const startX = w / 2;
    const pegR = Math.max(2.6, Math.min(5.2, stepX * 0.145));
    const ballR = Math.max(4.8, Math.min(9.5, stepX * 0.255));
    return { topY, bottomY, stepY, stepX, startX, pegR, ballR };
  }

  function pegPos(r, c, L) {
    return {
      x: L.startX + (c - r / 2) * L.stepX,
      y: L.topY + r * L.stepY,
    };
  }

  function resetBucketSprings() {
    bucketBounce = Array.from({ length: rows + 1 }, () => ({ y: 0, vy: 0, flash: 0 }));
  }

  async function init() {
    canvas = document.getElementById("plinkoCanvas");
    ctx = canvas.getContext("2d");
    resetBucketSprings();
    resize();
    window.addEventListener("resize", resize);

    try {
      tables = await WagerApp.api("/api/plinko/tables");
    } catch (_) {
      tables = null;
    }

    document.querySelectorAll("#plinkoRiskBtns .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (balls.length > 0) return WagerApp.toast("Wait for falling balls to land before changing risk", "info");
        document.querySelectorAll("#plinkoRiskBtns .seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        risk = btn.dataset.risk;
        WagerAudio.click();
      });
    });

    const rSlider = document.getElementById("plinkoRowsRange");
    rSlider.addEventListener("input", () => {
      if (balls.length > 0) {
        rSlider.value = rows;
        return;
      }
      rows = parseInt(rSlider.value, 10);
      document.getElementById("plinkoRowsVal").textContent = rows;
      resetBucketSprings();
      pegFlashes.clear();
    });

    document.getElementById("plinkoDropBtn").addEventListener("click", dropBall);
    document.getElementById("plinkoAutoBtn").addEventListener("click", toggleAuto);

    // Spacebar quick-drop when Plinko panel is visible
    window.addEventListener("keydown", (e) => {
      if (e.code !== "Space") return;
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      const panel = document.getElementById("panel-plinko");
      if (panel && panel.classList.contains("active") && document.getElementById("gameView").classList.contains("active")) {
        e.preventDefault();
        dropBall();
      }
    });

    requestAnimationFrame(loop);
  }

  function resize() {
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    if (rect.width < 20) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = Math.max(320, rect.width - 24);
    h = 520;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function getTable() {
    if (!tables || !tables[rows] || !tables[rows][risk]) {
      return Array.from({ length: rows + 1 }, () => 1);
    }
    return tables[rows][risk];
  }

  function spawnParticles(x, y, color, count = 10) {
    for (let i = 0; i < count; i++) {
      const ang = -Math.PI * Math.random() + (Math.random() - 0.5) * 0.4;
      const spd = 65 + Math.random() * 140;
      particles.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 35,
        life: 1,
        color,
        r: 2 + Math.random() * 2.5,
      });
    }
  }

  function pushRail(mult, idx, total) {
    const c = bucketColor(idx, total);
    railHistory.unshift({ mult, bg: c.bg, text: c.text });
    if (railHistory.length > 5) railHistory.pop();
    const el = document.getElementById("plinkoHistoryRail");
    el.innerHTML = railHistory.map((p) =>
      `<div class="plinko-hist-pill" style="background:${p.bg};color:${p.text}">${p.mult}×</div>`
    ).join("");
  }

  function toggleAuto() {
    const btn = document.getElementById("plinkoAutoBtn");
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
      autoRemaining = 0;
      btn.textContent = "Start Auto";
      return;
    }
    if (!WagerApp.requireAuth("plinko")) return;
    const count = Math.max(1, Math.min(100, parseInt(document.getElementById("plinkoAutoCount").value, 10) || 10));
    autoRemaining = count;
    btn.textContent = `Stop (${autoRemaining})`;
    dropBall();
    autoRemaining--;
    if (autoRemaining <= 0) {
      btn.textContent = "Start Auto";
      return;
    }
    autoTimer = setInterval(() => {
      if (autoRemaining <= 0) {
        clearInterval(autoTimer);
        autoTimer = null;
        btn.textContent = "Start Auto";
        return;
      }
      dropBall();
      autoRemaining--;
      btn.textContent = autoRemaining > 0 ? `Stop (${autoRemaining})` : "Start Auto";
      if (autoRemaining <= 0) {
        clearInterval(autoTimer);
        autoTimer = null;
      }
    }, 340);
  }

  async function dropBall() {
    if (!WagerApp.requireAuth("plinko")) return;
    const bet = parseFloat(document.getElementById("plinkoBetInput").value);
    if (!bet || bet < 0.1) {
      if (autoTimer) toggleAuto();
      return WagerApp.toast("Minimum bet is $0.10", "err");
    }
    try {
      const data = await WagerApp.api("/api/plinko/drop", "POST", { bet, rows, risk });
      const L = layout();
      const [c1, c2] = RISK_BALL_COLOR[risk] || RISK_BALL_COLOR.medium;
      // Optimistically deduct bet immediately; credit exact payout & sync server stats on impact
      const curU = WagerApp.getUser();
      if (curU) {
        const betCents = Math.round(bet * 100);
        WagerApp.setUser({ ...curU, balance_cents: Math.max(0, curU.balance_cents - betCents) });
      }

      // Compute exact hop duration scaled so both 8 and 16 rows feel crisp & weighty
      const hopDur = rows >= 14 ? 0.125 : rows >= 11 ? 0.14 : 0.165;
      balls.push({
        path: data.path,
        bucket: data.bucket,
        mult: data.multiplier,
        payoutCents: data.payout_cents,
        userAfter: data.user,
        row: -1,          // -1 = initial freefall to row 0 top peg
        col: 0,
        segTime: 0,
        segDur: 0.16,
        fromX: L.startX + (Math.random() - 0.5) * 6,
        fromY: L.topY - 30,
        toX: L.startX,
        toY: L.topY - L.pegR - L.ballR,
        hopDur,
        kick: 0,
        x: L.startX,
        y: L.topY - 30,
        trail: [],
        c1, c2,
        wobble: (Math.random() - 0.5) * 4.5,
      });
    } catch (e) {
      if (autoTimer) toggleAuto();
      WagerApp.toast(e.message, "err");
    }
  }

  function stepBalls(dt, L) {
    const alive = [];
    for (const b of balls) {
      b.segTime += dt;
      const tNorm = Math.min(1, b.segTime / b.segDur);

      // Parabolic gravity bounce between pegs: y(t) = y0 + v0*t + 0.5*g*t^2
      const dy = b.toY - b.fromY;
      const v0 = b.kick;
      const g = (2 * (dy - v0 * b.segDur)) / (b.segDur * b.segDur);
      const t = b.segTime <= b.segDur ? b.segTime : b.segDur;
      b.y = b.fromY + v0 * t + 0.5 * g * t * t;

      // Natural lateral arc + slight damped wobble
      const easeX = 1 - Math.pow(1 - tNorm, 1.35);
      const sway = Math.sin(tNorm * Math.PI) * b.wobble;
      b.x = b.fromX + (b.toX - b.fromX) * easeX + sway;

      b.trail.push({ x: b.x, y: b.y });
      if (b.trail.length > 9) b.trail.shift();

      if (b.segTime >= b.segDur) {
        if (b.row < rows - 1) {
          // Hit next peg!
          const curRow = b.row + 1;
          const curCol = b.col;
          const dir = b.path[curRow]; // 0 left, 1 right
          const nextCol = curCol + dir;

          // Flash peg
          pegFlashes.set(`${curRow},${curCol}`, 1.0);
          const pCur = pegPos(curRow, curCol, L);
          spawnParticles(pCur.x, pCur.y, "rgba(255,255,255,0.8)", 2);
          WagerAudio.pegTick(curRow / Math.max(1, rows));

          // Set up next parabolic hop
          b.row = curRow;
          b.col = nextCol;
          b.fromX = pCur.x + (dir === 1 ? L.pegR * 0.65 : -L.pegR * 0.65);
          b.fromY = pCur.y - L.pegR - L.ballR * 0.65;
          b.segTime = 0;
          b.segDur = b.hopDur * (0.94 + Math.random() * 0.12);
          b.kick = -L.stepY * 2.15; // crisp upward ricochet kick off peg!
          b.wobble = (dir === 1 ? 1 : -1) * (1.8 + Math.random() * 3.0);

          if (curRow < rows - 1) {
            const pNext = pegPos(curRow + 1, nextCol, L);
            b.toX = pNext.x;
            b.toY = pNext.y - L.pegR - L.ballR;
          } else {
            // Final drop directly into target multiplier bucket!
            const bx = L.startX + (nextCol - rows / 2) * L.stepX;
            b.toX = bx;
            b.toY = L.topY + rows * L.stepY + 8;
          }
          alive.push(b);
        } else {
          // Landed inside multiplier bucket!
          const idx = b.bucket;
          if (bucketBounce[idx]) {
            bucketBounce[idx].vy = 140;
            bucketBounce[idx].flash = 1.0;
          }
          const bx = L.startX + (idx - rows / 2) * L.stepX;
          const by = L.topY + rows * L.stepY + 14;
          const colInfo = bucketColor(idx, rows + 1);
          spawnParticles(bx, by, colInfo.bg, 12);

          const edgeNorm = Math.abs(idx - rows / 2) / Math.max(1, rows / 2);
          WagerAudio.bucket(edgeNorm, b.mult >= 1);
          pushRail(b.mult, idx, rows + 1);
          const cu = WagerApp.getUser();
          if (balls.length === 1) {
            // Last active ball in flight — snap to authoritative server account snapshot
            WagerApp.setUser(b.userAfter);
          } else if (cu) {
            WagerApp.setUser({ ...cu, balance_cents: cu.balance_cents + b.payoutCents });
          }
        }
      } else {
        alive.push(b);
      }
    }
    balls = alive;
  }

  function loop(now) {
    const dt = Math.min(0.04, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;

    if (ctx && w > 0 && h > 0) {
      const L = layout();
      stepBalls(dt, L);

      ctx.clearRect(0, 0, w, h);

      // Update peg flashes
      for (const [k, v] of pegFlashes.entries()) {
        const nv = v - dt * 3.4;
        if (nv <= 0) pegFlashes.delete(k);
        else pegFlashes.set(k, nv);
      }

      // Draw pegs + glow ripples
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c <= r; c++) {
          const p = pegPos(r, c, L);
          const fl = pegFlashes.get(`${r},${c}`) || 0;
          if (fl > 0) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, L.pegR + (1 - fl) * 14, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(255, 255, 255, ${fl * 0.55})`;
            ctx.lineWidth = 2;
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.arc(p.x, p.y, L.pegR + fl * 1.4, 0, Math.PI * 2);
          ctx.fillStyle = fl > 0.2 ? "#ffffff" : "#e2e8f0";
          ctx.shadowColor = fl > 0 ? "#ffffff" : "rgba(0,0,0,0.4)";
          ctx.shadowBlur = fl > 0 ? 12 : 4;
          ctx.fill();
          ctx.shadowBlur = 0;
        }
      }

      // Draw multiplier buckets with spring bounce
      const table = getTable();
      const total = rows + 1;
      const bw = Math.max(18, L.stepX * 0.92);
      const bh = 30;
      const baseBY = L.topY + rows * L.stepY + 4;

      for (let i = 0; i < total; i++) {
        const sp = bucketBounce[i] || { y: 0, vy: 0, flash: 0 };
        // Damped spring integration
        const force = -190 * sp.y - 16 * sp.vy;
        sp.vy += force * dt;
        sp.y += sp.vy * dt;
        if (sp.flash > 0) sp.flash = Math.max(0, sp.flash - dt * 2.8);

        const cx = L.startX + (i - rows / 2) * L.stepX;
        const bx = cx - bw / 2;
        const by = baseBY + sp.y;
        const ci = bucketColor(i, total);

        // Bottom 3D lip
        ctx.fillStyle = ci.shadow;
        roundRect(ctx, bx, by + 3, bw, bh, 6);
        ctx.fill();

        // Top face
        ctx.fillStyle = sp.flash > 0.2 ? "#ffffff" : ci.bg;
        if (sp.flash > 0) {
          ctx.shadowColor = ci.bg;
          ctx.shadowBlur = 18 * sp.flash;
        }
        roundRect(ctx, bx, by, bw, bh, 6);
        ctx.fill();
        ctx.shadowBlur = 0;

        // Label
        const mult = table[i];
        const label = mult >= 100 ? `${mult}` : `${mult}x`;
        ctx.fillStyle = sp.flash > 0.2 ? "#071824" : ci.text;
        ctx.font = `900 ${total >= 15 ? 8.5 : total >= 12 ? 9.5 : 11}px Montserrat, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, cx, by + bh / 2 + 0.5);
      }

      // Draw balls + glowing motion trails
      for (const b of balls) {
        if (b.trail.length > 1) {
          for (let i = 0; i < b.trail.length - 1; i++) {
            const p = b.trail[i];
            const frac = (i + 1) / b.trail.length;
            ctx.beginPath();
            ctx.arc(p.x, p.y, L.ballR * frac * 0.72, 0, Math.PI * 2);
            ctx.fillStyle = b.c1;
            ctx.globalAlpha = frac * 0.28;
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
        const grad = ctx.createRadialGradient(b.x - L.ballR * 0.3, b.y - L.ballR * 0.3, 1, b.x, b.y, L.ballR);
        grad.addColorStop(0, b.c2);
        grad.addColorStop(1, b.c1);
        ctx.beginPath();
        ctx.arc(b.x, b.y, L.ballR, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.shadowColor = b.c1;
        ctx.shadowBlur = 14;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = "rgba(255,255,255,0.6)";
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      // Draw particles
      const aliveP = [];
      for (const p of particles) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 320 * dt;
        p.life -= dt * 2.2;
        if (p.life > 0) {
          ctx.globalAlpha = p.life;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
          aliveP.push(p);
        }
      }
      ctx.globalAlpha = 1;
      particles = aliveP;
    }

    requestAnimationFrame(loop);
  }

  function roundRect(c, x, y, width, height, radius) {
    c.beginPath();
    c.moveTo(x + radius, y);
    c.lineTo(x + width - radius, y);
    c.quadraticCurveTo(x + width, y, x + width, y + radius);
    c.lineTo(x + width, y + height - radius);
    c.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    c.lineTo(x + radius, y + height);
    c.quadraticCurveTo(x, y + height, x, y + height - radius);
    c.lineTo(x, y + radius);
    c.quadraticCurveTo(x, y, x + radius, y);
    c.closePath();
  }

  return { init, resize };
})();
