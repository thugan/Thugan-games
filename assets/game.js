(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const lobbyView = $("lobbyView");
  const catalogScreen = $("catalogScreen");
  const setupPanel = $("setupPanel");
  const roomPanel = $("roomPanel");
  const gamePanel = $("gamePanel");
  const codeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const colors = ["#ff795e", "#8a66cc", "#57a8bd", "#91b84d", "#efac4e", "#d96ba2", "#617ad0", "#43a782", "#d77a47", "#a15ab1"];
  const wordSets = {
    animals: { label: "Тварини", words: ["пінгвін", "їжак", "жирафа", "крокодил", "білка", "восьминіг", "фламінго", "черепаха", "видра", "папуга"] },
    food: { label: "Їжа", words: ["вареники", "кавун", "піца", "борщ", "морозиво", "млинець", "суші", "попкорн", "пампушка", "ананас"] },
    objects: { label: "Речі", words: ["парасоля", "велосипед", "валіза", "ліхтарик", "навушники", "подушка", "скейтборд", "чайник", "робот-пилосос", "корона"] },
    places: { label: "Місця", words: ["аквапарк", "бібліотека", "вокзал", "цирк", "косметичний салон", "музей", "зоопарк", "пляж", "пекарня", "ліфт"] },
    activities: { label: "Заняття", words: ["кататися на лижах", "танцювати", "ловити рибу", "готувати", "запускати змія", "прибирати", "грати у футбол", "спати", "малювати", "поливати квіти"] }
  };

  let peer = null;
  let hostConnection = null;
  let hostConnections = new Map();
  let isHost = false;
  let localPlayerId = "";
  let hostPeerId = "";
  let roomCode = "";
  let roomState = null;
  let privateCard = null;
  let roundSecret = null;
  let secretAcks = new Set();
  let votes = {};
  let hasAckedSecret = false;
  let hasVoted = false;
  let selectedVote = "";
  let turnTimeout = null;
  let joinTimeout = null;
  let pendingStroke = null;
  let drawingStroke = null;
  let resizeObserver = null;
  let linkJoinAttempted = false;

  const canvas = $("drawCanvas");
  const canvasContext = canvas.getContext("2d");
  const turnTimer = $("gameTimer");
  const pendingInviteCode = new URLSearchParams(window.location.search).get("room");

  function setMessage(id, message, state) {
    const element = $(id);
    if (!element) return;
    element.textContent = message || "";
    element.dataset.state = state || "";
  }

  function setScreen(screen) {
    catalogScreen.hidden = screen !== "catalog";
    setupPanel.hidden = screen !== "setup";
    roomPanel.hidden = screen !== "room";
    gamePanel.hidden = screen !== "game";
  }

  function currentUserName() {
    return ($("displayName").textContent || "Гравець").trim();
  }

  function generateRoomCode() {
    const values = new Uint32Array(6);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(values);
    else for (let i = 0; i < values.length; i += 1) values[i] = Math.floor(Math.random() * 100000);
    return Array.from(values, value => codeAlphabet[value % codeAlphabet.length]).join("");
  }

  function roomPeerId(code) {
    return "thugan-" + code;
  }

  function makeInviteLink(code) {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", code);
    return url.toString();
  }

  function showCatalog() {
    setScreen("catalog");
  }

  function showRoom() {
    setScreen("room");
    renderRoom();
  }

  function showGame() {
    setScreen("game");
    renderGame();
  }

  function resetConnectionState() {
    if (turnTimeout) clearTimeout(turnTimeout);
    if (joinTimeout) clearTimeout(joinTimeout);
    turnTimeout = null;
    joinTimeout = null;
    if (hostConnection) {
      try { hostConnection.close(); } catch {}
    }
    hostConnections.forEach(connection => {
      try { connection.close(); } catch {}
    });
    hostConnections = new Map();
    if (peer) {
      try { peer.destroy(); } catch {}
    }
    peer = null;
    hostConnection = null;
    isHost = false;
    localPlayerId = "";
    hostPeerId = "";
    roomCode = "";
    roomState = null;
    privateCard = null;
    roundSecret = null;
    votes = {};
    secretAcks = new Set();
    pendingStroke = null;
    drawingStroke = null;
    hasAckedSecret = false;
    hasVoted = false;
    selectedVote = "";
  }

  function stopRoom(returnToCatalog = true) {
    if (isHost) {
      hostConnections.forEach(connection => {
        try { connection.send({ type: "room-closed" }); } catch {}
      });
    } else if (hostConnection && hostConnection.open) {
      try { hostConnection.send({ type: "leave" }); } catch {}
    }
    resetConnectionState();
    const url = new URL(window.location.href);
    url.searchParams.delete("room");
    window.history.replaceState({}, "", url.toString());
    if (returnToCatalog) showCatalog();
  }

  function handlePeerError(error, joining) {
    const kind = error && error.type;
    if (joining && (kind === "peer-unavailable" || kind === "server-error")) {
      setMessage("joinMessage", "Лобі не знайдено або ведучий уже вийшов. Перевір код і спробуй ще раз.", "error");
      setMessage("roomMessage", "Не вдалося під’єднатися до ведучого. Перевір код лобі.", "error");
      if (joinTimeout) clearTimeout(joinTimeout);
      return;
    }
    if (kind === "unavailable-id") {
      setMessage("setupMessage", "Такий код уже використовується. Спробуй створити лобі ще раз.", "error");
      return;
    }
    const message = "Не вдалося з’єднатися. Перевір інтернет і спробуй знову.";
    if (joining) setMessage("joinMessage", message, "error");
    else setMessage("setupMessage", message, "error");
  }

  function createLobby(settings) {
    if (!window.Peer) {
      setMessage("setupMessage", "Не завантажилася мережева бібліотека. Онови сторінку та спробуй ще раз.", "error");
      return;
    }
    resetConnectionState();
    isHost = true;
    roomCode = generateRoomCode();
    hostPeerId = roomPeerId(roomCode);
    setMessage("setupMessage", "Створюємо кімнату…");
    try {
      peer = new window.Peer(hostPeerId);
      peer.on("open", id => {
        localPlayerId = id;
        roomState = {
          code: roomCode,
          hostId: id,
          settings: settings,
          phase: "lobby",
          players: [{ id: id, name: currentUserName(), ready: false }],
          strokes: [],
          turnIndex: 0,
          lap: 1,
          turnDeadline: 0,
          votesCast: 0,
          result: null
        };
        setMessage("setupMessage", "");
        showRoom();
      });
      peer.on("connection", connection => {
        hostConnections.set(connection.peer, connection);
        connection.on("data", message => handleHostMessage(message, connection.peer));
        connection.on("close", () => removePlayer(connection.peer));
        connection.on("error", () => removePlayer(connection.peer));
      });
      peer.on("error", error => handlePeerError(error, false));
    } catch {
      setMessage("setupMessage", "Не вдалося створити лобі. Спробуй ще раз.", "error");
    }
  }

  function joinRoom(code) {
    const cleanCode = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    if (cleanCode.length !== 6) {
      setMessage("joinMessage", "Введи шестизначний код лобі.", "error");
      return;
    }
    if (!window.Peer) {
      setMessage("joinMessage", "Не завантажилася мережева бібліотека. Онови сторінку.", "error");
      return;
    }
    resetConnectionState();
    roomCode = cleanCode;
    hostPeerId = roomPeerId(cleanCode);
    setMessage("joinMessage", "Під’єднуємося до лобі…");
    try {
      peer = new window.Peer();
      peer.on("open", id => {
        localPlayerId = id;
        hostConnection = peer.connect(hostPeerId, { reliable: true });
        hostConnection.on("open", () => {
          hostConnection.send({ type: "join", name: currentUserName() });
          joinTimeout = setTimeout(() => {
            if (!roomState) setMessage("roomMessage", "Ведучий поки не відповідає. Перевір код і спробуй ще раз.", "error");
          }, 10000);
        });
        hostConnection.on("data", handleClientMessage);
        hostConnection.on("close", () => {
          if (roomState) setMessage("roomMessage", "З’єднання з ведучим перервано.", "error");
        });
        hostConnection.on("error", () => setMessage("joinMessage", "Не вдалося під’єднатися до кімнати.", "error"));
      });
      peer.on("error", error => handlePeerError(error, true));
    } catch {
      setMessage("joinMessage", "Не вдалося приєднатися. Спробуй ще раз.", "error");
    }
  }

  function publicRoomState() {
    return {
      code: roomState.code,
      hostId: roomState.hostId,
      settings: roomState.settings,
      phase: roomState.phase,
      players: roomState.players,
      strokes: roomState.strokes,
      turnIndex: roomState.turnIndex,
      lap: roomState.lap,
      turnDeadline: roomState.turnDeadline,
      votesCast: roomState.votesCast,
      result: roomState.result
    };
  }

  function broadcastState() {
    if (!roomState) return;
    if (isHost) {
      applyRoomState(publicRoomState());
      const message = { type: "room-state", state: publicRoomState() };
      hostConnections.forEach(connection => {
        if (connection.open) {
          try { connection.send(message); } catch {}
        }
      });
    }
  }

  function sendPrivateCard(playerId, card) {
    if (playerId === localPlayerId) {
      handleClientMessage({ type: "private-card", card: card });
      return;
    }
    const connection = hostConnections.get(playerId);
    if (connection && connection.open) connection.send({ type: "private-card", card: card });
  }

  function handleClientMessage(message) {
    if (!message || typeof message !== "object") return;
    if (message.type === "room-state") {
      if (joinTimeout) clearTimeout(joinTimeout);
      applyRoomState(message.state);
      setMessage("joinMessage", "");
    } else if (message.type === "private-card") {
      privateCard = message.card;
      renderGame();
    } else if (message.type === "room-error") {
      setMessage("joinMessage", message.message || "Не вдалося зайти до лобі.", "error");
      setMessage("roomMessage", message.message || "Не вдалося зайти до лобі.", "error");
    } else if (message.type === "room-closed") {
      setMessage("roomMessage", "Ведучий закрив це лобі.", "error");
      resetConnectionState();
      showCatalog();
    }
  }

  function handleHostMessage(message, senderId) {
    if (!message || !roomState) return;
    if (message.type === "join") {
      if (roomState.phase !== "lobby") {
        const connection = hostConnections.get(senderId);
        if (connection) connection.send({ type: "room-error", message: "Гра вже почалася. Приєднайся до наступного лобі." });
        return;
      }
      if (roomState.players.length >= Number(roomState.settings.maxPlayers)) {
        const connection = hostConnections.get(senderId);
        if (connection) connection.send({ type: "room-error", message: "У цьому лобі вже немає вільних місць." });
        return;
      }
      if (roomState.players.some(player => player.id === senderId)) return;
      const name = String(message.name || "Гравець").trim().slice(0, 18) || "Гравець";
      roomState.players.push({ id: senderId, name: name, ready: false });
      broadcastState();
      return;
    }
    if (message.type === "leave") {
      removePlayer(senderId);
      return;
    }
    const player = roomState.players.find(item => item.id === senderId);
    if (!player) return;
    if (message.type === "ready" && roomState.phase === "lobby") {
      player.ready = Boolean(message.value);
      broadcastState();
      if (roomState.players.length >= 3 && roomState.players.every(item => item.ready)) startRound();
    } else if (message.type === "secret-ack" && roomState.phase === "secret") {
      secretAcks.add(senderId);
      if (secretAcks.size === roomState.players.length) beginDrawing();
    } else if (message.type === "stroke" && roomState.phase === "drawing") {
      const active = roomState.players[roomState.turnIndex];
      const points = message.stroke && message.stroke.points;
      if (!active || active.id !== senderId || !Array.isArray(points) || points.length < 2 || points.length > 1000) return;
      roomState.strokes.push({ playerId: senderId, points: points });
      advanceTurn();
    } else if (message.type === "vote" && roomState.phase === "vote") {
      submitPlayerVote(senderId, message.targetId);
    } else if (message.type === "return-lobby" && roomState.phase === "result") {
      returnToLobby();
    }
  }

  function applyRoomState(state) {
    if (!state) return;
    const previousPhase = roomState && roomState.phase;
    const previousTurn = roomState && roomState.players && roomState.players[roomState.turnIndex];
    roomState = state;
    roomCode = state.code;
    if (previousPhase !== state.phase) {
      if (state.phase === "secret") {
        privateCard = null;
        hasAckedSecret = false;
        hasVoted = false;
        selectedVote = "";
      } else if (state.phase === "drawing") {
        pendingStroke = null;
        drawingStroke = null;
        hasVoted = false;
        selectedVote = "";
      } else if (state.phase === "vote") {
        hasVoted = false;
        selectedVote = "";
      } else if (state.phase === "lobby") {
        privateCard = null;
        hasAckedSecret = false;
        hasVoted = false;
        selectedVote = "";
      }
    }
    const nextTurn = state.players && state.players[state.turnIndex];
    if (state.phase === "drawing" && previousPhase === "drawing" &&
        (!previousTurn || !nextTurn || previousTurn.id !== nextTurn.id)) {
      pendingStroke = null;
      drawingStroke = null;
    }
    if (state.phase === "lobby") showRoom();
    else showGame();
  }

  function removePlayer(playerId) {
    if (!isHost || !roomState) return;
    if (roomState.phase !== "lobby") return;
    roomState.players = roomState.players.filter(player => player.id !== playerId);
    hostConnections.delete(playerId);
    broadcastState();
  }

  function sendAction(message) {
    if (isHost) handleHostMessage(message, localPlayerId);
    else if (hostConnection && hostConnection.open) hostConnection.send(message);
  }

  function renderRoom() {
    if (!roomState || roomState.phase !== "lobby") return;
    $("roomCodeDisplay").textContent = roomState.code;
    $("shareLinkInput").value = makeInviteLink(roomState.code);
    $("roomCount").textContent = roomState.players.length + " / " + roomState.settings.maxPlayers + " · потрібно мінімум 3";
    $("roomStatus").textContent = isHost
      ? "Поділися кодом із друзями. Коли всі будуть готові, гра почнеться автоматично."
      : "Ти в кімнаті. Натисни «Я готовий», щоб почати, коли зберуться всі.";
    const ownPlayer = roomState.players.find(player => player.id === localPlayerId);
    $("readyButton").textContent = ownPlayer && ownPlayer.ready ? "Скасувати готовність" : "Я готовий";
    const list = $("playerList");
    list.replaceChildren();
    roomState.players.forEach((player, index) => {
      const row = document.createElement("li");
      row.className = "player-row";
      const ident = document.createElement("span");
      ident.className = "player-ident";
      const avatar = document.createElement("span");
      avatar.className = "avatar";
      avatar.style.background = colors[index % colors.length];
      avatar.textContent = Array.from(player.name)[0] || "Г";
      const name = document.createElement("span");
      name.textContent = player.name + (player.id === localPlayerId ? " (ти)" : "");
      ident.append(avatar, name);
      const status = document.createElement("span");
      status.className = player.ready ? "ready-tag" : "player-meta";
      status.textContent = player.ready ? "Готовий" : "Очікує";
      row.append(ident, status);
      list.append(row);
    });
  }

  function pickCategoryAndWord() {
    let selected = $("categorySelect").value;
    const keys = Object.keys(wordSets);
    if (selected === "random") selected = keys[Math.floor(Math.random() * keys.length)];
    const set = wordSets[selected] || wordSets.animals;
    const word = set.words[Math.floor(Math.random() * set.words.length)];
    return { key: selected, label: set.label, word: word };
  }

  function shufflePlayers(players) {
    const shuffled = players.slice();
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [shuffled[index], shuffled[swap]] = [shuffled[swap], shuffled[index]];
    }
    return shuffled;
  }

  function startRound() {
    if (!isHost || !roomState || roomState.players.length < 3) return;
    const secret = pickCategoryAndWord();
    const shuffled = shufflePlayers(roomState.players);
    roomState.players = shuffled;
    const imposter = shuffled[Math.floor(Math.random() * shuffled.length)];
    roundSecret = { word: secret.word, category: secret.label, imposterId: imposter.id };
    roomState.phase = "secret";
    roomState.strokes = [];
    roomState.turnIndex = 0;
    roomState.lap = 1;
    roomState.turnDeadline = 0;
    roomState.votesCast = 0;
    roomState.result = null;
    votes = {};
    secretAcks = new Set();
    broadcastState();
    roomState.players.forEach(player => {
      const card = player.id === roundSecret.imposterId
        ? { role: "imposter", category: roomState.settings.impostorHint === "topic" ? roundSecret.category : "", hintMode: roomState.settings.impostorHint }
        : { role: "artist", category: roundSecret.category, word: roundSecret.word };
      sendPrivateCard(player.id, card);
    });
  }

  function beginDrawing() {
    if (!isHost || !roomState) return;
    roomState.phase = "drawing";
    roomState.turnIndex = 0;
    roomState.lap = 1;
    roomState.strokes = [];
    beginTurn();
  }

  function beginTurn() {
    if (!isHost || !roomState || roomState.phase !== "drawing") return;
    if (turnTimeout) clearTimeout(turnTimeout);
    roomState.turnDeadline = Date.now() + Number(roomState.settings.turnSeconds) * 1000;
    broadcastState();
    turnTimeout = setTimeout(advanceTurn, Number(roomState.settings.turnSeconds) * 1000);
  }

  function advanceTurn() {
    if (!isHost || !roomState || roomState.phase !== "drawing") return;
    if (turnTimeout) clearTimeout(turnTimeout);
    turnTimeout = null;
    roomState.turnIndex += 1;
    if (roomState.turnIndex >= roomState.players.length) {
      roomState.turnIndex = 0;
      roomState.lap += 1;
    }
    if (roomState.lap > Number(roomState.settings.drawCycles)) {
      roomState.phase = "vote";
      roomState.turnDeadline = 0;
      roomState.votesCast = 0;
      votes = {};
      broadcastState();
      return;
    }
    beginTurn();
  }

  function submitPlayerVote(playerId, targetId) {
    if (!isHost || !roomState || roomState.phase !== "vote") return;
    if (!roomState.players.some(player => player.id === targetId) || targetId === playerId || votes[playerId]) return;
    votes[playerId] = targetId;
    roomState.votesCast = Object.keys(votes).length;
    broadcastState();
    if (roomState.votesCast === roomState.players.length) finishVote();
  }

  function finishVote() {
    if (!isHost || !roomState || !roundSecret) return;
    const counts = {};
    Object.values(votes).forEach(targetId => { counts[targetId] = (counts[targetId] || 0) + 1; });
    const highest = Math.max(0, ...Object.values(counts));
    const topPlayers = Object.keys(counts).filter(id => counts[id] === highest);
    const eliminatedId = topPlayers.length === 1 ? topPlayers[0] : "";
    const imposterCaught = Boolean(eliminatedId && eliminatedId === roundSecret.imposterId);
    roomState.result = {
      word: roundSecret.word,
      category: roundSecret.category,
      imposterName: roomState.players.find(player => player.id === roundSecret.imposterId).name,
      imposterCaught: imposterCaught,
      eliminatedName: eliminatedId ? roomState.players.find(player => player.id === eliminatedId).name : "",
      tied: topPlayers.length !== 1,
      voteRows: roomState.players.map(player => ({ name: player.name, count: counts[player.id] || 0 }))
    };
    roomState.phase = "result";
    roomState.turnDeadline = 0;
    broadcastState();
  }

  function returnToLobby() {
    if (!isHost || !roomState || roomState.phase !== "result") return;
    if (turnTimeout) clearTimeout(turnTimeout);
    turnTimeout = null;
    roundSecret = null;
    privateCard = null;
    secretAcks = new Set();
    votes = {};
    roomState.phase = "lobby";
    roomState.players.forEach(player => { player.ready = false; });
    roomState.strokes = [];
    roomState.turnIndex = 0;
    roomState.lap = 1;
    roomState.result = null;
    roomState.votesCast = 0;
    broadcastState();
  }

  function renderRoomState() {
    if (!roomState) return;
    if (roomState.phase === "lobby") renderRoom();
    else renderGame();
  }

  function renderSecretPhase() {
    $("gameTitle").textContent = "Запам’ятай свою підказку";
    $("secretPhase").hidden = false;
    $("drawingPhase").hidden = true;
    $("votePhase").hidden = true;
    $("resultPhase").hidden = true;
    const card = $("secretCard");
    card.classList.toggle("traitor-secret", Boolean(privateCard && privateCard.role === "imposter"));
    if (!privateCard) {
      $("secretMain").textContent = "Картка завантажується…";
      $("secretDetail").textContent = "";
      $("secretReadyButton").disabled = true;
    } else if (privateCard.role === "imposter") {
      $("secretMain").textContent = "Ти — Зрадник";
      $("secretDetail").textContent = privateCard.category
        ? "Тема: " + privateCard.category + ". Слово невідоме — спробуй не видати себе."
        : "Підказки немає. Спробуй зрозуміти слово з малюнка інших.";
      $("secretReadyButton").disabled = hasAckedSecret;
    } else {
      $("secretMain").textContent = privateCard.word;
      $("secretDetail").textContent = "Ти знаєш слово. Малюй по одній лінії за хід і не підказуй його напряму.";
      $("secretReadyButton").disabled = hasAckedSecret;
    }
    if (hasAckedSecret) $("secretReadyButton").textContent = "Чекаємо на інших…";
    else $("secretReadyButton").textContent = "Я запам’ятав";
  }

  function playerIsDrawing() {
    if (!roomState || roomState.phase !== "drawing") return false;
    const active = roomState.players[roomState.turnIndex];
    return Boolean(active && active.id === localPlayerId);
  }

  function renderGame() {
    if (!roomState) return;
    setScreen("game");
    const panes = ["secretPhase", "drawingPhase", "votePhase", "resultPhase"];
    panes.forEach(id => { $(id).hidden = true; });
    if (roomState.phase === "secret") {
      renderSecretPhase();
      return;
    }
    if (roomState.phase === "drawing") {
      $("gameTitle").textContent = "Малюйте по черзі";
      $("drawingPhase").hidden = false;
      const ownPrompt = $("privatePrompt");
      ownPrompt.classList.toggle("traitor-secret", Boolean(privateCard && privateCard.role === "imposter"));
      if (!privateCard) {
        $("privatePromptText").textContent = "Завантажуємо підказку…";
        $("privatePromptDetail").textContent = "";
      } else if (privateCard.role === "imposter") {
        $("privatePromptText").textContent = privateCard.category || "Без підказки";
        $("privatePromptDetail").textContent = privateCard.category ? "Ти бачиш тільки тему." : "Ти не бачиш ані слова, ані теми.";
      } else {
        $("privatePromptText").textContent = privateCard.word;
        $("privatePromptDetail").textContent = "Малюй одну лінію за хід.";
      }
      const active = roomState.players[roomState.turnIndex];
      $("turnTitle").textContent = active ? "Малює: " + active.name : "Хід гравця";
      $("roundProgress").textContent = "Коло " + roomState.lap + " з " + roomState.settings.drawCycles + " · " + (roomState.turnIndex + 1) + " з " + roomState.players.length;
      const isTurn = playerIsDrawing();
      canvas.classList.toggle("is-disabled", !isTurn);
      canvas.setAttribute("aria-disabled", String(!isTurn));
      $("canvasHint").textContent = isTurn ? "Твій хід. Намалюй одну лінію, потім передай її." : "Зараз малює " + (active ? active.name : "інший гравець") + ".";
      $("submitStrokeButton").disabled = !isTurn || !pendingStroke;
      $("submitStrokeButton").textContent = pendingStroke ? "Передати хід" : "Намалюй лінію";
      requestAnimationFrame(resizeCanvas);
      updateTimer();
      return;
    }
    if (roomState.phase === "vote") {
      $("gameTitle").textContent = "Кого виганяємо?";
      $("votePhase").hidden = false;
      renderVoteChoices();
      $("voteMessage").textContent = hasVoted
        ? "Твій голос записано. Чекаємо на решту гравців."
        : "Обери підозрюваного. Голосів: " + roomState.votesCast + " / " + roomState.players.length;
      $("submitVoteButton").disabled = hasVoted || !selectedVote;
      $("submitVoteButton").textContent = hasVoted ? "Голос прийнято" : "Вигнати гравця";
      $("gameTimer").textContent = "Голосування";
      return;
    }
    if (roomState.phase === "result") {
      renderResults();
      return;
    }
    if (roomState.phase === "lobby") showRoom();
  }

  function renderVoteChoices() {
    const list = $("voteList");
    list.replaceChildren();
    roomState.players.forEach(player => {
      const button = document.createElement("button");
      button.className = "vote-choice";
      button.type = "button";
      button.textContent = player.name + (player.id === localPlayerId ? " (ти)" : "");
      button.disabled = hasVoted || player.id === localPlayerId;
      button.setAttribute("aria-pressed", String(selectedVote === player.id));
      button.addEventListener("click", () => {
        selectedVote = player.id;
        renderVoteChoices();
        $("submitVoteButton").disabled = hasVoted || !selectedVote;
      });
      list.append(button);
    });
  }

  function renderResults() {
    $("gameTitle").textContent = "Результати голосування";
    $("resultPhase").hidden = false;
    $("secretPhase").hidden = true;
    $("drawingPhase").hidden = true;
    $("votePhase").hidden = true;
    $("gameTimer").textContent = "Раунд завершено";
    const result = roomState.result;
    if (!result) return;
    $("winnerBanner").textContent = result.tied
      ? "Нічия! Зрадник " + result.imposterName + " уникає вигнання."
      : result.imposterCaught
        ? "Викрили зрадника! " + result.imposterName + " вибуває."
        : "Помилилися! " + result.eliminatedName + " вибуває, а зрадник " + result.imposterName + " перемагає.";
    $("revealedWord").textContent = result.word;
    $("revealedRole").textContent = "Тема: " + result.category + " · Зрадник: " + result.imposterName;
    const resultList = $("voteResultList");
    resultList.replaceChildren();
    result.voteRows.forEach(row => {
      const item = document.createElement("div");
      item.className = "vote-result-row";
      const name = document.createElement("span");
      name.textContent = row.name;
      const count = document.createElement("strong");
      count.textContent = row.count + (row.count === 1 ? " голос" : " голосів");
      item.append(name, count);
      resultList.append(item);
    });
    $("playAgainButton").disabled = !isHost;
    $("playAgainButton").textContent = isHost ? "Повернутися до лобі" : "Чекаємо на ведучого";
  }

  function updateTimer() {
    if (!roomState || roomState.phase !== "drawing" || !roomState.turnDeadline) {
      if (roomState && roomState.phase !== "vote" && roomState.phase !== "result") turnTimer.textContent = "--";
      return;
    }
    const remaining = Math.max(0, Math.ceil((roomState.turnDeadline - Date.now()) / 1000));
    turnTimer.textContent = remaining + " с";
  }

  function resizeCanvas() {
    if (!canvas || $("drawingPhase").hidden) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvasContext.setTransform(ratio, 0, 0, ratio, 0, 0);
    canvasContext.fillStyle = "#fffdf6";
    canvasContext.fillRect(0, 0, width, height);
    if (roomState && Array.isArray(roomState.strokes)) {
      roomState.strokes.forEach(stroke => drawStroke(stroke, colorForPlayer(stroke.playerId)));
    }
    if (drawingStroke) drawStroke({ points: drawingStroke }, colorForPlayer(localPlayerId));
    if (pendingStroke) drawStroke(pendingStroke, colorForPlayer(localPlayerId));
  }

  function colorForPlayer(playerId) {
    const index = roomState ? roomState.players.findIndex(player => player.id === playerId) : 0;
    return colors[(index < 0 ? 0 : index) % colors.length];
  }

  function drawStroke(stroke, color) {
    if (!stroke || !Array.isArray(stroke.points) || !stroke.points.length) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvasContext.strokeStyle = color;
    canvasContext.lineWidth = 5;
    canvasContext.lineCap = "round";
    canvasContext.lineJoin = "round";
    canvasContext.beginPath();
    stroke.points.forEach((point, index) => {
      const x = point.x * width;
      const y = point.y * height;
      if (index === 0) canvasContext.moveTo(x, y);
      else canvasContext.lineTo(x, y);
    });
    if (stroke.points.length === 1) canvasContext.lineTo(stroke.points[0].x * width + 1, stroke.points[0].y * height + 1);
    canvasContext.stroke();
  }

  canvas.addEventListener("pointerdown", event => {
    if (!playerIsDrawing() || pendingStroke) return;
    const rect = canvas.getBoundingClientRect();
    drawingStroke = [{ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height }];
    canvas.setPointerCapture(event.pointerId);
    resizeCanvas();
  });
  canvas.addEventListener("pointermove", event => {
    if (!drawingStroke) return;
    const rect = canvas.getBoundingClientRect();
    drawingStroke.push({
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
    });
    resizeCanvas();
  });
  function endStroke() {
    if (!drawingStroke) return;
    if (drawingStroke.length > 1) {
      pendingStroke = { points: drawingStroke };
      $("submitStrokeButton").disabled = false;
      $("submitStrokeButton").textContent = "Передати хід";
      $("canvasHint").textContent = "Лінія готова. Натисни «Передати хід».";
    }
    drawingStroke = null;
    resizeCanvas();
  }
  canvas.addEventListener("pointerup", endStroke);
  canvas.addEventListener("pointercancel", endStroke);
  window.addEventListener("resize", resizeCanvas);
  if ("ResizeObserver" in window) {
    resizeObserver = new ResizeObserver(resizeCanvas);
    resizeObserver.observe(canvas);
  }

  $("chooseTraitor").addEventListener("click", () => {
    catalogScreen.hidden = true;
    setupPanel.hidden = false;
    roomPanel.hidden = true;
    gamePanel.hidden = true;
  });
  document.querySelectorAll("[data-view='catalog']").forEach(button => button.addEventListener("click", showCatalog));
  $("setupForm").addEventListener("submit", event => {
    event.preventDefault();
    createLobby({
      category: $("categorySelect").value,
      impostorHint: $("impostorHint").value,
      drawCycles: Number($("drawCycles").value),
      turnSeconds: Number($("turnTime").value),
      maxPlayers: Number($("maxPlayers").value)
    });
  });
  $("joinForm").addEventListener("submit", event => {
    event.preventDefault();
    joinRoom($("joinCodeInput").value);
  });
  $("joinCodeInput").addEventListener("input", event => {
    event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  });
  $("readyButton").addEventListener("click", () => {
    const player = roomState && roomState.players.find(item => item.id === localPlayerId);
    if (player) sendAction({ type: "ready", value: !player.ready });
  });
  $("secretReadyButton").addEventListener("click", () => {
    if (!privateCard || hasAckedSecret) return;
    hasAckedSecret = true;
    renderGame();
    sendAction({ type: "secret-ack" });
  });
  $("submitStrokeButton").addEventListener("click", () => {
    if (!pendingStroke || !playerIsDrawing()) return;
    const stroke = pendingStroke;
    pendingStroke = null;
    $("submitStrokeButton").disabled = true;
    $("canvasHint").textContent = "Лінію передано.";
    sendAction({ type: "stroke", stroke: stroke });
  });
  $("submitVoteButton").addEventListener("click", () => {
    if (!selectedVote || hasVoted) return;
    hasVoted = true;
    renderGame();
    sendAction({ type: "vote", targetId: selectedVote });
  });
  $("playAgainButton").addEventListener("click", () => {
    if (!isHost) return;
    sendAction({ type: "return-lobby" });
  });
  $("leaveRoomButton").addEventListener("click", () => stopRoom(true));
  $("logoutButton").addEventListener("click", () => stopRoom(false));

  async function copyText(value, messageId, successMessage) {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(value);
      else {
        const input = document.createElement("textarea");
        input.value = value;
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.append(input);
        input.select();
        document.execCommand("copy");
        input.remove();
      }
      setMessage(messageId, successMessage, "success");
    } catch {
      setMessage(messageId, "Не вдалося скопіювати. Виділи текст і скопіюй вручну.", "error");
    }
  }
  $("copyCodeButton").addEventListener("click", () => copyText(roomCode, "roomMessage", "Код скопійовано."));
  $("copyLinkButton").addEventListener("click", () => copyText($("shareLinkInput").value, "roomMessage", "Посилання скопійовано."));

  function tryJoinInvite() {
    if (linkJoinAttempted || !pendingInviteCode || lobbyView.hidden) return;
    linkJoinAttempted = true;
    $("joinCodeInput").value = pendingInviteCode.toUpperCase();
    joinRoom(pendingInviteCode);
  }
  new MutationObserver(tryJoinInvite).observe(lobbyView, { attributes: true, attributeFilter: ["hidden"] });
  tryJoinInvite();

  window.setInterval(updateTimer, 400);
})();
