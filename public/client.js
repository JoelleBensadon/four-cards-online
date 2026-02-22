const socket = io();
const $ = (id) => document.getElementById(id);

let myId = null;
let roomCode = null;
let state = null;
let drawn = null;

// For special actions that require selecting a target
let mode = "normal"; // "normal" | "peek8" | "swapJ_your" | "swapJ_their"
let pendingJack = { yourIndex: null };

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  setTimeout(() => t.classList.add("hidden"), 2500);
}

function isMyTurn() {
  return state && state.phase === "playing" && state.currentTurnPlayerId === myId;
}

function cardLabel(c) {
  if (!c) return "—";
  return `${c.rank} ${suitGlyph(c.suit)} (${c.value})`;
}

function suitGlyph(s) {
  if (s === "hearts") return "♥";
  if (s === "diamonds") return "♦";
  if (s === "clubs") return "♣";
  if (s === "spades") return "♠";
  return "";
}

function renderCardSlot(card, hidden, clickable, onClick, extraText = "") {
  const slot = document.createElement("div");
  slot.className = "cardSlot" + (clickable ? " clickable" : "");

  if (clickable) slot.onclick = onClick;

  if (hidden) {
    const back = document.createElement("div");
    back.className = "cardBack";
    back.textContent = "🂠";
    slot.appendChild(back);
    if (extraText) {
      const small = document.createElement("div");
      small.style.marginTop = "6px";
      small.style.fontSize = "12px";
      small.style.color = "rgba(232,240,255,.8)";
      small.textContent = extraText;
      slot.appendChild(small);
    }
    return slot;
  }

  const face = document.createElement("div");
  face.className = "cardFace";
  const r = document.createElement("div");
  r.className = "rank";
  r.textContent = card.rank + suitGlyph(card.suit);
  const s = document.createElement("div");
  s.className = "suit";
  s.textContent = `${card.suit} • value ${card.value}`;
  face.appendChild(r);
  face.appendChild(s);
  slot.appendChild(face);
  return slot;
}

function render() {
  if (!state) return;

  $("roomLabel").textContent = state.roomCode || "—";
  $("phaseLabel").textContent = state.phase || "—";
  $("deckLabel").textContent = state.deckCount ?? "—";
  $("discardLabel").textContent = state.discardTop ? state.discardTop.rank : "—";
  $("discardBig").textContent = state.discardTop ? `${state.discardTop.rank}${suitGlyph(state.discardTop.suit)}` : "—";
  $("message").textContent = state.message || "—";

  const turnPlayer = state.players.find(p => p.id === state.currentTurnPlayerId);
  $("turnLabel").textContent = turnPlayer ? turnPlayer.name : "—";

  const me = state.players.find(p => p.id === myId);
  const opp = state.players.find(p => p.id !== myId);

  $("meName").textContent = me ? `${me.name} (you)` : "You";
  $("meCount").textContent = `Cards: ${me ? me.cardCount : "—"}`;
  $("oppName").textContent = opp ? opp.name : "Opponent";
  $("oppCount").textContent = `Cards: ${opp ? opp.cardCount : "—"}`;

  // Buttons
  const amHost = state.hostId === myId;
  $("startGame").disabled = !(amHost && state.phase === "lobby");

  $("copyRoom").disabled = !(state.roomCode);

  $("peekStart").disabled = !(state.phase === "peeking");
  $("tryMatch").disabled = !(isMyTurn() && state.discardTop);
  $("callGame").disabled = !isMyTurn();

  $("draw").disabled = !(isMyTurn() && !drawn);
  $("discardDrawn").disabled = !(isMyTurn() && !!drawn);

  // Specials based on drawn
  $("use7").disabled = !(isMyTurn() && drawn && drawn.rank === "7");
  $("use8").disabled = !(isMyTurn() && drawn && drawn.rank === "8");
  $("useJ").disabled = !(isMyTurn() && drawn && drawn.rank === "J");

  $("drawnCard").textContent = drawn ? cardLabel(drawn) : "—";

  // Hands
  const myHand = $("myHand");
  myHand.innerHTML = "";
  const oppHand = $("oppHand");
  oppHand.innerHTML = "";

  // My 4 cards: face shown only if server sends it (it does for your own hand)
  // But we still want it to feel face-down; so show face only if you've "peeked" it or game finished.
  // In server state, your 'hand' entries are actual card faces; your known[] tells which indexes you peeked.
  // We'll show face only for known positions OR finished phase.
  if (me) {
    for (let i = 0; i < me.hand.length; i++) {
      const card = me.hand[i];
      const known = (me.known || []).includes(i);
      const showFace = known || state.phase === "finished";
      const clickable = isMyTurn() && !!drawn && mode === "normal"; // click to swap drawn

      myHand.appendChild(
        renderCardSlot(
          card,
          !showFace,
          clickable,
          () => {
            // swap drawn into this index
            socket.emit("turn:resolve", { roomCode, action: "swap", swapIndex: i });
            drawn = null;
            mode = "normal";
            render();
          },
          `Pos ${i}`
        )
      );
    }
  }

  // Opponent hand always face-down (unless finished)
  if (opp) {
    for (let i = 0; i < opp.hand.length; i++) {
      const hidden = state.phase !== "finished";
      const clickable =
        isMyTurn() &&
        ((mode === "peek8") || (mode === "swapJ_their"));

      oppHand.appendChild(
        renderCardSlot(
          // server sends hidden placeholders for opponent during play
          hidden ? null : opp.hand[i],
          hidden,
          clickable,
          () => {
            if (mode === "peek8") {
              socket.emit("special:peekOther", { roomCode, targetPlayerId: opp.id, index: i });
              mode = "normal";
              render();
              return;
            }
            if (mode === "swapJ_their") {
              socket.emit("special:jackSwap", {
                roomCode,
                yourIndex: pendingJack.yourIndex,
                targetPlayerId: opp.id,
                theirIndex: i
              });
              mode = "normal";
              pendingJack.yourIndex = null;
              render();
              return;
            }
          },
          `Pos ${i}`
        )
      );
    }
  }

  // Finish panel (server will also send a finished event, but keep UI consistent)
  $("finish").classList.toggle("hidden", state.phase !== "finished");
}

