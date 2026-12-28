// Dice Game Module (Roll Over / Under Slider with Coupled Inputs)
const DiceGame = (() => {
  let condition = "over"; // "over" or "under"
  let target = 50;
  let busy = false;
  let recent = [];

  function winChance() {
    return condition === "under" ? target : 100 - target;
  }

  function mult() {
    return Math.round((99 / winChance()) * 100) / 100;
  }

  function init() {
    const range = document.getElementById("diceRange");
    const multInp = document.getElementById("diceMultInput");
    const chanceInp = document.getElementById("diceChanceInput");
    const betInp = document.getElementById("diceBetInput");

    range.addEventListener("input", () => {
      target = Math.max(2, Math.min(98, parseInt(range.value, 10)));
      renderUI();
    });
    betInp.addEventListener("input", renderProfit);

    multInp.addEventListener("change", () => {
      let m = parseFloat(multInp.value);
      if (isNaN(m)) m = 1.98;
      m = Math.max(1.01, Math.min(49.5, m));
      let wc = Math.max(2, Math.min(98, Math.round(99 / m)));
      target = condition === "under" ? wc : 100 - wc;
      renderUI();
    });

    chanceInp.addEventListener("change", () => {
      let wc = parseFloat(chanceInp.value);
      if (isNaN(wc)) wc = 50;
      wc = Math.max(2, Math.min(98, Math.round(wc)));
      target = condition === "under" ? wc : 100 - wc;
      renderUI();
    });

    document.getElementById("diceCondBtn").addEventListener("click", () => {
      condition = condition === "over" ? "under" : "over";
      target = Math.max(2, Math.min(98, 100 - target));
      WagerAudio.click();
      renderUI();
    });

    document.getElementById("diceBetBtn").addEventListener("click", roll);
    renderUI();
  }

  function renderProfit() {
    const bet = Math.max(0, parseFloat(document.getElementById("diceBetInput").value) || 0);
    const m = mult();
    const payout = bet * m;
    document.getElementById("diceProfitHint").textContent = `$${(payout - bet).toFixed(2)}`;
    document.getElementById("dicePayoutReadout").textContent = `$${payout.toFixed(2)}`;
  }

  function renderUI() {
    document.getElementById("diceRange").value = target;
    document.getElementById("diceCondLabel").textContent = condition === "over" ? "Roll Over" : "Roll Under";
    document.getElementById("diceTargetVal").textContent = target.toFixed(2);
    document.getElementById("diceChanceInput").value = winChance().toFixed(2);
    document.getElementById("diceMultInput").value = mult().toFixed(2);

    const left = document.getElementById("diceFillLeft");
    const right = document.getElementById("diceFillRight");
    left.style.width = `${target}%`;
    right.style.width = `${100 - target}%`;
    if (condition === "over") {
      left.style.background = "#ed4163";
      right.style.background = "#00e701";
    } else {
      left.style.background = "#00e701";
      right.style.background = "#ed4163";
    }
    renderProfit();
  }

  function renderRecent() {
    const el = document.getElementById("diceRecentPills");
    el.innerHTML = recent.map((r) =>
      `<span class="rpill ${r.won ? "win" : "loss"}">${r.roll.toFixed(2)}</span>`
    ).join("");
  }

  async function roll() {
    if (!WagerApp.requireAuth("dice")) return;
    if (busy) return;
    const bet = parseFloat(document.getElementById("diceBetInput").value);
    if (!bet || bet < 0.1) {
      WagerApp.toast("Minimum bet is $0.10", "err");
      return;
    }
    busy = true;
    const btn = document.getElementById("diceBetBtn");
    btn.disabled = true;
    try {
      WagerAudio.diceTick();
      const data = await WagerApp.api("/api/dice/play", "POST", {
        bet, target, condition
      });
      WagerApp.setUser(data.user);

      const pin = document.getElementById("diceResultPin");
      const hex = document.getElementById("diceResultHex");
      pin.hidden = false;
      pin.style.left = `${Math.max(3, Math.min(97, data.roll))}%`;
      hex.textContent = data.roll.toFixed(2);
      hex.className = `dice-hex ${data.won ? "win" : "loss"}`;

      if (data.won) WagerAudio.win();
      else WagerAudio.loss();

      recent.unshift({ roll: data.roll, won: data.won });
      if (recent.length > 10) recent.pop();
      renderRecent();
    } catch (e) {
      WagerApp.toast(e.message, "err");
    } finally {
      busy = false;
      btn.disabled = false;
    }
  }

  return { init, renderProfit };
})();
