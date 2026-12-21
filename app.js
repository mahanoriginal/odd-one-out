(function () {
  "use strict";

  const PALETTE = [
    "#F43F5E", "#8B5CF6", "#06B6D4", "#10B981", "#F59E0B",
    "#EC4899", "#3B82F6", "#14B8A6", "#F97316", "#A855F7",
    "#84CC16", "#E11D48"
  ];

  const ALL_CATEGORIES = [
    "Numbers & Habits",
    "People in This Room",
    "Food & Lifestyle",
    "Pop Culture & Media",
    "Wild & Hypothetical",
    "Spicy & Confessions"
  ];

  const PEER_PREFIX = "oddoneout-ghp-v1-";
  const ICE_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun2.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" }
  ];

  const QUESTIONS = Array.isArray(window.QUESTIONS_DB) && window.QUESTIONS_DB.length > 0
    ? window.QUESTIONS_DB
    : [
        {
          id: 1,
          category: "Numbers & Habits",
          majority: "How many hours of sleep do you usually get on a weeknight?",
          imposter: "How many hours a day do you spend on your phone?"
        }
      ];

  // =========================================================
  // HELPERS
  // =========================================================
  function loadLocal(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveLocal(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
  }

  function vibrate(ms) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms);
    } catch (_) {}
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function initials(name) {
    const s = (name || "?").trim();
    return s.slice(0, 2).toUpperCase();
  }

  function genId() {
    return "p" + Math.random().toString(36).slice(2, 10);
  }

  function genRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let out = "";
    for (let i = 0; i < 4; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? "0" : ""}${r}`;
  }

  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        showToast(successMsg);
        return;
      }
    } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      showToast(successMsg);
    } catch (_) {
      showToast("Copy failed — select and copy manually.");
    }
  }

  // Check URL ?room=XXXX parameter
  const urlParams = new URLSearchParams(window.location.search);
  const initialRoomParam = (urlParams.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);

  // =========================================================
  // GLOBAL APP STATE
  // =========================================================
  const state = {
    view: initialRoomParam ? "online_join" : "home",

    // Pass & Play
    pnp: {
      players: loadLocal("ooo_pnp_players", [
        { id: "p1", name: "Player 1", color: PALETTE[0], score: 0 },
        { id: "p2", name: "Player 2", color: PALETTE[1], score: 0 },
        { id: "p3", name: "Player 3", color: PALETTE[2], score: 0 },
        { id: "p4", name: "Player 4", color: PALETTE[3], score: 0 }
      ]),
      selectedCategories: [],
      timerSeconds: 180,
      votingEnabled: true,
      usedIds: new Set(),
      roundNumber: 0,
      pair: null,
      imposterId: null,
      lastImposterId: null,
      turnIndex: 0,
      showingQuestion: false,
      answers: {},
      accusedId: null,
      timerLeft: 0,
      timerRunning: false,
      timerHandle: null
    },

    // Online Private Room (PeerJS)
    online: {
      role: null, // "host" | "guest"
      peer: null,
      roomCode: initialRoomParam || "",
      myId: null,
      myName: loadLocal("ooo_my_name", ""),
      pinDraft: "",
      connecting: false,
      connectTimeout: null,

      // Guest-side connection & synced view state
      hostConn: null,
      viewState: null,
      clockOffsetMs: 0,
      draftAnswer: "",
      submitting: false,
      revealTimerHandle: null,

      // Host-side authoritative room state
      host: null
    }
  };

  function createFreshHostState(roomCode, pin, hostId, hostName) {
    return {
      roomCode,
      pin: pin || "",
      locked: false,
      phase: "LOBBY", // LOBBY | ANSWERING | REVEAL | RESULT
      roundNumber: 0,
      selectedCategories: [],
      timerSeconds: 180,
      votingEnabled: true,
      usedIds: new Set(),
      currentPair: null,
      currentImposterId: null,
      lastImposterId: null,
      revealEndAt: 0,
      lastImposterCaught: false,
      players: [
        {
          id: hostId,
          name: hostName,
          isHost: true,
          color: PALETTE[0],
          score: 0,
          online: true,
          answer: null,
          voteTargetId: null
        }
      ],
      conns: new Map() // playerId -> DataConnection
    };
  }

  // =========================================================
  // NAVIGATION & TIMERS
  // =========================================================
  function stopAllTimers() {
    if (state.pnp.timerHandle) {
      clearInterval(state.pnp.timerHandle);
      state.pnp.timerHandle = null;
    }
    state.pnp.timerRunning = false;

    if (state.online.revealTimerHandle) {
      clearInterval(state.online.revealTimerHandle);
      state.online.revealTimerHandle = null;
    }
    if (state.online.connectTimeout) {
      clearTimeout(state.online.connectTimeout);
      state.online.connectTimeout = null;
    }
  }

  function cleanupOnlineSession() {
    stopAllTimers();
    const o = state.online;
    o.connecting = false;
    o.submitting = false;
    o.draftAnswer = "";

    if (o.hostConn) {
      try { o.hostConn.close(); } catch (_) {}
      o.hostConn = null;
    }
    if (o.host && o.host.conns) {
      o.host.conns.forEach((c) => {
        try { c.close(); } catch (_) {}
      });
      o.host.conns.clear();
    }
    if (o.peer) {
      try { o.peer.destroy(); } catch (_) {}
      o.peer = null;
    }
    o.role = null;
    o.myId = null;
    o.viewState = null;
    o.host = null;
  }

  window.addEventListener("beforeunload", () => {
    cleanupOnlineSession();
  });

  function setTopbar(title, showBack, badge) {
    document.getElementById("topbar-title").textContent = title;
    document.getElementById("btn-back").classList.toggle("hidden", !showBack);
    document.getElementById("topbar-badge").textContent = badge || "";
  }

  function goBack() {
    if (state.view === "pnp_turn" || state.view === "pnp_reveal" || state.view === "pnp_result") {
      stopAllTimers();
      state.view = "pnp_setup";
      render();
      return;
    }
    if (state.view === "online_room") {
      if (state.online.role === "host") {
        if (!window.confirm("Leave and close this private room for all players?")) return;
      }
      cleanupOnlineSession();
      state.view = "home";
      render();
      return;
    }
    cleanupOnlineSession();
    state.view = "home";
    render();
  }

  document.getElementById("btn-back").addEventListener("click", goBack);

  // =========================================================
  // HOST AUTHORITATIVE LOGIC (ONLINE PRIVATE ROOM)
  // =========================================================
  function buildStateFor(h, playerId) {
    const me = h.players.find((p) => p.id === playerId) || null;
    const obj = {
      roomCode: h.roomCode,
      hasPin: Boolean(h.pin),
      locked: h.locked,
      phase: h.phase,
      roundNumber: h.roundNumber,
      selectedCategories: [...h.selectedCategories],
      timerSeconds: h.timerSeconds,
      votingEnabled: h.votingEnabled,
      revealEndAt: h.revealEndAt,
      serverNow: Date.now(),
      isHost: Boolean(me && me.isHost),
      myId: playerId,
      myAnswer: me && me.answer != null ? me.answer : "",
      myVote: me && me.voteTargetId ? me.voteTargetId : "",
      players: h.players.map((p) => {
        const po = {
          id: p.id,
          name: p.name,
          isHost: p.isHost,
          color: p.color,
          score: p.score,
          online: p.online,
          hasAnswered: p.answer !== null,
          hasVoted: p.voteTargetId !== null
        };
        if (h.phase === "REVEAL" || h.phase === "RESULT") {
          po.answer = p.answer != null ? p.answer : "(No answer)";
        }
        if (h.phase === "RESULT") {
          const target = h.players.find((x) => x.id === p.voteTargetId);
          po.voteTargetId = p.voteTargetId || "";
          po.voteTargetName = target ? target.name : "";
        }
        return po;
      })
    };

    if (h.currentPair) {
      obj.category = h.currentPair.category;
      if (h.phase === "ANSWERING" && me) {
        obj.myQuestion =
          me.id === h.currentImposterId
            ? h.currentPair.imposter
            : h.currentPair.majority;
      }
      if (h.phase === "REVEAL") {
        obj.majorityQuestion = h.currentPair.majority;
      }
      if (h.phase === "RESULT") {
        obj.majorityQuestion = h.currentPair.majority;
        obj.imposterQuestion = h.currentPair.imposter;
        obj.imposterId = h.currentImposterId;
        const imp = h.players.find((p) => p.id === h.currentImposterId);
        obj.imposterName = imp ? imp.name : "";
        obj.imposterCaught = h.lastImposterCaught;
      }
    }
    return obj;
  }

  function hostBroadcastState() {
    const h = state.online.host;
    if (!h) return;

    // Update host's own viewState
    const hostSnapshot = buildStateFor(h, state.online.myId);
    applyOnlineSnapshot(hostSnapshot);

    // Send tailored cheat-proof snapshot to each connected guest
    h.players.forEach((p) => {
      if (p.isHost) return;
      const conn = h.conns.get(p.id);
      if (conn && conn.open) {
        try {
          conn.send({ type: "STATE", state: buildStateFor(h, p.id) });
        } catch (_) {}
      }
    });
  }

  function hostStartRound() {
    const h = state.online.host;
    if (!h) return;
    if (h.players.length < 3) {
      showToast("Need at least 3 players to start!");
      return;
    }

    let pool = h.selectedCategories.length
      ? QUESTIONS.filter((q) => h.selectedCategories.includes(q.category))
      : QUESTIONS;
    if (!pool.length) pool = QUESTIONS;

    let avail = pool.filter((q) => !h.usedIds.has(q.id));
    if (!avail.length) {
      h.usedIds.clear();
      avail = pool;
    }
    const picked = avail[Math.floor(Math.random() * avail.length)];
    h.usedIds.add(picked.id);

    let impPool = h.players;
    if (h.players.length > 3 && h.lastImposterId) {
      impPool = h.players.filter((p) => p.id !== h.lastImposterId);
    }
    const imp = impPool[Math.floor(Math.random() * impPool.length)];

    h.currentPair = picked;
    h.currentImposterId = imp.id;
    h.lastImposterId = imp.id;
    h.roundNumber += 1;
    h.phase = "ANSWERING";
    h.revealEndAt = 0;
    h.lastImposterCaught = false;
    h.players.forEach((p) => {
      p.answer = null;
      p.voteTargetId = null;
    });

    vibrate(25);
    hostBroadcastState();
  }

  function hostSubmitAnswer(playerId, rawAnswer) {
    const h = state.online.host;
    if (!h || h.phase !== "ANSWERING") return;
    const p = h.players.find((x) => x.id === playerId);
    if (!p || p.answer !== null) return;
    const clean = String(rawAnswer || "").trim().slice(0, 200);
    if (!clean) return;

    p.answer = clean;

    // Auto-reveal when every online player (and everyone who has already answered) is done
    const allDone = h.players.every((x) => !x.online || x.answer !== null);
    if (allDone && h.players.some((x) => x.answer !== null)) {
      hostTransitionToReveal();
      return;
    }
    hostBroadcastState();
  }

  function hostTransitionToReveal() {
    const h = state.online.host;
    if (!h || h.phase !== "ANSWERING") return;
    h.players.forEach((p) => {
      if (p.answer === null) p.answer = "(No answer submitted)";
    });
    h.phase = "REVEAL";
    h.revealEndAt = h.timerSeconds > 0 ? Date.now() + h.timerSeconds * 1000 : 0;
    hostBroadcastState();
  }

  function hostCastVote(playerId, targetId) {
    const h = state.online.host;
    if (!h || h.phase !== "REVEAL" || !h.votingEnabled) return;
    if (playerId === targetId) return;
    const p = h.players.find((x) => x.id === playerId);
    const t = h.players.find((x) => x.id === targetId);
    if (!p || !t) return;

    p.voteTargetId = p.voteTargetId === targetId ? null : targetId;
    hostBroadcastState();
  }

  function hostRevealImposter() {
    const h = state.online.host;
    if (!h || h.phase !== "REVEAL") return;

    h.phase = "RESULT";
    h.revealEndAt = 0;
    h.lastImposterCaught = false;

    if (h.votingEnabled && h.currentImposterId) {
      const tally = {};
      h.players.forEach((p) => {
        if (p.voteTargetId) {
          tally[p.voteTargetId] = (tally[p.voteTargetId] || 0) + 1;
        }
      });
      const counts = Object.values(tally);
      const maxVotes = counts.length ? Math.max(...counts) : 0;
      const impVotes = tally[h.currentImposterId] || 0;
      const topTargets = Object.keys(tally).filter((id) => tally[id] === maxVotes);
      // Caught if Imposter has strict highest vote count
      const caught = impVotes > 0 && impVotes === maxVotes && topTargets.length === 1;
      h.lastImposterCaught = caught;

      if (caught) {
        h.players.forEach((p) => {
          if (p.id !== h.currentImposterId && p.voteTargetId === h.currentImposterId) {
            p.score += 1;
          }
        });
      } else {
        const imp = h.players.find((p) => p.id === h.currentImposterId);
        if (imp) imp.score += 2;
      }
    }

    vibrate(45);
    hostBroadcastState();
  }

  function hostBackToLobby() {
    const h = state.online.host;
    if (!h) return;
    h.phase = "LOBBY";
    h.currentPair = null;
    h.currentImposterId = null;
    h.revealEndAt = 0;
    h.players.forEach((p) => {
      p.answer = null;
      p.voteTargetId = null;
    });
    hostBroadcastState();
  }

  function hostKickPlayer(targetId) {
    const h = state.online.host;
    if (!h) return;
    const target = h.players.find((p) => p.id === targetId && !p.isHost);
    if (!target) return;

    const conn = h.conns.get(targetId);
    if (conn) {
      try { conn.send({ type: "KICKED", reason: "You were removed by the Host." }); } catch (_) {}
      setTimeout(() => { try { conn.close(); } catch (_) {} }, 100);
      h.conns.delete(targetId);
    }
    h.players = h.players.filter((p) => p.id !== targetId);

    if (h.phase === "ANSWERING" && h.players.length > 0 && h.players.every((p) => !p.online || p.answer !== null)) {
      hostTransitionToReveal();
      return;
    }
    hostBroadcastState();
  }

  function handleHostIncomingMessage(conn, data) {
    const h = state.online.host;
    if (!h || !data || typeof data !== "object") return;

    if (data.type === "JOIN") {
      const name = String(data.name || "").trim().slice(0, 20);
      const pin = String(data.pin || "").trim();

      if (!name) {
        conn.send({ type: "JOIN_ERROR", error: "Please enter a valid name." });
        return;
      }
      if (h.pin && pin !== h.pin) {
        conn.send({ type: "JOIN_ERROR", error: "Incorrect Room PIN." });
        return;
      }

      // Check reconnect by matching name
      const existing = h.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        if (existing.isHost) {
          conn.send({ type: "JOIN_ERROR", error: "That name is taken by the Host." });
          return;
        }
        const oldConn = h.conns.get(existing.id);
        if (oldConn && oldConn !== conn) {
          try { oldConn.close(); } catch (_) {}
        }
        existing.online = true;
        h.conns.set(existing.id, conn);
        conn._playerId = existing.id;
        conn.send({ type: "JOIN_OK", playerId: existing.id, state: buildStateFor(h, existing.id) });
        hostBroadcastState();
        return;
      }

      if (h.locked) {
        conn.send({ type: "JOIN_ERROR", error: "This private room is locked by the Host." });
        return;
      }
      if (h.phase !== "LOBBY") {
        conn.send({ type: "JOIN_ERROR", error: "A round is already in progress. Ask the Host to wait in Lobby." });
        return;
      }
      if (h.players.length >= 12) {
        conn.send({ type: "JOIN_ERROR", error: "Room is full (max 12 players)." });
        return;
      }

      const newPlayer = {
        id: genId(),
        name,
        isHost: false,
        color: PALETTE[h.players.length % PALETTE.length],
        score: 0,
        online: true,
        answer: null,
        voteTargetId: null
      };
      h.players.push(newPlayer);
      h.conns.set(newPlayer.id, conn);
      conn._playerId = newPlayer.id;

      conn.send({ type: "JOIN_OK", playerId: newPlayer.id, state: buildStateFor(h, newPlayer.id) });
      hostBroadcastState();
      return;
    }

    const pid = conn._playerId;
    if (!pid) return;

    if (data.type === "ANSWER") {
      hostSubmitAnswer(pid, data.answer);
    } else if (data.type === "VOTE") {
      hostCastVote(pid, data.targetId);
    }
  }

  // =========================================================
  // START HOSTING / JOINING VIA PEERJS
  // =========================================================
  function startOnlineHost(hostName, pin, attempt = 0) {
    if (typeof window.Peer === "undefined") {
      showToast("Online mode requires an internet connection. Try Pass & Play offline!");
      return;
    }
    cleanupOnlineSession();

    const code = genRoomCode();
    const o = state.online;
    o.connecting = true;
    o.role = "host";
    o.roomCode = code;
    o.myId = genId();
    o.myName = hostName;
    saveLocal("ooo_my_name", hostName);
    render();

    const peer = new window.Peer(PEER_PREFIX + code, {
      config: { iceServers: ICE_SERVERS }
    });
    o.peer = peer;

    o.connectTimeout = setTimeout(() => {
      if (o.connecting) {
        cleanupOnlineSession();
        showToast("Could not connect to signaling server. Check your internet and retry.");
        state.view = "online_host_setup";
        render();
      }
    }, 12000);

    peer.on("open", () => {
      clearTimeout(o.connectTimeout);
      o.connectTimeout = null;
      o.connecting = false;
      o.host = createFreshHostState(code, pin, o.myId, hostName);
      o.viewState = buildStateFor(o.host, o.myId);
      state.view = "online_room";
      vibrate(25);
      render();
    });

    peer.on("connection", (conn) => {
      conn.on("data", (data) => handleHostIncomingMessage(conn, data));
      conn.on("close", () => {
        const h = state.online.host;
        if (!h || !conn._playerId) return;
        if (h.conns.get(conn._playerId) === conn) {
          h.conns.delete(conn._playerId);
          const p = h.players.find((x) => x.id === conn._playerId);
          if (p) {
            p.online = false;
            hostBroadcastState();
          }
        }
      });
    });

    peer.on("error", (err) => {
      if (err && err.type === "unavailable-id" && attempt < 5) {
        startOnlineHost(hostName, pin, attempt + 1);
        return;
      }
      if (o.connecting) {
        cleanupOnlineSession();
        showToast("Host error: " + (err.message || err.type || "Connection failed"));
        state.view = "online_host_setup";
        render();
      } else {
        showToast("Network hiccup: " + (err.type || "reconnecting..."));
      }
    });
  }

  function joinOnlineRoom(roomCode, playerName, pin) {
    if (typeof window.Peer === "undefined") {
      showToast("Online mode requires an internet connection. Try Pass & Play offline!");
      return;
    }
    cleanupOnlineSession();

    const cleanCode = roomCode.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
    if (cleanCode.length !== 4) {
      showToast("Room code must be 4 letters/numbers.");
      return;
    }

    const o = state.online;
    o.connecting = true;
    o.role = "guest";
    o.roomCode = cleanCode;
    o.myName = playerName;
    saveLocal("ooo_my_name", playerName);
    render();

    const peer = new window.Peer({
      config: { iceServers: ICE_SERVERS }
    });
    o.peer = peer;

    o.connectTimeout = setTimeout(() => {
      if (o.connecting) {
        cleanupOnlineSession();
        showToast(`Room "${cleanCode}" not found or Host is unreachable.`);
        state.view = "online_join";
        render();
      }
    }, 12000);

    peer.on("open", () => {
      const conn = peer.connect(PEER_PREFIX + cleanCode, {
        reliable: true,
        serialization: "json"
      });
      o.hostConn = conn;

      conn.on("open", () => {
        conn.send({ type: "JOIN", name: playerName, pin: pin || "" });
      });

      conn.on("data", (msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "JOIN_ERROR") {
          cleanupOnlineSession();
          showToast(msg.error || "Could not join room.");
          state.view = "online_join";
          render();
          return;
        }
        if (msg.type === "JOIN_OK") {
          clearTimeout(o.connectTimeout);
          o.connectTimeout = null;
          o.connecting = false;
          o.myId = msg.playerId;
          state.view = "online_room";
          vibrate(25);
          applyOnlineSnapshot(msg.state, true);
          return;
        }
        if (msg.type === "STATE") {
          applyOnlineSnapshot(msg.state, false);
          return;
        }
        if (msg.type === "KICKED") {
          cleanupOnlineSession();
          showToast(msg.reason || "Removed from room.");
          state.view = "online_join";
          render();
        }
      });

      conn.on("close", () => {
        if (state.view === "online_room") {
          cleanupOnlineSession();
          showToast("Disconnected — the Host closed the room.");
          state.view = "online_join";
          render();
        }
      });

      conn.on("error", () => {
        if (o.connecting) {
          cleanupOnlineSession();
          showToast(`Could not reach Room "${cleanCode}".`);
          state.view = "online_join";
          render();
        }
      });
    });

    peer.on("error", (err) => {
      if (o.connecting) {
        cleanupOnlineSession();
        const msg =
          err && err.type === "peer-unavailable"
            ? `Room "${cleanCode}" does not exist.`
            : "Connection failed: " + (err.type || "unknown error");
        showToast(msg);
        state.view = "online_join";
        render();
      }
    });
  }

  function applyOnlineSnapshot(nextState, forceRender) {
    const o = state.online;
    const prev = o.viewState;
    o.viewState = nextState;
    o.submitting = false;

    if (nextState && nextState.serverNow) {
      o.clockOffsetMs = nextState.serverNow - Date.now();
    }

    const phaseChanged =
      !prev ||
      prev.phase !== nextState.phase ||
      prev.roundNumber !== nextState.roundNumber ||
      Boolean(prev.myAnswer) !== Boolean(nextState.myAnswer);

    if (phaseChanged) {
      o.draftAnswer = "";
      if (nextState.phase === "REVEAL" && nextState.revealEndAt > 0) {
        startOnlineRevealTimer();
      } else if (o.revealTimerHandle) {
        clearInterval(o.revealTimerHandle);
        o.revealTimerHandle = null;
      }
      if (!forceRender && prev) vibrate(20);
      render();
      return;
    }

    // Prevent wiping the user's textarea while typing!
    const activeId = document.activeElement ? document.activeElement.id : "";
    if (!forceRender && nextState.phase === "ANSWERING" && activeId === "net-ans-input") {
      const prog = document.getElementById("net-ans-progress");
      if (prog) {
        const done = nextState.players.filter((p) => p.hasAnswered).length;
        prog.textContent = `${done} / ${nextState.players.length} locked in`;
      }
      return;
    }

    render();
  }

  function startOnlineRevealTimer() {
    const o = state.online;
    if (o.revealTimerHandle) clearInterval(o.revealTimerHandle);
    o.revealTimerHandle = setInterval(() => {
      const st = o.viewState;
      if (!st || st.phase !== "REVEAL" || !st.revealEndAt) {
        clearInterval(o.revealTimerHandle);
        o.revealTimerHandle = null;
        return;
      }
      const leftSec = Math.max(0, Math.ceil((st.revealEndAt - (Date.now() + o.clockOffsetMs)) / 1000));
      const el = document.getElementById("net-timer-val");
      if (el) {
        el.textContent = formatTime(leftSec);
        el.classList.toggle("urgent", leftSec <= 20);
      }
      if (leftSec <= 0) {
        clearInterval(o.revealTimerHandle);
        o.revealTimerHandle = null;
        vibrate(70);
        showToast("⏰ Time's up! Cast your vote!");
      }
    }, 500);
  }

  // =========================================================
  // RENDER ROUTER
  // =========================================================
  function render() {
    const root = document.getElementById("view-root");
    switch (state.view) {
      case "home":
        setTopbar("ODD ONE OUT", false, `${QUESTIONS.length} Pairs`);
        renderHome(root);
        break;
      case "online_host_setup":
        setTopbar("CREATE PRIVATE ROOM", true, "Online");
        renderOnlineHostSetup(root);
        break;
      case "online_join":
        setTopbar("JOIN PRIVATE ROOM", true, "Online");
        renderOnlineJoin(root);
        break;
      case "online_room":
        renderOnlineRoom(root);
        break;
      case "pnp_setup":
        setTopbar("PASS & PLAY", true, `${state.pnp.players.length} Players`);
        renderPnpSetup(root);
        break;
      case "pnp_turn":
        setTopbar(`ROUND ${state.pnp.roundNumber}`, true, `Turn ${state.pnp.turnIndex + 1}/${state.pnp.players.length}`);
        renderPnpTurn(root);
        break;
      case "pnp_reveal":
        setTopbar(`ROUND ${state.pnp.roundNumber} · DEFEND`, true, "Pass & Play");
        renderPnpReveal(root);
        break;
      case "pnp_result":
        setTopbar(`ROUND ${state.pnp.roundNumber} · RESULT`, true, "Pass & Play");
        renderPnpResult(root);
        break;
    }
  }

  // =========================================================
  // HOME VIEW
  // =========================================================
  function renderHome(root) {
    root.innerHTML = `
      <div class="hero">
        <div class="hero-badge">Social Deduction Party Game</div>
        <h1>ODD ONE OUT</h1>
        <p>Everyone gets the same question—except one Imposter with a sneaky twist. Reveal all answers together, defend yours, and catch the liar.</p>
      </div>

      <button class="mode-card" id="go-host" type="button">
        <div class="mode-icon rose">🌐</div>
        <div>
          <div class="mode-title">Create Private Online Room</div>
          <div class="mode-desc">Get a 4-letter Room Code &amp; invite link. Play together online from any phone or browser.</div>
        </div>
      </button>

      <button class="mode-card" id="go-join" type="button">
        <div class="mode-icon cyan">🔑</div>
        <div>
          <div class="mode-title">Join Online Room by Code</div>
          <div class="mode-desc">Got a 4-letter code from a friend? Enter it to join their private room instantly.</div>
        </div>
      </button>

      <button class="mode-card" id="go-pnp" type="button">
        <div class="mode-icon violet">📱</div>
        <div>
          <div class="mode-title">Pass &amp; Play (One Device)</div>
          <div class="mode-desc">3–12 players on one phone with built-in privacy screens. Works 100% offline.</div>
        </div>
      </button>

      <div class="card" style="margin-top:14px">
        <div class="section-title">How It Works</div>
        <p class="muted" style="margin:0">
          1. Everyone sees a question and types an answer—except <strong>1 Imposter</strong> who gets a subtly different question.<br/>
          2. All answers appear on one screen under the <strong>Majority Question</strong>.<br/>
          3. Every player defends their answer out loud, then vote and expose the Imposter!
        </p>
      </div>
    `;

    document.getElementById("go-host").onclick = () => {
      vibrate(15);
      state.view = "online_host_setup";
      render();
    };
    document.getElementById("go-join").onclick = () => {
      vibrate(15);
      state.view = "online_join";
      render();
    };
    document.getElementById("go-pnp").onclick = () => {
      vibrate(15);
      state.view = "pnp_setup";
      render();
    };
  }

  // =========================================================
  // ONLINE HOST SETUP & JOIN VIEWS
  // =========================================================
  function renderOnlineHostSetup(root) {
    const o = state.online;
    root.innerHTML = `
      <div class="card">
        <div class="section-title">Private Room Setup</div>
        <label class="field-label">Your Name</label>
        <input id="host-name" class="input" maxlength="20" value="${esc(o.myName)}" placeholder="Enter your name..." ${o.connecting ? "disabled" : ""} />
        <div class="spacer-sm"></div>
        <label class="field-label">Optional Room PIN (Leave blank for Code-only)</label>
        <input id="host-pin" class="input" maxlength="8" value="${esc(o.pinDraft)}" placeholder="e.g., 1234 (optional)" ${o.connecting ? "disabled" : ""} />
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="btn-create-room" type="button" ${o.connecting ? "disabled" : ""}>
          ${o.connecting ? "⏳ Creating Private Room..." : "🚀 Create Private Room"}
        </button>
      </div>
    `;

    const nameEl = document.getElementById("host-name");
    const pinEl = document.getElementById("host-pin");
    const submit = () => {
      const name = nameEl.value.trim();
      const pin = pinEl.value.trim();
      if (!name) {
        showToast("Please enter your name.");
        return;
      }
      o.pinDraft = pin;
      startOnlineHost(name, pin);
    };

    document.getElementById("btn-create-room").onclick = submit;
    nameEl.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
  }

  function renderOnlineJoin(root) {
    const o = state.online;
    root.innerHTML = `
      <div class="card">
        <div class="section-title">Join a Friend's Private Room</div>
        <label class="field-label">4-Letter Room Code</label>
        <input id="join-code" class="input input-code" maxlength="4" value="${esc(o.roomCode)}" placeholder="ABCD" ${o.connecting ? "disabled" : ""} />
        <div class="spacer-sm"></div>
        <label class="field-label">Your Name</label>
        <input id="join-name" class="input" maxlength="20" value="${esc(o.myName)}" placeholder="Enter your name..." ${o.connecting ? "disabled" : ""} />
        <div class="spacer-sm"></div>
        <label class="field-label">Room PIN (Only if Host set one)</label>
        <input id="join-pin" class="input" maxlength="8" placeholder="Leave blank if none" ${o.connecting ? "disabled" : ""} />
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="btn-join-now" type="button" ${o.connecting ? "disabled" : ""}>
          ${o.connecting ? "⏳ Connecting to Room..." : "🔑 Join Room"}
        </button>
      </div>
    `;

    const codeEl = document.getElementById("join-code");
    const nameEl = document.getElementById("join-name");
    const pinEl = document.getElementById("join-pin");

    codeEl.addEventListener("input", () => {
      codeEl.value = codeEl.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
      o.roomCode = codeEl.value;
    });

    const submit = () => {
      const code = codeEl.value.trim().toUpperCase();
      const name = nameEl.value.trim();
      const pin = pinEl.value.trim();
      if (code.length !== 4) {
        showToast("Enter the 4-character Room Code.");
        return;
      }
      if (!name) {
        showToast("Please enter your name.");
        return;
      }
      joinOnlineRoom(code, name, pin);
    };

    document.getElementById("btn-join-now").onclick = submit;
    nameEl.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
  }

  // =========================================================
  // ONLINE ROOM LIVE VIEWS
  // =========================================================
  function renderOnlineRoom(root) {
    const st = state.online.viewState;
    if (!st) {
      root.innerHTML = `<div class="card" style="text-align:center">Connecting...</div>`;
      return;
    }

    const isHost = st.isHost;
    setTopbar(
      st.phase === "LOBBY" ? `ROOM ${st.roomCode}` : `ROUND ${st.roundNumber}`,
      true,
      isHost ? "HOST" : `CODE ${st.roomCode}`
    );

    if (st.phase === "LOBBY") {
      renderOnlineLobby(root, st, isHost);
    } else if (st.phase === "ANSWERING") {
      renderOnlineAnswering(root, st, isHost);
    } else if (st.phase === "REVEAL") {
      renderOnlineReveal(root, st, isHost);
    } else if (st.phase === "RESULT") {
      renderOnlineResult(root, st, isHost);
    }
  }

  function renderOnlineLobby(root, st, isHost) {
    const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${st.roomCode}`;

    root.innerHTML = `
      <div class="card card-accent" style="text-align:center">
        <div class="section-title" style="color:#C4B5FD;margin-bottom:4px">Private Room Code</div>
        <div class="code-banner">
          <div class="code-big">${esc(st.roomCode)}</div>
          <div class="muted" style="font-size:0.78rem;margin-top:4px">
            ${st.hasPin ? "🔒 PIN Protected · " : ""}${st.locked ? "🚫 Room Locked" : "🟢 Open to Friends with Code"}
          </div>
        </div>
        <div class="btn-row">
          <button class="btn btn-secondary btn-sm" id="btn-copy-code" type="button">📋 Copy Code</button>
          <button class="btn btn-secondary btn-sm" id="btn-copy-link" type="button">🔗 Copy Invite Link</button>
        </div>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <div class="section-title" style="margin:0">Players (${st.players.length}/12)</div>
          ${
            isHost
              ? `<button class="chip ${st.locked ? "active" : ""}" id="btn-toggle-lock" type="button">${st.locked ? "🔒 Locked" : "🔓 Lock Room"}</button>`
              : ""
          }
        </div>
        <div class="player-list">
          ${st.players
            .map(
              (p) => `
            <div class="player-row">
              <div class="player-left">
                <span class="status-dot ${p.online ? "online" : "offline"}"></span>
                <div class="avatar" style="background:${p.color}">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}${p.id === st.myId ? " (You)" : ""}</div>
                ${p.isHost ? `<span class="tag tag-violet">Host</span>` : ""}
                ${p.score > 0 ? `<span class="tag tag-amber">${p.score} pts</span>` : ""}
              </div>
              ${
                isHost && !p.isHost
                  ? `<button class="icon-btn" style="width:30px;height:30px;font-size:0.85rem" data-kick="${p.id}" type="button">✕</button>`
                  : ""
              }
            </div>`
            )
            .join("")}
        </div>
      </div>

      ${
        isHost
          ? `
        <div class="card">
          <div class="section-title">Categories (None = All ${QUESTIONS.length})</div>
          <div class="chip-grid" style="margin-bottom:14px">
            ${ALL_CATEGORIES.map((cat) => {
              const active = st.selectedCategories.includes(cat);
              return `<button class="chip ${active ? "active" : ""}" data-net-cat="${esc(cat)}" type="button">${esc(cat)}</button>`;
            }).join("")}
          </div>

          <label class="field-label">Defense Timer</label>
          <div class="chip-grid" style="margin-bottom:14px">
            ${[
              [0, "Off"],
              [120, "2 Min"],
              [180, "3 Min"],
              [300, "5 Min"]
            ]
              .map(
                ([sec, lbl]) =>
                  `<button class="chip ${st.timerSeconds === sec ? "active" : ""}" data-net-timer="${sec}" type="button">${lbl}</button>`
              )
              .join("")}
          </div>

          <label class="field-label">Voting &amp; Scoreboard</label>
          <div class="chip-grid">
            <button class="chip ${st.votingEnabled ? "active" : ""}" id="net-vote-on" type="button">Enabled</button>
            <button class="chip ${!st.votingEnabled ? "active" : ""}" id="net-vote-off" type="button">Casual</button>
          </div>
        </div>

        <button class="btn btn-primary" id="btn-net-start" type="button" ${st.players.length < 3 ? "disabled" : ""}>
          🚀 Start Round ${st.roundNumber + 1} (${st.players.length} Players)
        </button>
        ${st.players.length < 3 ? `<p class="muted" style="text-align:center;margin-top:8px">Share the code — need at least 3 players to start.</p>` : ""}`
          : `<div class="card" style="text-align:center"><div class="muted">Waiting for the Host to start Round ${st.roundNumber + 1}...</div></div>`
      }
    `;

    document.getElementById("btn-copy-code").onclick = () =>
      copyText(st.roomCode, `Copied code: ${st.roomCode}`);
    document.getElementById("btn-copy-link").onclick = () =>
      copyText(inviteUrl, "Copied invite link!");

    if (isHost) {
      const h = state.online.host;
      document.getElementById("btn-toggle-lock").onclick = () => {
        h.locked = !h.locked;
        hostBroadcastState();
      };
      root.querySelectorAll("[data-kick]").forEach((btn) => {
        btn.onclick = () => hostKickPlayer(btn.getAttribute("data-kick"));
      });
      root.querySelectorAll("[data-net-cat]").forEach((btn) => {
        btn.onclick = () => {
          const c = btn.getAttribute("data-net-cat");
          const idx = h.selectedCategories.indexOf(c);
          if (idx >= 0) h.selectedCategories.splice(idx, 1);
          else h.selectedCategories.push(c);
          hostBroadcastState();
        };
      });
      root.querySelectorAll("[data-net-timer]").forEach((btn) => {
        btn.onclick = () => {
          h.timerSeconds = parseInt(btn.getAttribute("data-net-timer"), 10);
          hostBroadcastState();
        };
      });
      document.getElementById("net-vote-on").onclick = () => {
        h.votingEnabled = true;
        hostBroadcastState();
      };
      document.getElementById("net-vote-off").onclick = () => {
        h.votingEnabled = false;
        hostBroadcastState();
      };
      document.getElementById("btn-net-start").onclick = () => hostStartRound();
    }
  }

  function renderOnlineAnswering(root, st, isHost) {
    const doneCount = st.players.filter((p) => p.hasAnswered).length;
    const submitted = Boolean(st.myAnswer);

    if (!submitted) {
      root.innerHTML = `
        <div class="card card-accent question-card">
          <span class="tag tag-violet">${esc(st.category)}</span>
          <div class="question-text">${esc(st.myQuestion)}</div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <label class="field-label" style="margin:0">Your Answer</label>
            <span id="net-ans-progress" class="tag tag-green">${doneCount} / ${st.players.length} locked in</span>
          </div>
          <textarea id="net-ans-input" class="textarea" maxlength="200" placeholder="Type your answer...">${esc(state.online.draftAnswer)}</textarea>
          <div class="spacer-md"></div>
          <button class="btn btn-primary" id="btn-net-submit" type="button" ${state.online.submitting ? "disabled" : ""}>
            🔒 Lock In Answer
          </button>
        </div>
      `;

      const inp = document.getElementById("net-ans-input");
      inp.addEventListener("input", () => {
        state.online.draftAnswer = inp.value;
      });

      document.getElementById("btn-net-submit").onclick = () => {
        const val = inp.value.trim();
        if (!val) {
          showToast("Please type an answer first.");
          return;
        }
        state.online.submitting = true;
        vibrate(25);
        if (isHost) {
          hostSubmitAnswer(state.online.myId, val);
        } else if (state.online.hostConn && state.online.hostConn.open) {
          state.online.hostConn.send({ type: "ANSWER", answer: val });
          render();
        } else {
          state.online.submitting = false;
          showToast("Connection lost — please rejoin.");
        }
      };
      return;
    }

    root.innerHTML = `
      <div class="card card-success" style="text-align:center;padding:22px 16px">
        <span class="tag tag-green">Answer Locked In!</span>
        <div style="font-size:1.18rem;font-weight:800;margin:10px 0 4px">"${esc(st.myAnswer)}"</div>
        <div class="muted">Waiting for everyone else (${doneCount} / ${st.players.length} submitted)...</div>
      </div>

      <div class="card">
        <div class="section-title">Submission Status</div>
        <div class="player-list">
          ${st.players
            .map(
              (p) => `
            <div class="player-row">
              <div class="player-left">
                <span class="status-dot ${p.online ? "online" : "offline"}"></span>
                <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.75rem">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}</div>
              </div>
              <span class="tag ${p.hasAnswered ? "tag-green" : "tag-amber"}">${p.hasAnswered ? "✓ Ready" : "Typing..."}</span>
            </div>`
            )
            .join("")}
        </div>
      </div>

      ${
        isHost
          ? `<button class="btn btn-secondary" id="btn-force-reveal" type="button">⚡ Force Reveal Answers Now</button>`
          : ""
      }
    `;

    const forceBtn = document.getElementById("btn-force-reveal");
    if (forceBtn) forceBtn.onclick = () => hostTransitionToReveal();
  }

  function renderOnlineReveal(root, st, isHost) {
    const votedCount = st.players.filter((p) => p.hasVoted).length;
    const leftSec =
      st.revealEndAt > 0
        ? Math.max(0, Math.ceil((st.revealEndAt - (Date.now() + state.online.clockOffsetMs)) / 1000))
        : 0;

    const timerHtml =
      st.revealEndAt > 0
        ? `
      <div class="timer-bar">
        <div style="font-size:0.74rem;font-weight:800;color:var(--text-muted);text-transform:uppercase">Defense Timer</div>
        <div id="net-timer-val" class="timer-val ${leftSec <= 20 ? "urgent" : ""}">${formatTime(leftSec)}</div>
      </div>`
        : "";

    root.innerHTML = `
      <div class="card card-accent question-card" style="padding:18px 16px">
        <span class="tag tag-green">MAJORITY QUESTION</span>
        <div class="question-text" style="font-size:1.22rem">${esc(st.majorityQuestion)}</div>
      </div>

      ${timerHtml}

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <div class="section-title" style="margin:0">
          All Answers ${st.votingEnabled ? "· Tap Suspect to Vote" : "· Defend Out Loud!"}
        </div>
        ${st.votingEnabled ? `<span class="tag tag-amber">${votedCount}/${st.players.length} Voted</span>` : ""}
      </div>

      <div class="answers-grid">
        ${st.players
          .map((p) => {
            const isMyVote = st.myVote === p.id;
            const isMe = p.id === st.myId;
            const canVote = st.votingEnabled && !isMe;
            return `
            <div class="answer-card ${canVote ? "votable" : ""} ${isMyVote ? "selected" : ""}" ${canVote ? `data-vote="${p.id}"` : ""}>
              <div class="answer-header">
                <div class="player-left">
                  <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.76rem">${esc(initials(p.name))}</div>
                  <div class="player-name">${esc(p.name)}${isMe ? " (You)" : ""}</div>
                </div>
                ${isMyVote ? `<span class="tag tag-rose">Your Vote</span>` : ""}
              </div>
              <div class="answer-body">${esc(p.answer || "")}</div>
            </div>`;
          })
          .join("")}
      </div>

      ${
        isHost
          ? `<button class="btn btn-danger" id="btn-net-reveal-imp" type="button">🎭 Reveal the Imposter</button>`
          : `<div class="muted" style="text-align:center">Defend your answer! The Host will reveal the Imposter when discussion ends.</div>`
      }
    `;

    root.querySelectorAll("[data-vote]").forEach((card) => {
      card.onclick = () => {
        vibrate(15);
        const targetId = card.getAttribute("data-vote");
        if (isHost) {
          hostCastVote(state.online.myId, targetId);
        } else if (state.online.hostConn && state.online.hostConn.open) {
          state.online.hostConn.send({ type: "VOTE", targetId });
        }
      };
    });

    const revBtn = document.getElementById("btn-net-reveal-imp");
    if (revBtn) revBtn.onclick = () => hostRevealImposter();
  }

  function renderOnlineResult(root, st, isHost) {
    const imp = st.players.find((p) => p.id === st.imposterId) || {
      name: st.imposterName,
      color: "#F43F5E",
      answer: ""
    };
    const sorted = [...st.players].sort((a, b) => b.score - a.score);

    root.innerHTML = `
      <div class="card card-danger" style="text-align:center;padding:24px 16px">
        <span class="tag tag-rose">THE IMPOSTER WAS</span>
        <div class="handoff-avatar" style="background:${imp.color};margin-top:14px;width:68px;height:68px;font-size:1.7rem">${esc(initials(imp.name))}</div>
        <div style="font-size:1.75rem;font-weight:900;margin-bottom:4px">${esc(imp.name)}</div>
        <div class="muted">Answered: <strong style="color:#fff">"${esc(imp.answer)}"</strong></div>
        ${
          st.votingEnabled
            ? `<div style="margin-top:10px"><span class="tag ${st.imposterCaught ? "tag-green" : "tag-rose"}">${
                st.imposterCaught ? "Imposter Caught! (+1 Correct Voters)" : "Imposter Escaped! (+2 Imposter)"
              }</span></div>`
            : ""
        }
      </div>

      <div class="compare-box">
        <div class="compare-item maj">
          <div class="compare-label" style="color:#34D399">Majority Question</div>
          <div class="compare-q">${esc(st.majorityQuestion)}</div>
        </div>
        <div class="compare-item imp">
          <div class="compare-label" style="color:#FDA4AF">${esc(imp.name)}'s Secret Imposter Question</div>
          <div class="compare-q">${esc(st.imposterQuestion)}</div>
        </div>
      </div>

      ${
        st.votingEnabled
          ? `
        <div class="card">
          <div class="section-title">Votes &amp; Scoreboard</div>
          <div class="player-list">
            ${sorted
              .map(
                (p, idx) => `
              <div class="player-row">
                <div class="player-left">
                  <span style="font-weight:800;color:var(--text-muted);width:20px">#${idx + 1}</span>
                  <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.75rem">${esc(initials(p.name))}</div>
                  <div>
                    <div class="player-name">${esc(p.name)}</div>
                    ${p.voteTargetName ? `<div style="font-size:0.74rem;color:var(--text-muted)">Voted: ${esc(p.voteTargetName)}</div>` : ""}
                  </div>
                </div>
                <span class="tag tag-amber">${p.score} pts</span>
              </div>`
              )
              .join("")}
          </div>
        </div>`
          : ""
      }

      ${
        isHost
          ? `
        <div class="btn-row">
          <button class="btn btn-secondary" id="btn-net-lobby" type="button">Lobby</button>
          <button class="btn btn-primary" id="btn-net-next" type="button">Next Round →</button>
        </div>`
          : `<div class="muted" style="text-align:center">Waiting for Host to start the next round...</div>`
      }
    `;

    const lobbyBtn = document.getElementById("btn-net-lobby");
    const nextBtn = document.getElementById("btn-net-next");
    if (lobbyBtn) lobbyBtn.onclick = () => hostBackToLobby();
    if (nextBtn) nextBtn.onclick = () => hostStartRound();
  }

  // =========================================================
  // PASS & PLAY MODE (100% OFFLINE SINGLE DEVICE)
  // =========================================================
  function renderPnpSetup(root) {
    const pnp = state.pnp;
    root.innerHTML = `
      <div class="card">
        <div class="section-title">Players (3–12)</div>
        <div class="input-row">
          <input id="pnp-new-name" class="input" maxlength="20" placeholder="Enter player name..." />
          <button class="btn btn-primary btn-sm" id="pnp-add-btn" type="button">+ Add</button>
        </div>
        <div class="player-list">
          ${pnp.players
            .map(
              (p, i) => `
            <div class="player-row">
              <div class="player-left">
                <div class="avatar" style="background:${p.color}">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}</div>
                ${p.score > 0 ? `<span class="tag tag-amber">${p.score} pts</span>` : ""}
              </div>
              <button class="icon-btn" style="width:32px;height:32px;font-size:0.88rem" data-rm-p="${i}" type="button">✕</button>
            </div>`
            )
            .join("")}
        </div>
      </div>

      <div class="card">
        <div class="section-title">Categories (None = All ${QUESTIONS.length})</div>
        <div class="chip-grid">
          ${ALL_CATEGORIES.map((cat) => {
            const active = pnp.selectedCategories.includes(cat);
            return `<button class="chip ${active ? "active" : ""}" data-cat="${esc(cat)}" type="button">${esc(cat)}</button>`;
          }).join("")}
        </div>
      </div>

      <div class="card">
        <div class="section-title">Round Settings</div>
        <label class="field-label">Defense Timer</label>
        <div class="chip-grid" style="margin-bottom:14px">
          ${[
            [0, "Off"],
            [120, "2 Min"],
            [180, "3 Min"],
            [300, "5 Min"]
          ]
            .map(
              ([sec, lbl]) =>
                `<button class="chip ${pnp.timerSeconds === sec ? "active" : ""}" data-timer="${sec}" type="button">${lbl}</button>`
            )
            .join("")}
        </div>
        <label class="field-label">Group Accusation &amp; Scoreboard</label>
        <div class="chip-grid">
          <button class="chip ${pnp.votingEnabled ? "active" : ""}" id="pnp-vote-on" type="button">Enabled</button>
          <button class="chip ${!pnp.votingEnabled ? "active" : ""}" id="pnp-vote-off" type="button">Casual</button>
        </div>
      </div>

      <button class="btn btn-primary" id="pnp-start" type="button" ${pnp.players.length < 3 ? "disabled" : ""}>
        🚀 Start Round ${pnp.roundNumber + 1}
      </button>
    `;

    const nameInput = document.getElementById("pnp-new-name");
    const addPlayer = () => {
      const val = nameInput.value.trim();
      if (!val) return;
      if (pnp.players.length >= 12) {
        showToast("Maximum 12 players!");
        return;
      }
      if (pnp.players.some((p) => p.name.toLowerCase() === val.toLowerCase())) {
        showToast("That name is already added.");
        return;
      }
      pnp.players.push({
        id: genId(),
        name: val,
        color: PALETTE[pnp.players.length % PALETTE.length],
        score: 0
      });
      saveLocal("ooo_pnp_players", pnp.players);
      vibrate(15);
      render();
    };

    document.getElementById("pnp-add-btn").onclick = addPlayer;
    nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") addPlayer(); });

    root.querySelectorAll("[data-rm-p]").forEach((btn) => {
      btn.onclick = () => {
        pnp.players.splice(parseInt(btn.getAttribute("data-rm-p"), 10), 1);
        saveLocal("ooo_pnp_players", pnp.players);
        render();
      };
    });

    root.querySelectorAll("[data-cat]").forEach((btn) => {
      btn.onclick = () => {
        const c = btn.getAttribute("data-cat");
        const idx = pnp.selectedCategories.indexOf(c);
        if (idx >= 0) pnp.selectedCategories.splice(idx, 1);
        else pnp.selectedCategories.push(c);
        render();
      };
    });

    root.querySelectorAll("[data-timer]").forEach((btn) => {
      btn.onclick = () => {
        pnp.timerSeconds = parseInt(btn.getAttribute("data-timer"), 10);
        render();
      };
    });

    document.getElementById("pnp-vote-on").onclick = () => { pnp.votingEnabled = true; render(); };
    document.getElementById("pnp-vote-off").onclick = () => { pnp.votingEnabled = false; render(); };
    document.getElementById("pnp-start").onclick = () => startPnpRound();
  }

  function startPnpRound() {
    const pnp = state.pnp;
    if (pnp.players.length < 3) {
      showToast("Add at least 3 players first!");
      return;
    }
    let pool = pnp.selectedCategories.length
      ? QUESTIONS.filter((q) => pnp.selectedCategories.includes(q.category))
      : QUESTIONS;
    if (!pool.length) pool = QUESTIONS;

    let avail = pool.filter((q) => !pnp.usedIds.has(q.id));
    if (!avail.length) {
      pnp.usedIds.clear();
      avail = pool;
    }
    const picked = avail[Math.floor(Math.random() * avail.length)];
    pnp.usedIds.add(picked.id);

    let impPool = pnp.players;
    if (pnp.players.length > 3 && pnp.lastImposterId) {
      impPool = pnp.players.filter((p) => p.id !== pnp.lastImposterId);
    }
    const imp = impPool[Math.floor(Math.random() * impPool.length)];

    pnp.pair = picked;
    pnp.imposterId = imp.id;
    pnp.lastImposterId = imp.id;
    pnp.turnIndex = 0;
    pnp.showingQuestion = false;
    pnp.answers = {};
    pnp.accusedId = null;
    pnp.roundNumber += 1;

    vibrate(25);
    state.view = "pnp_turn";
    render();
  }

  function renderPnpTurn(root) {
    const pnp = state.pnp;
    const player = pnp.players[pnp.turnIndex];

    if (!pnp.showingQuestion) {
      root.innerHTML = `
        <div class="card handoff-box">
          <div class="handoff-avatar" style="background:${player.color}">${esc(initials(player.name))}</div>
          <div class="muted" style="text-transform:uppercase;font-weight:800;letter-spacing:1px">Pass the Device To</div>
          <div class="handoff-name">${esc(player.name)}</div>
          <div class="handoff-sub">Make sure nobody else is peeking at the screen!</div>
          <button class="btn btn-primary" id="pnp-reveal-q" type="button">👁️ Tap to See My Question</button>
        </div>
      `;
      document.getElementById("pnp-reveal-q").onclick = () => {
        vibrate(15);
        pnp.showingQuestion = true;
        render();
      };
      return;
    }

    const qText = player.id === pnp.imposterId ? pnp.pair.imposter : pnp.pair.majority;

    root.innerHTML = `
      <div class="card card-accent question-card">
        <span class="tag tag-violet">${esc(pnp.pair.category)}</span>
        <div class="question-text">${esc(qText)}</div>
      </div>

      <div class="card">
        <label class="field-label">${esc(player.name)}'s Answer</label>
        <textarea id="pnp-ans-input" class="textarea" maxlength="200" placeholder="Type your answer..."></textarea>
        <div class="spacer-md"></div>
        <button class="btn btn-primary" id="pnp-lock-ans" type="button">🔒 Lock In Answer</button>
      </div>
    `;

    const ansEl = document.getElementById("pnp-ans-input");
    setTimeout(() => ansEl.focus(), 60);

    document.getElementById("pnp-lock-ans").onclick = () => {
      const val = ansEl.value.trim();
      if (!val) {
        showToast("Please type an answer before locking in!");
        return;
      }
      pnp.answers[player.id] = val;
      vibrate(25);
      if (pnp.turnIndex + 1 < pnp.players.length) {
        pnp.turnIndex += 1;
        pnp.showingQuestion = false;
        render();
      } else {
        startPnpReveal();
      }
    };
  }

  function startPnpReveal() {
    const pnp = state.pnp;
    stopAllTimers();
    pnp.timerLeft = pnp.timerSeconds;
    pnp.timerRunning = pnp.timerSeconds > 0;
    state.view = "pnp_reveal";
    render();
    if (pnp.timerRunning) {
      pnp.timerHandle = setInterval(() => {
        if (!pnp.timerRunning) return;
        pnp.timerLeft -= 1;
        const el = document.getElementById("pnp-timer-val");
        if (el) {
          el.textContent = formatTime(pnp.timerLeft);
          el.classList.toggle("urgent", pnp.timerLeft <= 20);
        }
        if (pnp.timerLeft <= 0) {
          stopAllTimers();
          vibrate(80);
          showToast("⏰ Time's up! Cast your accusation!");
        }
      }, 1000);
    }
  }

  function renderPnpReveal(root) {
    const pnp = state.pnp;
    const timerHtml =
      pnp.timerSeconds > 0
        ? `
      <div class="timer-bar">
        <div>
          <div style="font-size:0.72rem;font-weight:800;color:var(--text-muted);text-transform:uppercase">Defense Timer</div>
          <div id="pnp-timer-val" class="timer-val ${pnp.timerLeft <= 20 ? "urgent" : ""}">${formatTime(pnp.timerLeft)}</div>
        </div>
        <button class="btn btn-secondary btn-sm" id="pnp-toggle-timer" type="button">${pnp.timerRunning ? "Pause" : "Resume"}</button>
      </div>`
        : "";

    root.innerHTML = `
      <div class="card card-accent question-card" style="padding:18px 16px">
        <span class="tag tag-green">MAJORITY QUESTION</span>
        <div class="question-text" style="font-size:1.22rem">${esc(pnp.pair.majority)}</div>
      </div>

      ${timerHtml}

      <div class="section-title">
        All Answers ${pnp.votingEnabled ? "· Tap Who the Group Accuses" : "· Defend Your Answer Out Loud!"}
      </div>

      <div class="answers-grid">
        ${pnp.players
          .map(
            (p) => `
          <div class="answer-card ${pnp.votingEnabled ? "votable" : ""} ${pnp.accusedId === p.id ? "selected" : ""}" data-accuse="${p.id}">
            <div class="answer-header">
              <div class="player-left">
                <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.76rem">${esc(initials(p.name))}</div>
                <div class="player-name">${esc(p.name)}</div>
              </div>
              ${pnp.accusedId === p.id ? `<span class="tag tag-rose">Accused</span>` : ""}
            </div>
            <div class="answer-body">${esc(pnp.answers[p.id] || "")}</div>
          </div>`
          )
          .join("")}
      </div>

      <button class="btn btn-danger" id="pnp-reveal-imp" type="button">🎭 Reveal the Imposter</button>
    `;

    const toggleBtn = document.getElementById("pnp-toggle-timer");
    if (toggleBtn) {
      toggleBtn.onclick = () => {
        pnp.timerRunning = !pnp.timerRunning;
        toggleBtn.textContent = pnp.timerRunning ? "Pause" : "Resume";
      };
    }

    if (pnp.votingEnabled) {
      root.querySelectorAll("[data-accuse]").forEach((card) => {
        card.onclick = () => {
          vibrate(12);
          const id = card.getAttribute("data-accuse");
          pnp.accusedId = pnp.accusedId === id ? null : id;
          render();
        };
      });
    }

    document.getElementById("pnp-reveal-imp").onclick = () => {
      stopAllTimers();
      vibrate(45);
      if (pnp.votingEnabled && pnp.accusedId) {
        if (pnp.accusedId === pnp.imposterId) {
          pnp.players.forEach((p) => {
            if (p.id !== pnp.imposterId) p.score += 1;
          });
        } else {
          const imp = pnp.players.find((p) => p.id === pnp.imposterId);
          if (imp) imp.score += 2;
        }
        saveLocal("ooo_pnp_players", pnp.players);
      }
      state.view = "pnp_result";
      render();
    };
  }

  function renderPnpResult(root) {
    const pnp = state.pnp;
    const imp = pnp.players.find((p) => p.id === pnp.imposterId);
    const caught = pnp.votingEnabled && pnp.accusedId === pnp.imposterId;
    const sorted = [...pnp.players].sort((a, b) => b.score - a.score);

    root.innerHTML = `
      <div class="card card-danger" style="text-align:center;padding:24px 16px">
        <span class="tag tag-rose">THE IMPOSTER WAS</span>
        <div class="handoff-avatar" style="background:${imp.color};margin-top:14px;width:68px;height:68px;font-size:1.7rem">${esc(initials(imp.name))}</div>
        <div style="font-size:1.75rem;font-weight:900;margin-bottom:4px">${esc(imp.name)}</div>
        <div class="muted">Answered: <strong style="color:#fff">"${esc(pnp.answers[imp.id])}"</strong></div>
        ${
          pnp.votingEnabled && pnp.accusedId
            ? `<div style="margin-top:10px"><span class="tag ${caught ? "tag-green" : "tag-rose"}">${
                caught ? "Group Caught Them! (+1 Crew)" : "Imposter Escaped! (+2 Imposter)"
              }</span></div>`
            : ""
        }
      </div>

      <div class="compare-box">
        <div class="compare-item maj">
          <div class="compare-label" style="color:#34D399">Majority Question</div>
          <div class="compare-q">${esc(pnp.pair.majority)}</div>
        </div>
        <div class="compare-item imp">
          <div class="compare-label" style="color:#FDA4AF">${esc(imp.name)}'s Secret Imposter Question</div>
          <div class="compare-q">${esc(pnp.pair.imposter)}</div>
        </div>
      </div>

      ${
        pnp.votingEnabled
          ? `
        <div class="card">
          <div class="section-title">Scoreboard</div>
          <div class="player-list">
            ${sorted
              .map(
                (p, idx) => `
              <div class="player-row">
                <div class="player-left">
                  <span style="font-weight:800;color:var(--text-muted);width:20px">#${idx + 1}</span>
                  <div class="avatar" style="background:${p.color};width:28px;height:28px;font-size:0.75rem">${esc(initials(p.name))}</div>
                  <div class="player-name">${esc(p.name)}</div>
                </div>
                <span class="tag tag-amber">${p.score} pts</span>
              </div>`
              )
              .join("")}
          </div>
        </div>`
          : ""
      }

      <div class="btn-row">
        <button class="btn btn-secondary" id="pnp-back-setup" type="button">Players</button>
        <button class="btn btn-primary" id="pnp-next-round" type="button">Next Round →</button>
      </div>
    `;

    document.getElementById("pnp-back-setup").onclick = () => {
      state.view = "pnp_setup";
      render();
    };
    document.getElementById("pnp-next-round").onclick = () => startPnpRound();
  }

  // Boot
  render();
})();
