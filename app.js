/**
 * app.js – Secreto Social Video Chat Frontend
 * ─────────────────────────────────────────────────────────────────────
 * Handles all client-side logic:
 *  • PeerJS WebRTC video/audio/data
 *  • Socket.IO for random matching
 *  • Chat, file sharing, reactions
 *  • Screen sharing, virtual background (CSS filter)
 *  • Shared whiteboard (canvas)
 *  • Ratings, secret messages
 *  • Accessibility helpers (captions, high-contrast, etc.)
 *  • Animated particle background canvas
 * ─────────────────────────────────────────────────────────────────────
 */

'use strict';

// ═══════════════════════════════════════════
//  BACKGROUND CANVAS – animated particles
// ═══════════════════════════════════════════
(function initParticles() {
  const canvas = document.getElementById('bgCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let W, H, pts = [];

  function resize() {
    W = canvas.width  = window.innerWidth;
    H = canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  const COLORS = ['rgba(77,240,255,', 'rgba(139,109,255,', 'rgba(255,107,157,'];
  for (let i = 0; i < 50; i++) {
    pts.push({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      vx: (Math.random() - .5) * .28,
      vy: (Math.random() - .5) * .28,
      r: Math.random() * 1.4 + .4,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      a: Math.random() * .45 + .08
    });
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    pts.forEach(p => {
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > W) p.vx *= -1;
      if (p.y < 0 || p.y > H) p.vy *= -1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.color + p.a + ')';
      ctx.fill();
    });
    // Connecting lines
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const dx = pts[i].x - pts[j].x;
        const dy = pts[i].y - pts[j].y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < 115) {
          ctx.beginPath();
          ctx.moveTo(pts[i].x, pts[i].y);
          ctx.lineTo(pts[j].x, pts[j].y);
          ctx.strokeStyle = 'rgba(77,240,255,' + (0.04 * (1 - d / 115)) + ')';
          ctx.lineWidth = .6;
          ctx.stroke();
        }
      }
    }
    requestAnimationFrame(draw);
  }
  draw();
})();


