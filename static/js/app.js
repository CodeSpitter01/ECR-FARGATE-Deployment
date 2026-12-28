// Core Wager App Shell: Auth, Wallet/10-Min Timers, 5-Card Selection Tweak, Live Feed, History
const WagerApp = (() => {
  let user = null;
  let serverOffsetMs = 0; // server_time_ms - Date.now()
  let authMode = "login";
  let pendingGameAfterAuth = null;
  let feedTab = "all";
  let feedAll = [];
  let feedHigh = [];
  let myHistoryCache = [];
  let cardSelectBusy = false;

  const GAME_COLORS = {
    mines: "#00e701",
    dice: "#38bdf8",
    limbo: "#f59e0b",
    plinko: "#ec4899",
    crash: "#22c55e",
  };

  function fmtMoney(cents) {
    const neg = cents < 0;
    const abs = Math.abs(cents) / 100;
    const s = abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${neg ? "-" : ""}$${s}`;
  }

  function escapeHTML(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function toast(msg, kind = "ok") {
    const stack = document.getElementById("toastStack");
    const el = document.createElement("div");
    el.className = `toast ${kind === "err" ? "err" : kind === "info" ? "info" : ""}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  async function api(url, method = "GET", body = null) {
    const opts = { method, headers: {}, credentials: "same-origin" };
    if (body !== null) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    let data = {};
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    if (data && typeof data.server_time_ms === "number") {
      serverOffsetMs = data.server_time_ms - Date.now();
    }
    return data;
  }

  function setUser(u) {
    user = u;
    if (u && typeof u.server_time_ms === "number") {
      serverOffsetMs = u.server_time_ms - Date.now();
    }
    renderUserUI();
    updateRechargeTimers();
  }

  function getUser() { return user; }

  function renderUserUI() {
    const loggedIn = !!user;
    document.getElementById("walletBar").hidden = !loggedIn;
    document.getElementById("guestControls").hidden = loggedIn;
    document.getElementById("userControls").hidden = !loggedIn;
    document.getElementById("heroGuestCTA").hidden = loggedIn;
    document.getElementById("heroUserStats").hidden = !loggedIn;

    if (loggedIn) {
      const balStr = (user.balance_cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      document.getElementById("headerBalance").textContent = balStr;
      document.getElementById("headerUsername").textContent = user.username;
      document.getElementById("userAvatar").textContent = user.username.charAt(0).toUpperCase();
      document.getElementById("headerWL").textContent = `${user.wins}W • ${user.losses}L`;

      document.getElementById("heroBal").textContent = fmtMoney(user.balance_cents);
      document.getElementById("heroPlayed").textContent = user.total_games;
      document.getElementById("heroWins").textContent = user.wins;
      document.getElementById("heroLosses").textContent = user.losses;
      const pEl = document.getElementById("heroProfit");
      pEl.textContent = (user.net_profit_cents >= 0 ? "+" : "") + fmtMoney(user.net_profit_cents);
      pEl.className = `hstat-val ${user.net_profit_cents >= 0 ? "text-green" : "text-red"}`;

      document.getElementById("modalWalletBalance").textContent = fmtMoney(user.balance_cents);
      document.getElementById("modalPlayedStat").textContent = `${user.total_games} played`;
      document.getElementById("modalWinsStat").textContent = `${user.wins}W`;
      document.getElementById("modalLossesStat").textContent = `${user.losses}L`;

      ["minesBalHint", "diceBalHint", "limboBalHint", "plinkoBalHint", "crashBalHint"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.textContent = fmtMoney(user.balance_cents);
      });

      document.getElementById("fairServerHash").value = user.server_seed_hash || "";
      document.getElementById("fairNonce").value = user.nonce || 0;
      document.getElementById("fairPrevSeed").value = user.prev_server_seed || "";
      const cInp = document.getElementById("fairClientSeed");
      if (document.activeElement !== cInp) cInp.value = user.client_seed || "";
    } else {
      ["minesBalHint", "diceBalHint", "limboBalHint", "plinkoBalHint", "crashBalHint"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.textContent = "Sign in";
      });
      document.getElementById("walletReadyDot").hidden = true;
      document.getElementById("sideReadyPill").hidden = true;
    }

    if (feedTab === "mine") refreshMyFeed();
  }

  function updateRechargeTimers() {
    if (!user) return;
    const nowServer = Date.now() + serverOffsetMs;
    const tiers = ["10", "50", "100"];
    const totalMs = 10 * 60 * 1000;
    let readyCount = 0;

    tiers.forEach((t) => {
      const nextMs = (user.recharge_cooldowns && user.recharge_cooldowns[t]) || 0;
      const remMs = Math.max(0, nextMs - nowServer);
      const card = document.querySelector(`.recharge-card[data-tier="${t}"]`);
      const timerEl = document.getElementById(`timer-${t}`);
      const bar = document.getElementById(`prog-${t}`);
      const btn = document.getElementById(`btn-recharge-${t}`);
      if (!card || !timerEl || !bar || !btn) return;

      if (remMs <= 0) {
        readyCount++;
        card.classList.add("ready");
        timerEl.className = "rc-timer";
        timerEl.textContent = "Ready now";
        bar.className = "rc-progress-bar";
        bar.style.width = "100%";
        btn.disabled = false;
        btn.textContent = `Add $${t}`;
      } else {
        card.classList.remove("ready");
        const sec = Math.ceil(remMs / 1000);
        const mm = String(Math.floor(sec / 60)).padStart(2, "0");
        const ss = String(sec % 60).padStart(2, "0");
        timerEl.className = "rc-timer cooling";
        timerEl.textContent = `Next in ${mm}:${ss}`;
        const pct = Math.max(0, Math.min(100, ((totalMs - remMs) / totalMs) * 100));
        bar.className = "rc-progress-bar cooling";
        bar.style.width = `${pct}%`;
        btn.disabled = true;
        btn.textContent = `Wait ${mm}:${ss}`;
      }
    });

    const dot = document.getElementById("walletReadyDot");
    const pill = document.getElementById("sideReadyPill");
    dot.hidden = readyCount === 0;
    pill.hidden = readyCount === 0;
    pill.textContent = readyCount;
  }

  function openModal(id) {
    document.getElementById(id).hidden = false;
  }
  function closeModal(id) {
    document.getElementById(id).hidden = true;
  }

  function showAuthModal(mode = "login", gameAfter = null) {
    authMode = mode;
    pendingGameAfterAuth = gameAfter;
    document.getElementById("authError").hidden = true;
    document.getElementById("tabLoginBtn").classList.toggle("active", mode === "login");
    document.getElementById("tabRegisterBtn").classList.toggle("active", mode === "register");
    document.getElementById("authSubmitBtn").textContent = mode === "login" ? "Sign In" : "Create ID & Play";
    document.getElementById("authModalSubtitle").textContent = gameAfter
      ? `Selected: ${gameAfter.toUpperCase()} — ${mode === "login" ? "sign in" : "create an ID"} to play`
      : "Create your ID to save wallet, wins & losses";
    openModal("authModal");
    setTimeout(() => document.getElementById("authUsername").focus(), 40);
  }

  function requireAuth(game = null) {
    if (user) return true;
    showAuthModal("register", game);
    return false;
  }

  async function refreshMe() {
    try {
      const data = await api("/api/auth/me");
      if (typeof data.server_time_ms === "number") serverOffsetMs = data.server_time_ms - Date.now();
      setUser(data.user || null);
      if (data.user) MinesGame.syncFromServer();
    } catch (_) {}
  }

  function showLobby() {
    document.getElementById("lobbyView").classList.add("active");
    document.getElementById("gameView").classList.remove("active");
    document.querySelectorAll(".game-panel").forEach((p) => p.classList.remove("active"));
    document.querySelectorAll(".nav-item, .mode-pill").forEach((n) => n.classList.remove("active"));
    document.querySelectorAll('[data-nav="lobby"]').forEach((n) => n.classList.add("active"));
    document.getElementById("sidebar").classList.remove("open");
  }

  function openGame(game) {
    document.getElementById("lobbyView").classList.remove("active");
    document.getElementById("gameView").classList.add("active");
    document.querySelectorAll(".game-panel").forEach((p) => p.classList.remove("active"));
    document.getElementById(`panel-${game}`).classList.add("active");
    document.querySelectorAll(".sw-pill").forEach((p) => p.classList.toggle("active", p.dataset.game === game));
    document.querySelectorAll(".nav-item, .mode-pill").forEach((n) => n.classList.remove("active"));
    document.querySelectorAll(`.nav-item[data-game="${game}"]`).forEach((n) => n.classList.add("active"));
    document.getElementById("sidebar").classList.remove("open");

    // Re-size HiDPI canvases once visible!
    setTimeout(() => {
      if (game === "plinko") PlinkoGame.resize();
      if (game === "crash") CrashGame.resize();
      if (game === "limbo") LimboGame.resize();
    }, 30);
  }

  // Signature Front Card "Tweak & Get Big" Click Effect
  function selectFrontCard(cardEl, game) {
    if (cardSelectBusy) return;
    cardSelectBusy = true;
    const grid = document.getElementById("gameCardsGrid");
    WagerAudio.cardPop();
    grid.classList.add("selecting");
    document.querySelectorAll(".game-card").forEach((c) => c.classList.remove("card-selected"));
    cardEl.classList.add("card-selected");

    setTimeout(() => {
      grid.classList.remove("selecting");
      cardEl.classList.remove("card-selected");
      cardSelectBusy = false;
      if (!user) {
        showAuthModal("register", game);
      } else {
        openGame(game);
      }
    }, 480);
  }

  // Live SSE Bet Feed
  function connectFeed() {
    const es = new EventSource("/api/stream/bets");
    es.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.snapshot) {
          feedAll = msg.snapshot.all_bets || [];
          feedHigh = msg.snapshot.high_rollers || [];
          updatePlayingCounts(msg.snapshot.playing_now);
          renderFeedTable(false);
        } else if (msg.bet) {
          feedAll.unshift(msg.bet);
          if (feedAll.length > 25) feedAll.pop();
          if (msg.bet.bet_cents >= 5000 || msg.bet.payout_cents >= 15000) {
            feedHigh.unshift(msg.bet);
            if (feedHigh.length > 20) feedHigh.pop();
          }
          if (msg.playing_now) updatePlayingCounts(msg.playing_now);
          if (feedTab !== "mine") renderFeedTable(true);
        }
      } catch (_) {}
    };
    es.onerror = () => {
      es.close();
      setTimeout(connectFeed, 3000);
    };
  }

  function updatePlayingCounts(map) {
    if (!map) return;
    let total = 0;
    Object.entries(map).forEach(([g, c]) => {
      total += c;
      document.querySelectorAll(`[data-live-count="${g}"]`).forEach((el) => {
        el.textContent = el.classList.contains("nav-count")
          ? (c >= 1000 ? `${(c / 1000).toFixed(1)}k` : `${c}`)
          : c.toLocaleString("en-US");
      });
    });
    const totEl = document.getElementById("totalPlayingText");
    if (totEl) totEl.textContent = `${total.toLocaleString("en-US")} playing`;
  }

  async function refreshMyFeed() {
    if (!user) { myHistoryCache = []; renderFeedTable(false); return; }
    try {
      const data = await api("/api/history?limit=25");
      myHistoryCache = data.history || [];
      renderFeedTable(false);
    } catch (_) {}
  }

  function renderFeedTable(animateTop) {
    const tbody = document.getElementById("feedTableBody");
    const rows = feedTab === "all" ? feedAll : feedTab === "high" ? feedHigh : myHistoryCache;
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:24px;color:#7b8ba1">${
        feedTab === "mine" && !user ? "Log in to see your personal bet history" : "Waiting for bets..."
      }</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.slice(0, 18).map((r, i) => {
      const col = GAME_COLORS[r.game] || "#00e701";
      const isWin = r.payout_cents > r.bet_cents;
      const isPush = r.payout_cents === r.bet_cents;
      const payText = isWin ? `+${fmtMoney(r.payout_cents)}` : isPush ? fmtMoney(r.payout_cents) : fmtMoney(0);
      const payCls = isWin ? "text-green" : isPush ? "" : "";
      const multCls = isWin ? "text-green" : isPush ? "" : "";
      return `<tr class="${animateTop && i === 0 ? "fresh-row" : ""}">
        <td><span class="game-badge"><i style="background:${col}"></i>${escapeHTML(r.game)}</span></td>
        <td class="user-cell ${r.username === "Hidden" ? "hidden-user" : ""}">${escapeHTML(r.username || (user && user.username) || "Hidden")}</td>
        <td class="num">${fmtMoney(r.bet_cents)}</td>
        <td class="num ${multCls}">${r.multiplier.toFixed(2)}×</td>
        <td class="num ${payCls}">${payText}</td>
      </tr>`;
    }).join("");
  }

  // History Modal
  async function openHistoryModal(gameFilter = "all") {
    if (!requireAuth()) return;
    openModal("historyModal");
    try {
      const data = await api(`/api/history?limit=100&game=${encodeURIComponent(gameFilter)}`);
      const u = data.user;
      setUser(u);
      document.getElementById("hkPlayed").textContent = u.total_games;
      document.getElementById("hkWins").textContent = u.wins;
      document.getElementById("hkLosses").textContent = u.losses;
      const wr = u.total_games > 0 ? ((u.wins / u.total_games) * 100).toFixed(1) : "0.0";
      document.getElementById("hkWinRate").textContent = `${wr}%`;
      document.getElementById("hkWagered").textContent = fmtMoney(u.total_wagered_cents);
      const p = document.getElementById("hkProfit");
      p.textContent = (u.net_profit_cents >= 0 ? "+" : "") + fmtMoney(u.net_profit_cents);
      p.className = u.net_profit_cents >= 0 ? "text-green" : "text-red";

      const games = ["mines", "dice", "limbo", "plinko", "crash"];
      document.getElementById("perGameStrip").innerHTML = games.map((g) => {
        const st = (u.game_stats && u.game_stats[g]) || { played: 0, wins: 0, losses: 0, wagered_cents: 0, won_cents: 0 };
        const net = st.won_cents - st.wagered_cents;
        return `<div class="pg-card">
          <strong style="color:${GAME_COLORS[g]}">${g}</strong>
          <div>${st.played} games • <span class="text-green">${st.wins}W</span> / <span class="text-red">${st.losses}L</span></div>
          <div class="${net >= 0 ? "text-green" : "text-red"}" style="font-weight:800;margin-top:2px">${net >= 0 ? "+" : ""}${fmtMoney(net)}</div>
        </div>`;
      }).join("");

      const hist = data.history || [];
      document.getElementById("historyModalBody").innerHTML = hist.length
        ? hist.map((r) => `<tr>
            <td><span class="game-badge"><i style="background:${GAME_COLORS[r.game] || "#fff"}"></i>${escapeHTML(r.game)}</span></td>
            <td>${escapeHTML(r.detail || "-")}</td>
            <td class="num">${fmtMoney(r.bet_cents)}</td>
            <td class="num">${r.multiplier.toFixed(2)}×</td>
            <td class="num ${r.outcome === "win" ? "text-green" : ""}">${fmtMoney(r.payout_cents)}</td>
            <td><span class="outcome-pill ${r.outcome}">${r.outcome}</span></td>
          </tr>`).join("")
        : `<tr><td colspan="6" style="text-align:center;padding:24px;color:#7b8ba1">No bets played yet in this filter.</td></tr>`;
    } catch (e) {
      toast(e.message, "err");
    }
  }

  // Shared Preset Bet Chips + 1/2, 2x, Max wiring
  function wireBetHelpers() {
    document.querySelectorAll(".preset-chips").forEach((group) => {
      const targetId = group.dataset.chipTarget;
      const inp = document.getElementById(targetId);
      const chips = group.querySelectorAll(".chip");
      chips.forEach((chip) => {
        chip.addEventListener("click", () => {
          if (inp.disabled) return;
          inp.value = parseFloat(chip.dataset.val).toFixed(2);
          inp.dispatchEvent(new Event("input", { bubbles: true }));
          chips.forEach((c) => c.classList.remove("active"));
          chip.classList.add("active");
          WagerAudio.click();
        });
      });
      inp.addEventListener("input", () => {
        const cur = parseFloat(inp.value);
        chips.forEach((c) => c.classList.toggle("active", Math.abs(parseFloat(c.dataset.val) - cur) < 0.001));
      });
    });

    document.querySelectorAll("[data-mult-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inp = document.getElementById(btn.dataset.multTarget);
        if (inp.disabled) return;
        const factor = parseFloat(btn.dataset.factor);
        const cur = Math.max(0.1, parseFloat(inp.value) || 1);
        inp.value = Math.max(0.1, cur * factor).toFixed(2);
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      });
    });

    document.querySelectorAll("[data-max-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inp = document.getElementById(btn.dataset.maxTarget);
        if (inp.disabled || !user) return;
        inp.value = Math.max(0.1, user.balance_cents / 100).toFixed(2);
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      });
    });
  }

  function updateSoundIcons() {
    const m = WagerAudio.isMuted();
    document.getElementById("soundOnIcon").hidden = m;
    document.getElementById("soundOffIcon").hidden = !m;
  }

  function wireEvents() {
    document.getElementById("logoBtn").addEventListener("click", showLobby);
    document.getElementById("topbarLogo").addEventListener("click", showLobby);
    document.getElementById("backLobbyBtn").addEventListener("click", showLobby);
    document.getElementById("sidebarOpenBtn").addEventListener("click", () => document.getElementById("sidebar").classList.add("open"));
    document.getElementById("sidebarCloseBtn").addEventListener("click", () => document.getElementById("sidebar").classList.remove("open"));

    document.getElementById("soundToggleBtn").addEventListener("click", () => {
      WagerAudio.toggleMute();
      updateSoundIcons();
    });
    updateSoundIcons();

    document.querySelectorAll("[data-nav]").forEach((el) => {
      el.addEventListener("click", () => {
        if (el.dataset.nav === "lobby") showLobby();
        if (el.dataset.nav === "history") openHistoryModal();
      });
    });

    // 5 Front Cards — tweak & grow selection!
    document.querySelectorAll(".game-card").forEach((card) => {
      card.addEventListener("click", () => selectFrontCard(card, card.dataset.game));
    });

    // Sidebar / switcher game navigation
    document.querySelectorAll(".nav-item[data-game], .sw-pill[data-game]").forEach((el) => {
      el.addEventListener("click", () => {
        const g = el.dataset.game;
        if (!user) return showAuthModal("register", g);
        WagerAudio.click();
        openGame(g);
      });
    });

    // Auth modal triggers
    document.getElementById("openLoginBtn").addEventListener("click", () => showAuthModal("login"));
    document.getElementById("openRegisterBtn").addEventListener("click", () => showAuthModal("register"));
    document.getElementById("heroLoginBtn").addEventListener("click", () => showAuthModal("login"));
    document.getElementById("heroRegisterBtn").addEventListener("click", () => showAuthModal("register"));
    document.getElementById("tabLoginBtn").addEventListener("click", () => showAuthModal("login", pendingGameAfterAuth));
    document.getElementById("tabRegisterBtn").addEventListener("click", () => showAuthModal("register", pendingGameAfterAuth));

    document.getElementById("authForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const username = document.getElementById("authUsername").value.trim();
      const password = document.getElementById("authPassword").value;
      const errEl = document.getElementById("authError");
      errEl.hidden = true;
      try {
        const url = authMode === "login" ? "/api/auth/login" : "/api/auth/register";
        const data = await api(url, "POST", { username, password });
        setUser(data.user);
        closeModal("authModal");
        toast(authMode === "login" ? `Welcome back, ${data.user.username}!` : `ID created! Starting with $100.00.`);
        WagerAudio.win();
        MinesGame.syncFromServer();
        const go = pendingGameAfterAuth;
        pendingGameAfterAuth = null;
        if (go) openGame(go);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    document.getElementById("logoutBtn").addEventListener("click", async () => {
      await api("/api/auth/logout", "POST", {}).catch(() => {});
      setUser(null);
      showLobby();
      toast("Logged out cleanly", "info");
    });

    // Wallet & Recharge
    const openWallet = () => { if (!requireAuth()) return; updateRechargeTimers(); openModal("walletModal"); };
    document.getElementById("headerWalletBtn").addEventListener("click", openWallet);
    document.getElementById("sideWalletBtn").addEventListener("click", openWallet);

    document.querySelectorAll("[data-recharge]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!requireAuth()) return;
        const amount = parseInt(btn.dataset.recharge, 10);
        try {
          const data = await api("/api/wallet/recharge", "POST", { amount });
          setUser(data.user);
          WagerAudio.win();
          toast(`+$${amount}.00 added to wallet! Next $${amount} timer: 10:00`);
        } catch (e) {
          toast(e.message, "err");
          refreshMe();
        }
      });
    });

    // History & Fairness
    document.getElementById("sideHistoryBtn").addEventListener("click", () => openHistoryModal());
    document.getElementById("userStatsBtn").addEventListener("click", () => openHistoryModal());
    document.getElementById("historyFilterSelect").addEventListener("change", (e) => openHistoryModal(e.target.value));

    const openFair = () => { if (!requireAuth()) return; renderUserUI(); openModal("fairModal"); };
    document.getElementById("sideFairBtn").addEventListener("click", openFair);
    document.getElementById("arenaFairBtn").addEventListener("click", openFair);
    document.getElementById("rotateSeedsBtn").addEventListener("click", async () => {
      const client_seed = document.getElementById("fairClientSeed").value.trim();
      try {
        const data = await api("/api/fairness/rotate", "POST", { client_seed });
        setUser(data.user);
        toast("Seeds rotated! Previous server seed revealed.");
      } catch (e) { toast(e.message, "err"); }
    });

    // Modal close buttons & backdrop click
    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => { if (e.target === bd) bd.hidden = true; });
    });

    // Feed tabs
    document.querySelectorAll(".feed-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll(".feed-tab").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        feedTab = tab.dataset.feed;
        if (feedTab === "mine") refreshMyFeed();
        else renderFeedTable(false);
      });
    });

    wireBetHelpers();
  }

  async function init() {
    wireEvents();
    MinesGame.init();
    DiceGame.init();
    LimboGame.init();
    PlinkoGame.init();
    CrashGame.init();
    connectFeed();
    await refreshMe();
    setInterval(updateRechargeTimers, 500);
  }

  window.addEventListener("DOMContentLoaded", init);
  return { api, setUser, getUser, refreshMe, requireAuth, toast, fmtMoney };
})();
