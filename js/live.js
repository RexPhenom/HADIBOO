// HADIBOO Live: video + voice classes straight in the browser (WebRTC), chat and voice notes.
// Signalling goes over Supabase Realtime (broadcast + presence). Media flows peer to peer, so it is meant for
// small classes (up to MAX people at once). Only a signed-in admin can teach (host); everyone else joins as a learner.
(function () {
  const MAX = 30, VN_MAX_SEC = 40; // no time limit: a class runs for as long as people stay connected
  const TURN = { urls: ["turn:openrelay.metered.ca:80", "turn:openrelay.metered.ca:443", "turn:openrelay.metered.ca:443?transport=tcp", "turns:openrelay.metered.ca:443?transport=tcp"], username: "openrelayproject", credential: "openrelayproject" };
  const $ = (id) => document.getElementById(id);
  const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const S = window.HADIBOO_SB || {};
  const qs = new URLSearchParams(location.search);
  const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const me = { id: rid(), name: "", role: "learner" };
  let sb = null, session = null, isAdmin = false, room = "", info = null, tp = null, ice = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }, TURN], iceCandidatePoolSize: 4 };
  const peers = new Map(), meta = new Map(); // id -> {pc,...}, id -> presence meta
  let mic = null, cam = null, screen = null, myMeta = { mic: false, cam: false, hand: false, share: false };
  let joinedAt = 0, left = false, localCam = null;

  /* ---------- lobby ---------- */
  const say = (n, t, bad) => { n.textContent = t || ""; n.style.color = bad ? "#b00020" : ""; };
  const api = async (path) => { try { const r = await hadibooApi(path); return r.ok ? await r.json() : null; } catch (_) { return null; } };
  const fmt = (d) => { try { return new Date(d).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }); } catch (_) { return ""; } };
  const clean = (c) => String(c || "").trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);

  async function lobby() {
    const list = $("lv-list"), rows = (await api("hadiboo_live_sessions?select=title,description,code,starts_at,status&order=starts_at.asc.nullslast&limit=50")) || [];
    list.setAttribute("aria-busy", "false");
    list.replaceChildren(...rows.map((s) => {
      const card = mk("article", "card course"), body = mk("div", "course-body"), tags = mk("div", "meta");
      tags.append(mk("span", "tag" + (s.status === "live" ? " tag--new" : ""), s.status === "live" ? "● LIVE NOW" : "Scheduled"));
      if (s.starts_at) tags.append(mk("span", "tag", fmt(s.starts_at)));
      body.append(tags, mk("h3", "", s.title)); if (s.description) body.append(mk("p", "", s.description));
      const a = mk("a", "btn btn--primary btn--sm", s.status === "live" ? "Join now" : "Open class room"); a.href = "live.html?room=" + encodeURIComponent(s.code); body.append(a);
      card.append(body); return card;
    }));
    $("lv-empty").hidden = rows.length > 0;
    $("lv-code").addEventListener("submit", (e) => { e.preventDefault(); let v = $("lv-codein").value.trim(); try { const u = new URL(v); v = u.searchParams.get("room") || v; } catch (_) {} v = clean(v); if (v) location.href = "live.html?room=" + encodeURIComponent(v); });
  }

  /* ---------- join screen ---------- */
  async function joinScreen() {
    $("lv-lobby").hidden = true; $("lv-join").hidden = false;
    const rows = await api("hadiboo_live_sessions?select=title,description,status&code=eq." + encodeURIComponent(room) + "&limit=1");
    info = rows && rows[0] || { title: "Live class", description: "" };
    $("lv-title").textContent = info.title; $("lv-desc").textContent = info.description || "";
    try { me.name = localStorage.getItem("hb-live-name") || ""; } catch (_) {}
    $("lv-name").value = me.name;
    if (window.supabase && S.url) {
      sb = window.supabase.createClient(S.url, S.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
      try { const { data } = await sb.auth.getSession(); session = data.session; if (session) { const r = await sb.rpc("hadiboo_is_admin"); isAdmin = r.data === true; } } catch (_) {}
      try { const s = await api("hadiboo_settings?select=value&key=eq.live"); const v = s && s[0] && s[0].value; if (v && Array.isArray(v.iceServers) && v.iceServers.length) ice = { iceServers: v.iceServers, iceCandidatePoolSize: 4 }; } catch (_) {}
    }
    if (qs.get("mock") === "1" && qs.get("host") === "1") isAdmin = true; // local testing only
    $("lv-role").textContent = isAdmin ? "You are signed in as the teacher. You will join as the host." : "You will join as a learner.";
    if (isAdmin) { me.role = "host"; $("lv-go").textContent = "Start teaching"; if (!$("lv-name").value) $("lv-name").value = "Hadassah-Esther"; }
    $("lv-go").addEventListener("click", enter);
  }

  /* ---------- transports: Supabase Realtime (live) or BroadcastChannel (?mock=1, local testing only) ---------- */
  function realtimeTransport() {
    const ch = sb.channel("hb-live-" + room, { config: { broadcast: { self: false }, presence: { key: me.id } } });
    const h = {}; let onP = () => {};
    ch.on("broadcast", { event: "sig" }, (m) => h.sig && h.sig(m.payload));
    ch.on("broadcast", { event: "chat" }, (m) => h.chat && h.chat(m.payload));
    ch.on("broadcast", { event: "host" }, (m) => h.host && h.host(m.payload));
    ch.on("presence", { event: "sync" }, () => { const st = ch.presenceState(), out = {}; Object.keys(st).forEach((k) => { out[k] = st[k][st[k].length - 1]; }); onP(out); });
    let cur = {}, first = true;
    return {
      on: (e, f) => { h[e] = f; }, onPresence: (f) => { onP = f; },
      start: (m) => new Promise((res, rej) => { cur = m; ch.subscribe((s) => {
        if (s === "SUBSCRIBED") { ch.track(cur); h.status && h.status("up"); if (first) { first = false; res(); } }
        else if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") { if (first) { if (s !== "CLOSED") rej(new Error("Could not connect to the class room.")); } else h.status && h.status("down"); }
      }); }),
      setMeta: (m) => { cur = m; return ch.track(m); }, send: (e, p) => ch.send({ type: "broadcast", event: e, payload: p }), close: () => { try { ch.untrack(); sb.removeChannel(ch); } catch (_) {} },
    };
  }
  function mockTransport() {
    const bc = new BroadcastChannel("hb-live-mock-" + room), h = {}, seen = {}; let onP = () => {}, cur = {}, timer = 0;
    const push = () => { const out = {}; const now = Date.now(); Object.keys(seen).forEach((k) => { if (now - seen[k].t > 6000) delete seen[k]; else out[k] = seen[k].m; }); out[me.id] = cur; onP(out); };
    const hello = (reply) => bc.postMessage({ k: "meta", id: me.id, m: cur, reply });
    bc.onmessage = (ev) => { const d = ev.data; if (d.k === "meta") { seen[d.id] = { t: Date.now(), m: d.m }; if (d.reply) hello(false); push(); } else if (d.k === "bye") { delete seen[d.id]; push(); } else if (d.k === "ev" && h[d.e] && (!d.p || !d.p.to || d.p.to === me.id)) h[d.e](d.p); };
    return {
      on: (e, f) => { h[e] = f; }, onPresence: (f) => { onP = f; },
      start: async (m) => { cur = m; hello(true); timer = setInterval(() => { hello(false); push(); }, 2000); push(); },
      setMeta: (m) => { cur = m; hello(false); push(); }, send: (e, p) => bc.postMessage({ k: "ev", e, p }), close: () => { clearInterval(timer); bc.postMessage({ k: "bye", id: me.id }); bc.close(); },
    };
  }

  /* ---------- entering the room ---------- */
  async function enter() {
    const msg = $("lv-msg"), nm = $("lv-name").value.trim().replace(/\s+/g, " ").slice(0, 40);
    if (nm.length < 2) return say(msg, "Please type your name.", true);
    if (!window.RTCPeerConnection) return say(msg, "This browser can't do live video. Please use Chrome, Edge, Firefox or Safari.", true);
    me.name = nm; try { localStorage.setItem("hb-live-name", nm); } catch (_) {}
    $("lv-go").disabled = true; say(msg, "Connecting…");
    try {
      tp = qs.get("mock") === "1" ? mockTransport() : realtimeTransport();
      tp.on("status", onStatus); tp.on("sig", onSig); tp.on("chat", onChat); tp.on("host", onHost); tp.onPresence(onPresence);
      joinedAt = Date.now(); myMeta = { name: me.name, role: me.role, t: joinedAt, mic: false, cam: false, hand: false, share: false };
      await tp.start(myMeta);
    } catch (e) { $("lv-go").disabled = false; return say(msg, e.message || "Could not connect.", true); }
    $("lv-join").hidden = true; $("lv-head").hidden = true; $("lv-room").hidden = false; document.body.classList.add("lv-on");
    $("lv-rtitle").textContent = info.title; wake();
    const top = document.querySelector(".lv-top");
    const ban = mk("div", "lv-banner", ""); ban.id = "lv-banner"; ban.hidden = true; top.after(ban);
    const snd = mk("button", "lv-banner lv-snd", "🔊 Tap here to turn on the sound"); snd.id = "lv-sound"; snd.type = "button"; snd.hidden = true; snd.addEventListener("click", () => { snd.hidden = true; [...document.querySelectorAll(".lv-tile video")].forEach((v) => v.play().catch(() => {})); if (actx && actx.state === "suspended") actx.resume(); }); top.after(snd);
    if (me.role === "host") {
      $("b-mute").hidden = false; $("b-end").hidden = false;
      if (sb) sb.from("hadiboo_live_sessions").update({ status: "live" }).eq("code", room).then(() => {});
      toggleMic(true); toggleCam(true);
    }
    draw();
  }

  /* ---------- presence + peers ---------- */
  let lastState = {};
  const needPeer = (id, m) => me.role === "host" || (m && m.role === "host") || myMeta.mic || myMeta.cam || myMeta.share || (m && (m.mic || m.cam || m.share));
  function onPresence(state) {
    lastState = state || lastState; const now = Date.now();
    const prev = new Map(meta); meta.clear(); Object.keys(lastState).forEach((id) => meta.set(id, lastState[id]));
    if (!meta.has(me.id)) meta.set(me.id, myMeta);
    // a short signal drop must not kick someone out while their media is still flowing: keep them for a grace period
    [...peers.keys()].forEach((id) => {
      const p = peers.get(id);
      if (meta.has(id)) { p.gone = 0; return; }
      if (!p.gone) p.gone = now;
      const alive = p.pc.connectionState === "connected" || p.pc.connectionState === "connecting";
      if (alive && now - p.gone < 25000 && prev.has(id)) meta.set(id, prev.get(id)); else dropPeer(id);
    });
    const order = [...meta.entries()].sort((a, b) => (a[1].t || 0) - (b[1].t || 0)).map((x) => x[0]);
    if (me.role !== "host" && order.indexOf(me.id) >= MAX && !left) { leave("This class is full (" + MAX + " people). Please try again later."); return; }
    meta.forEach((m, id) => { if (id !== me.id && !peers.has(id) && needPeer(id, m)) makePeer(id); });
    adaptBitrate(); draw();
  }
  function onStatus(st) { const b = $("lv-banner"); if (!b) return; b.hidden = st === "up"; b.textContent = "Connection lost. Reconnecting… you'll be back in a moment."; if (st === "up") { onPresence(lastState); } }
  setInterval(() => { if (tp && !left) onPresence(lastState); }, 5000);
  function bitrateNow() { if (me.role !== "host") return 250000; const n = Math.max(1, [...peers.values()].filter((p) => p.pc.connectionState !== "closed").length); return Math.round(Math.max(150000, Math.min(900000, 3600000 / n))); }
  function maxBitrate(pc) {
    pc.getSenders().forEach((s) => {
      if (!s.track || s.track.kind !== "video") return;
      try { const p = s.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}]; p.encodings[0].maxBitrate = bitrateNow(); s.setParameters(p).catch(() => {}); } catch (_) {}
    });
  }
  let lastBr = 0;
  function adaptBitrate() { const b = bitrateNow(); if (b === lastBr) return; lastBr = b; peers.forEach((p) => maxBitrate(p.pc)); }
  function makePeer(id) {
    const pc = new RTCPeerConnection(ice), p = { id, pc, polite: me.id < id, making: false, ignore: false, stream: new MediaStream() };
    p.init = me.id < id; // only one side adds the audio/video slots, so they are never doubled up
    if (p.init) { p.aT = pc.addTransceiver("audio", { direction: "sendrecv" }); p.vT = pc.addTransceiver("video", { direction: "sendrecv" }); }
    peers.set(id, p);
    attachLocal(p);
    pc.onnegotiationneeded = async () => { try { p.making = true; await pc.setLocalDescription(); tp.send("sig", { to: id, from: me.id, desc: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } }); } catch (_) {} finally { p.making = false; } };
    pc.onicecandidate = (e) => { if (e.candidate) tp.send("sig", { to: id, from: me.id, cand: e.candidate.toJSON() }); };
    pc.ontrack = (e) => { p.stream.addTrack(e.track); if (e.track.kind === "audio") watchSpeaker(id, p.stream); e.track.onmute = e.track.onunmute = () => draw(); draw(); };
    pc.onconnectionstatechange = () => {
      clearTimeout(p.rt);
      if (pc.connectionState === "failed") { try { pc.restartIce(); } catch (_) {} }
      else if (pc.connectionState === "disconnected") p.rt = setTimeout(() => { if (pc.connectionState !== "connected") { try { pc.restartIce(); } catch (_) {} } }, 4000);
      draw();
    };
  }
  function attachLocal(p) {
    if (mic && p.aT) p.aT.sender.replaceTrack(mic).catch(() => {});
    const vt = screen ? screen.getVideoTracks()[0] : cam; if (vt && p.vT) p.vT.sender.replaceTrack(vt).then(() => maxBitrate(p.pc)).catch(() => {});
  }
  function bindSlots(p) {
    p.pc.getTransceivers().forEach((t) => { if (!t.receiver || !t.receiver.track) return; const k = t.receiver.track.kind; if (k === "audio" && !p.aT) p.aT = t; if (k === "video" && !p.vT) p.vT = t; });
    [p.aT, p.vT].forEach((t) => { if (t && t.direction !== "sendrecv") { try { t.direction = "sendrecv"; } catch (_) {} } });
    attachLocal(p);
  }
  function dropPeer(id) { const p = peers.get(id); if (p) { try { p.pc.close(); } catch (_) {} } peers.delete(id); const t = document.getElementById("t-" + id); if (t) t.remove(); }
  async function onSig(m) {
    if (!m || m.to !== me.id || !m.from) return;
    if (!peers.has(m.from)) makePeer(m.from);
    const p = peers.get(m.from), pc = p.pc;
    try {
      if (m.desc) {
        const collision = m.desc.type === "offer" && (p.making || pc.signalingState !== "stable");
        p.ignore = !p.polite && collision; if (p.ignore) return;
        await pc.setRemoteDescription(m.desc); if (m.desc.type === "offer") bindSlots(p);
        if (m.desc.type === "offer") { await pc.setLocalDescription(); tp.send("sig", { to: m.from, from: me.id, desc: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } }); }
      } else if (m.cand) { try { await pc.addIceCandidate(m.cand); } catch (e) { if (!p.ignore) throw e; } }
    } catch (_) {}
  }

  /* ---------- speaking highlight ---------- */
  let actx = null;
  function watchSpeaker(id, stream) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)(); const an = actx.createAnalyser(); an.fftSize = 256; actx.createMediaStreamSource(stream).connect(an); const buf = new Uint8Array(an.frequencyBinCount);
      const tick = () => { if (!peers.has(id)) return; an.getByteFrequencyData(buf); let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i]; const t = document.getElementById("t-" + id); if (t) t.classList.toggle("talk", sum / buf.length > 14); setTimeout(tick, 250); };
      tick();
    } catch (_) {}
  }
  /* ---------- keep the screen awake so a long class never drops ---------- */
  let wl = null;
  async function wake() { try { if (navigator.wakeLock && !left && document.visibilityState === "visible") wl = await navigator.wakeLock.request("screen"); } catch (_) {} }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { wake(); [...document.querySelectorAll(".lv-tile video")].forEach((v) => v.play().catch(() => {})); } });

  /* ---------- tiles ---------- */
  function draw() {
    if ($("lv-room").hidden) return;
    const tiles = $("lv-tiles"), ids = [...meta.keys()].sort((a, b) => (meta.get(a).role === "host" ? -1 : 0) - (meta.get(b).role === "host" ? -1 : 0) || (meta.get(a).t || 0) - (meta.get(b).t || 0));
    $("lv-count").textContent = ids.length + " in class";
    ids.forEach((id) => {
      const m = id === me.id ? myMeta : meta.get(id), isMe = id === me.id;
      let t = document.getElementById("t-" + id);
      if (!t) { t = mk("div", "lv-tile"); t.id = "t-" + id; const v = mk("video"); v.autoplay = true; v.playsInline = true; if (isMe) v.muted = true; const av = mk("div", "lv-av"), nm = mk("div", "lv-name"); t.append(v, av, nm); tiles.append(t); }
      const v = t.querySelector("video"), p = peers.get(id);
      const src = isMe ? (screen || (cam ? (localCam && localCam.t === cam ? localCam.s : (localCam = { t: cam, s: new MediaStream([cam]) }).s) : null)) : (p ? p.stream : null);
      if (v.srcObject !== src) { v.srcObject = src; if (src) v.play().catch(() => { const b = $("lv-sound"); if (b) b.hidden = false; }); }
      const vt = isMe ? (screen ? screen.getVideoTracks()[0] : cam) : (p && p.stream.getVideoTracks()[0]);
      const showVid = !!vt && (isMe ? (m.cam || m.share) : (m.cam || m.share) && !vt.muted);
      t.classList.toggle("novid", !showVid); t.classList.toggle("host", m.role === "host"); t.classList.toggle("share", !!m.share);
      t.querySelector(".lv-av").textContent = (m.name || "?").trim().charAt(0).toUpperCase();
      t.querySelector(".lv-name").textContent = (m.role === "host" ? "👩‍🏫 " : "") + (m.name || "Guest") + (isMe ? " (you)" : "") + (m.hand ? " ✋" : "") + (m.mic ? "" : " 🔇");
    });
    [...tiles.children].forEach((t) => { if (!meta.has(t.id.slice(2))) t.remove(); });
    ids.forEach((id) => tiles.append(document.getElementById("t-" + id)));
    tiles.dataset.n = String(Math.min(ids.length, 9));
  }

  /* ---------- controls ---------- */
  const pushMeta = () => { tp && tp.setMeta(myMeta); meta.set(me.id, myMeta); draw(); };
  const setBtn = (id, on) => { $(id).setAttribute("aria-pressed", String(!!on)); $(id).classList.toggle("on", !!on); };
  const alertErr = (e, what) => { addLog({ sys: true, text: what + (e && e.name === "NotAllowedError" ? " Please allow access in your browser." : " " + (e && e.message || "")) }); };
  async function toggleMic(force) {
    const want = typeof force === "boolean" ? force : !myMeta.mic;
    if (want && !mic) { try { const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); mic = s.getAudioTracks()[0]; peers.forEach((p) => p.aT && p.aT.sender.replaceTrack(mic).catch(() => {})); } catch (e) { return alertErr(e, "Couldn't open your microphone."); } }
    if (mic) mic.enabled = want; myMeta = { ...myMeta, mic: want }; setBtn("b-mic", want); pushMeta();
  }
  async function toggleCam(force) {
    const want = typeof force === "boolean" ? force : !myMeta.cam;
    if (want && !cam) { try { const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 24 } } }); cam = s.getVideoTracks()[0]; if (!screen) peers.forEach((p) => p.vT && p.vT.sender.replaceTrack(cam).then(() => maxBitrate(p.pc)).catch(() => {})); } catch (e) { return alertErr(e, "Couldn't open your camera."); } }
    if (cam) cam.enabled = want; myMeta = { ...myMeta, cam: want }; setBtn("b-cam", want); pushMeta();
  }
  async function toggleShare() {
    if (screen) return stopShare();
    if (!navigator.mediaDevices.getDisplayMedia) return alertErr(null, "Screen sharing isn't available on this device.");
    try {
      screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
      const t = screen.getVideoTracks()[0]; t.onended = stopShare;
      peers.forEach((p) => p.vT && p.vT.sender.replaceTrack(t).then(() => maxBitrate(p.pc)).catch(() => {}));
      myMeta = { ...myMeta, share: true }; setBtn("b-share", true); pushMeta();
    } catch (e) { screen = null; if (e && e.name !== "NotAllowedError") alertErr(e, "Couldn't share your screen."); }
  }
  function stopShare() {
    if (!screen) return; screen.getTracks().forEach((t) => t.stop()); screen = null;
    peers.forEach((p) => p.vT && p.vT.sender.replaceTrack(cam || null).catch(() => {}));
    myMeta = { ...myMeta, share: false }; setBtn("b-share", false); pushMeta();
  }
  function toggleHand() { myMeta = { ...myMeta, hand: !myMeta.hand }; setBtn("b-hand", myMeta.hand); pushMeta(); }

  /* ---------- chat + voice notes ---------- */
  const blobUrls = [];
  function wipeChat() { blobUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (_) {} }); blobUrls.length = 0; const l = $("lv-log"); if (l) l.replaceChildren(); }
  function addLog(m) {
    const log = $("lv-log"), row = mk("div", "lv-msg" + (m.sys ? " sys" : "") + (m.mine ? " mine" : ""));
    if (!m.sys) row.append(mk("div", "who", m.name || "Guest"));
    if (m.audioUrl) { blobUrls.push(m.audioUrl); const a = mk("audio"); a.controls = true; a.preload = "metadata"; a.src = m.audioUrl; row.append(a, mk("div", "dur", "🎙️ voice note · " + (m.dur || 0) + "s")); } else row.append(mk("div", "txt", m.text));
    log.append(row); log.scrollTop = log.scrollHeight;
    if (!m.mine && !m.sys && $("lv-chat").dataset.open !== "1") $("b-chat").classList.add("ping");
  }
  function onChat(m) {
    if (!m || m.from === me.id) return;
    if (m.kind === "voice" && typeof m.data === "string" && m.data.length < 400000) {
      try { const bin = atob(m.data), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); addLog({ name: m.name, audioUrl: URL.createObjectURL(new Blob([u], { type: String(m.mime || "audio/webm").slice(0, 40) })), dur: Math.min(+m.dur || 0, 99) }); } catch (_) {}
    } else if (m.kind === "text") addLog({ name: String(m.name || "Guest").slice(0, 40), text: String(m.text || "").slice(0, 500) });
  }
  let rec = null, recTimer = 0, recStart = 0;
  async function voiceNote() {
    if (rec) { rec.stop(); return; }
    if (!window.MediaRecorder) return say($("lv-vnstat"), "Voice notes aren't supported on this browser.", true);
    let st; try { st = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { return say($("lv-vnstat"), "Please allow microphone access to record a voice note.", true); }
    const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"], mime = types.find((t) => MediaRecorder.isTypeSupported(t)) || "";
    const chunks = []; rec = new MediaRecorder(st, mime ? { mimeType: mime, audioBitsPerSecond: 16000 } : { audioBitsPerSecond: 16000 }); recStart = Date.now();
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      clearInterval(recTimer); st.getTracks().forEach((t) => t.stop()); $("b-vn").classList.remove("rec"); const dur = Math.max(1, Math.round((Date.now() - recStart) / 1000)), type = rec.mimeType || mime || "audio/webm"; rec = null;
      const blob = new Blob(chunks, { type }); say($("lv-vnstat"), "");
      if (blob.size > 230000) return say($("lv-vnstat"), "That voice note is too long. Keep it under " + VN_MAX_SEC + " seconds.", true);
      const fr = new FileReader(); fr.onload = () => { const data = String(fr.result).split(",")[1] || ""; tp.send("chat", { from: me.id, name: me.name, kind: "voice", mime: type.split(";")[0], dur, data }); addLog({ mine: true, name: "You", audioUrl: URL.createObjectURL(blob), dur }); }; fr.readAsDataURL(blob);
    };
    rec.start(); $("b-vn").classList.add("rec");
    recTimer = setInterval(() => { const s = Math.round((Date.now() - recStart) / 1000); say($("lv-vnstat"), "Recording… " + s + "s (tap 🎙️ again to send)"); if (s >= VN_MAX_SEC) rec.stop(); }, 300);
  }

  /* ---------- host actions + leaving ---------- */
  function onHost(m) {
    if (!m) return; const from = meta.get(m.from); if (!from || from.role !== "host") return;
    if (m.act === "muteall" && me.role !== "host") { toggleMic(false); addLog({ sys: true, text: "The teacher muted everyone." }); }
    if (m.act === "end") leave("The teacher ended the class. Thank you for joining!");
  }
  function leave(text) {
    if (left) return; left = true;
    try { wl && wl.release(); } catch (_) {}
    wipeChat(); if (rec) { try { rec.stop(); } catch (_) {} }
    [mic, cam].forEach((t) => t && t.stop()); if (screen) screen.getTracks().forEach((t) => t.stop());
    [...peers.keys()].forEach(dropPeer); if (tp) tp.close();
    document.body.classList.remove("lv-on"); $("lv-room").hidden = true;
    const h = $("lv-head"); h.hidden = false; h.querySelector("h1").textContent = text || "You left the class."; h.querySelector(".lead").replaceChildren(Object.assign(mk("a", "btn btn--primary", "Back to classes"), { href: "live.html" }));
  }

  function wire() {
    $("b-mic").addEventListener("click", () => toggleMic()); $("b-cam").addEventListener("click", () => toggleCam());
    $("b-share").addEventListener("click", toggleShare); $("b-hand").addEventListener("click", toggleHand);
    $("b-chat").addEventListener("click", () => { const c = $("lv-chat"), o = c.dataset.open === "1"; c.dataset.open = o ? "0" : "1"; $("b-chat").classList.remove("ping"); });
    $("b-closechat").addEventListener("click", () => { $("lv-chat").dataset.open = "0"; });
    $("b-leave").addEventListener("click", () => leave("You left the class."));
    $("b-mute").addEventListener("click", () => { tp.send("host", { from: me.id, act: "muteall" }); addLog({ sys: true, text: "You muted everyone." }); });
    $("b-end").addEventListener("click", () => { if (!confirm("End the class for everyone?")) return; tp.send("host", { from: me.id, act: "end" }); if (sb) sb.from("hadiboo_live_sessions").delete().eq("code", room).then(() => {}); leave("Class ended. Well done!"); });
    $("b-vn").addEventListener("click", voiceNote);
    $("lv-send").addEventListener("submit", (e) => { e.preventDefault(); const v = $("lv-text").value.trim().slice(0, 500); if (!v) return; tp.send("chat", { from: me.id, name: me.name, kind: "text", text: v }); addLog({ mine: true, name: "You", text: v }); $("lv-text").value = ""; });
    window.addEventListener("pagehide", () => { if (!left) { try { tp && tp.close(); } catch (_) {} } });
    $("lv-chat").dataset.open = window.innerWidth > 900 ? "1" : "0";
  }

  wire();
  room = clean(qs.get("room"));
  (window.HADIBOO_READY || Promise.resolve()).then(() => (room ? joinScreen() : lobby()));
})();
