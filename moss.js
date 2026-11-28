// DailyEar × MOSS-Live：点句子 / 关键词上的「🎙 问 AI」，开一个实时语音老师
// 连接方式与 moss-live-ext 相同：先向中转服务要一次性 ticket（访问口令只存在本机），再直连中转的 WebSocket。
'use strict';
(() => {
  const TICKET_URL = '/api/moss/ticket';                       // vercel.json 里转发到中转服务的 /api/ticket
  const WS_URL = 'wss://moss-live.qiutanmoon.workers.dev/ws';
  const PASS_KEY = 'dailyear_moss_pass';
  const PREF_KEY = 'dailyear_moss_prefs';
  const DOWN_RATE = 48000;
  const IDLE_HANGUP_MS = 120000;                               // 两分钟没人说话自动挂断（按时长计费）
  const VOICES = [
    ['', '小默（默认）'],
    ['94aa4989-c7e9-5007-ae42-ab401823e6c9', '周周（中文·女）'],
    ['ca3f9f8b-46af-435d-86d8-99fedb655bc9', '清晰美音解说（美式英语·女）'],
    ['cb32e168-4339-44fc-83be-06f1c6395b9c', '英文电影解说（美式英语·男）'],
  ];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const hex = s => Array.from(new TextEncoder().encode(s)).map(b => b.toString(16).padStart(2, '0')).join('');
  const prefs = Object.assign({ mode: 'open', voice: '', detail: 'mid' }, JSON.parse(localStorage.getItem(PREF_KEY) || '{}'));
  const savePrefs = () => localStorage.setItem(PREF_KEY, JSON.stringify(prefs));

  const S = {
    ws: null, phase: 'idle', live: false, wantClose: true, retries: 0, busyTries: 0, sessionId: null, attached: false,
    ctx: null, mic: null, capNode: null, playNode: null, outGain: null, inAn: null, outAn: null,
    pendingCtx: null, lastRun: null, seq: 0, tag: 0,
    chunks: new Map(), runs: new Map(), dead: new Set(), clearing: new Map(), waiters: new Map(),
    aiEls: new Map(), userEl: null, focus: null, lastFocusSent: '', muted: false, pttDown: false, tailUntil: 0,
    userSpeaking: false, lastAct: 0, lastRx: 0, pingTimer: null, idleTimer: null,
  };
  window.__mossTutor = S;

  /* ---------- 界面 ---------- */
  const css = `
  #tutor { position: fixed; left: 50%; transform: translateX(-50%); bottom: 20px; width: min(560px, calc(100vw - 24px)); z-index: 60;
    background: rgba(15,23,42,.97); border: 1px solid var(--accent); border-radius: 16px; box-shadow: 0 12px 40px rgba(0,0,0,.55);
    display: none; flex-direction: column; overflow: hidden; -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); }
  #tutor.show { display: flex; }
  #tutor .tt-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--border); }
  #tutor .tt-orb { width: 28px; height: 28px; border-radius: 50%; flex-shrink: 0; background: radial-gradient(circle, #7dd3fc, #0284c7);
    box-shadow: 0 0 0 calc(var(--lvl, 0) * 10px) rgba(56,189,248,.25); transition: box-shadow .08s; }
  #tutor.idle .tt-orb, #tutor.connecting .tt-orb { background: radial-gradient(circle, #64748b, #334155); }
  #tutor.connecting .tt-orb { animation: kwPulse 1s infinite; }
  #tutor .tt-title { font-weight: 700; font-size: 14px; }
  #tutor .tt-status { font-size: 12px; color: var(--text-muted); }
  #tutor .tt-sp { flex: 1; min-width: 0; }
  #tutor .tt-icon { background: transparent; border: 1px solid var(--border); color: var(--text); border-radius: 10px; padding: 6px 9px; font-size: 13px; cursor: pointer; }
  #tutor .tt-hang { border-color: rgba(244,63,94,.5); color: #fb7185; }
  #tutor.idle .tt-hang { display: none; }
  #tutor .tt-focus { margin: 8px 12px 0; padding: 7px 10px; border-radius: 10px; background: var(--accent-soft); font-size: 12px; color: var(--text); line-height: 1.45; }
  #tutor .tt-focus b { color: var(--accent); }
  #tutor .tt-log { max-height: 32vh; overflow-y: auto; padding: 8px 12px; display: flex; flex-direction: column; gap: 6px; }
  #tutor .tt-log:empty { display: none; }
  #tutor .msg { font-size: 13px; line-height: 1.5; padding: 7px 10px; border-radius: 12px; max-width: 88%; white-space: pre-wrap; }
  #tutor .msg.me { align-self: flex-end; background: #334155; }
  #tutor .msg.ai { align-self: flex-start; background: #0c4a6e; }
  #tutor .msg.live { opacity: .8; }
  #tutor .msg.sys { align-self: center; background: transparent; color: var(--text-muted); font-size: 12px; padding: 2px; }
  #tutor .tt-hint { text-align: center; font-size: 12px; color: var(--text-muted); padding: 4px 12px 0; }
  #tutor .tt-ctrl { display: flex; gap: 8px; padding: 10px 12px 12px; align-items: center; }
  #tutor .tt-modes { display: flex; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; flex-shrink: 0; }
  #tutor .tt-modes button { background: transparent; border: 0; color: var(--text-muted); font-size: 12px; padding: 8px 9px; cursor: pointer; }
  #tutor .tt-modes button.on { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  #tutor .tt-main { flex: 1; min-height: 46px; border-radius: 12px; border: 0; font-size: 15px; font-weight: 700; cursor: pointer;
    background: var(--accent); color: #0f172a; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; touch-action: none; }
  #tutor .tt-main.muted { background: #334155; color: var(--text); }
  #tutor .tt-main.down { background: #f59e0b; }
  #tutor .tt-main:disabled { opacity: .5; }
  #tutor .tt-set { padding: 10px 12px 12px; border-top: 1px solid var(--border); display: none; flex-direction: column; gap: 8px; font-size: 13px; }
  #tutor.setting .tt-set { display: flex; }
  #tutor .tt-set label { display: flex; flex-direction: column; gap: 4px; color: var(--text-muted); font-size: 12px; }
  #tutor .tt-set input, #tutor .tt-set select { background: #0f172a; color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 9px 10px; font-size: 16px; }
  #tutor .tt-set .row { display: flex; gap: 8px; }
  .ask-ai { background: rgba(245,158,11,.14); color: #fbbf24; border: 1px solid transparent; border-radius: 8px; padding: 4px 10px; font-size: 12px; font-weight: 600; cursor: pointer; }
  .ask-ai:hover { border-color: #fbbf24; }
  .kw-card .ask-ai { margin-top: 8px; }
  @media (max-width: 768px) { #tutor { bottom: calc(66px + env(safe-area-inset-bottom)); } }
  `;
  const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);

  const box = document.createElement('div');
  box.id = 'tutor'; box.className = 'idle';
  box.innerHTML = `
    <div class="tt-head">
      <div class="tt-orb"></div>
      <div class="tt-sp"><div class="tt-title">🎙 AI 英语老师</div><div class="tt-status" id="tt-status">未连接</div></div>
      <button class="tt-icon" id="tt-gear" title="设置">⚙</button>
      <button class="tt-icon tt-hang" id="tt-hang" title="挂断">挂断</button>
      <button class="tt-icon" id="tt-close" title="收起">✕</button>
    </div>
    <div class="tt-focus" id="tt-focus"></div>
    <div class="tt-log" id="tt-log"></div>
    <div class="tt-hint" id="tt-hint"></div>
    <div class="tt-ctrl">
      <div class="tt-modes"><button id="tt-mode-open">自然对话</button><button id="tt-mode-ptt">按住说话</button></div>
      <button class="tt-main" id="tt-main" disabled>…</button>
    </div>
    <div class="tt-set">
      <label>访问口令（和 MOSS Live 扩展 / 手机 App 用的同一个，只保存在这台设备上）
        <input id="tt-pass" type="password" autocomplete="off" placeholder="填写访问口令" /></label>
      <div class="row">
        <label style="flex:1">声音<select id="tt-voice">${VOICES.map(v => `<option value="${v[0]}">${v[1]}</option>`).join('')}</select></label>
        <label style="flex:1">讲解详略<select id="tt-detail"><option value="short">简短</option><option value="mid">适中</option><option value="long">详细</option></select></label>
      </div>
      <button class="btn btn-primary" id="tt-save">保存</button>
    </div>`;
  document.body.appendChild(box);
  const $ = id => document.getElementById(id);
  const logEl = $('tt-log');

  function bubble(cls, text) {
    const el = document.createElement('div'); el.className = 'msg ' + cls; el.textContent = text || '';
    logEl.appendChild(el); logEl.scrollTop = logEl.scrollHeight;
    while (logEl.childElementCount > 40) logEl.firstChild.remove();
    return el;
  }
  function setText(el, t) { el.textContent = t; logEl.scrollTop = logEl.scrollHeight; }
  function setPhase(p, text) {
    S.phase = p;
    box.classList.toggle('idle', p === 'idle'); box.classList.toggle('connecting', p === 'connecting'); box.classList.toggle('live', p === 'live');
    $('tt-status').textContent = text || { idle: '未连接', connecting: '连接中…', live: '通话中 · 约 ¥0.15/分钟' }[p];
    refreshUI();
  }
  const speaking = () => { for (const r of S.runs.values()) if (r.pending > 0) return true; return false; };
  const micOpen = () => !S.muted && (prefs.mode === 'open' || S.pttDown || Date.now() < S.tailUntil);
  function refreshUI() {
    $('tt-mode-open').classList.toggle('on', prefs.mode === 'open');
    $('tt-mode-ptt').classList.toggle('on', prefs.mode === 'ptt');
    const main = $('tt-main'), hint = $('tt-hint');
    main.disabled = S.phase !== 'live';
    main.classList.toggle('muted', prefs.mode === 'open' && S.muted);
    main.classList.toggle('down', S.pttDown);
    if (S.phase === 'idle') { main.textContent = '📞 接通'; main.disabled = false; hint.textContent = ''; return; }
    if (S.phase === 'connecting') { main.textContent = '连接中…'; hint.textContent = ''; return; }
    if (prefs.mode === 'open') main.textContent = S.muted ? '🔇 已静音 · 点我开麦' : '🎤 麦克风开着 · 点我静音';
    else main.textContent = S.pttDown ? '在听…松开结束' : '按住说话';
    if (speaking()) hint.textContent = '老师正在讲 · 直接开口就能打断';
    else if (S.userSpeaking || S.pttDown) hint.textContent = '在听你说…';
    else hint.textContent = '直接问，比如：「讲一下这句」「这里怎么连读？」「这个词还能怎么用？」';
  }
  function showFocus() {
    const f = S.focus; const el = $('tt-focus');
    if (!f) { el.style.display = 'none'; return; }
    el.style.display = '';
    el.innerHTML = `正在看：<b>${f.label}</b> · ${escapeHtml(f.text).slice(0, 140)}`;
  }
  const escapeHtml = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- 课程上下文 ---------- */
  function lessonBrief() {
    const l = getLesson();
    const lines = l.transcript.map((t, i) => `第${i + 1}句 [${Math.round(t.time)}s] ${t.en} ｜ ${t.zh || ''}`).join('\n');
    const kws = l.keywords.map(k => `${k.word} ${k.ipa || ''}：${k.meaning}`).join('\n');
    return `今天的课：${l.day}《${l.show}》— ${l.title}\n\n逐句原文（英文｜中文）：\n${lines}\n\n本课核心关键词：\n${kws}`.slice(0, 9000);
  }
  function instructions() {
    const detail = { short: '回答简短：一两句话说完就停，学习者追问再展开。', mid: '回答适中：一般三四句话，讲清意思和最关键的一两个听力点就停。', long: '可以讲得充分一些，但要有条理，先说结论再展开。' }[prefs.detail] || '';
    return [
      '你是 DailyEar 里的英语听力老师，学习者是中文母语者，正在用美剧/电影的 1 分钟真实片段练英语听力。他戴着耳机，在手机或电脑上一边看课程一边用语音问你。',
      '程序会用【学习者正在看】告诉你他当前点开的句子或关键词。他说“这句”“这个词”“这里”时，指的就是最近一次【学习者正在看】里的内容。',
      '讲解一句话时：先用自然语速清楚地念一遍英文原句，再用中文讲意思；重点讲听力难点——连读、弱读、吞音、同化、重音和语调，以及为什么听起来和拼写不一样；有俚语或地道用法时顺带说明。',
      '讲解一个词或短语时：先念两遍（正常语速一遍、放慢一遍），再说中文意思和它在这句台词里的用法，最多再给一个生活中的简短例句。',
      '学习者如果用英语跟你说话或跟读，就用简单的英语回应，并温和地指出发音或用法上的问题，然后用中文补一句要点。',
      detail,
      '学习者一开口你就立刻停下来听，不要把没说完的话接着说完。说话口语化，不要念标点，不要说“好的，我来解释一下”这类开场白。',
      '下面是这节课的全部内容，作为背景资料：\n' + lessonBrief(),
    ].join('\n');
  }
  function focusText() {
    const f = S.focus; if (!f) return '';
    return `【学习者正在看】${f.label}\n${f.text}${f.extra ? '\n' + f.extra : ''}`.slice(0, 1900);
  }
  function sendFocus(force) {
    if (!S.live || !S.focus) return;
    const c = focusText();
    if (!force && c === S.lastFocusSent) return;
    S.lastFocusSent = c;
    send({ action: 'session.thinking.append', content: c, event_id: 'focus-' + Date.now() });
  }

  /* ---------- 入口：点「🎙 问 AI」 ---------- */
  window.askTutor = function (kind, idx, ev) {
    if (ev) { ev.stopPropagation(); ev.preventDefault(); }
    const l = getLesson();
    if (kind === 's') {
      const t = l.transcript[idx]; if (!t) return;
      S.focus = { label: `第 ${idx + 1} 句（${formatTime(t.time)}）`, text: t.en,
        extra: [t.zh && '中文：' + t.zh, t.note && '课程里的难点提示：' + t.note].filter(Boolean).join('\n') };
    } else {
      const k = l.keywords[idx]; if (!k) return;
      S.focus = { label: `关键词「${k.word}」`, text: `${k.word} ${k.ipa || ''}`,
        extra: [`意思：${k.meaning}`, k.example && `台词原句：${k.example}`].filter(Boolean).join('\n') };
    }
    try { stopWordLoop(); } catch (e) {}
    pauseLessonVideo();
    showFocus();
    box.classList.add('show');
    if (S.phase === 'idle') startCall();
    else sendFocus();
  };
  window.closeTutor = () => { hangup(); box.classList.remove('show'); };

  function pauseLessonVideo() {
    try { if (player && player.getPlayerState && player.getPlayerState() === YT.PlayerState.PLAYING) player.pauseVideo(); } catch (e) {}
  }

  /* ---------- 连接 ---------- */
  function send(o) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(o)); }
  function expect(action, ms) {
    return new Promise(res => { const t = setTimeout(() => { S.waiters.delete(action); res(null); }, ms); S.waiters.set(action, m => { clearTimeout(t); res(m); }); });
  }

  async function startCall() {
    if (S.phase !== 'idle') return;
    const pass = localStorage.getItem(PASS_KEY) || '';
    if (!pass) { openSettings(); bubble('sys', '第一次使用：请先填写访问口令并保存'); return; }
    // iOS 要求在点击当下创建并启动 AudioContext
    let ctx;
    try { ctx = S.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); ctx.resume(); }
    catch (e) { bubble('sys', '这个浏览器不支持实时语音'); return; }
    S.wantClose = false; S.retries = 0; S.busyTries = 0; S.sessionId = null; S.muted = false;
    setPhase('connecting');
    try { await setupAudio(); }
    catch (e) { bubble('sys', '无法打开麦克风：' + (e.message || e.name || e) + '。请在浏览器设置里允许这个网站使用麦克风。'); teardown(); return; }
    openSocket();
  }

  async function openSocket() {
    S.ws = null; S.live = false; S.attached = false;
    let ticket = '';
    try {
      const r = await fetch(TICKET_URL, { method: 'POST', headers: { 'X-App-Key': hex(localStorage.getItem(PASS_KEY) || '') } });
      if (r.status === 401) { if (!S.wantClose) onClosed({ code: 4401 }); return; }
      if (!r.ok) throw new Error('ticket ' + r.status);
      ticket = (await r.json()).t;
    } catch (e) { if (!S.wantClose) onClosed({ code: 4000, reason: '连不上中转服务' }); return; }
    if (S.wantClose) return;
    const ws = new WebSocket(WS_URL + '?t=' + encodeURIComponent(ticket));
    ws.binaryType = 'arraybuffer';
    S.ws = ws; S.lastRx = Date.now();
    ws.onopen = () => { const m = { action: 'attach_session' }; if (S.sessionId) m.session_id = S.sessionId; ws.send(JSON.stringify(m)); };
    ws.onmessage = e => { if (ws !== S.ws) return; S.lastRx = Date.now(); typeof e.data === 'string' ? onEvent(e.data) : onAudio(e.data); };
    ws.onclose = e => { if (ws === S.ws) onClosed(e); };
    ws.onerror = () => {};
    clearInterval(S.pingTimer);
    S.pingTimer = setInterval(() => {
      if (ws !== S.ws) return;
      if (Date.now() - S.lastRx > 12000) { S.ws = null; try { ws.close(); } catch (e) {} onClosed({ code: 4000, reason: '网络无响应' }); return; }
      send({ action: 'ping' });
    }, 5000);
  }

  function onClosed(e) {
    S.live = false; clearInterval(S.pingTimer); resetPlayback();
    if (S.wantClose) return;
    if (e.code === 4401) { bubble('sys', '访问口令不对，请在设置里重新填写。'); teardown(); openSettings(); return; }
    if (e.code === 4500) { bubble('sys', '中转服务没有配置 MOSS_API_KEY。'); teardown(); return; }
    if (S.sessionId && !S.attached) S.sessionId = null;
    if (e.code === 4429) {
      if (S.busyTries++ >= 10) { bubble('sys', '暂时连不上：同一账号同时只能有一个通话（扩展或手机 App 可能正在通话），也可能平台繁忙。'); teardown(); return; }
      setPhase('connecting', '通话名额被占用，等待中…');
      setTimeout(() => { if (!S.wantClose) openSocket(); }, 3000); return;
    }
    if (e.code === 1008 || S.retries >= 6) { bubble('sys', '连接已断开' + (e.reason ? '：' + e.reason : '') + '（' + e.code + '）'); teardown(); return; }
    const wait = Math.min(8000, 800 * 2 ** S.retries++);
    setPhase('connecting', '重新连接中…');
    setTimeout(() => { if (!S.wantClose) openSocket(); }, wait);
  }

  async function configure() {
    if (prefs.voice) { send({ action: 'change_voice', voice_name: prefs.voice }); await expect('voice_changed', 4000); }
    send({ action: 'session.update', session: { instructions: instructions(), tools: [] } });
    const r = await expect('session.updated', 6000);
    if (r && r.data && r.data.error) bubble('sys', '设置没有生效：' + r.data.error);
    let tz; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) {}
    if (tz) send({ action: 'client_context.update', context: { time_zone: tz } });
    send({ action: 'media.mode', binary_protocol: 'tagged-v1' });
    send({ action: 'mic_state', enabled: true });
    S.live = true; S.retries = 0; S.lastAct = Date.now();
    setPhase('live');
    S.lastFocusSent = '';
    sendFocus(true);
    if (!logEl.querySelector('.msg.me, .msg.ai')) bubble('sys', '接通了！直接开口问，比如「讲一下这句」');
    armIdle();
  }

  function hangup() { S.wantClose = true; if (S.ws) { try { S.ws.close(1000); } catch (e) {} } if (S.phase !== 'idle') bubble('sys', '通话已结束'); teardown(); }
  function teardown() {
    S.wantClose = true; S.live = false; clearInterval(S.pingTimer); clearTimeout(S.idleTimer); S.ws = null; resetPlayback();
    if (S.mic) { S.mic.getTracks().forEach(t => t.stop()); S.mic = null; }
    if (S.ctx) { S.ctx.close().catch(() => {}); S.ctx = null; }
    S.playNode = S.capNode = null;
    S.pttDown = false; S.userSpeaking = false; S.userEl = null; S.aiEls.clear();
    setPhase('idle');
  }
  function armIdle() {
    clearTimeout(S.idleTimer);
    S.idleTimer = setTimeout(() => {
      if (S.phase !== 'live') return;
      if (Date.now() - S.lastAct >= IDLE_HANGUP_MS && !speaking()) { bubble('sys', '两分钟没有说话，已自动挂断（节省费用）'); hangup(); }
      else armIdle();
    }, 15000);
  }

  /* ---------- 音频 ---------- */
  async function setupAudio() {
    const ctx = S.ctx;
    await Promise.race([ctx.resume(), sleep(3000)]);
    await ctx.audioWorklet.addModule('/moss-worklet.js');
    S.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
    if (!S.ctx) { S.mic.getTracks().forEach(t => t.stop()); throw new Error('已取消'); }
    const src = ctx.createMediaStreamSource(S.mic);
    S.inAn = ctx.createAnalyser(); S.inAn.fftSize = 512; src.connect(S.inAn);
    S.capNode = new AudioWorkletNode(ctx, 'moss-cap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    const sink = ctx.createGain(); sink.gain.value = 0;
    src.connect(S.capNode); S.capNode.connect(sink); sink.connect(ctx.destination);
    S.capNode.port.onmessage = e => sendMic(e.data);
    S.playNode = new AudioWorkletNode(ctx, 'moss-play', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    S.outAn = ctx.createAnalyser(); S.outAn.fftSize = 512;
    S.outGain = ctx.createGain();
    S.playNode.connect(S.outGain); S.outGain.connect(S.outAn); S.outAn.connect(ctx.destination);
    S.playNode.port.onmessage = e => onPlayMsg(e.data);
  }
  // 不说话时也照常发静音，保持实时节奏
  function sendMic(buf) {
    const ws = S.ws;
    if (!S.live || !ws || ws.readyState !== 1 || ws.bufferedAmount > 256000) return;
    const out = new Uint8Array(1 + buf.byteLength);
    if (micOpen()) out.set(new Uint8Array(buf), 1);
    ws.send(out);
  }
  function onAudio(buf) {
    const c = S.pendingCtx; S.pendingCtx = null;
    const run = c ? c.run_id : S.lastRun;
    if (!run || S.dead.has(run) || !S.playNode) return;
    const n = buf.byteLength >> 1, dv = new DataView(buf);
    let f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = dv.getInt16(i * 2, true) / 32768;
    const rate = S.ctx.sampleRate;
    if (rate !== DOWN_RATE && n > 1) {
      const m = Math.round(n * rate / DOWN_RATE), g = new Float32Array(m), k = (n - 1) / Math.max(1, m - 1);
      for (let i = 0; i < m; i++) { const x = i * k, a = Math.floor(x), b = Math.min(n - 1, a + 1); g[i] = f[a] + (f[b] - f[a]) * (x - a); }
      f = g;
    }
    const id = ++S.seq;
    S.chunks.set(id, c ? { run_id: c.run_id, turn_id: c.turn_id, chunk_id: c.chunk_id } : { run_id: run });
    let r = S.runs.get(run);
    if (!r) S.runs.set(run, r = { turn_id: c && c.turn_id, pending: 0, audioDone: false });
    r.pending++; S.lastRun = run; S.lastAct = Date.now();
    S.playNode.port.postMessage({ t: 'push', id, run, buf: f.buffer }, [f.buffer]);
    refreshUI();
  }
  function onPlayMsg(m) {
    if (m.t === 'done') {
      const c = S.chunks.get(m.id); if (!c) return;
      S.chunks.delete(m.id); S.lastAct = Date.now();
      if (c.chunk_id != null) send({ action: 'playback.chunk.completed', run_id: c.run_id, turn_id: c.turn_id, chunk_id: c.chunk_id });
      const r = S.runs.get(c.run_id); if (r) { r.pending--; finishRun(c.run_id); }
    } else if (m.t === 'cleared') {
      const w = S.clearing.get(m.tag); if (!w) return;
      S.clearing.delete(m.tag);
      send({ action: 'playback.stopped', run_id: w.run_id, turn_id: w.turn_id, played_audio_ms: Math.round(m.played / S.ctx.sampleRate * 1000) });
    }
  }
  function finishRun(run) {
    const r = S.runs.get(run);
    if (!r || !r.audioDone || r.pending > 0) { refreshUI(); return; }
    S.runs.delete(run);
    send({ action: 'playback.completed', run_id: run, turn_id: r.turn_id });
    refreshUI();
  }
  function stopRun(run, turn, report) {
    if (!run || S.dead.has(run)) return;
    S.dead.add(run); if (S.dead.size > 64) S.dead.delete(S.dead.values().next().value);
    const r = S.runs.get(run); S.runs.delete(run);
    for (const [id, c] of S.chunks) if (c.run_id === run) S.chunks.delete(id);
    if (S.pendingCtx && S.pendingCtx.run_id === run) S.pendingCtx = null;
    if (S.playNode) { const tag = ++S.tag; if (report) S.clearing.set(tag, { run_id: run, turn_id: turn || (r && r.turn_id) }); S.playNode.port.postMessage({ t: 'clear', run, tag }); }
    refreshUI();
  }
  const duck = on => { if (S.outGain && S.ctx) S.outGain.gain.setTargetAtTime(on ? 0.12 : 1, S.ctx.currentTime, 0.03); };
  const silenceNow = () => { for (const [run, r] of [...S.runs]) stopRun(run, r.turn_id, true); };
  function resetPlayback() {
    S.chunks.clear(); S.runs.clear(); S.clearing.clear(); S.pendingCtx = null; S.lastRun = null;
    for (const w of S.waiters.values()) w(null); S.waiters.clear();
    if (S.playNode) S.playNode.port.postMessage({ t: 'clear', run: null, tag: 0 });
  }

  /* ---------- 服务端事件 ---------- */
  function aiBubble(d) {
    const key = d.turn_id || d.run_id || '_';
    let el = S.aiEls.get(key);
    if (!el) { el = bubble('ai live'); S.aiEls.set(key, el); if (S.aiEls.size > 40) S.aiEls.delete(S.aiEls.keys().next().value); }
    return el;
  }
  function onEvent(raw) {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    const a = m.action, d = m.data || {};
    const w = S.waiters.get(a); if (w) { S.waiters.delete(a); w(m); }
    if (/^(input\.|output\.|response\.)/.test(a)) S.lastAct = Date.now();
    switch (a) {
      case 'session_attached': S.sessionId = d.session_id || S.sessionId; S.attached = true; S.busyTries = 0; configure(); break;
      case 'input.speech.started': S.userSpeaking = true; duck(true); pauseLessonVideo(); try { stopWordLoop(); } catch (e) {} refreshUI(); break;
      case 'input.speech.stopped': S.userSpeaking = false; duck(false); refreshUI(); break;
      case 'input.transcript.updated': if (!S.userEl) S.userEl = bubble('me live'); setText(S.userEl, d.text || ''); break;
      case 'input.transcript.done': {
        const el = S.userEl || bubble('me'); S.userEl = null;
        if (!d.text) { el.remove(); break; }
        setText(el, d.text); el.classList.remove('live'); if (d.turn != null) el.dataset.turn = d.turn;
        break;
      }
      case 'input.transcript.revised': { const el = [...logEl.querySelectorAll('.msg.me')].reverse().find(x => x.dataset.turn === String(d.turn)); if (el) setText(el, d.text || ''); break; }
      case 'output.transcript.updated': setText(aiBubble(d), d.text || ''); break;
      case 'output.transcript.done': { const el = aiBubble(d); setText(el, d.text || el.textContent); el.classList.remove('live'); break; }
      case 'response.audio.started':
        if (d.run_id && !S.runs.has(d.run_id) && !S.dead.has(d.run_id)) S.runs.set(d.run_id, { turn_id: d.turn_id, pending: 0, audioDone: false });
        pauseLessonVideo(); try { stopWordLoop(); } catch (e) {}
        break;
      case 'response.audio.context': S.pendingCtx = d; break;
      case 'response.audio.done': {
        let r = S.runs.get(d.run_id);
        if (!r && !S.dead.has(d.run_id)) S.runs.set(d.run_id, r = { turn_id: d.turn_id, pending: 0, audioDone: false });
        if (r) { r.audioDone = true; finishRun(d.run_id); }
        break;
      }
      case 'response.audio.stop': stopRun(d.run_id, d.turn_id, true); duck(false); break;
      case 'response.interrupted': {
        stopRun(d.run_id, d.turn_id, false);
        const el = S.aiEls.get(d.turn_id || d.run_id || '_');
        if (el) { if (d.text) setText(el, d.text); el.classList.remove('live'); }
        break;
      }
      case 'response.ended': {
        const el = S.aiEls.get(d.turn_id || d.run_id || '_');
        if (el) { el.classList.remove('live'); if (!el.textContent) el.remove(); }
        S.aiEls.delete('_');
        break;
      }
      case 'session.closing': if (d.reconnect === false) S.retries = 99; break;
      case 'error': {
        const er = d.error || {};
        if (er.code === 'unauthorized' || er.code === 'busy') break;
        bubble('sys', '出错：' + (er.message || er.code || '未知错误'));
        break;
      }
    }
  }

  /* ---------- 控件 ---------- */
  const main = $('tt-main');
  function pttSet(down) {
    if (S.phase !== 'live' || prefs.mode !== 'ptt' || down === S.pttDown) return;
    S.pttDown = down; S.lastAct = Date.now();
    if (!down) S.tailUntil = Date.now() + 350;
    if (down) { silenceNow(); pauseLessonVideo(); }
    refreshUI();
  }
  main.addEventListener('click', () => {
    if (S.phase === 'idle') { startCall(); return; }
    if (S.phase === 'live' && prefs.mode === 'open') { S.muted = !S.muted; refreshUI(); }
  });
  main.addEventListener('pointerdown', e => { if (prefs.mode === 'ptt') { e.preventDefault(); try { main.setPointerCapture(e.pointerId); } catch (x) {} pttSet(true); } });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) main.addEventListener(ev, () => pttSet(false));
  main.addEventListener('contextmenu', e => e.preventDefault());
  $('tt-mode-open').onclick = () => { prefs.mode = 'open'; S.muted = false; savePrefs(); refreshUI(); };
  $('tt-mode-ptt').onclick = () => { prefs.mode = 'ptt'; S.pttDown = false; savePrefs(); refreshUI(); };
  $('tt-hang').onclick = () => hangup();
  $('tt-close').onclick = () => window.closeTutor();
  function openSettings() {
    $('tt-pass').value = localStorage.getItem(PASS_KEY) || '';
    $('tt-voice').value = prefs.voice; $('tt-detail').value = prefs.detail;
    box.classList.add('show', 'setting');
  }
  $('tt-gear').onclick = () => box.classList.contains('setting') ? box.classList.remove('setting') : openSettings();
  $('tt-save').onclick = () => {
    const p = $('tt-pass').value.trim();
    if (p) localStorage.setItem(PASS_KEY, p); else localStorage.removeItem(PASS_KEY);
    const voiceChanged = prefs.voice !== $('tt-voice').value, detailChanged = prefs.detail !== $('tt-detail').value;
    prefs.voice = $('tt-voice').value; prefs.detail = $('tt-detail').value; savePrefs();
    box.classList.remove('setting');
    if (S.phase === 'live' && (voiceChanged || detailChanged)) { bubble('sys', '设置已保存，下次接通时生效'); }
    else if (S.phase === 'idle' && p && S.focus) startCall();
  };

  // 切换课程：通话中就把新课内容交给老师
  window.tutorLessonChanged = () => {
    S.focus = null; showFocus();
    if (S.live) { send({ action: 'session.update', session: { instructions: instructions(), tools: [] } }); bubble('sys', '已切换到 ' + getLesson().day); }
  };

  // 切到后台就挂断，避免继续计费
  document.addEventListener('visibilitychange', () => { if (document.hidden && S.phase !== 'idle') hangup(); });

  // 音量光球
  const lvBuf = new Uint8Array(512); let lv = 0;
  const level = an => { an.getByteTimeDomainData(lvBuf); let s = 0; for (let i = 0; i < lvBuf.length; i++) { const x = (lvBuf[i] - 128) / 128; s += x * x; } return Math.min(1, Math.sqrt(s / lvBuf.length) * 4.5); };
  (function tick() {
    let t = 0;
    if (S.phase === 'live' && S.outAn) t = speaking() ? level(S.outAn) : (micOpen() ? level(S.inAn) * .8 : 0);
    lv += (t - lv) * .35; box.style.setProperty('--lvl', lv.toFixed(3));
    requestAnimationFrame(tick);
  })();

  showFocus(); refreshUI();
})();
