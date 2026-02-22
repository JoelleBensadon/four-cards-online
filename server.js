const path = require("path");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;

// ------------ Game model ------------

const Suit = ["hearts", "diamonds", "clubs", "spades"];
const Rank = [
  { key: "A", value: 1 },
  { key: "2", value: 2 },
  { key: "3", value: 3 },
  { key: "4", value: 4 },
  { key: "5", value: 5 },
  { key: "6", value: 6 },
  { key: "7", value: 7 },
  { key: "8", value: 8 },
  { key: "9", value: 9 },
  { key: "10", value: 10 },
  { key: "J", value: 11 },
  { key: "Q", value: 12 },
  { key: "K", value: 0 }
];

function makeDeck() {
  const deck = [];
  for (const s of Suit) {
    for (const r of Rank) {
      deck.push({
        id: `${r.key}-${s}-${Math.random().toString(16).slice(2)}`,
        rank: r.key,
        suit: s,
        value: r.value
      });
    }
  }
  shuffle(deck);
  return deck;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function code() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 5; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function safePublicState(room, viewerId) {
  const players = room.players.map(p => ({
    id: p.id,
    name: p.name,
    cardCount: p.hand.length,
    // Only show the viewer their own card faces; others are hidden
    hand: p.id === viewerId
      ? p.hand.map(c => ({ rank: c.rank, suit: c.suit, value: c.value }))
      : p.hand.map(_ => ({ hidden: true })),
    known: p.id === viewerId ? Array.from(p.known) : []
  }));

  return {
    roomCode: room.roomCode,
    phase: room.phase,
    hostId: room.hostId,
    players,
    currentTurnPlayerId: room.currentTurnPlayerId,
    discardTop: room.discard.length ? room.discard[0] : null,
    deckCount: room.deck.length,
    calledById: room.calledById,
    turnsLeftAfterCall: room.turnsLeftAfterCall,
    message: room.message || ""
  };
}

function totalValue(player) {
  return player.hand.reduce((sum, c) => sum + c.value, 0);
}

// Room store
// roomCode -> room object
const rooms = new Map();

/*
room = {
  roomCode,
  hostId,
  phase: "lobby" | "peeking" | "playing" | "finished",
  players: [{id,name,hand:[],known:Set, peekedCount}],
  deck: [],
  discard: [],
  currentTurnPlayerId,
  calledById: null,
  turnsLeftAfterCall: 0,
  message: ""
}
*/

function getRoom(roomCode) {
  return rooms.get(roomCode);
}

function broadcastRoom(room) {
  for (const p of room.players) {
    io.to(p.id).emit("room:update", safePublicState(room, p.id));
  }
}

function setMessage(room, msg) {
  room.message = msg;
  broadcastRoom(room);
}

// ------------ Socket handlers ------------

io.on("connection", socket => {
  socket.on("room:create", ({ name }) => {
    const roomCode = code();
    const room = {
      roomCode,
      hostId: socket.id,
      phase: "lobby",
      players: [],
      deck: [],
      discard: [],
      currentTurnPlayerId: null,
      calledById: null,
      turnsLeftAfterCall: 0,
      message: ""
    };
    rooms.set(roomCode, room);

    joinRoom(roomCode, socket, name);
  });

  socket.on("room:join", ({ roomCode, name }) => {
    const room = getRoom(roomCode);
    if (!room) {
      socket.emit("error:msg", "Room not found.");
      return;
    }
    if (room.phase !== "lobby") {
      socket.emit("error:msg", "Game already started.");
      return;
    }
    joinRoom(roomCode, socket, name);
  });

  socket.on("game:start", ({ roomCode }) => {
    const room = getRoom(roomCode);
    if (!room) return;
    if (socket.id !== room.hostId) return;
    if (room.players.length < 2) {
      socket.emit("error:msg", "Need at least 2 players.");
      return;
    }
    // Init game
    room.deck = makeDeck();
    room.discard = [];
    room.calledById = null;
    room.turnsLeftAfterCall = 0;
    room.message = "";

    // Deal 4 each
    for (const p of room.players) {
      p.hand = [];
      p.known = new Set();
      p.peekedCount = 0;
      for (let i = 0; i < 4; i++) p.hand.push(room.deck.shift());
    }

    // Starter discard
    room.discard.unshift(room.deck.shift());

    // First turn = first player in list
    room.currentTurnPlayerId = room.players[0].id;

    room.phase = "peeking";
    setMessage(room, "Game started! Everyone must peek at 2 of their cards.");
  });

  socket.on("peek:own", ({ roomCode, index }) => {
    const room = getRoom(roomCode);
    if (!room) return;
    const p = room.players.find(x => x.id === socket.id);
    if (!p) return;
    if (room.phase !== "peeking" && room.phase !== "playing") return;

    if (index < 0 || index >= p.hand.length) return;

    // During initial peeking, allow exactly 2 peeks
    if (room.phase === "peeking") {
      if (p.peekedCount >= 2) {
        socket.emit("error:msg", "You already peeked 2 cards.");
        return;
      }
      p.peekedCount++;
    }

    p.known.add(index);
    // Send a direct event revealing that card
    socket.emit("peek:result", { index, card: p.hand[index] });

    // If everyone peeked 2, move to playing
    if (room.phase === "peeking") {
      const allDone = room.players.every(x => x.peekedCount >= 2);
      if (allDone) {
        room.phase = "playing";
        setMessage(room, "All players peeked. Game begins!");
      } else {
        broadcastRoom(room);
      }
    } else {
      broadcastRoom(room);
    }
  });

  socket.on("turn:matchAttempt", ({ roomCode, index }) => {
    const room = getRoom(roomCode);
    if (!room) return;
    if (room.phase !== "playing") return;
    if (room.currentTurnPlayerId !== socket.id) return;

    const p = room.players.find(x => x.id === socket.id);
    if (!p) return;
    if (!room.discard.length) return;

    if (index < 0 || index >= p.hand.length) return;

    const top = room.discard[0];
    const chosen = p.hand[index];

    if (chosen.rank === top.rank) {
      // remove from hand, add to discard
      const removed = p.hand.splice(index, 1)[0];
      room.discard.unshift(removed);

      // forget known positions (simple)
      p.known = new Set();

      setMessage(room, `${p.name} matched ${top.rank} and discarded a card! They now have ${p.hand.length} cards.`);
    } else {
      // They effectively learn that card
      p.known.add(index);
      socket.emit("peek:result", { index, card: chosen });
      setMessage(room, `${p.name} attempted a match and failed.`);
    }
  });

  socket.on("turn:draw", ({ roomCode }) => {
    const room = getRoom(roomCode);
    if (!room) return;
    if (room.phase !== "playing") return;
    if (room.currentTurnPlayerId !== socket.id) return;

    const p = room.players.find(x => x.id === socket.id);
    if (!p) return;

    if (room.deck.length === 0) {
      finishGame(room, "Deck is empty. Scoring now.");
      return;
    }

    const card = room.deck.shift();
    // Store drawn card on socket session (server-side per player)
    p.drawn = card;

    socket.emit("turn:drawn", { card });

    // special: we don't auto-apply; client will request action if they choose
    broadcastRoom(room);
  });

  socket.on("special:peekOther", ({ roomCode, targetPlayerId, index }) => {
    const room = getRoom(roomCode);
    if (!room) return;
    if (room.phase !== "playing") return;
    if (room.currentTurnPlayerId !== socket.id) return;

    const me = room.players.find(x => x.id === socket.id);
    if (!me || !me.drawn) return;
    if (me.drawn.rank !== "8") return;

    const target = room.players.find(x => x.id === targetPlayerId);
    if (!target) return;
    if (index < 0 || index >= target.hand.length) return;

    socket.emit("peek:otherResult", { targetPlayerId, index, card: target.hand[index] });
  });

  socket.on("special:jackSwap", ({ roomCode, yourIndex, targetPlayerId, theirIndex }) => {
    const room = getRoom(roomCode);
    if (!room) return;
    if (room.phase !== "playing") return;
    if (room.currentTurnPlayerId !== socket.id) return;

    const me = room.players.find(x => x.id === socket.id);
    if (!me || !me.drawn) return;
    if (me.drawn.rank !== "J") return;

    const target = room.players.find(x => x.id === targetPlayerId);
    if (!target) return;

    if (yourIndex < 0 || yourIndex >= me.hand.length) return;
    if (theirIndex < 0 || theirIndex >= target.hand.length) return;

    const a = me.hand[yourIndex];
    const b = target.hand[theirIndex];
    me.hand[yourIndex] = b;
    target.hand[theirIndex] = a;

    // forget known index on your swapped spot
    me.known.delete(yourIndex);

    setMessage(room, `${me.name} used Jack to swap a card with ${target.name}.`);
  });

  socket.on("turn:resolve", ({ roomCode, action, swapIndex }) => {
    // action: "discard" or "swap"
    const room = getRoom(roomCode);
    if (!room) return;
    if (room.phase !== "playing") return;
    if (room.currentTurnPlayerId !== socket.id) return;

    const p = room.players.find(x => x.id === socket.id);
    if (!p || !p.drawn) {
      socket.emit("error:msg", "You must draw first.");
      return;
    }

    const drawn = p.drawn;

    if (action === "discard") {
      room.discard.unshift(drawn);
      p.drawn = null;
      setMessage(room, `${p.name} discarded ${drawn.rank}.`);
      advanceTurn(room);
      return;
    }

    if (action === "swap") {
      if (swapIndex == null || swapIndex < 0 || swapIndex >= p.hand.length) {
        socket.emit("error:msg", "Invalid swap index.");
        return;
      }
      const replaced = p.hand[swapIndex];
      p.hand[swapIndex] = drawn;
      room.discard.unshift(replaced);

      p.known.delete(swapIndex); // swapped position becomes unknown
      p.drawn = null;

      setMessage(room, `${p.name} swapped the drawn card into position ${swapIndex}.`);
      advanceTurn(room);
      return;
    }

    socket.emit("error:msg", "Unknown action.");
  });

  socket.on("game:call", ({ roomCode }) => {
    const room = getRoom(roomCode);
    if (!room) return;
    if (room.phase !== "playing") return;
    if (room.currentTurnPlayerId !== socket.id) return;

    if (room.calledById) {
      socket.emit("error:msg", "Game already called.");
      return;
    }

    room.calledById = socket.id;
    room.turnsLeftAfterCall = room.players.length - 1;
    setMessage(room, `${getPlayer(room, socket.id).name} called the game! Everyone else gets one last turn.`);
  });

  socket.on("disconnect", () => {
    // Remove player from any room they were in
    for (const [rc, room] of rooms.entries()) {
      const idx = room.players.findIndex(p => p.id === socket.id);
      if (idx !== -1) {
        const left = room.players[idx];
        room.players.splice(idx, 1);

        // Host migration
        if (room.hostId === socket.id) {
          room.hostId = room.players[0]?.id || null;
        }

        // If turn player left, advance
        if (room.currentTurnPlayerId === socket.id) {
          room.currentTurnPlayerId = room.players[0]?.id || null;
        }

        if (room.players.length === 0) {
          rooms.delete(rc);
        } else {
          setMessage(room, `${left.name} disconnected.`);
        }
        break;
      }
    }
  });
});

function joinRoom(roomCode, socket, name) {
  const room = getRoom(roomCode);
  const cleanName = (name || "Player").trim().slice(0, 18);

  room.players.push({
    id: socket.id,
    name: cleanName || "Player",
    hand: [],
    known: new Set(),
    peekedCount: 0,
    drawn: null
  });

  socket.join(roomCode);
  socket.emit("room:joined", { roomCode });
  setMessage(room, `${cleanName} joined room ${roomCode}.`);
}

function getPlayer(room, id) {
  return room.players.find(p => p.id === id);
}

function advanceTurn(room) {
  // handle "called game" countdown: decrement when a NON-caller finishes a turn
  if (room.calledById && room.currentTurnPlayerId !== room.calledById) {
    room.turnsLeftAfterCall--;
    if (room.turnsLeftAfterCall <= 0) {
      finishGame(room, "Final turns complete. Revealing totals.");
      return;
    }
  }

  // next player
  const idx = room.players.findIndex(p => p.id === room.currentTurnPlayerId);
  const next = room.players[(idx + 1) % room.players.length];
  room.currentTurnPlayerId = next.id;

  broadcastRoom(room);
}

function finishGame(room, msg) {
  room.phase = "finished";
  const results = room.players.map(p => ({
    id: p.id,
    name: p.name,
    total: totalValue(p),
    hand: p.hand.map(c => ({ rank: c.rank, suit: c.suit, value: c.value }))
  }));

  const best = Math.min(...results.map(r => r.total));
  const winners = results.filter(r => r.total === best).map(r => r.name);

  for (const p of room.players) {
    io.to(p.id).emit("game:finished", { msg, results, winners, best });
  }
}

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