// ---------- UI events ----------
$("createRoom").onclick = () => {
  const name = ($("name").value.trim() || "Player");
  socket.emit("room:create", { name });
};

$("joinRoom").onclick = () => {
  const name = ($("name").value.trim() || "Player");
  const code = $("roomCode").value.trim().toUpperCase();
  socket.emit("room:join", { roomCode: code, name });
};

$("copyRoom").onclick = async () => {
  if (!state?.roomCode) return;
  try {
    await navigator.clipboard.writeText(state.roomCode);
    toast("Room code copied!");
  } catch {
    toast("Could not copy. (Browser blocked clipboard)");
  }
};

$("startGame").onclick = () => {
  if (!roomCode) return;
  socket.emit("game:start", { roomCode });
};

$("peekStart").onclick = () => {
  if (!roomCode) return;
  const idx = prompt("Peek which of your cards? (0-3)");
  if (idx == null) return;
  socket.emit("peek:own", { roomCode, index: Number(idx) });
};

$("tryMatch").onclick = () => {
  if (!roomCode) return;
  const idx = prompt("Try match: which of YOUR positions do you claim matches top discard rank?");
  if (idx == null) return;
  socket.emit("turn:matchAttempt", { roomCode, index: Number(idx) });
};

$("callGame").onclick = () => {
  if (!roomCode) return;
  socket.emit("game:call", { roomCode });
};

$("draw").onclick = () => {
  if (!roomCode) return;
  socket.emit("turn:draw", { roomCode });
};

$("discardDrawn").onclick = () => {
  if (!roomCode) return;
  socket.emit("turn:resolve", { roomCode, action: "discard" });
  drawn = null;
  mode = "normal";
  render();
};

// Specials
$("use7").onclick = () => {
  // just peek one of your own cards
  const idx = prompt("7: peek which of your cards? (0-3)");
  if (idx == null) return;
  socket.emit("peek:own", { roomCode, index: Number(idx) });
};

$("use8").onclick = () => {
  mode = "peek8";
  toast("8 active: click one of your opponent’s card slots to peek it.");
  render();
};

$("useJ").onclick = () => {
  // Step 1: pick your index
  const idx = prompt("J: Choose YOUR card index to swap (0-3)");
  if (idx == null) return;
  pendingJack.yourIndex = Number(idx);
  mode = "swapJ_their";
  toast("J active: now click one of your opponent’s card slots to swap with.");
  render();
};

// ---------- socket events ----------
socket.on("connect", () => { myId = socket.id; });

socket.on("room:joined", ({ roomCode: rc }) => {
  roomCode = rc;
  toast(`Joined room ${rc}`);
});

socket.on("room:update", (s) => {
  state = s;
  render();
});

socket.on("turn:drawn", ({ card }) => {
  drawn = card;
  mode = "normal";
  toast(`You drew ${cardLabel(card)}. Click one of YOUR 4 cards to swap, or press "Discard drawn".`);
  render();
});

socket.on("peek:result", ({ index, card }) => {
  toast(`Peeked your pos ${index}: ${cardLabel(card)}`);
});

socket.on("peek:otherResult", ({ index, card }) => {
  toast(`Peeked opponent pos ${index}: ${cardLabel(card)}`);
});

socket.on("game:finished", ({ msg, results, winners, best }) => {
  drawn = null;
  mode = "normal";
  toast(msg);

  const fin = $("finish");
  fin.classList.remove("hidden");

  const lines = [];
  lines.push(`<div style="font-weight:900; margin-bottom:8px;">${msg}</div>`);
  lines.push(`<div><b>Winner(s):</b> ${winners.join(", ")} (score ${best})</div>`);
  lines.push("<hr/>");

  for (const r of results) {
    const hand = r.hand.map(c => `${c.rank}${suitGlyph(c.suit)}(${c.value})`).join(", ");
    lines.push(`<div><b>${r.name}</b>: total ${r.total} — ${hand}</div>`);
  }

  fin.innerHTML = lines.join("");
});

socket.on("error:msg", (m) => toast(m));
