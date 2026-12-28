// Mines Game Module (5x5 Grid, 1-24 Mines, Server-Authoritative)
const MinesGame = (() => {
  const GEM_SVG = `<svg viewBox="0 0 64 64" fill="none">
    <polygon points="32,6 54,28 32,58 10,28" fill="#00e701"/>
    <polygon points="32,6 54,28 32,28" fill="#86efac" opacity="0.85"/>
    <polygon points="10,28 32,28 32,58" fill="#16a34a" opacity="0.75"/>
    <polygon points="32,6 22,28 32,28" fill="#dcfce7" opacity="0.5"/>
  </svg>`;

  const BOMB_SVG = `<svg viewBox="0 0 64 64" fill="none">
    <circle cx="32" cy="36" r="18" fill="#ed4163"/>
    <circle cx="26" cy="30" r="5" fill="#fda4af" opacity="0.55"/>
    <rect x="27" y="13" width="10" height="7" rx="2" fill="#334155"/>
    <path d="M32 13 C34 7, 42 6, 46 10" stroke="#fde047" stroke-width="3.2" stroke-linecap="round"/>
    <circle cx="47" cy="10" r="4" fill="#fef08a"/>
  </svg>`;

  let active = false;
  let busy = false;
  let currentBet = 0;
  let mineCount = 3;
  let revealed = [];
  let tiles = [];
  let overlayTimer = null;

  function calcMult(mines, gems) {
    if (gems <= 0) return 1.0;
    let p = 1.0;
    for (let i = 0; i < gems; i++) {
      p *= (25 - mines - i) / (25 - i);
    }
    return Math.floor((0.99 / p) * 100 + 1e-9) / 100;
  }

  function init() {
    const sel = document.getElementById("minesCountSelect");
    for (let i = 1; i <= 24; i++) {
      const opt = document.createElement("option");
      opt.value = i;
      opt.textContent = `${i} ${i === 1 ? "Mine" : "Mines"}`;
      if (i === 3) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener("change", () => {
      mineCount = parseInt(sel.value, 10);
      updatePreview();
    });

    const grid = document.getElementById("minesGrid");
    for (let i = 0; i < 25; i++) {
      const btn = document.createElement("button");
      btn.className = "mine-tile disabled";
      btn.dataset.idx = i;
      btn.setAttribute("aria-label", `Tile ${i + 1}`);
      btn.addEventListener("click", () => revealTile(i));
      grid.appendChild(btn);
      tiles.push(btn);
    }

    document.getElementById("minesActionBtn").addEventListener("click", () => {
      if (active) cashout();
      else startGame();
    });
    document.getElementById("minesRandomBtn").addEventListener("click", pickRandom);
    updatePreview();
  }

  function updatePreview() {
    const m = parseInt(document.getElementById("minesCountSelect").value, 10) || 3;
    document.getElementById("minesGemsLeft").textContent = `${25 - m} gems`;
    if (!active) {
      document.getElementById("minesFoundVal").textContent = "0";
      document.getElementById("minesMultVal").textContent = "1.00×";
      document.getElementById("minesNextVal").textContent = `${calcMult(m, 1).toFixed(2)}×`;
      document.getElementById("minesPayoutVal").textContent = "$0.00";
    }
  }

  function resetBoardVisuals() {
    tiles.forEach((t) => {
      t.className = active ? "mine-tile" : "mine-tile disabled";
      t.innerHTML = "";
    });
    document.getElementById("minesOverlay").hidden = true;
    document.querySelector(".mines-stage").classList.remove("shake");
  }

  function syncButtons() {
    const btn = document.getElementById("minesActionBtn");
    const rndBtn = document.getElementById("minesRandomBtn");
    const sel = document.getElementById("minesCountSelect");
    const inp = document.getElementById("minesBetInput");
    sel.disabled = active;
    inp.disabled = active;

    if (active) {
      const m = calcMult(mineCount, revealed.length);
      const payout = (currentBet * m);
      btn.classList.add("cashout-mode");
      btn.textContent = revealed.length > 0 ? `Cashout ($${payout.toFixed(2)})` : "Pick a Tile...";
      btn.disabled = revealed.length === 0 || busy;
      rndBtn.disabled = busy;
    } else {
      btn.classList.remove("cashout-mode");
      btn.textContent = "Bet";
      btn.disabled = busy;
      rndBtn.disabled = true;
    }
  }

  async function syncFromServer() {
    if (!WagerApp.getUser()) return;
    try {
      const data = await WagerApp.api("/api/mines/state");
      if (data.active) {
        active = true;
        currentBet = data.bet_cents / 100;
        mineCount = data.mine_count;
        revealed = data.revealed || [];
        document.getElementById("minesCountSelect").value = mineCount;
        document.getElementById("minesBetInput").value = currentBet.toFixed(2);
        resetBoardVisuals();
        revealed.forEach((idx) => {
          tiles[idx].className = "mine-tile revealed gem";
          tiles[idx].innerHTML = GEM_SVG;
        });
        document.getElementById("minesFoundVal").textContent = revealed.length;
        document.getElementById("minesMultVal").textContent = `${data.multiplier.toFixed(2)}×`;
        document.getElementById("minesNextVal").textContent = `${data.next_multiplier.toFixed(2)}×`;
        document.getElementById("minesPayoutVal").textContent = WagerApp.fmtMoney(data.payout_cents);
        syncButtons();
      }
    } catch (_) {}
  }

  async function startGame() {
    if (!WagerApp.requireAuth("mines")) return;
    if (busy || active) return;
    clearTimeout(overlayTimer);
    const bet = parseFloat(document.getElementById("minesBetInput").value);
    const mines = parseInt(document.getElementById("minesCountSelect").value, 10);
    if (!bet || bet < 0.1) {
      WagerApp.toast("Minimum bet is $0.10", "err");
      return;
    }
    busy = true;
    syncButtons();
    try {
      const data = await WagerApp.api("/api/mines/start", "POST", { bet, mine_count: mines });
      WagerApp.setUser(data.user);
      active = true;
      currentBet = data.bet_cents / 100;
      mineCount = data.mine_count;
      revealed = [];
      resetBoardVisuals();
      WagerAudio.click();
      document.getElementById("minesFoundVal").textContent = "0";
      document.getElementById("minesMultVal").textContent = "1.00×";
      document.getElementById("minesNextVal").textContent = `${data.next_multiplier.toFixed(2)}×`;
      document.getElementById("minesPayoutVal").textContent = "$0.00";
    } catch (e) {
      WagerApp.toast(e.message, "err");
    } finally {
      busy = false;
      syncButtons();
    }
  }

  function showResultOverlay(isWin, mult, payoutCents) {
    const ov = document.getElementById("minesOverlay");
    const card = document.getElementById("minesResultCard");
    card.className = isWin ? "result-card" : "result-card loss";
    document.getElementById("minesResultMult").textContent = isWin ? `${mult.toFixed(2)}×` : "BOOM!";
    document.getElementById("minesResultPayout").textContent = isWin
      ? WagerApp.fmtMoney(payoutCents)
      : "Mine Hit — Try Again";
    ov.hidden = false;
    clearTimeout(overlayTimer);
    overlayTimer = setTimeout(() => { ov.hidden = true; }, 2200);
  }

  function revealRemaining(minePositions, hitIdx) {
    const mineSet = new Set(minePositions || []);
    const revSet = new Set(revealed);
    for (let i = 0; i < 25; i++) {
      if (revSet.has(i)) continue;
      if (i === hitIdx) {
        tiles[i].className = "mine-tile revealed bomb";
        tiles[i].innerHTML = BOMB_SVG;
      } else if (mineSet.has(i)) {
        tiles[i].className = "mine-tile revealed bomb dimmed";
        tiles[i].innerHTML = BOMB_SVG;
      } else {
        tiles[i].className = "mine-tile revealed gem dimmed";
        tiles[i].innerHTML = GEM_SVG;
      }
    }
  }

  async function revealTile(idx) {
    if (!active || busy || revealed.includes(idx)) return;
    busy = true;
    syncButtons();
    try {
      const data = await WagerApp.api("/api/mines/reveal", "POST", { tile: idx });
      WagerApp.setUser(data.user);
      if (data.status === "gem") {
        revealed = data.revealed;
        tiles[idx].className = "mine-tile revealed gem";
        tiles[idx].innerHTML = GEM_SVG;
        WagerAudio.gem(revealed.length);
        document.getElementById("minesFoundVal").textContent = revealed.length;
        document.getElementById("minesMultVal").textContent = `${data.multiplier.toFixed(2)}×`;
        document.getElementById("minesNextVal").textContent = `${data.next_multiplier.toFixed(2)}×`;
        document.getElementById("minesPayoutVal").textContent = WagerApp.fmtMoney(data.payout_cents);
      } else if (data.status === "boom") {
        revealed = data.revealed || [];
        active = false;
        revealRemaining(data.mine_positions, idx);
        document.querySelector(".mines-stage").classList.add("shake");
        setTimeout(() => document.querySelector(".mines-stage").classList.remove("shake"), 420);
        WagerAudio.boom();
        showResultOverlay(false, 0, 0);
        document.getElementById("minesPayoutVal").textContent = "$0.00";
      } else if (data.status === "cashed_out") {
        revealed = data.revealed || [];
        active = false;
        revealRemaining(data.mine_positions, -1);
        WagerAudio.win();
        showResultOverlay(true, data.multiplier, data.payout_cents);
        document.getElementById("minesMultVal").textContent = `${data.multiplier.toFixed(2)}×`;
        document.getElementById("minesPayoutVal").textContent = WagerApp.fmtMoney(data.payout_cents);
      }
    } catch (e) {
      WagerApp.toast(e.message, "err");
    } finally {
      busy = false;
      syncButtons();
    }
  }

  async function cashout() {
    if (!active || busy || revealed.length === 0) return;
    busy = true;
    syncButtons();
    try {
      const data = await WagerApp.api("/api/mines/cashout", "POST", {});
      WagerApp.setUser(data.user);
      revealed = data.revealed || [];
      active = false;
      revealRemaining(data.mine_positions, -1);
      WagerAudio.win();
      showResultOverlay(true, data.multiplier, data.payout_cents);
      document.getElementById("minesPayoutVal").textContent = WagerApp.fmtMoney(data.payout_cents);
    } catch (e) {
      WagerApp.toast(e.message, "err");
    } finally {
      busy = false;
      syncButtons();
    }
  }

  function pickRandom() {
    if (!active || busy) return;
    const closed = [];
    for (let i = 0; i < 25; i++) if (!revealed.includes(i)) closed.push(i);
    if (closed.length === 0) return;
    revealTile(closed[Math.floor(Math.random() * closed.length)]);
  }

  return { init, syncFromServer };
})();