// ═══════════════════════════════════════════
//  MAIN APPLICATION NAMESPACE
// ═══════════════════════════════════════════
const App = (() => {

  // ── State ──────────────────────────────────────────────────────────
  let peer         = null;   // PeerJS instance
  let myPeerId     = null;   // Our PeerJS ID (the "secret code")
  let socket       = null;   // Socket.IO connection
  let localStream  = null;   // MediaStream from getUserMedia
  let currentCall  = null;   // Active PeerJS call object
  let dataChannel  = null;   // PeerJS DataConnection for chat/files
  let incomingCallObj = null; // Stored while user decides to accept/reject

  let micOn      = true;
  let camOn      = true;
  let screenSharing = false;
  let captionsOn = false;
  let recognition = null;   // SpeechRecognition instance

  let selectedMood = 'happy';
  let selectedTags = [];
  let selectedBg   = 'none';

  let callStartTime  = null;
  let callTimerInt   = null;

  let partnerSocketId = null; // Matched stranger's socket ID

  // Rating state
  const ratings = { kindness: 0, quality: 0, respectful: 0 };
  let ratedPeerId = null;

  // Secret message
  let secretMsgSent = false;
  let peerSecretMsg = null;

  // File pending send
  let pendingFile = null;

  // Whiteboard
  let wbCtx       = null;
  let wbDrawing   = false;
  let wbLastX     = 0;
  let wbLastY     = 0;

  // ── Virtual background CSS filter map ─────────────────────────────
  const BG_FILTERS = {
    none:   'none',
    blur:   'blur(10px)',
    beach:  'saturate(1.6) hue-rotate(20deg) brightness(1.05)',
    office: 'grayscale(.35) brightness(1.1)',
    gaming: 'hue-rotate(275deg) saturate(1.5)',
    anime:  'saturate(2.2) contrast(1.15)'
  };

  // ──────────────────────────────────────────────────────────────────
  //  INIT
  // ──────────────────────────────────────────────────────────────────

  /**
   * Initialise the application: connect Socket.IO, set up PeerJS,
   * wire up all UI event listeners.
   */
  function init() {
    connectSocket();
    setupMoodButtons();
    setupTagButtons();
    setupBgButtons();
    setupStarRatings();
    setupWhiteboard();

    // Pre-request camera so the user sees themselves immediately
    startCamera();
  }

  // ──────────────────────────────────────────────────────────────────
  //  SOCKET.IO
  // ──────────────────────────────────────────────────────────────────

  function connectSocket() {
    socket = io();

    socket.on('connect', () => {
      console.log('[Socket] Connected:', socket.id);
      // Once socket is ready, connect PeerJS
      connectPeer();
    });

    socket.on('disconnect', () => {
      setStatus('', 'Disconnected');
    });

    // Random match found
    socket.on('match-found', ({ partnerSocketId: psid, partnerPeerId, initiator, mood }) => {
      partnerSocketId = psid;
      setStatus('calling', 'Match found!');
      document.getElementById('matchStatus').textContent = `✅ Matched! Connecting…`;
      document.getElementById('findBtn').style.display = 'block';
      document.getElementById('skipBtn').style.display = 'block';
      showToast(`Match found! ${mood ? '(mood: '+mood+')' : ''}`, 'ok');

      if (initiator) {
        // We call the waiting person
        initiateCall(partnerPeerId);
      }
      // The callee receives a normal PeerJS incoming call event
    });

    socket.on('waiting-for-match', () => {
      setStatus('waiting', 'Waiting for match…');
      document.getElementById('matchStatus').textContent = '🔍 Looking for someone…';
    });

    socket.on('partner-skipped', () => {
      showToast('Peer skipped — finding next…', 'info');
      handleCallEnded();
    });

    socket.on('partner-left', () => {
      showToast('Peer left the call', 'info');
      handleCallEnded();
    });

    // Relay: reaction emoji from peer (stranger mode)
    socket.on('reaction', ({ emoji }) => {
      spawnReactionFloat(emoji, false);
    });

    // Relay: secret message from peer
    socket.on('secret-msg', ({ encryptedMsg }) => {
      peerSecretMsg = encryptedMsg;
      checkSecretReveal();
    });
  }

  // ──────────────────────────────────────────────────────────────────
  //  PEERJS
  // ──────────────────────────────────────────────────────────────────

  function connectPeer() {
    // Connect to our own PeerJS server at /peerjs
    peer = new Peer(undefined, {
      host: window.location.hostname,
      port: window.location.port || (window.location.protocol === 'https:' ? 443 : 80),
      path: '/peerjs',
      secure: window.location.protocol === 'https:',
      debug: 0,
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'stun:stun.stunprotocol.org:3478' },
          // Public TURN for NAT traversal
          { urls: 'turn:openrelay.metered.ca:80',         username: 'openrelayproject', credential: 'openrelayproject' },
          { urls: 'turn:openrelay.metered.ca:443',        username: 'openrelayproject', credential: 'openrelayproject' },
          { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
        ]
      }
    });

    peer.on('open', id => {
      myPeerId = id;
      document.getElementById('myCode').textContent = id;
      document.getElementById('codeHint').textContent = '✓ Copy & share to receive connections';
      document.getElementById('callCodeBtn').disabled = false;
      setStatus('online', 'Online');
      showToast('Your secret code is ready! 🔮', 'ok');
      loadMyReputation();
    });

    peer.on('call', call => {
      incomingCallObj = call;
      document.getElementById('incomingCallFrom').textContent =
        `Peer ID: ${call.peer.substring(0, 22)}…`;
      showModal('incomingCallModal');
    });

    // Incoming data connection (for chat in code-based calls)
    peer.on('connection', conn => {
      setupDataConnection(conn);
    });

    peer.on('error', err => {
      console.error('[PeerJS]', err);
      showToast('Connection error: ' + err.type, 'err');
      setStatus('', 'Error');
    });

    peer.on('disconnected', () => {
      setStatus('', 'Reconnecting…');
      peer.reconnect();
    });
  }

  // ──────────────────────────────────────────────────────────────────
  //  CAMERA / MEDIA
  // ──────────────────────────────────────────────────────────────────

  async function startCamera() {
    // Reuse existing live stream if available
    if (localStream && localStream.getTracks().some(t => t.readyState === 'live')) {
      return;
    }
    // Release stale tracks
    if (localStream) {
      localStream.getTracks().forEach(t => t.stop());
      localStream = null;
    }
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      attachLocalStream();
      enableMediaButtons();
      showToast('Camera started', 'ok');
    } catch (err) {
      console.error('[Camera]', err);
      showToast('Camera/mic access denied', 'err');
    }
  }

  function attachLocalStream() {
    const lv = document.getElementById('localVideo');
    if (lv && lv.srcObject !== localStream) {
      lv.srcObject = localStream;
      lv.play().catch(() => {});
    }
    document.getElementById('localPlaceholder').style.display = 'none';
  }

  function enableMediaButtons() {
    ['btnMic', 'btnCam', 'btnScreen'].forEach(id => {
      const b = document.getElementById(id);
      if (b) b.disabled = false;
    });
  }

  // ──────────────────────────────────────────────────────────────────
  //  INITIATE / ACCEPT / REJECT CALLS
  // ──────────────────────────────────────────────────────────────────

  /**
   * Call a peer by their secret code (manual connection).
   */
  async function callByCode() {
    const code = document.getElementById('peerCodeInput').value.trim();
    if (!code)        { showToast('Enter a peer code first', 'err'); return; }
    if (code === myPeerId) { showToast("That's your own code!", 'err'); return; }
    if (currentCall)  { showToast('Already in a call', 'err'); return; }

    await ensureMedia();
    initiateCall(code);
  }

  /**
   * Open a data channel + media call to a target peer ID.
   */
  function initiateCall(targetPeerId) {
    if (!localStream) { showToast('Start your camera first', 'err'); return; }

    // 1. Data channel for chat
    const conn = peer.connect(targetPeerId, { reliable: true });
    setupDataConnection(conn);

    // 2. Media call
    const call = peer.call(targetPeerId, localStream);
    if (!call) { showToast('Failed to reach that peer', 'err'); return; }
    setupCallEvents(call);
  }

  function acceptCall() {
    hideModal('incomingCallModal');
    if (!incomingCallObj) return;

    ensureMedia().then(() => {
      incomingCallObj.answer(localStream);
      setupCallEvents(incomingCallObj);
      incomingCallObj = null;
    });
  }

  function rejectCall() {
    hideModal('incomingCallModal');
    if (incomingCallObj) {
      incomingCallObj.close();
      incomingCallObj = null;
    }
    showToast('Call declined');
  }

  /**
   * Ensure localStream exists before a call.
   */
  async function ensureMedia() {
    if (!localStream || !localStream.getTracks().some(t => t.readyState === 'live')) {
      await startCamera();
    }
  }

  /**
   * Attach all event handlers to an active PeerJS call object.
   * This is the FIXED WebRTC stream handler that works on both sides.
   */
  function setupCallEvents(call) {
    currentCall = call;
    ratedPeerId = call.peer;

    showCallUI();

    // ── PRIMARY: PeerJS stream event ───────────────────────────────
    call.on('stream', remoteStream => {
      attachRemoteStream(remoteStream);
    });

    // ── FALLBACK: raw RTCPeerConnection ontrack (mobile Safari etc) ─
    try {
      call.peerConnection.ontrack = evt => {
        if (evt.streams && evt.streams[0]) {
          attachRemoteStream(evt.streams[0]);
        }
      };
    } catch (e) { /* ignore */ }

    call.on('close', () => handleCallEnded());
    call.on('error', () => { handleCallEnded(); showToast('Call lost', 'err'); });
  }

  /**
   * Robustly attach a remote stream to the video element.
   * Makes tile visible BEFORE setting srcObject (fixes mobile Safari).
   */
  function attachRemoteStream(remoteStream) {
    const rv = document.getElementById('remoteVideo');

    // Show tile first so video element is visible
    document.getElementById('remotePlaceholder').style.display = 'none';

    rv.srcObject = remoteStream;

    // Force play – required on iOS / Android
    rv.play().catch(err => {
      // If autoplay blocked, mute and retry
      rv.muted = true;
      rv.play().catch(() => {});
    });

    startCallTimer();
    loadIcebreaker();
    setStatus('calling', 'In Call');
  }

  /**
   * Set up the WebRTC data channel for chat / file sharing.
   */
  function setupDataConnection(conn) {
    dataChannel = conn;
    document.getElementById('sendChatBtn').disabled = false;

    conn.on('open', () => {
      addSystemMessage('🔗 Secure data channel established');
    });

    conn.on('data', data => {
      if (data.type === 'chat')     receiveChat(data);
      else if (data.type === 'file')     receiveFile(data);
      else if (data.type === 'reaction') spawnReactionFloat(data.emoji, false);
      else if (data.type === 'secret')   receiveSecretMsg(data.text);
      else if (data.type === 'wb-draw')  remoteWhiteboardDraw(data);
      else if (data.type === 'wb-clear') clearWhiteboardCanvas();
    });

    conn.on('close', () => {
      document.getElementById('sendChatBtn').disabled = true;
      addSystemMessage('🔌 Data channel closed');
    });
  }

  // ──────────────────────────────────────────────────────────────────
  //  RANDOM MATCHING
  // ──────────────────────────────────────────────────────────────────

  function findStranger() {
    if (!myPeerId) { showToast('Connecting to server…', 'info'); return; }
    ensureMedia().then(() => {
      socket.emit('join-pool', {
        peerId: myPeerId,
        mood:   selectedMood,
        tags:   selectedTags
      });
      document.getElementById('findBtn').style.display  = 'none';
      document.getElementById('skipBtn').style.display  = 'block';
      setStatus('waiting', 'Searching…');
      document.getElementById('matchStatus').textContent = '🔍 Looking for someone…';
    });
  }

  function skipMatch() {
    if (currentCall) currentCall.close();
    socket.emit('skip', { peerId: myPeerId, mood: selectedMood, tags: selectedTags });
    resetCallUI();
    document.getElementById('skipBtn').style.display = 'block';
  }

  // ──────────────────────────────────────────────────────────────────
  //  CALL LIFECYCLE
  // ──────────────────────────────────────────────────────────────────

  function showCallUI() {
    document.getElementById('btnEnd').disabled = false;
    document.getElementById('callDuration').classList.remove('hidden');
    document.getElementById('remoteTileLabel').textContent =
      ratedPeerId ? ratedPeerId.substring(0, 10) + '…' : 'Peer';
  }

  function handleCallEnded() {
    stopCallTimer();
    resetCallUI();
    socket.emit('leave-pool');
    partnerSocketId = null;

    // Show rating modal after a short delay
    setTimeout(() => {
      if (ratedPeerId) showModal('ratingModal');
    }, 400);
  }

  function endCall() {
    if (currentCall) currentCall.close();
    if (dataChannel) dataChannel.close();
    handleCallEnded();
  }

  function resetCallUI() {
    const rv = document.getElementById('remoteVideo');
    rv.srcObject = null;
    document.getElementById('remotePlaceholder').style.display = 'flex';
    document.getElementById('remoteTileLabel').textContent = 'Waiting…';
    document.getElementById('btnEnd').disabled = true;
    document.getElementById('callDuration').classList.add('hidden');
    document.getElementById('icebreaker').classList.add('hidden');
    document.getElementById('captionBox').classList.add('hidden');
    document.getElementById('reactionBar').classList.add('hidden');
    document.getElementById('findBtn').style.display = 'block';
    document.getElementById('skipBtn').style.display = 'none';
    document.getElementById('matchStatus').textContent = '';
    document.getElementById('sendChatBtn').disabled = true;
    stopScreen();
    stopCaptions();
    setStatus('online', 'Online');
    currentCall  = null;
    dataChannel  = null;
    screenSharing = false;
  }

  // ──────────────────────────────────────────────────────────────────
  //  MIC / CAMERA TOGGLES
  // ──────────────────────────────────────────────────────────────────

  function toggleMic() {
    if (!localStream) return;
    micOn = !micOn;
    localStream.getAudioTracks().forEach(t => t.enabled = micOn);

    const btn = document.getElementById('btnMic');
    const span = btn.querySelector('.ctrl-icon');
    const lbl  = btn.querySelector('.ctrl-label');
    span.textContent = micOn ? '🎙️' : '🔇';
    lbl.textContent  = micOn ? 'Mute' : 'Unmute';
    btn.classList.toggle('muted', !micOn);
    btn.setAttribute('aria-pressed', String(!micOn));
    showToast(micOn ? 'Mic on' : 'Mic muted');
  }

  function toggleCam() {
    if (!localStream) return;
    camOn = !camOn;
    localStream.getVideoTracks().forEach(t => t.enabled = camOn);

    const btn  = document.getElementById('btnCam');
    const span = btn.querySelector('.ctrl-icon');
    const lbl  = btn.querySelector('.ctrl-label');
    span.textContent = camOn ? '📷' : '🚫';
    lbl.textContent  = camOn ? 'Cam Off' : 'Cam On';
    btn.classList.toggle('muted', !camOn);
    btn.setAttribute('aria-pressed', String(!camOn));
    document.getElementById('localPlaceholder').style.display = camOn ? 'none' : 'flex';
    showToast(camOn ? 'Camera on' : 'Camera off');
  }

  function flipCamera() {
    const lv = document.getElementById('localVideo');
    const lg = document.getElementById('localVidGrid');
    const flipped = lv.style.transform !== 'scaleX(-1)';
    const val = flipped ? 'scaleX(-1)' : 'scaleX(1)';
    if (lv) lv.style.transform = val;
    if (lg) lg.style.transform = val;
    showToast(flipped ? 'Camera flipped' : 'Camera normal');
  }

  // ──────────────────────────────────────────────────────────────────
  //  SCREEN SHARING
  // ──────────────────────────────────────────────────────────────────

  async function toggleScreen() {
    if (screenSharing) { stopScreen(); return; }
    if (!currentCall)  { showToast('Start a call first', 'err'); return; }

    try {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const videoTrack = screenStream.getVideoTracks()[0];

      // Replace the camera track in the ongoing call
      const sender = currentCall.peerConnection
        .getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) sender.replaceTrack(videoTrack);

      // When user stops sharing via browser UI
      videoTrack.onended = () => stopScreen();

      screenSharing = true;
      const btn  = document.getElementById('btnScreen');
      btn.classList.add('active');
      btn.querySelector('.ctrl-label').textContent = 'Stop Share';
      showToast('Screen sharing active 🖥️', 'ok');
    } catch (e) {
      showToast('Screen share cancelled', 'info');
    }
  }

  function stopScreen() {
    if (!screenSharing) return;
    const camTrack = localStream && localStream.getVideoTracks()[0];
    if (currentCall && camTrack) {
      const sender = currentCall.peerConnection
        .getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) sender.replaceTrack(camTrack);
    }
    screenSharing = false;
    const btn = document.getElementById('btnScreen');
    btn.classList.remove('active');
    btn.querySelector('.ctrl-label').textContent = 'Screen';
    showToast('Screen share ended');
  }

  // ──────────────────────────────────────────────────────────────────
  //  VIRTUAL BACKGROUND
  // ──────────────────────────────────────────────────────────────────

  function applyBackground(bg) {
    selectedBg = bg;
    const f = BG_FILTERS[bg] || 'none';
    const lv = document.getElementById('localVideo');
    if (lv) lv.style.filter = f;
    document.querySelectorAll('.bg-btn').forEach(b => {
      const on = b.dataset.bg === bg;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    showToast('Background: ' + bg);
  }

  function setupBgButtons() {
    document.querySelectorAll('.bg-btn').forEach(btn => {
      btn.addEventListener('click', () => applyBackground(btn.dataset.bg));
    });
  }

  // ──────────────────────────────────────────────────────────────────
  //  FULLSCREEN
  // ──────────────────────────────────────────────────────────────────

  function toggleFullscreen() {
    const el = document.getElementById('videoStage');
    if (!document.fullscreenElement) {
      el.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen();
    }
  }

  // ──────────────────────────────────────────────────────────────────
  //  REACTIONS
  // ──────────────────────────────────────────────────────────────────

  function toggleReactionBar() {
    const bar = document.getElementById('reactionBar');
    bar.classList.toggle('hidden');
  }

  function sendReaction(emoji) {
    spawnReactionFloat(emoji, true);
    // Send via data channel (code-based call)
    if (dataChannel && dataChannel.open) {
      dataChannel.send({ type: 'reaction', emoji });
    }
    // Send via socket (random match)
    if (partnerSocketId) {
      socket.emit('reaction', { to: partnerSocketId, emoji });
    }
  }

  function spawnReactionFloat(emoji, isSelf) {
    const overlay = document.getElementById('reactionOverlay');
    const el = document.createElement('div');
    el.className = 'reaction-float';
    el.textContent = emoji;
    el.style.left   = (isSelf ? (Math.random() * 25 + 5) : (Math.random() * 25 + 65)) + '%';
    el.style.bottom = '90px';
    overlay.appendChild(el);
    setTimeout(() => el.remove(), 2700);
  }

  // ──────────────────────────────────────────────────────────────────
  //  SPOTLIGHT
  // ──────────────────────────────────────────────────────────────────

  function spotlightTile(which) {
    const remoteWrap = document.getElementById('remoteTileWrap');
    const localWrap  = document.getElementById('localTileWrap');
    const target = which === 'remote' ? remoteWrap : localWrap;
    const other  = which === 'remote' ? localWrap  : remoteWrap;

    const isOn = target.classList.contains('spotlight');
    target.classList.toggle('spotlight', !isOn);
    other.classList.remove('spotlight');
    showToast(isOn ? 'Spotlight off' : `Spotlighting: ${which}`);
  }

  // ──────────────────────────────────────────────────────────────────
  //  CHAT
  // ──────────────────────────────────────────────────────────────────

  function sendChat() {
    const inp  = document.getElementById('chatInput');
    const text = inp.value.trim();

    // Send pending file instead of text?
    if (pendingFile && (!text)) {
      sendPendingFile();
      return;
    }

    if (!text) return;
    if (!dataChannel || !dataChannel.open) {
      showToast('No data channel open', 'err'); return;
    }

    const t = nowTime();
    dataChannel.send({ type: 'chat', text, time: t });
    addChatBubble('self', text, t);
    inp.value = '';
    inp.style.height = '';

    // Send file too if attached
    if (pendingFile) sendPendingFile();
  }

  function handleChatKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChat();
    }
  }

  function autoResizeChat(el) {
    el.style.height = '';
    el.style.height = Math.min(el.scrollHeight, 80) + 'px';
  }

  function receiveChat(data) {
    addChatBubble('peer', data.text, data.time);
  }

  function addChatBubble(who, text, time) {
    const box = document.getElementById('chatMessages');
    const d = document.createElement('div');
    d.className = `msg msg-${who}`;
    d.innerHTML = `<span>${escapeHtml(text)}</span>` + (time ? `<span class="msg-time">${time}</span>` : '');
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
  }

  function addSystemMessage(text) {
    const box = document.getElementById('chatMessages');
    const d = document.createElement('div');
    d.className = 'msg msg-system';
    d.textContent = text;
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
  }

  // ──────────────────────────────────────────────────────────────────
  //  FILE SHARING
  // ──────────────────────────────────────────────────────────────────

  function handleFile(input) {
    const file = input.files[0];
    if (!file) return;

    if (file.size > 8 * 1024 * 1024) {
      showToast('Max file size 8 MB', 'err');
      return;
    }

    pendingFile = file;

    // Show preview
    const preview = document.getElementById('filePreview');
    preview.classList.remove('hidden');
    document.getElementById('filePreviewName').textContent = file.name;

    if (file.type.startsWith('image/')) {
      const img = document.getElementById('filePreviewImg');
      img.src = URL.createObjectURL(file);
      img.style.display = 'block';
    } else {
      document.getElementById('filePreviewImg').style.display = 'none';
    }

    showToast('File ready to send — press ↑ or Enter', 'info');
    input.value = '';
  }

  function cancelFile() {
    pendingFile = null;
    document.getElementById('filePreview').classList.add('hidden');
    document.getElementById('filePreviewImg').src = '';
  }

  function sendPendingFile() {
    if (!pendingFile) return;
    if (!dataChannel || !dataChannel.open) {
      showToast('No data channel open', 'err'); return;
    }

    const file = pendingFile;
    const reader = new FileReader();
    reader.onload = e => {
      const payload = {
        type: 'file',
        name: file.name,
        mime: file.type,
        size: file.size,
        data: e.target.result,
        time: nowTime()
      };
      dataChannel.send(payload);
      renderFileBubble(payload, 'self');
      showToast('File sent ✓', 'ok');
    };
    reader.readAsDataURL(file);
    cancelFile();
  }

  function receiveFile(data) {
    renderFileBubble(data, 'peer');
    showToast(`File received: ${data.name}`, 'info');
  }

  function renderFileBubble(data, who) {
    const box = document.getElementById('chatMessages');

    if (data.mime && data.mime.startsWith('image/')) {
      const wrap = document.createElement('div');
      wrap.className = `msg-img msg-img-${who}`;
      const img = document.createElement('img');
      img.src = data.data;
      img.alt = 'Shared image';
      img.loading = 'lazy';
      img.onclick = () => openLightbox(data.data);
      wrap.appendChild(img);
      box.appendChild(wrap);
    } else {
      const el = document.createElement('div');
      el.className = `msg-file msg-file-${who}`;
      el.setAttribute('tabindex', '0');
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', 'Download ' + data.name);
      el.innerHTML =
        `<span class="fi">${fileIcon(data.mime)}</span>` +
        `<div><div class="fn">${escapeHtml(data.name)}</div><div class="fs">${fmtBytes(data.size)}</div></div>` +
        `<span style="font-size:11px;color:#4dffaa;margin-left:auto">⬇</span>`;
      el.onclick = () => downloadDataUrl(data.data, data.name);
      el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') downloadDataUrl(data.data, data.name); };
      box.appendChild(el);
    }
    box.scrollTop = box.scrollHeight;
  }

  function downloadDataUrl(dataUrl, filename) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    a.click();
  }

  // ──────────────────────────────────────────────────────────────────
  //  LIGHTBOX
  // ──────────────────────────────────────────────────────────────────

  function openLightbox(src) {
    document.getElementById('lightboxImg').src = src;
    showModal('lightbox');
  }

  function closeLightbox() {
    hideModal('lightbox');
  }

  // ──────────────────────────────────────────────────────────────────
  //  CAPTIONS (Web Speech API)
  // ──────────────────────────────────────────────────────────────────

  function toggleCaptions() {
    captionsOn = !captionsOn;
    const btn = document.getElementById('btnCaptions');
    btn.setAttribute('aria-pressed', String(captionsOn));
    btn.classList.toggle('active', captionsOn);

    if (captionsOn) {
      startCaptions();
    } else {
      stopCaptions();
    }
    showToast(captionsOn ? 'Captions on ♿' : 'Captions off');
  }

  function startCaptions() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      showToast('Captions not supported in this browser', 'err');
      captionsOn = false;
      return;
    }
    recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = e => {
      let text = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        text += e.results[i][0].transcript;
      }
      const box = document.getElementById('captionBox');
      box.textContent = text;
      box.classList.remove('hidden');
      clearTimeout(recognition._hideTimer);
      recognition._hideTimer = setTimeout(() => {
        box.classList.add('hidden');
      }, 3500);
    };
    recognition.onerror = () => {};
    recognition.start();
    document.getElementById('captionBox').classList.remove('hidden');
  }

  function stopCaptions() {
    if (recognition) {
      try { recognition.stop(); } catch (e) {}
      recognition = null;
    }
    document.getElementById('captionBox').classList.add('hidden');
  }

  // ──────────────────────────────────────────────────────────────────
  //  ICEBREAKER
  // ──────────────────────────────────────────────────────────────────

  async function loadIcebreaker() {
    try {
      const res = await fetch(`/api/icebreaker?mood=${selectedMood}`);
      const data = await res.json();
      if (data.question) {
        document.getElementById('ibQuestion').textContent = data.question;
        document.getElementById('icebreaker').classList.remove('hidden');
      }
    } catch (e) {
      console.warn('[Icebreaker]', e);
    }
  }

  function closeIcebreaker() {
    document.getElementById('icebreaker').classList.add('hidden');
  }

  // ──────────────────────────────────────────────────────────────────
  //  RATING SYSTEM
  // ──────────────────────────────────────────────────────────────────

  function setupStarRatings() {
    document.querySelectorAll('.star-group').forEach(group => {
      const category = group.dataset.category;
      group.querySelectorAll('.star').forEach(star => {
        star.addEventListener('click', () => {
          const val = parseInt(star.dataset.val, 10);
          ratings[category] = val;
          // Highlight selected stars
          group.querySelectorAll('.star').forEach(s => {
            s.classList.toggle('active', parseInt(s.dataset.val, 10) <= val);
          });
        });
        star.addEventListener('mouseenter', () => {
          const val = parseInt(star.dataset.val, 10);
          group.querySelectorAll('.star').forEach(s => {
            s.classList.toggle('active', parseInt(s.dataset.val, 10) <= val);
          });
        });
        star.addEventListener('mouseleave', () => {
          const saved = ratings[category] || 0;
          group.querySelectorAll('.star').forEach(s => {
            s.classList.toggle('active', parseInt(s.dataset.val, 10) <= saved);
          });
        });
      });
    });
  }

  async function submitRating() {
    if (!ratedPeerId) { closeRating(); return; }
    const k = ratings.kindness || 3;
    const q = ratings.quality  || 3;
    const r = ratings.respectful || 3;

    try {
      await fetch('/api/reputation', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raterId:    myPeerId,
          ratedId:    ratedPeerId,
          kindness:   k,
          quality:    q,
          respectful: r
        })
      });
      showToast('Rating submitted ✓', 'ok');
    } catch (e) {
      console.error('[Rating]', e);
    }

    closeRating();
    // Prompt for secret message
    setTimeout(() => showModal('secretMsgModal'), 300);
  }

  function closeRating() {
    hideModal('ratingModal');
    ratings.kindness = ratings.quality = ratings.respectful = 0;
    document.querySelectorAll('.star').forEach(s => s.classList.remove('active'));
  }

  async function loadMyReputation() {
    if (!myPeerId) return;
    try {
      const res  = await fetch(`/api/reputation/${myPeerId}`);
      const data = await res.json();
      if (data.averageScore) {
        document.getElementById('repScore').textContent = data.averageScore + '⭐';
        // Update sidebar bars (mock distribution – equal thirds)
        const pct = Math.round(data.averageScore / 5 * 100) + '%';
        document.getElementById('rKindness').style.width  = pct;
        document.getElementById('rQuality').style.width   = pct;
        document.getElementById('rRespect').style.width   = pct;
        document.getElementById('rKindnessNum').textContent = data.averageScore;
        document.getElementById('rQualityNum').textContent  = data.averageScore;
        document.getElementById('rRespectNum').textContent  = data.averageScore;
      }
    } catch (e) { /* non-critical */ }
  }

  // ──────────────────────────────────────────────────────────────────
  //  SECRET MESSAGE
  // ──────────────────────────────────────────────────────────────────

  function sendSecretMsg() {
    const msg = document.getElementById('secretMsgInput').value.trim();
    if (!msg) { showToast('Write a message first', 'err'); return; }

    secretMsgSent = true;

    // Try data channel first, fall back to socket
    if (dataChannel && dataChannel.open) {
      dataChannel.send({ type: 'secret', text: msg });
    } else if (partnerSocketId) {
      socket.emit('secret-msg', { to: partnerSocketId, encryptedMsg: msg });
    }

    closeSecretMsg();
    showToast('💌 Secret message sent!', 'ok');
    checkSecretReveal();
  }

  function receiveSecretMsg(text) {
    peerSecretMsg = text;
    checkSecretReveal();
  }

  function checkSecretReveal() {
    if (secretMsgSent && peerSecretMsg) {
      setTimeout(() => {
        addSystemMessage('💌 Secret message from your peer unlocked!');
        addChatBubble('peer', peerSecretMsg);
        showToast('💌 Secret message revealed!', 'ok');
        secretMsgSent = false;
        peerSecretMsg = null;
      }, 500);
    }
  }

  function closeSecretMsg() {
    hideModal('secretMsgModal');
    document.getElementById('secretMsgInput').value = '';
  }

  // ──────────────────────────────────────────────────────────────────
  //  SHARED WHITEBOARD
  // ──────────────────────────────────────────────────────────────────

  function setupWhiteboard() {
    const canvas = document.getElementById('wbCanvas');
    if (!canvas) return;
    wbCtx = canvas.getContext('2d');

    const getPos = e => {
      const r = canvas.getBoundingClientRect();
      const scaleX = canvas.width  / r.width;
      const scaleY = canvas.height / r.height;
      if (e.touches) {
        return {
          x: (e.touches[0].clientX - r.left) * scaleX,
          y: (e.touches[0].clientY - r.top)  * scaleY
        };
      }
      return {
        x: (e.clientX - r.left) * scaleX,
        y: (e.clientY - r.top)  * scaleY
      };
    };

    const startDraw = e => {
      e.preventDefault();
      wbDrawing = true;
      const p = getPos(e);
      wbLastX = p.x; wbLastY = p.y;
    };

    const draw = e => {
      if (!wbDrawing) return;
      e.preventDefault();
      const color = document.getElementById('wbColor').value;
      const size  = parseInt(document.getElementById('wbSize').value, 10);
      const p = getPos(e);

      wbCtx.strokeStyle = color;
      wbCtx.lineWidth   = size;
      wbCtx.lineCap     = 'round';
      wbCtx.beginPath();
      wbCtx.moveTo(wbLastX, wbLastY);
      wbCtx.lineTo(p.x, p.y);
      wbCtx.stroke();

      // Broadcast to peer
      if (dataChannel && dataChannel.open) {
        dataChannel.send({ type: 'wb-draw', x1: wbLastX, y1: wbLastY, x2: p.x, y2: p.y, color, size });
      }

      wbLastX = p.x; wbLastY = p.y;
    };

    const stopDraw = () => { wbDrawing = false; };

    canvas.addEventListener('mousedown',  startDraw);
    canvas.addEventListener('mousemove',  draw);
    canvas.addEventListener('mouseup',    stopDraw);
    canvas.addEventListener('mouseleave', stopDraw);
    canvas.addEventListener('touchstart', startDraw, { passive: false });
    canvas.addEventListener('touchmove',  draw,      { passive: false });
    canvas.addEventListener('touchend',   stopDraw);
  }

  function remoteWhiteboardDraw(d) {
    if (!wbCtx) return;
    wbCtx.strokeStyle = d.color;
    wbCtx.lineWidth   = d.size;
    wbCtx.lineCap     = 'round';
    wbCtx.beginPath();
    wbCtx.moveTo(d.x1, d.y1);
    wbCtx.lineTo(d.x2, d.y2);
    wbCtx.stroke();
  }

  function clearWhiteboardCanvas() {
    if (!wbCtx) return;
    wbCtx.clearRect(0, 0, document.getElementById('wbCanvas').width, 420);
  }

  function clearWhiteboard() {
    clearWhiteboardCanvas();
    if (dataChannel && dataChannel.open) {
      dataChannel.send({ type: 'wb-clear' });
    }
  }

  function downloadWhiteboard() {
    const canvas = document.getElementById('wbCanvas');
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = 'secreto-whiteboard.png';
    a.click();
  }

  function openWhiteboard() {
    showModal('whiteboardModal');
  }

  function closeWhiteboard() {
    hideModal('whiteboardModal');
  }

  // ──────────────────────────────────────────────────────────────────
  //  YOUTUBE TOGETHER
  // ──────────────────────────────────────────────────────────────────

  function openYoutube() {
    showModal('youtubeModal');
  }

  function closeYoutube() {
    hideModal('youtubeModal');
    document.getElementById('ytFrame').style.display = 'none';
    document.getElementById('ytFrame').src = '';
  }

  function loadYoutube() {
    const raw   = document.getElementById('ytUrlInput').value.trim();
    const vidId = extractYoutubeId(raw) || raw;
    if (!vidId) { showToast('Enter a YouTube URL or video ID', 'err'); return; }

    const frame = document.getElementById('ytFrame');
    frame.src = `https://www.youtube.com/embed/${vidId}?autoplay=1`;
    frame.style.display = 'block';
  }

  function extractYoutubeId(url) {
    const m = url.match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  }

  // ──────────────────────────────────────────────────────────────────
  //  MOOD & TAGS
  // ──────────────────────────────────────────────────────────────────

  function setupMoodButtons() {
    document.querySelectorAll('.mood-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.mood-btn').forEach(b => {
          b.classList.remove('active');
          b.setAttribute('aria-pressed', 'false');
        });
        btn.classList.add('active');
        btn.setAttribute('aria-pressed', 'true');
        selectedMood = btn.dataset.mood;
        showToast(`Mood: ${selectedMood}`, 'info');
      });
    });
  }

  function setupTagButtons() {
    document.querySelectorAll('.tag').forEach(btn => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.tag;
        const idx = selectedTags.indexOf(tag);
        if (idx >= 0) {
          selectedTags.splice(idx, 1);
          btn.classList.remove('active');
        } else {
          selectedTags.push(tag);
          btn.classList.add('active');
        }
      });
    });
  }

  // ──────────────────────────────────────────────────────────────────
  //  CALL TIMER
  // ──────────────────────────────────────────────────────────────────

  function startCallTimer() {
    callStartTime = Date.now();
    clearInterval(callTimerInt);
    callTimerInt = setInterval(() => {
      const s = Math.floor((Date.now() - callStartTime) / 1000);
      const m = String(Math.floor(s / 60)).padStart(2, '0');
      const sec = String(s % 60).padStart(2, '0');
      document.getElementById('callDuration').textContent = `${m}:${sec}`;
    }, 1000);
  }

  function stopCallTimer() {
    clearInterval(callTimerInt);
    document.getElementById('callDuration').textContent = '00:00';
  }

  // ──────────────────────────────────────────────────────────────────
  //  CODE COPY / SHARE
  // ──────────────────────────────────────────────────────────────────

  function copyCode() {
    if (!myPeerId) return;
    navigator.clipboard.writeText(myPeerId)
      .then(() => showToast('Code copied! 🔮', 'ok'))
      .catch(() => {
        // Fallback
        const ta = document.createElement('textarea');
        ta.value = myPeerId;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showToast('Code copied!', 'ok');
      });
  }

  function shareCode() {
    if (!myPeerId) return;
    if (navigator.share) {
      navigator.share({
        title: 'Join me on Secreto',
        text:  `My secret code: ${myPeerId}`,
        url:   window.location.href
      }).catch(() => {});
    } else {
      copyCode();
    }
  }

  // ──────────────────────────────────────────────────────────────────
  //  STATUS INDICATOR
  // ──────────────────────────────────────────────────────────────────

  function setStatus(cls, text) {
    document.getElementById('statusDot').className  = `status-dot ${cls}`;
    document.getElementById('statusText').textContent = text;
  }

  // ──────────────────────────────────────────────────────────────────
  //  ACCESSIBILITY TOGGLES
  // ──────────────────────────────────────────────────────────────────
  // (wired up from HTML onclick attributes)
  // These can also be called from keyboard shortcuts

  document.addEventListener('keydown', e => {
    // Ctrl+Shift+H – High contrast
    if (e.ctrlKey && e.shiftKey && e.key === 'H') {
      document.body.classList.toggle('high-contrast');
      showToast('High contrast toggled');
    }
    // Ctrl+Shift+L – Large text
    if (e.ctrlKey && e.shiftKey && e.key === 'L') {
      document.body.classList.toggle('large-text');
      showToast('Large text toggled');
    }
    // Escape – close modals
    if (e.key === 'Escape') {
      ['incomingCallModal','ratingModal','secretMsgModal','lightbox','whiteboardModal','youtubeModal']
        .forEach(id => {
          const el = document.getElementById(id);
          if (el && !el.classList.contains('hidden')) hideModal(id);
        });
    }
  });

  // ──────────────────────────────────────────────────────────────────
  //  MODAL HELPERS
  // ──────────────────────────────────────────────────────────────────

  function showModal(id) {
    const el = document.getElementById(id);
    if (el) {
      el.classList.remove('hidden');
      el.style.display = 'flex';
      // Focus first focusable element
      const focusable = el.querySelector('button, [tabindex="0"], textarea, input');
      if (focusable) setTimeout(() => focusable.focus(), 50);
    }
  }

  function hideModal(id) {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('hidden');
      el.style.display = '';
    }
  }

  // ──────────────────────────────────────────────────────────────────
  //  TOAST NOTIFICATIONS
  // ──────────────────────────────────────────────────────────────────

  function showToast(msg, type = '') {
    const container = document.getElementById('toastContainer');
    const t = document.createElement('div');
    t.className = `toast ${type}`;
    t.textContent = msg;
    t.setAttribute('role', 'status');
    container.appendChild(t);
    setTimeout(() => t.remove(), 2900);
  }

  // ──────────────────────────────────────────────────────────────────
  //  UTILITY HELPERS
  // ──────────────────────────────────────────────────────────────────

  function nowTime() {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fileIcon(mime) {
    if (!mime)                    return '📄';
    if (mime.startsWith('image/')) return '🖼️';
    if (mime.startsWith('video/')) return '🎬';
    if (mime.startsWith('audio/')) return '🎵';
    if (mime.includes('pdf'))      return '📕';
    if (mime.includes('zip') || mime.includes('rar')) return '📦';
    return '📄';
  }

  function fmtBytes(b) {
    if (b < 1024)       return b + ' B';
    if (b < 1048576)    return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(1) + ' MB';
  }

  // ──────────────────────────────────────────────────────────────────
  //  KICK OFF
  // ──────────────────────────────────────────────────────────────────
  init();

  // ── Public API (called from HTML onclick attributes) ──────────────
  return {
    // Camera / media
    startCamera,
    toggleMic,
    toggleCam,
    flipCamera,
    toggleScreen,

    // Calls
    callByCode,
    acceptCall,
    rejectCall,
    endCall,

    // Matching
    findStranger,
    skipMatch,

    // Chat
    sendChat,
    handleChatKey,
    autoResizeChat,
    handleFile,
    cancelFile,

    // Reactions
    toggleReactionBar,
    sendReaction,

    // Spotlight
    spotlightTile,

    // Icebreaker
    closeIcebreaker,

    // Captions
    toggleCaptions,

    // Fullscreen
    toggleFullscreen,

    // Code
    copyCode,
    shareCode,

    // Rating
    submitRating,
    closeRating,

    // Secret message
    sendSecretMsg,
    closeSecretMsg,

    // Lightbox
    openLightbox,
    closeLightbox,

    // Whiteboard
    openWhiteboard,
    closeWhiteboard,
    clearWhiteboard,
    downloadWhiteboard,

    // YouTube
    openYoutube,
    closeYoutube,
    loadYoutube,
  };

})(); // end App IIFE
