/* 사회자 창은 게임 창에서 점수와 판정 정보를 받고, 점수 보정 요청을 보냅니다. */
(() => {
  "use strict";
  const C = window.GAME_CONFIG;
  const token = location.hash.slice(1);
  const origin = location.protocol === "file:" ? "null" : location.origin;
  const target = origin === "null" ? "*" : origin;
  const $ = (id) => document.getElementById(id);
  const team = $("team");
  const points = $("points");
  const reason = $("reason");
  const feedback = $("feedback");
  let game = null;
  let pending = "";
  let actionLocked = false;
  let actionLockTimer = 0;
  let receivedAt = 0;
  let connected = false;
  let lastSnapshot = "";

  const clearActionLock = () => {
    clearTimeout(actionLockTimer);
    actionLockTimer = 0;
    actionLocked = false;
  };
  const lockActionBriefly = () => {
    clearTimeout(actionLockTimer);
    actionLocked = true;
    actionLockTimer = setTimeout(() => {
      actionLockTimer = 0;
      actionLocked = false;
      render();
    }, 450);
  };

  const signed = (number) => number > 0 ? `+${number}` : String(number);
  const nameOf = (index) => C.teams[index]?.name || "";
  const send = (type, data = {}) => {
    window.opener?.postMessage({ type, token, ...data }, target);
  };

  team.add(new Option("팀을 선택하세요", ""));
  C.teams.forEach((entry, index) => team.add(new Option(entry.name, String(index))));
  const step = C.manualAdjustStep;
  for (const [id, value] of [["minus-step", -step], ["plus-step", step]]) {
    const button = $(id);
    button.textContent = signed(value);
    button.setAttribute("aria-label", `${step}점 ${value < 0 ? "감점" : "가산"} 입력`);
    button.addEventListener("click", () => {
      points.value = value;
      renderPreview();
    });
  }

  function adjustment() {
    const before = game?.teams[team.value]?.score;
    const delta = points.valueAsNumber;
    if (!Number.isSafeInteger(delta) || !Number.isSafeInteger(before + delta) || !delta) return null;
    const after = Math.max(0, before + delta);
    return { team: Number(team.value), points: delta, before, after };
  }

  function renderPreview() {
    const change = adjustment();
    $("preview").textContent = change
      ? `${change.before}점 → ${change.after}점 (${signed(change.after - change.before)}점)`
      : "팀과 점수를 입력하면 반영 후 점수가 보여요.";
    $("apply").disabled = !connected || !game?.canAdjust || !!pending || actionLocked || !change || change.before === change.after;
  }

  function renderLog() {
    const rows = [];
    for (const entry of [...(game?.log || [])].reverse()) {
      const row = document.createElement("li");
      if (entry.t === "adj") {
        row.textContent = `${nameOf(entry.team)} ${signed(entry.d)}점${entry.reason ? ` · ${entry.reason}` : ""}`;
        if (Number.isFinite(entry.before)) row.textContent += ` (${entry.before} → ${entry.after})`;
      } else if (entry.t === "reward") {
        const item = entry.key === "protection" ? C.protection : C.items.timeturner;
        row.textContent = `${nameOf(entry.team)} ${item.name} ${entry.count}장 교환 · +${entry.points}점 (${entry.before} → ${entry.after})`;
      } else if (entry.t === "env") {
        const details = entry.after.flatMap((after, index) => {
          const difference = after - entry.before[index];
          return difference ? [`${nameOf(index)} ${signed(difference)}점`] : [];
        });
        if (!details.length) continue;
        row.textContent = `${entry.letter} 봉투 · ${details.join(" · ")}`;
      } else continue;
      rows.push(row);
    }
    $("log").replaceChildren(...rows);
    $("empty-log").hidden = rows.length > 0;
  }

  function render() {
    $("connection").textContent = connected
      ? game?.storageFailed ? "게임 화면 연결됨 · 자동 저장 실패" : "게임 화면 연결됨"
      : "게임 화면의 ‘사회자 화면’ 버튼으로 창을 열어 주세요.";
    $("connection").dataset.connected = String(connected);
    $("game-progress").textContent = game ? `${game.turn}/${game.total}개 완료` : "게임 시작 대기";
    const tiles = (game?.teams || C.teams).map((entry, index) => {
      const tile = document.createElement("article");
      tile.className = "team";
      if (game?.current === index) tile.classList.add("current");
      tile.style.setProperty("--team-color", entry.color);
      const name = document.createElement("p");
      name.className = "team-name";
      name.textContent = `${entry.crest} ${entry.name}`;
      const score = document.createElement("strong");
      score.textContent = entry.score === undefined ? "—" : `${entry.score}점`;
      const rank = document.createElement("span");
      rank.className = "muted";
      rank.textContent = entry.rank ? `${entry.rank}위${game?.current === index ? " · 현재 차례" : ""}` : "";
      if (entry.protection) rank.textContent += ` · ${C.protection.icon} ${C.protection.name}`;
      tile.append(name, score, rank);
      return tile;
    });
    $("teams").replaceChildren(...tiles);
    const question = game?.question;
    $("question-label").textContent = question?.label || "";
    $("question").textContent = question?.question || "열린 문제가 없어요.";
    $("answer").hidden = !question;
    $("answer").textContent = question?.answer || "";
    $("adjust-fields").disabled = !connected || !game?.canAdjust || !!pending;
    $("undo").disabled = !connected || !game?.canUndo || !!pending || actionLocked;
    renderPreview();
    renderLog();
  }

  $("adjustment").addEventListener("input", renderPreview);
  $("adjustment").addEventListener("submit", (event) => {
    event.preventDefault();
    const change = adjustment();
    if ($("apply").disabled || !change || pending || actionLocked) return;
    pending = "adjust";
    render();
    send("owl-host-adjust", { ...change, id: game.id, reason: reason.value });
  });
  $("undo").addEventListener("click", () => {
    if (pending || actionLocked || !game?.canUndo) return;
    pending = "undo";
    render();
    send("owl-host-undo", { id: game.id });
  });

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || event.source !== window.opener || event.origin !== origin || data.token !== token) return;
    if (data.type === "owl-host-state") {
      receivedAt = Date.now();
      const snapshot = JSON.stringify(data.game);
      if (connected && snapshot === lastSnapshot) return;
      connected = true;
      lastSnapshot = snapshot;
      if (game?.id !== data.game?.id) {
        pending = "";
        clearActionLock();
        team.value = "";
        points.value = "";
        reason.value = "";
        feedback.textContent = "";
      }
      game = data.game;
      render();
    } else if (data.type === "owl-host-result" && pending) {
      if (!data.error && pending === "adjust") {
        points.value = "";
        reason.value = "";
      }
      feedback.textContent = data.error || (pending === "undo" ? "점수 보정을 되돌렸어요." : "점수를 반영했어요.");
      pending = "";
      lockActionBriefly();
      render();
    }
  });

  function connect() {
    if (connected && Date.now() - receivedAt > 6000) {
      connected = false;
      pending = "";
      clearActionLock();
      render();
    }
    if (window.opener && !window.opener.closed && token) send("owl-host-connect");
  }
  render();
  connect();
  setInterval(connect, 2000);
})();
