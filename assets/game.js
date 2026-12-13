(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const lobbyView = $("lobbyView"), catalogScreen = $("catalogScreen"), setupPanel = $("setupPanel"), roomPanel = $("roomPanel"), gamePanel = $("gamePanel");
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const playerColors = ["#ff795e","#8a66cc","#57a8bd","#91b84d","#efac4e","#d96ba2","#617ad0","#43a782"];
  const wordSets = {
    animals:{label:"Тварини",words:["пінгвін","їжак","жирафа","крокодил","білка","восьминіг","фламінго","черепаха","видра","папуга"]},
    food:{label:"Їжа",words:["вареники","кавун","піца","борщ","морозиво","млинець","суші","попкорн","пампушка","ананас"]},
    objects:{label:"Речі",words:["парасоля","велосипед","валіза","ліхтарик","навушники","подушка","скейтборд","чайник","робот-пилосос","корона"]},
    places:{label:"Місця",words:["аквапарк","бібліотека","вокзал","цирк","музей","зоопарк","пляж","пекарня","ліфт","стадіон"]},
    activities:{label:"Заняття",words:["кататися на лижах","танцювати","ловити рибу","готувати","запускати змія","прибирати","грати у футбол","спати","малювати","поливати квіти"]}
  };
  let peer=null, hostConnection=null, hostConnections=new Map(), isHost=false, localPlayerId="", roomCode="", roomState=null;
  let privateCard=null, roundSecret=null, secretAcks=new Set(), votes={}, hasAckedSecret=false, hasVoted=false, selectedVote="";
  let turnTimeout=null, joinTimeout=null, privateCanvasData="", currentCanvasData="", drawingPointer=null;
  let currentTool="brush", currentColor="#222222", hasSubmittedTurn=false, lastCanvasBase=null, baseImageVersion=0, canvasReady=true, linkJoinAttempted=false;
  const canvas=$("drawCanvas"), canvasContext=canvas.getContext("2d"), previewCanvas=document.createElement("canvas"), turnTimer=$("gameTimer");
  canvas.width=previewCanvas.width=900; canvas.height=previewCanvas.height=450;
  const previewContext=previewCanvas.getContext("2d");
  canvasContext.fillStyle="#fffdf6";canvasContext.fillRect(0,0,canvas.width,canvas.height);
  const blankCanvasData=canvas.toDataURL("image/jpeg",.72);
  currentCanvasData=blankCanvasData;
  const inviteCode=new URLSearchParams(window.location.search).get("room");

  function setMessage(id,message,state){const e=$(id);if(e){e.textContent=message||"";e.dataset.state=state||"";}}
  function setScreen(screen){catalogScreen.hidden=screen!=="catalog";setupPanel.hidden=screen!=="setup";roomPanel.hidden=screen!=="room";gamePanel.hidden=screen!=="game";}
  function currentUserName(){return ($("displayName").textContent||"Гравець").trim();}
  function generateRoomCode(){const b=new Uint32Array(6);if(window.crypto?.getRandomValues)window.crypto.getRandomValues(b);else for(let i=0;i<b.length;i++)b[i]=Math.random()*100000|0;return Array.from(b,x=>alphabet[x%alphabet.length]).join("");}
  function peerId(code){return "thugan-"+code;}
  function inviteLink(code){const u=new URL(location.href);u.search="";u.hash="";u.searchParams.set("room",code);return u.toString();}
  function showCatalog(){setScreen("catalog");}
  function showRoom(){setScreen("room");renderRoom();}
  function showGame(){setScreen("game");renderGame();}
  function resetConnectionState(){
    if(turnTimeout)clearTimeout(turnTimeout);if(joinTimeout)clearTimeout(joinTimeout);turnTimeout=joinTimeout=null;
    try{hostConnection?.close();}catch{} hostConnections.forEach(c=>{try{c.close();}catch{}});
    hostConnections=new Map();try{peer?.destroy();}catch{} peer=hostConnection=null;isHost=false;localPlayerId=roomCode="";roomState=null;
    privateCard=roundSecret=null;votes={};secretAcks=new Set();privateCanvasData="";currentCanvasData=blankCanvasData;drawingPointer=null;hasSubmittedTurn=hasAckedSecret=hasVoted=false;selectedVote="";lastCanvasBase=null;
  }
  function stopRoom(returnToCatalog=true){
    if(isHost)hostConnections.forEach(c=>{try{c.send({type:"room-closed"});}catch{}});
    else if(hostConnection?.open){try{hostConnection.send({type:"leave"});}catch{}}
    resetConnectionState();const u=new URL(location.href);u.searchParams.delete("room");history.replaceState({},"",u.toString());if(returnToCatalog)showCatalog();
  }
  function handlePeerError(error,joining){
    if(joining&&["peer-unavailable","server-error"].includes(error?.type)){setMessage("joinMessage","Лобі не знайдено або ведучий уже вийшов. Перевір код.","error");setMessage("roomMessage","Не вдалося під’єднатися до ведучого. Перевір код лобі.","error");if(joinTimeout)clearTimeout(joinTimeout);return;}
    setMessage(joining?"joinMessage":"setupMessage",error?.type==="unavailable-id"?"Такий код уже використовується. Створи лобі ще раз.":"Не вдалося з’єднатися. Перевір інтернет і спробуй знову.","error");
  }
  function createLobby(settings){
    if(!window.Peer){setMessage("setupMessage","Не завантажилася мережева бібліотека. Онови сторінку.","error");return;}
    resetConnectionState();isHost=true;roomCode=generateRoomCode();setMessage("setupMessage","Створюємо кімнату…");
    try{
      peer=new window.Peer(peerId(roomCode));
      peer.on("open",id=>{localPlayerId=id;roomState={code:roomCode,hostId:id,settings,phase:"lobby",players:[{id,name:currentUserName(),ready:false}],turnIndex:0,lap:1,turnDeadline:0,votesCast:0,gallery:[],roundNumber:0,result:null};setMessage("setupMessage","");showRoom();});
      peer.on("connection",c=>{hostConnections.set(c.peer,c);c.on("data",m=>handleHostMessage(m,c.peer));c.on("close",()=>removePlayer(c.peer));c.on("error",()=>removePlayer(c.peer));});
      peer.on("error",e=>handlePeerError(e,false));
    }catch{setMessage("setupMessage","Не вдалося створити лобі. Спробуй ще раз.","error");}
  }
  function joinRoom(code){
    const clean=String(code||"").toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,6);
    if(clean.length!==6){setMessage("joinMessage","Введи шестизначний код лобі.","error");return;}
    if(!window.Peer){setMessage("joinMessage","Не завантажилася мережева бібліотека. Онови сторінку.","error");return;}
    resetConnectionState();roomCode=clean;setMessage("joinMessage","Під’єднуємося до лобі…");
    try{
      peer=new window.Peer();
      peer.on("open",id=>{localPlayerId=id;hostConnection=peer.connect(peerId(clean),{reliable:true});hostConnection.on("open",()=>{hostConnection.send({type:"join",name:currentUserName()});joinTimeout=setTimeout(()=>{if(!roomState)setMessage("roomMessage","Ведучий поки не відповідає. Перевір код.","error");},10000);});hostConnection.on("data",handleClientMessage);hostConnection.on("close",()=>{if(roomState)setMessage("roomMessage","З’єднання з ведучим перервано.","error");});hostConnection.on("error",()=>setMessage("joinMessage","Не вдалося під’єднатися до кімнати.","error"));});
      peer.on("error",e=>handlePeerError(e,true));
    }catch{setMessage("joinMessage","Не вдалося приєднатися. Спробуй ще раз.","error");}
  }
  function publicRoomState(includeGallery=true){return{code:roomState.code,hostId:roomState.hostId,settings:roomState.settings,phase:roomState.phase,players:roomState.players,turnIndex:roomState.turnIndex,lap:roomState.lap,turnDeadline:roomState.turnDeadline,votesCast:roomState.votesCast,gallery:includeGallery&&["vote","result"].includes(roomState.phase)?roomState.gallery:undefined,roundNumber:roomState.roundNumber,result:roomState.result};}
  function broadcastState(){
    if(!roomState||!isHost)return;const includeGallery=arguments.length===0||arguments[0]!==false;const state=publicRoomState(includeGallery);
    if(roomState.phase==="lobby")showRoom();else showGame();
    hostConnections.forEach(c=>{if(c.open){try{c.send({type:"room-state",state});}catch{}}});
  }
  function sendPrivateCard(playerId,card){if(playerId===localPlayerId){handleClientMessage({type:"private-card",card});return;}const c=hostConnections.get(playerId);if(c?.open)c.send({type:"private-card",card});}
  function handleClientMessage(m){
    if(!m||typeof m!=="object")return;
    if(m.type==="room-state"){if(joinTimeout)clearTimeout(joinTimeout);applyRoomState(m.state);setMessage("joinMessage","");}
    else if(m.type==="private-card"){privateCard=m.card;renderGame();}
    else if(m.type==="private-canvas"){privateCanvasData=typeof m.imageData==="string"?m.imageData:"";lastCanvasBase=null;renderGame();}
    else if(m.type==="room-error"){setMessage("joinMessage",m.message||"Не вдалося зайти до лобі.","error");setMessage("roomMessage",m.message||"Не вдалося зайти до лобі.","error");}
    else if(m.type==="room-closed"){setMessage("roomMessage","Ведучий закрив це лобі.","error");resetConnectionState();showCatalog();}
  }

  function handleHostMessage(m,senderId){
    if(!m||!roomState)return;
    if(m.type==="join"){
      if(roomState.phase!=="lobby"){hostConnections.get(senderId)?.send({type:"room-error",message:"Гра вже почалася. Приєднайся до наступного лобі."});return;}
      if(roomState.players.length>=Number(roomState.settings.maxPlayers)){hostConnections.get(senderId)?.send({type:"room-error",message:"У цьому лобі вже немає вільних місць."});return;}
      if(!roomState.players.some(p=>p.id===senderId)){roomState.players.push({id:senderId,name:String(m.name||"Гравець").trim().slice(0,18)||"Гравець",ready:false});broadcastState();}
      return;
    }
    if(m.type==="leave"){removePlayer(senderId);return;}
    const player=roomState.players.find(p=>p.id===senderId);if(!player)return;
    if(m.type==="ready"&&roomState.phase==="lobby"){
      player.ready=Boolean(m.value);broadcastState();if(roomState.players.length>=3&&roomState.players.every(p=>p.ready))startRound();
    }else if(m.type==="secret-ack"&&roomState.phase==="secret"){
      secretAcks.add(senderId);if(secretAcks.size===roomState.players.length)beginDrawing();
    }else if(m.type==="drawing-finished"&&roomState.phase==="drawing"){
      const active=roomState.players[roomState.turnIndex],data=m.imageData;
      if(active?.id===senderId&&typeof data==="string"&&data.length<2400000&&data.startsWith("data:image/"))completeDrawingTurn(senderId,data);
    }else if(m.type==="vote"&&roomState.phase==="vote")submitPlayerVote(senderId,m.targetId);
    else if(m.type==="return-lobby"&&roomState.phase==="result")returnToLobby();
    else if(m.type==="next-round"&&roomState.phase==="result"&&isHost)startRound();
  }
  function applyRoomState(state){
    if(!state)return;
    const oldPhase=roomState?.phase,oldTurn=roomState?.players?.[roomState.turnIndex];
    if(!state.gallery?.length&&roomState?.gallery?.length&&["vote","result"].includes(state.phase))state.gallery=roomState.gallery;
    roomState=state;roomCode=state.code;
    if(oldPhase!==state.phase){
      if(state.phase==="secret"){privateCard=null;privateCanvasData="";hasAckedSecret=hasVoted=false;selectedVote="";}
      else if(state.phase==="drawing"){drawingPointer=null;hasSubmittedTurn=false;hasVoted=false;selectedVote="";}
      else if(state.phase==="vote"){hasVoted=false;selectedVote="";}
      else if(state.phase==="lobby"){privateCard=null;privateCanvasData="";hasAckedSecret=hasVoted=false;selectedVote="";}
    }
    const next=state.players?.[state.turnIndex];
    if(state.phase==="drawing"&&(oldPhase!=="drawing"||!oldTurn||!next||oldTurn.id!==next.id)){
      drawingPointer=null;hasSubmittedTurn=false;privateCanvasData="";lastCanvasBase=null;
      if(isHost&&next?.id===localPlayerId)privateCanvasData=currentCanvasData;
    }
    if(state.phase==="lobby")showRoom();else showGame();
  }
  function removePlayer(id){if(!isHost||!roomState||roomState.phase!=="lobby")return;roomState.players=roomState.players.filter(p=>p.id!==id);hostConnections.delete(id);broadcastState();}
  function sendAction(m){if(isHost)handleHostMessage(m,localPlayerId);else if(hostConnection?.open)hostConnection.send(m);}
  function renderRoom(){
    if(!roomState||roomState.phase!=="lobby")return;
    $("roomCodeDisplay").textContent=roomState.code;$("shareLinkInput").value=inviteLink(roomState.code);
    $("roomCount").textContent=roomState.players.length+" / "+roomState.settings.maxPlayers+" · потрібно мінімум 3";
    $("roomStatus").textContent=isHost?"Поділися кодом із друзями. Коли всі будуть готові, гра почнеться автоматично.":"Ти в кімнаті. Натисни «Я готовий», коли зберуться всі.";
    const own=roomState.players.find(p=>p.id===localPlayerId);$("readyButton").textContent=own?.ready?"Скасувати готовність":"Я готовий";
    const list=$("playerList");list.replaceChildren();
    roomState.players.forEach((p,i)=>{const row=document.createElement("li");row.className="player-row";const ident=document.createElement("span");ident.className="player-ident";const avatar=document.createElement("span");avatar.className="avatar";avatar.style.background=playerColors[i%playerColors.length];avatar.textContent=Array.from(p.name)[0]||"Г";const name=document.createElement("span");name.textContent=p.name+(p.id===localPlayerId?" (ти)":"");ident.append(avatar,name);const status=document.createElement("span");status.className=p.ready?"ready-tag":"player-meta";status.textContent=p.ready?"Готовий":"Очікує";row.append(ident,status);list.append(row);});
  }
  function pickWord(){
    let key=$("categorySelect").value;const keys=Object.keys(wordSets);if(key==="random")key=keys[Math.random()*keys.length|0];
    const set=wordSets[key]||wordSets.animals;return{category:set.label,word:set.words[Math.random()*set.words.length|0]};
  }
  function shufflePlayers(players){const a=players.slice();for(let i=a.length-1;i>0;i--){const j=Math.random()*(i+1)|0;[a[i],a[j]]=[a[j],a[i]];}return a;}
  function startRound(){
    if(!isHost||!roomState||roomState.players.length<3)return;
    const secret=pickWord();roomState.players=shufflePlayers(roomState.players);
    const imposter=roomState.players[Math.random()*roomState.players.length|0];
    roundSecret={word:secret.word,category:secret.category,imposterId:imposter.id};
    roomState.phase="secret";roomState.gallery=[];roomState.roundNumber=(roomState.roundNumber||0)+1;
    roomState.turnIndex=0;roomState.lap=1;roomState.turnDeadline=0;roomState.votesCast=0;roomState.result=null;
    currentCanvasData=blankCanvasData;privateCanvasData="";lastCanvasBase=null;privateCard=null;hasAckedSecret=hasVoted=hasSubmittedTurn=false;selectedVote="";votes={};secretAcks=new Set();broadcastState();
    roomState.players.forEach(p=>sendPrivateCard(p.id,p.id===imposter.id
      ?{role:"imposter",category:roomState.settings.impostorHint==="topic"?secret.category:""}
      :{role:"artist",category:secret.category,word:secret.word}));
  }
  function beginDrawing(){
    if(!isHost||!roomState)return;roomState.phase="drawing";roomState.turnIndex=0;roomState.lap=1;roomState.gallery=[];
    currentCanvasData=blankCanvasData;privateCanvasData="";lastCanvasBase=null;beginTurn();
  }
  function beginTurn(){
    if(!isHost||!roomState||roomState.phase!=="drawing")return;if(turnTimeout)clearTimeout(turnTimeout);
    const active=roomState.players[roomState.turnIndex];if(!active)return;
    hasSubmittedTurn=false;drawingPointer=null;privateCanvasData=currentCanvasData;lastCanvasBase=null;
    roomState.turnDeadline=Date.now()+Number(roomState.settings.turnSeconds)*1000;broadcastState();
    sendPrivateCanvas(active.id,currentCanvasData);
    turnTimeout=setTimeout(()=>{if(active.id===localPlayerId)submitDrawing();else completeDrawingTurn(active.id,currentCanvasData);},Number(roomState.settings.turnSeconds)*1000+4000);
  }
  function sendPrivateCanvas(id,data){
    if(id===localPlayerId){privateCanvasData=data||"";lastCanvasBase=null;renderGame();return;}
    const c=hostConnections.get(id);if(c?.open)c.send({type:"private-canvas",imageData:data||""});
  }
  function completeDrawingTurn(id,data){
    if(!isHost||!roomState||roomState.phase!=="drawing")return;
    const active=roomState.players[roomState.turnIndex];if(!active||active.id!==id)return;
    if(turnTimeout)clearTimeout(turnTimeout);turnTimeout=null;currentCanvasData=data||currentCanvasData;
    roomState.gallery.push({playerId:active.id,playerName:active.name,lap:roomState.lap,stage:roomState.gallery.length+1,imageData:currentCanvasData});
    advanceTurn();
  }
  function advanceTurn(){
    if(!isHost||!roomState||roomState.phase!=="drawing")return;if(turnTimeout)clearTimeout(turnTimeout);turnTimeout=null;
    roomState.turnIndex++;
    if(roomState.turnIndex>=roomState.players.length){roomState.turnIndex=0;roomState.lap++;}
    if(roomState.lap>Number(roomState.settings.drawCycles)){roomState.phase="vote";roomState.turnDeadline=0;roomState.votesCast=0;votes={};broadcastState();return;}
    beginTurn();
  }
  function submitPlayerVote(id,target){
    if(!isHost||!roomState||roomState.phase!=="vote"||Object.prototype.hasOwnProperty.call(votes,id))return;
    if(target&&(!roomState.players.some(p=>p.id===target)||target===id))return;
    votes[id]=target||"";roomState.votesCast=Object.keys(votes).length;broadcastState(false);
    if(roomState.votesCast===roomState.players.length)finishVote();
  }
  function finishVote(){
    if(!isHost||!roomState||!roundSecret)return;
    const counts={};Object.values(votes).filter(Boolean).forEach(id=>counts[id]=(counts[id]||0)+1);
    const high=Math.max(0,...Object.values(counts)),leaders=Object.keys(counts).filter(id=>counts[id]===high);
    const kicked=high>0&&leaders.length===1?leaders[0]:"",skipped=Object.values(votes).every(v=>!v);
    roomState.result={word:roundSecret.word,category:roundSecret.category,imposterName:roomState.players.find(p=>p.id===roundSecret.imposterId)?.name||"—",
      imposterCaught:Boolean(kicked&&kicked===roundSecret.imposterId),eliminatedName:kicked?(roomState.players.find(p=>p.id===kicked)?.name||""):"",
      tied:high>0&&leaders.length!==1,skipped,skipCount:Object.values(votes).filter(v=>!v).length,
      voteRows:roomState.players.map(p=>({name:p.name,count:counts[p.id]||0}))};
    roomState.phase="result";roomState.turnDeadline=0;broadcastState(false);
  }
  function returnToLobby(){
    if(!isHost||!roomState||roomState.phase!=="result")return;if(turnTimeout)clearTimeout(turnTimeout);turnTimeout=null;
    roundSecret=privateCard=null;secretAcks=new Set();votes={};roomState.phase="lobby";roomState.players.forEach(p=>p.ready=false);
    roomState.gallery=[];roomState.turnIndex=0;roomState.lap=1;roomState.result=null;roomState.votesCast=0;
    currentCanvasData=blankCanvasData;privateCanvasData="";lastCanvasBase=null;broadcastState();
  }

  function playerIsDrawing(){return Boolean(roomState&&roomState.phase==="drawing"&&roomState.players[roomState.turnIndex]?.id===localPlayerId);}
  function renderSecretPhase(){
    $("gameTitle").textContent="Запам’ятай свою підказку";$("gameRoundLabel").textContent="Зрадник · раунд "+roomState.roundNumber;
    $("secretPhase").hidden=false;$("drawingPhase").hidden=$("votePhase").hidden=$("resultPhase").hidden=true;
    $("secretCard").classList.toggle("traitor-secret",Boolean(privateCard?.role==="imposter"));
    if(!privateCard){$("secretMain").textContent="Картка завантажується…";$("secretDetail").textContent="";$("secretReadyButton").disabled=true;}
    else if(privateCard.role==="imposter"){
      $("secretMain").textContent="Ти — Зрадник";$("secretDetail").textContent=privateCard.category?"Ти бачиш тільки тему: "+privateCard.category+". Вгадай слово з малюнка.":"Ти не бачиш слова й теми. Спробуй вгадати їх з малюнка.";$("secretReadyButton").disabled=hasAckedSecret;
    }else{$("secretMain").textContent=privateCard.word;$("secretDetail").textContent="Ти знаєш слово. Малюй його, не називаючи прямо.";$("secretReadyButton").disabled=hasAckedSecret;}
    $("secretReadyButton").textContent=hasAckedSecret?"Чекаємо на інших…":"Я запам’ятав";
  }
  function renderGame(){
    if(!roomState)return;setScreen("game");["secretPhase","drawingPhase","votePhase","resultPhase"].forEach(id=>$(id).hidden=true);
    if(roomState.phase==="secret"){renderSecretPhase();return;}
    if(roomState.phase==="drawing"){
      $("gameTitle").textContent="Малюйте по черзі";$("gameRoundLabel").textContent="Зрадник · раунд "+roomState.roundNumber;$("drawingPhase").hidden=false;
      $("privatePrompt").classList.toggle("traitor-secret",Boolean(privateCard?.role==="imposter"));
      if(!privateCard){$("privatePromptText").textContent="Завантажуємо підказку…";$("privatePromptDetail").textContent="";}
      else if(privateCard.role==="imposter"){$("privatePromptText").textContent=privateCard.category||"Без підказки";$("privatePromptDetail").textContent=privateCard.category?"Ти бачиш тільки тему.":"Ти не бачиш слова й теми.";}
      else{$("privatePromptText").textContent=privateCard.word;$("privatePromptDetail").textContent="Продовж малюнок і не видавай слово.";}
      const active=roomState.players[roomState.turnIndex],mine=playerIsDrawing();
      $("turnTitle").textContent=active?(mine?"Ти малюєш":"Зараз малює: "+active.name):"Хід гравця";
      $("roundProgress").textContent="Прохід "+roomState.lap+" з "+roomState.settings.drawCycles+" · гравець "+(roomState.turnIndex+1)+" з "+roomState.players.length;
      canvas.classList.toggle("is-disabled",!mine);canvas.setAttribute("aria-disabled",String(!mine));
      $("canvasWait").querySelector("strong").textContent=mine&&!canvasReady?"Завантажуємо малюнок…":"Малює інший гравець";
      $("canvasWait").hidden=mine&&canvasReady;$("drawingToolbar").hidden=!mine||!canvasReady;
      $("canvasHint").textContent=mine?(canvasReady?"Полотно бачиш лише ти. Натисни «Готово», щоб передати його далі.":"Завантажуємо попередній етап…"):"Малює "+(active?.name||"інший гравець")+". Полотно приховане до голосування.";
      $("submitStrokeButton").disabled=!mine||!canvasReady||hasSubmittedTurn;$("submitStrokeButton").textContent=hasSubmittedTurn?"Хід передано":"Готово · передати хід";
      if(!mine){if(lastCanvasBase!=="hidden"){drawCanvasBase("");lastCanvasBase="hidden";}}
      else if(lastCanvasBase!==privateCanvasData){lastCanvasBase=privateCanvasData;drawCanvasBase(privateCanvasData);}
      updateTimer();return;
    }
    if(roomState.phase==="vote"){
      $("gameTitle").textContent="Кого виганяємо?";$("gameRoundLabel").textContent="Зрадник · раунд "+roomState.roundNumber;$("votePhase").hidden=false;
      renderArtGallery();renderVoteChoices();
      $("voteMessage").textContent=hasVoted?"Твій голос записано. Чекаємо на решту гравців.":"Обери підозрюваного або пропусти. Голосів: "+roomState.votesCast+" / "+roomState.players.length;
      $("submitVoteButton").disabled=hasVoted||!selectedVote;$("submitVoteButton").textContent=hasVoted?"Голос прийнято":"Віддати голос";$("skipVoteButton").disabled=hasVoted;$("gameTimer").textContent="Голосування";return;
    }
    if(roomState.phase==="result"){renderResults();return;}
    if(roomState.phase==="lobby")showRoom();
  }
  function renderVoteChoices(){
    const list=$("voteList");list.replaceChildren();
    roomState.players.forEach(p=>{const b=document.createElement("button");b.className="vote-choice";b.type="button";b.textContent=p.name+(p.id===localPlayerId?" (ти)":"");b.disabled=hasVoted||p.id===localPlayerId;b.setAttribute("aria-pressed",String(selectedVote===p.id));b.addEventListener("click",()=>{selectedVote=p.id;renderVoteChoices();$("submitVoteButton").disabled=hasVoted||!selectedVote;});list.append(b);});
  }
  function renderArtGallery(){
    const grid=$("artGallery");grid.replaceChildren();
    (roomState.gallery||[]).forEach(s=>{const figure=document.createElement("figure");figure.className="art-stage";const img=document.createElement("img");img.src=s.imageData;img.alt="Малюнок після ходу "+s.stage;const caption=document.createElement("figcaption");caption.textContent="Хід "+s.stage+" · "+s.playerName+" · прохід "+s.lap;figure.append(img,caption);grid.append(figure);});
  }
  function renderResults(){
    $("gameTitle").textContent="Результати голосування";$("gameRoundLabel").textContent="Зрадник · раунд "+roomState.roundNumber;$("resultPhase").hidden=false;$("gameTimer").textContent="Раунд завершено";
    const r=roomState.result;if(!r)return;
    $("winnerBanner").textContent=r.skipped?"Голосування пропустили. Ніхто не вибув. Зрадник: "+r.imposterName+".":r.tied?"Нічия! Зрадник "+r.imposterName+" уникає вигнання в цьому раунді.":r.imposterCaught?"Викрили зрадника! "+r.imposterName+" вибуває з цього раунду.":"Помилилися! "+r.eliminatedName+" вибуває з цього раунду, а зрадник "+r.imposterName+" перемагає.";
    $("revealedWord").textContent=r.word;$("revealedRole").textContent="Тема: "+r.category+" · Зрадник: "+r.imposterName;
    const list=$("voteResultList");list.replaceChildren();
    r.voteRows.forEach(row=>{const item=document.createElement("div");item.className="vote-result-row";const name=document.createElement("span");name.textContent=row.name;const count=document.createElement("strong");count.textContent=row.count+(row.count===1?" голос":" голосів");item.append(name,count);list.append(item);});
    if(r.skipCount){const item=document.createElement("div");item.className="vote-result-row";const name=document.createElement("span");name.textContent="Пропустили голосування";const count=document.createElement("strong");count.textContent=r.skipCount+(r.skipCount===1?" гравець":" гравців");item.append(name,count);list.append(item);}
    $("nextRoundButton").disabled=!isHost;$("nextRoundButton").textContent=isHost?"Наступне коло":"Чекаємо на ведучого";$("playAgainButton").disabled=!isHost;$("playAgainButton").textContent=isHost?"Повернутися до лобі":"Чекаємо на ведучого";
  }
  function updateTimer(){
    if(!roomState||roomState.phase!=="drawing"||!roomState.turnDeadline){if(roomState&&roomState.phase!=="vote"&&roomState.phase!=="result")turnTimer.textContent="--";return;}
    const seconds=Math.max(0,Math.ceil((roomState.turnDeadline-Date.now())/1000));turnTimer.textContent=seconds+" с";
    if(seconds===0&&playerIsDrawing()&&!hasSubmittedTurn)submitDrawing();
  }

  function drawCanvasBase(data){
    const version=++baseImageVersion;canvasReady=!data;canvasContext.globalAlpha=1;canvasContext.globalCompositeOperation="source-over";canvasContext.fillStyle="#fffdf6";canvasContext.fillRect(0,0,canvas.width,canvas.height);
    if(!data)return;const img=new Image();img.onload=()=>{if(version!==baseImageVersion)return;canvasContext.drawImage(img,0,0,canvas.width,canvas.height);canvasReady=true;renderGame();};img.onerror=()=>{if(version===baseImageVersion){canvasReady=true;renderGame();}};img.src=data;
  }
  function canvasPoint(e){const r=canvas.getBoundingClientRect();return{x:Math.max(0,Math.min(canvas.width,(e.clientX-r.left)/r.width*canvas.width)),y:Math.max(0,Math.min(canvas.height,(e.clientY-r.top)/r.height*canvas.height))};}
  function hexToRgb(hex){const s=String(hex||"#222222").replace("#","");return{r:parseInt(s.slice(0,2),16),g:parseInt(s.slice(2,4),16),b:parseInt(s.slice(4,6),16)};}
  function setDrawingColor(value){
    currentColor=value;$("drawColor").value=value;document.querySelectorAll(".palette-swatch").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.color===value)));
  }
  function setCanvasTool(tool){
    currentTool=tool;document.querySelectorAll(".tool-button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.tool===tool)));
    canvas.style.cursor=tool==="eyedropper"?"copy":tool==="fill"?"cell":"crosshair";
  }
  function applyBrush(tool){
    canvasContext.globalCompositeOperation="source-over";canvasContext.globalAlpha=Number($("brushOpacity").value)/100;
    canvasContext.strokeStyle=canvasContext.fillStyle=tool==="eraser"?"#fffdf6":currentColor;
    canvasContext.lineWidth=Number($("brushSize").value)*canvas.width/Math.max(1,canvas.clientWidth);canvasContext.lineCap="round";canvasContext.lineJoin="round";
  }
  function fillCanvasAt(point){
    const image=canvasContext.getImageData(0,0,canvas.width,canvas.height),pixels=image.data,w=canvas.width,h=canvas.height,x0=Math.floor(point.x),y0=Math.floor(point.y),start=(y0*w+x0)*4;
    const target=[pixels[start],pixels[start+1],pixels[start+2]],rgb=hexToRgb(currentColor),alpha=Number($("brushOpacity").value)/100;
    const replacement=[rgb.r,rgb.g,rgb.b].map((c,i)=>Math.round(target[i]*(1-alpha)+c*alpha));
    if(target.every((c,i)=>Math.abs(c-replacement[i])<2))return;
    const seen=new Uint8Array(w*h),stack=new Int32Array(w*h);let top=0;
    function visit(x,y){
      if(x<0||y<0||x>=w||y>=h)return;const pos=y*w+x;if(seen[pos])return;seen[pos]=1;const i=pos*4;
      if(Math.abs(pixels[i]-target[0])>28||Math.abs(pixels[i+1]-target[1])>28||Math.abs(pixels[i+2]-target[2])>28)return;
      pixels[i]=replacement[0];pixels[i+1]=replacement[1];pixels[i+2]=replacement[2];pixels[i+3]=255;stack[top++]=pos;
    }
    visit(x0,y0);
    while(top){const pos=stack[--top],x=pos%w,y=Math.floor(pos/w);visit(x-1,y);visit(x+1,y);visit(x,y-1);visit(x,y+1);}
    canvasContext.putImageData(image,0,0);
  }
  function sampleColor(point){
    const p=canvasContext.getImageData(Math.min(canvas.width-1,Math.floor(point.x)),Math.min(canvas.height-1,Math.floor(point.y)),1,1).data;
    setDrawingColor("#"+[p[0],p[1],p[2]].map(n=>n.toString(16).padStart(2,"0")).join(""));setCanvasTool("brush");
  }
  canvas.addEventListener("pointerdown",e=>{
    if(!playerIsDrawing()||!canvasReady||hasSubmittedTurn)return;const p=canvasPoint(e);
    if(currentTool==="eyedropper"){sampleColor(p);return;}if(currentTool==="fill"){fillCanvasAt(p);return;}
    drawingPointer={x:p.x,y:p.y,lastX:p.x,lastY:p.y,tool:currentTool};
    if(currentTool==="rect")previewContext.drawImage(canvas,0,0);
    else{applyBrush(currentTool);canvasContext.beginPath();canvasContext.moveTo(p.x,p.y);canvasContext.lineTo(p.x+.1,p.y+.1);canvasContext.stroke();canvasContext.globalAlpha=1;}
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove",e=>{
    if(!drawingPointer)return;const p=canvasPoint(e);
    if(drawingPointer.tool==="rect"){
      canvasContext.clearRect(0,0,canvas.width,canvas.height);canvasContext.drawImage(previewCanvas,0,0);
      canvasContext.globalAlpha=Number($("brushOpacity").value)/100;canvasContext.fillStyle=currentColor;
      canvasContext.fillRect(drawingPointer.x,drawingPointer.y,p.x-drawingPointer.x,p.y-drawingPointer.y);canvasContext.globalAlpha=1;
    }else{
      applyBrush(drawingPointer.tool);canvasContext.beginPath();canvasContext.moveTo(drawingPointer.lastX,drawingPointer.lastY);canvasContext.lineTo(p.x,p.y);canvasContext.stroke();canvasContext.globalAlpha=1;
    }
    drawingPointer.lastX=p.x;drawingPointer.lastY=p.y;
  });
  function endPointer(){
    if(!drawingPointer)return;
    if(drawingPointer.tool==="rect"){
      canvasContext.clearRect(0,0,canvas.width,canvas.height);canvasContext.drawImage(previewCanvas,0,0);
      canvasContext.globalAlpha=Number($("brushOpacity").value)/100;canvasContext.fillStyle=currentColor;
      canvasContext.fillRect(drawingPointer.x,drawingPointer.y,drawingPointer.lastX-drawingPointer.x,drawingPointer.lastY-drawingPointer.y);canvasContext.globalAlpha=1;
    }
    drawingPointer=null;
  }
  function submitDrawing(){
    if(!playerIsDrawing()||hasSubmittedTurn||!canvasReady)return;hasSubmittedTurn=true;$("submitStrokeButton").disabled=true;
    try{sendAction({type:"drawing-finished",imageData:canvas.toDataURL("image/jpeg",.72)});}
    catch{$("canvasHint").textContent="Не вдалося передати малюнок. Спробуй ще раз.";hasSubmittedTurn=false;$("submitStrokeButton").disabled=false;}
  }
  canvas.addEventListener("pointerup",endPointer);canvas.addEventListener("pointercancel",endPointer);
  document.querySelectorAll(".tool-button").forEach(b=>b.addEventListener("click",()=>setCanvasTool(b.dataset.tool)));
  document.querySelectorAll(".palette-swatch").forEach(b=>b.addEventListener("click",()=>setDrawingColor(b.dataset.color)));
  $("drawColor").addEventListener("input",e=>setDrawingColor(e.target.value));
  $("brushSize").addEventListener("input",e=>$("brushSizeLabel").textContent=e.target.value);
  $("brushOpacity").addEventListener("input",e=>$("brushOpacityLabel").textContent=e.target.value+"%");

  $("chooseTraitor").addEventListener("click",()=>{catalogScreen.hidden=true;setupPanel.hidden=false;roomPanel.hidden=true;gamePanel.hidden=true;});
  document.querySelectorAll("[data-view='catalog']").forEach(b=>b.addEventListener("click",showCatalog));
  $("setupForm").addEventListener("submit",e=>{e.preventDefault();createLobby({
    category:$("categorySelect").value,impostorHint:$("impostorHint").value,drawCycles:Number($("drawCycles").value),
    turnSeconds:Math.max(30,Number($("turnTime").value)),maxPlayers:Number($("maxPlayers").value)
  });});
  $("joinForm").addEventListener("submit",e=>{e.preventDefault();joinRoom($("joinCodeInput").value);});
  $("joinCodeInput").addEventListener("input",e=>{e.target.value=e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,6);});
  $("readyButton").addEventListener("click",()=>{const p=roomState?.players.find(x=>x.id===localPlayerId);if(p)sendAction({type:"ready",value:!p.ready});});
  $("secretReadyButton").addEventListener("click",()=>{if(!privateCard||hasAckedSecret)return;hasAckedSecret=true;renderGame();sendAction({type:"secret-ack"});});
  $("submitStrokeButton").addEventListener("click",submitDrawing);
  $("submitVoteButton").addEventListener("click",()=>{if(!selectedVote||hasVoted)return;hasVoted=true;renderGame();sendAction({type:"vote",targetId:selectedVote});});
  $("skipVoteButton").addEventListener("click",()=>{if(hasVoted)return;hasVoted=true;renderGame();sendAction({type:"vote",targetId:""});});
  $("nextRoundButton").addEventListener("click",()=>{if(isHost)sendAction({type:"next-round"});});
  $("playAgainButton").addEventListener("click",()=>{if(isHost)sendAction({type:"return-lobby"});});
  $("leaveRoomButton").addEventListener("click",()=>stopRoom(true));
  $("logoutButton").addEventListener("click",()=>stopRoom(false));
  async function copyText(value,id,success){
    try{
      if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(value);
      else{const input=document.createElement("textarea");input.value=value;input.style.position="fixed";input.style.opacity="0";document.body.append(input);input.select();document.execCommand("copy");input.remove();}
      setMessage(id,success,"success");
    }catch{setMessage(id,"Не вдалося скопіювати. Виділи текст і скопіюй вручну.","error");}
  }
  $("copyCodeButton").addEventListener("click",()=>copyText(roomCode,"roomMessage","Код скопійовано."));
  $("copyLinkButton").addEventListener("click",()=>copyText($("shareLinkInput").value,"roomMessage","Посилання скопійовано."));
  function tryJoinInvite(){if(linkJoinAttempted||!inviteCode||lobbyView.hidden)return;linkJoinAttempted=true;$("joinCodeInput").value=inviteCode.toUpperCase();joinRoom(inviteCode);}
  new MutationObserver(tryJoinInvite).observe(lobbyView,{attributes:true,attributeFilter:["hidden"]});
  tryJoinInvite();
  window.setInterval(updateTimer,400);
})();
