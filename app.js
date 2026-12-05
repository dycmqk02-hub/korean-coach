/* Korean Coach PC — 앱 로직 (Vanilla JS, 라이브러리 없음)
 * 대화·교정·퀴즈·발음 평가: Google Gemini API (사용자 API 키, 브라우저에서 직접 호출)
 * 듣기/말하기: 브라우저 음성 인식(Web Speech API, en-US) + 음성 합성(en-US)
 * 저장: 이 브라우저의 localStorage
 */
'use strict';

/* ───────────────────────── 저장소 ───────────────────────── */
const STORE_KEY = 'kc_pc_v1';
const DEFAULT_SETTINGS = {
  apiKey: '',
  textModel: 'gemini-3.8-flash',
  liteModel: 'gemini-3.5-flash-lite',
  voiceURI: '',
  rate: 0.95,
  level: 'beginner',
  convMin: 15, fixMin: 10, quizMin: 5,
  profile: ''
};
// 예전 버전을 쓰던 사용자(회계사)의 프로필 — 업데이트할 때 한 번만 옮겨 저장
const LEGACY_PROFILE = '회계감사, 전산감사(IT 감사·ITGC), 품질관리를 하는 한국인 회계사(CPA)';

const DB = {
  data: null,
  load() {
    const raw = localStorage.getItem(STORE_KEY);
    this.existed = raw !== null; // 이 브라우저에서 예전에 쓴 적이 있는지
    try { this.data = JSON.parse(raw) || {}; } catch { this.data = {}; }
    this.data.settings = Object.assign({}, DEFAULT_SETTINGS, this.data.settings || {});
    this.data.sessions = this.data.sessions || [];
    this.data.meta = this.data.meta || {};
    return this.data;
  },
  save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.data)); }
    catch (e) { toast('Could not save to browser storage: ' + e.message); }
  },
  get settings() { return this.data.settings; },
  get sessions() { return this.data.sessions; }
};
DB.load();

/* ───────────────────────── 유틸 ───────────────────────── */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Number(n) || 0));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');
const fmtTime = s => `${pad(Math.floor(Math.max(0, s) / 60))}:${pad(Math.max(0, s) % 60)}`;
const levelOf = id => LEVELS.find(l => l.id === id);
const catOf = id => CATEGORIES.find(c => c.id === id);
const chapterOf = id => CHAPTERS.find(c => c.id === id);
const fmtDate = iso => { const d = new Date(iso); return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
const fmtClock = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/* ───────────────────────── 학습자 프로필(직업·업무 분야) ───────────────────────── */
const profileText = () => (DB.settings.profile || '').trim();
// 맞춤 챕터 종류: 'work'(직장인) 또는 'academic'(대학생)
const bizKind = () => (hasBizRaw() && DB.data.bizCustom.kind) || 'work';
function hasBizRaw() { return !!(profileText() && DB.data.bizCustom && DB.data.bizCustom.profile === profileText()); }
const isAcademic = () => hasBizRaw() && bizKind() === 'academic';
const learnerDesc = () => !profileText() ? 'an adult non-native learner of Korean'
  : isAcademic() ? `an adult non-native learner of Korean who is a university student. Details written by the learner: ${profileText()}`
  : `an adult non-native learner of Korean who works in Korea or with Korean partners. Job / field written by the learner: ${profileText()}`;
// 지금 프로필로 만든 Business 챕터가 있는지
const hasBiz = () => hasBizRaw();
const bizVer = () => hasBiz() ? DB.data.bizCustom.ver : -1;

function applyProfile() {
  const custom = hasBiz() ? DB.data.bizCustom : null;
  CHAPTERS.filter(c => c.category === 'business').forEach(c => {
    const row = custom ? custom.rows[c.number - 1] : null;
    c.title = row ? row[['beginner', 'intermediate', 'advanced'].indexOf(c.level)] : `Chapter ${c.number}`;
    c.area = row ? row[3] : '';
    c.locked = !row;
  });
  const bc = catOf('business');
  const academic = custom && custom.kind === 'academic';
  bc.name = academic ? 'Academic Korean' : 'Business Korean';
  bc.ko = academic ? '학업' : '비즈니스';
  bc.dsc = custom
    ? `${academic ? 'For your major' : 'For your job'}: ${profileText()}`
    : 'Describe your job in Settings to get 20 chapters made for you';
}

function bizLockedHtml() {
  return `<h2 id="modal-title" style="font-size:22px">Business · Academic Korean</h2>
    <p class="notice" style="margin-top:14px">This course is built for your own job (or your major if you are a university student). Go to Settings › My job or field, describe what you do, and press <strong>Save and build my chapters</strong>.</p>
    <div class="btn-row" style="margin-top:14px"><a class="btn btn-primary" href="#/settings" data-close>Go to Settings</a><button type="button" class="btn" data-close>Close</button></div>`;
}

/* 초·중·고등학생인지 단어로 먼저 검사 (Gemini 판단과 별도로 항상 적용) */
function looksUnder18(text) {
  const t = String(text).toLowerCase().replace(/\s+/g, ' ');
  // 교사·학부모·강사처럼 학생을 가르치거나 돌보는 어른은 제외
  if (/(교사|선생|교직|학부모|부모|엄마|아빠|강사|과외|튜터|teacher|parent|tutor|instructor|mom|dad)/.test(t)) return false;
  const patterns = [
    /초등학생|중학생|고등학생|초딩|중딩|고딩|예비\s?중|예비\s?고/,
    /(초등|중|고등)학교\s?[1-6]\s?학년/,
    /(초|중|고)\s?[1-6](학년)?(\s|,|$|이|생)/,
    /(초|중|고)등\s?[1-6]/,
    /elementary (school )?student|middle school(er| student)|high school(er| student)|junior high|(\d{1,2})(th|st|nd|rd) grader|grade \d{1,2} student|freshman in high school|\bteen(?:ager)?s?\b|\bteenaged?\b/
  ];
  return patterns.some(re => re.test(t)) || ageUnder18(t);
}

/* 나이를 적은 경우: 0~17세(살)이면 차단. 예) 14살, 만 14세, 열네 살, 14 years old, age 14 */
function ageUnder18(t) {
  // 17세기(century), 2세 경영인, 세대 같은 말은 나이가 아님
  const s = t.replace(/\d+\s?세기|\d+\s?세\s?경영|\d+\s?세대/g, ' ');
  const nums = [];
  let m;
  const reKo = /(?:만\s?)?(\d{1,3})\s?(?:살|세)(?!트|기|대|금)/g;              // 14살, 만 14세
  while ((m = reKo.exec(s))) nums.push(+m[1]);
  const reEn = /\b(\d{1,3})[\s-]?(?:years?|yrs?)[\s-]?old\b|\b(\d{1,3})\s?(?:y\/o|yo)\b|\bage[ds]?\s?:?\s?(\d{1,3})\b|\bi'?\s?a?m\s(\d{1,3})\b(?!\s?(?:years? (?:of|in)|yrs? of|months?|weeks?|days?|hours?|%))/g;
  while ((m = reEn.exec(s))) nums.push(+(m[1] || m[2] || m[3] || m[4]));
  // 순우리말 나이: 한 살 ~ 열일곱 살
  const native = { '한': 1, '두': 2, '세': 3, '네': 4, '다섯': 5, '여섯': 6, '일곱': 7, '여덟': 8, '아홉': 9, '열': 10, '열한': 11, '열두': 12, '열세': 13, '열네': 14, '열다섯': 15, '열여섯': 16, '열일곱': 17 };
  const reNat = /(열한|열두|열세|열네|열다섯|열여섯|열일곱|다섯|여섯|일곱|여덟|아홉|한|두|세|네|열)\s?살(?!림|균|충|생|코|처분|사)/g;
  while ((m = reNat.exec(s))) nums.push(native[m[1]]);
  // 영어로 쓴 나이: zero ~ seventeen years old
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen'];
  const reW = new RegExp(`\\b(${words.join('|')})[\\s-]?(?:years?[\\s-]?old|y\\/o)\\b|\\bi'?\\s?a?m\\s(${words.join('|')})\\b`, 'g');
  while ((m = reW.exec(s))) nums.push(words.indexOf(m[1] || m[2]));
  if (/미성년|under\s?18|minor\b/.test(s)) return true;
  return nums.some(n => n >= 0 && n <= 17);
}

async function buildBizChapters() {
  if (!profileText()) throw new Error('Please describe your job or field first.');
  if (looksUnder18(profileText())) throw new Error('This app is for adults 18 and over. Courses for school students are not available.');
  // 1) 입력 내용이 직장인인지, 대학생인지, 18세 미만 학생인지 판단
  const k = await gemini({
    model: DB.settings.liteModel, json: true, temperature: 0,
    contents: [userMsg(
`Classify this learner description (may be in Korean): "${profileText()}"
Return JSON only: {"type":"worker" | "university_student" | "under_18_student", "major":"major in English if a university student, else empty"}
university_student includes college, graduate school and community college students. under_18_student means elementary, middle or high school students, or anyone whose stated age is 0-17 (for example "14살", "만 15세", "16 years old"). Teachers, tutors and parents of students are "worker".`)]
  });
  const type = String(k.type || 'worker');
  if (type === 'under_18_student') throw new Error('This app is for adults 18 and over. Courses for school students are not available.');
  const academic = type === 'university_student';
  const plan = academic
    ? `Design 20 Academic Korean speaking chapters for this university student who is learning Korean.
Learner: an adult non-native learner of Korean. Details: ${profileText()}${k.major ? `. Major: ${k.major}` : ''}
The chapters must be realistic situations at a university in Korea, spoken in Korean, tailored to this major.
Cover, in this order: introducing yourself in class (1), group-project video meetings on Zoom or Teams from scheduling to wrap-up (2-5), asking a teammate to do something by chat or email and checking it was done (6-7), office hours with a professor (8), emailing a professor or TA (9), the core academic work of this major such as lectures, labs, seminars, readings, papers and data (10-16, the most major-specific part), academic integrity, peer review and feedback (17-18), presenting a final project (19), an internship or job interview related to this major (20).`
    : `Design 20 Business Korean speaking chapters for this learner of Korean.
Learner: ${learnerDesc()}
The chapters must be realistic, everyday situations of THIS job in a Korean workplace or with Korean partners, spoken in Korean (use proper honorifics).
Cover, in this order: introductions (1), video meetings on Teams or Zoom from invite to wrap-up (2-5), asking a coworker to do something by email or chat and checking it was done (6-7), reporting to a manager (8), requests to clients, customers or other teams (9), the core tasks of this job (10-16, the most job-specific part), quality, compliance or review (17-18), presenting results (19), helping or managing a team member (20).`;
  // 2) 챕터 20개 만들기
  const r = await gemini({
    model: DB.settings.textModel, json: true, temperature: 0.7, timeoutMs: 60000,
    contents: [userMsg(
`${plan}
For each chapter write three titles on the same theme: Beginner (CEFR A2, simple), Intermediate (B1-B2), Advanced (C1, harder situation). Each title max 10 words, in English.
Also give a short Korean label for the area (2-6 Korean characters).
Return JSON only: {"chapters":[{"area_ko":"","beginner":"","intermediate":"","advanced":""}]} with exactly 20 items.`)]
  });
  const rows = (r.chapters || []).slice(0, 20).map(c => [c.beginner, c.intermediate, c.advanced, c.area_ko].map(x => String(x || '').trim()));
  if (rows.length < 20 || rows.some(x => !x[0] || !x[1] || !x[2])) throw new Error('Could not build all 20 chapters. Please press the button again.');
  DB.data.bizCounter = (DB.data.bizCounter || 0) + 1;
  DB.data.bizCustom = { profile: profileText(), kind: academic ? 'academic' : 'work', rows, ver: DB.data.bizCounter, createdAt: new Date().toISOString() };
  // 프로필이 바뀌면 챕터 자료를 다시 만들도록 캐시를 지움
  DB.data.meta = {};
  DB.save();
  applyProfile();
  return academic;
}

function bestScore(chapterId) {
  const isBiz = /-business-/.test(chapterId);
  const s = DB.sessions.filter(x => x.chapterId === chapterId && (!isBiz || (x.biz || 0) === bizVer()));
  return s.length ? Math.max(...s.map(x => x.total)) : null;
}

/* ───────────────────────── Gemini ───────────────────────── */
class QuotaError extends Error {}

/* 서버가 바쁠 때(503·500) 잠깐 기다렸다가 자동으로 다시 시도하고,
 * 그래도 안 되면 다른 모델로 한 번 더 시도 */
class BusyError extends Error {}
const busyUntil = {}; // 바빴던 모델은 5분 동안 건너뜀
let onGeminiWait = null; // 재시도 중임을 화면에 알리는 함수
async function gemini(opts) {
  const waits = [1000, 2500];
  const tryModel = async model => {
    for (let i = 0; ; i++) {
      try { return await geminiOnce({ ...opts, model }); }
      catch (e) {
        if (!(e instanceof BusyError) || e.timeout || i >= waits.length) throw e;
        onGeminiWait && onGeminiWait(`Server busy, retrying (${i + 2}/${waits.length + 1})`);
        await sleep(waits[i]);
      }
    }
  };
  const backup = opts.model === DB.settings.textModel ? DB.settings.liteModel : DB.settings.textModel;
  const canBackup = backup && backup !== opts.model;
  // 최근에 바빴던 모델이면 바로 대체 모델부터
  if (canBackup && (busyUntil[opts.model] || 0) > Date.now()) {
    try { return await tryModel(backup); } catch { /* 원래 모델로 다시 */ }
  }
  try { return await tryModel(opts.model); }
  catch (e) {
    if (e instanceof BusyError && canBackup) {
      busyUntil[opts.model] = Date.now() + 5 * 60 * 1000;
      onGeminiWait && onGeminiWait(`Trying ${backup} instead`);
      try { return await tryModel(backup); } catch { /* 아래에서 원래 오류를 알림 */ }
    }
    throw e;
  }
}

/* 연결 테스트용: 지정한 모델만, 바쁘면 몇 번 재시도(다른 모델로 바꾸지 않음) */
async function geminiOnceRetry(model) {
  const waits = [1500, 4000];
  for (let i = 0; ; i++) {
    try { return await geminiOnce({ model, contents: [userMsg('Reply with exactly: OK')], temperature: 0 }); }
    catch (e) { if (!(e instanceof BusyError) || i >= waits.length) throw e; await sleep(waits[i]); }
  }
}

async function geminiOnce({ model, contents, system, json = false, temperature = 0.7, timeoutMs = 25000, search = false }) {
  const key = DB.settings.apiKey.trim();
  if (!key) throw new Error('Please add your Gemini API key in Settings first.');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    contents,
    // 검색을 켜면 JSON 형식 강제는 쓰지 않고, 글에서 JSON을 꺼내 읽음
    generationConfig: { temperature, ...(json && !search ? { responseMimeType: 'application/json' } : {}) }
  };
  if (search) body.tools = [{ google_search: {} }];
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  let res;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: ctl.signal
      });
    } finally { clearTimeout(timer); }
  } catch (e) {
    if (e.name === 'AbortError') throw Object.assign(new BusyError(`Gemini (${model}) did not answer within ${Math.round(timeoutMs / 1000)} seconds. The server seems busy.`), { timeout: true });
    throw new Error('Please check your internet connection. (' + e.message + ')');
  }
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).error?.message || ''; } catch { /* ignore */ }
    if (res.status === 429) throw new QuotaError('You have reached today\'s free limit. It resets at midnight Pacific time.');
    if (res.status === 503 || res.status === 500 || res.status === 502 || res.status === 504)
      throw new BusyError(`Gemini (${model}) is busy right now. Your key is fine. Please try again in 1–2 minutes.`);
    if (res.status === 404) throw new Error(`Model "${model}" was not found. Check the model name in Settings.`);
    if (res.status === 400 && /API key/i.test(msg)) throw new Error('Your API key is not valid. Please check it in Settings.');
    throw new Error(`Gemini error ${res.status}: ${msg}`);
  }
  const data = await res.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
  if (!text) throw new Error('Gemini sent an empty reply. Please try again.');
  if (search) {
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    let parsed;
    try { parsed = JSON.parse(text.slice(a, b + 1)); }
    catch { throw new Error('Could not read the news search results. Please try again.'); }
    return { data: parsed, grounding: data.candidates?.[0]?.groundingMetadata || null };
  }
  if (!json) return text;
  try {
    return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    throw new Error('Could not read Gemini\'s reply. Please try again.');
  }
}
const userMsg = text => ({ role: 'user', parts: [{ text }] });

/* ───────────────────────── 음성: 듣기/말하기/녹음 ───────────────────────── */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

let voices = [];
function loadVoices() {
  voices = (window.speechSynthesis?.getVoices() || []).filter(v => /^ko[-_]KR/i.test(v.lang));
}
if ('speechSynthesis' in window) {
  loadVoices();
  speechSynthesis.onvoiceschanged = () => {
    const before = voices.length;
    loadVoices();
    if (!before && voices.length && location.hash.startsWith('#/settings')) viewSettings($('#view'));
  };
}
function pickVoice() {
  const want = DB.settings.voiceURI;
  return voices.find(v => v.voiceURI === want)
    || voices.find(v => /Google 한국의|Google Korean/i.test(v.name))
    || voices.find(v => /SunHi|InJoon|Hyunsu|Natural/i.test(v.name))
    || voices[0] || null;
}
function speak(text) {
  return new Promise(resolve => {
    if (!('speechSynthesis' in window) || !text) return resolve();
    speechSynthesis.cancel();
    // 괄호 속 영어 뜻(예: 그렇군요 (I see))은 읽지 않음
    const u = new SpeechSynthesisUtterance(String(text).replace(/\s*\([^)]*[A-Za-z][^)]*\)/g, ''));
    u.lang = 'ko-KR';
    const v = pickVoice(); if (v) u.voice = v;
    u.rate = Number(DB.settings.rate) || 1;
    u.onend = u.onerror = () => resolve();
    speechSynthesis.speak(u);
  });
}
const stopSpeaking = () => { if ('speechSynthesis' in window) speechSynthesis.cancel(); };

class Listener {
  constructor() { this.active = false; }
  start(onInterim) {
    if (!SR) throw new Error('This browser does not support speech recognition. Please use Chrome or Edge.');
    stopSpeaking();
    this.final = ''; this.error = null; this.active = true;
    const r = new SR();
    r.lang = 'ko-KR'; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
    r.onresult = e => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) this.final += t + ' '; else interim += t;
      }
      onInterim && onInterim((this.final + interim).trim());
    };
    r.onerror = e => { this.error = e.error; };
    this.done = new Promise(res => { r.onend = () => { this.active = false; res(this.final.trim()); }; });
    this.r = r;
    r.start();
    return this.done;
  }
  stop() { if (this.r && this.active) this.r.stop(); return this.done || Promise.resolve(''); }
  abort() { if (this.r) { try { this.r.abort(); } catch { /* ignore */ } } this.active = false; }
}

class Recorder {
  async start() {
    stopSpeaking();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.chunks = [];
    this.rec = new MediaRecorder(this.stream);
    this.rec.ondataavailable = e => { if (e.data.size) this.chunks.push(e.data); };
    this.stopped = new Promise(res => { this.rec.onstop = res; });
    this.rec.start();
  }
  async stop() {
    if (!this.rec) return null;
    this.rec.stop();
    await this.stopped;
    this.stream.getTracks().forEach(t => t.stop());
    const blob = new Blob(this.chunks, { type: this.rec.mimeType || 'audio/webm' });
    return blobToWavBase64(blob);
  }
}

/* 녹음(webm)을 16 kHz 모노 WAV로 바꿔 base64로 — Gemini 오디오 입력용 */
async function blobToWavBase64(blob) {
  const ab = await blob.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const decoded = await ctx.decodeAudioData(ab);
  ctx.close();
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const src = off.createBufferSource();
  src.buffer = decoded; src.connect(off.destination); src.start();
  const out = await off.startRendering();
  const pcm = out.getChannelData(0);
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return { base64: btoa(bin), seconds: decoded.duration };
}

/* ───────────────────────── 타이머 ───────────────────────── */
class Countdown {
  constructor(sec, onTick, onEnd) { this.left = sec; this.onTick = onTick; this.onEnd = onEnd; this.paused = false; }
  start() {
    this.onTick(this.left);
    this.id = setInterval(() => {
      if (this.paused) return;
      this.left--; this.onTick(this.left);
      if (this.left <= 0) { this.stop(); this.onEnd && this.onEnd(); }
    }, 1000);
  }
  toggle() { this.paused = !this.paused; return this.paused; }
  stop() { clearInterval(this.id); }
}

/* ───────────────────────── 모달 ───────────────────────── */
function openModal(html) {
  $('#modal-body').innerHTML = html;
  $('#modal').hidden = false;
  document.body.style.overflow = 'hidden';
  const f = $('#modal-body button, #modal-body a'); if (f) f.focus();
}
function closeModal() {
  $('#modal').hidden = true;
  document.body.style.overflow = '';
  stopSpeaking();
}
document.addEventListener('click', e => { if (e.target.closest('[data-close]')) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

/* ───────────────────────── 라우터 ───────────────────────── */
let S = null; // 진행 중인 세션
const routes = { home: viewHome, learn: viewLearn, score: viewScore, settings: viewSettings, session: viewSession, result: viewResult };

function navigate() {
  const route = (location.hash.replace(/^#\//, '') || 'home').split('/')[0];
  if (S && S.active && route !== 'session' && route !== 'result') {
    if (!confirm('Leave this session? Your progress will not be saved.')) {
      history.replaceState(null, '', '#/session');
      return;
    }
    endSession();
  }
  $$('.main-nav a').forEach(a => a.classList.toggle('active', a.dataset.nav === route));
  const fn = routes[route] || viewHome;
  fn($('#view'));
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', navigate);

/* ───────────────────────── 오늘의 뉴스 (Gemini + Google 검색) ───────────────────────── */
// 우선 언론사(사용자 지정). 같은 기사면 정치적으로 중립에 가까운 곳을 고르도록 Gemini에 지시
const NEWS_OUTLETS = [
  { name: 'Yonhap News', domains: ['yna.co.kr', 'yonhapnews'] },
  { name: 'KBS News', domains: ['kbs.co.kr'] },
  { name: 'MBC News', domains: ['imbc.com'] },
  { name: 'SBS News', domains: ['sbs.co.kr'] },
  { name: 'YTN', domains: ['ytn.co.kr'] },
  { name: 'Korea JoongAng Daily', domains: ['koreajoongangdaily.joins.com', 'joongangdaily'] },
  { name: 'JoongAng Ilbo', domains: ['joongang.co.kr'] },
  { name: 'Dong-A Ilbo', domains: ['donga.com'] },
  { name: 'The Hankyoreh', domains: ['hani.co.kr'] },
  { name: 'Kyunghyang Shinmun', domains: ['khan.co.kr'] },
  { name: 'Hankook Ilbo', domains: ['hankookilbo.com'] }
];
const NEWS_BACKUP = []; // 보조 언론사 없음 — 모두 1순위
const localDay = iso => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const newsToday = () => (DB.data.news && DB.data.news.date === todayKey() && DB.data.news.items.length) ? DB.data.news : null;
let newsLoading = null;
const SHORT_OUTLET = { 'Yonhap News': 'Yonhap', 'KBS News': 'KBS', 'MBC News': 'MBC', 'SBS News': 'SBS', 'Korea JoongAng Daily': 'JoongAng Daily', 'JoongAng Ilbo': 'JoongAng', 'Dong-A Ilbo': 'Dong-A', 'The Hankyoreh': 'Hankyoreh', 'Kyunghyang Shinmun': 'Kyunghyang', 'Hankook Ilbo': 'Hankook' };
const shortOutlet = o => SHORT_OUTLET[o] || o;

function applyNews() {
  const n = newsToday();
  CHAPTERS.filter(c => c.news).forEach(c => {
    const it = n ? n.items[c.number - 1] : null;
    c.newsItem = it || null;
    c.title = it ? it.headline : `Today's News #${c.number}`;
  });
}

function linkFor(outlet, chunks) {
  const all = [...NEWS_OUTLETS, ...NEWS_BACKUP];
  const o = all.find(x => x.name.toLowerCase() === String(outlet).toLowerCase())
    || all.find(x => String(outlet).toLowerCase().includes(x.name.toLowerCase().replace(/^the /, '').split(' ')[0]));
  if (!o) return null;
  const hit = (chunks || []).find(c => c.web && o.domains.some(d => (c.web.title || '').toLowerCase().includes(d) || (c.web.uri || '').toLowerCase().includes(d)));
  return hit ? hit.web.uri : null;
}

async function loadNews(force = false) {
  if (!force && newsToday()) return newsToday();
  if (newsLoading) return newsLoading;
  newsLoading = (async () => {
    const r = await gemini({
      model: DB.settings.textModel, search: true, temperature: 1, timeoutMs: 90000,
      contents: [userMsg(
`Use Google Search to find the 3 most important news stories in South Korea published in the last 24 hours, for foreigners learning Korean. Today is ${todayKey()} (Korea time).
Source rules:
1. Take stories from these Korean outlets: ${NEWS_OUTLETS.map(o => o.name).join(', ')}. Only if fewer than 3 stories can be found from them, you may use another major Korean news organization.
2. When several outlets cover the same story, list it once, credited to the news agency (Yonhap News) or a public broadcaster (KBS, MBC) if they covered it; otherwise to the outlet with the most straight, factual report. Do not use opinion columns, editorials or analysis pieces.
Topics: include at least 1 story on the economy, business or technology; for the others pick different topics (society, culture, sports, science, lifestyle, politics/policy). Avoid stories centered on graphic violence.
Write every headline and summary in your own words. Do not copy sentences from the articles. Keep the summaries factual and balanced.
Return only JSON, no other text:
{"items":[{"headline":"short headline in easy Korean (max 25 characters)","headline_en":"the same headline in English","outlet":"outlet name exactly as written above","topic":"Economy|Business|Technology|Society|Culture|Sports|Science|Lifestyle|Politics|World","summary":"3 short, easy Korean sentences (해요체 or plain news style) that an intermediate learner can read","summary_en":"English translation of the summary","key_words":[{"en":"a useful Korean word or phrase from the story","ko":"its English meaning as used in this story"}] (exactly 5),"published":"YYYY-MM-DD"}]}
Order the items by importance.`)]
    });
    const chunks = r.grounding?.groundingChunks || [];
    const items = (r.data.items || []).slice(0, 3).map(it => ({
      headline: String(it.headline || '').trim(),
      outlet: String(it.outlet || '').trim(),
      topic: String(it.topic || '').trim(),
      summary: String(it.summary || '').trim(),
      headline_en: String(it.headline_en || '').trim(),
      summary_en: String(it.summary_en || '').trim(),
      key_words: (it.key_words || []).slice(0, 5).map(k => typeof k === 'string' ? { en: k, ko: '' } : { en: String(k.en || ''), ko: String(k.ko || '') }).filter(k => k.en),
      published: String(it.published || ''),
      url: linkFor(it.outlet, chunks)
    })).filter(it => it.headline && it.summary);
    if (!items.length) throw new Error('Could not find today\'s news. Please try again later.');
    DB.data.news = {
      date: todayKey(), fetchedAt: new Date().toISOString(), items,
      entryHtml: r.grounding?.searchEntryPoint?.renderedContent || ''
    };
    // 오늘 뉴스가 바뀌면 이전 뉴스 챕터 자료는 지움
    Object.keys(DB.data.meta).filter(k => k.includes('@')).forEach(k => { if (!k.endsWith('@' + todayKey()) || force) delete DB.data.meta[k]; });
    DB.save();
    applyNews();
    // 홈 화면이 열려 있으면 뉴스 칸도 새로 그림
    const box = $('#news-box');
    if (box) { box.innerHTML = newsSectionHtml(); bindCommon(box); bindNews(box, () => viewHome($('#view'))); }
    return DB.data.news;
  })();
  try { return await newsLoading; } finally { newsLoading = null; }
}

// Google 검색 기능을 쓸 때 함께 보여줘야 하는 '검색 제안' 영역
function entryFrame() {
  const n = newsToday();
  if (!n || !n.entryHtml) return '';
  const doc = `<base target="_blank"><style>body{margin:0}</style>${n.entryHtml}`;
  return `<iframe class="g-entry" title="Google Search suggestions" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc="${esc(doc)}"></iframe>`;
}

function newsSectionHtml() {
  const n = newsToday();
  if (!n) {
    return `<div class="card">
      <p style="margin:0 0 12px">Gemini uses Google Search to pick today's 3 top stories from major Korean news outlets (Yonhap, KBS, MBC, SBS, YTN, Korea JoongAng Daily and leading newspapers). When several cover the same story, it uses the news agency or a public broadcaster first.</p>
      <div class="btn-row"><button type="button" class="btn btn-primary" id="news-load">Load today's news</button></div>
      <p class="small muted" style="margin:10px 0 0">It searches once a day and saves the result. This can take about a minute.</p>
    </div>`;
  }
  const lv = DB.settings.level;
  const fetched = new Date(n.fetchedAt);
  return `<div class="grid-3">${n.items.slice(0, 3).map((it, i) => `
      <button type="button" class="card c-card" data-preview="${lv}-small-${i + 1}">
        <span class="c-top"><span class="c-ko">${esc(it.outlet)}</span><span class="tag hot">${esc(it.topic || 'NEWS')}</span></span>
        <span class="c-name" style="font-size:17px">${esc(it.headline)}</span>
        <span class="c-dsc">${esc(it.summary.split('. ')[0])}.</span>
      </button>`).join('')}</div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:10px;flex-wrap:wrap">
      <span class="small muted">Found with Google Search · as of ${fmtClock(fetched).slice(0, 5)} · also in Small Talk 1–3</span>
      <button type="button" class="btn btn-sm" id="news-refresh">Reload</button>
    </div>
    ${entryFrame()}`;
}

function bindNews(root, after) {
  const go = async (btn, force) => {
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Searching the news…';
    try { await loadNews(force); toast('Today\'s news is ready.'); }
    catch (e) { toast(e.message, 6000); }
    after();
  };
  const l = $('#news-load', root); if (l) l.addEventListener('click', () => go(l, false));
  const r = $('#news-refresh', root); if (r) r.addEventListener('click', () => go(r, true));
}

/* ───────────────────────── 홈 ───────────────────────── */
function recommendChapter() {
  const last = DB.sessions[DB.sessions.length - 1];
  const level = last ? last.level : DB.settings.level;
  const cat = last ? last.category : 'daily';
  const order = [cat, ...CATEGORIES.map(c => c.id).filter(c => c !== cat)];
  for (const c of order) {
    const ch = CHAPTERS.find(x => x.level === level && x.category === c && !x.news && !x.locked && bestScore(x.id) === null);
    if (ch) return ch;
  }
  return CHAPTERS.find(x => x.level === level && !x.news && !x.locked);
}

function avg(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }

function viewHome(root) {
  const rec = recommendChapter();
  const last = DB.sessions[DB.sessions.length - 1];
  const last7 = DB.sessions.slice(-7).map(s => s.total);
  const days = new Set(DB.sessions.map(s => s.date.slice(0, 10))).size;
  const lv = levelOf(rec.level), cat = catOf(rec.category);
  const noKey = !DB.settings.apiKey;

  root.innerHTML = `
    ${noKey ? `<p class="notice" style="margin-bottom:18px">Open <a href="#/settings">Settings</a> to get started: add your Gemini API key. (You can get an API key for free.)</p>` : ''}
    ${!hasBiz() ? `<p class="notice info" style="margin-bottom:18px">Describe your job (or your major) in <a href="#/settings">Settings</a> to get 20 Business Korean or Academic Korean chapters made for you.</p>` : ''}
    ${!SR ? `<p class="notice" style="margin-bottom:18px">This browser does not support speech recognition. Please open the app in <strong>Chrome or Edge</strong>.</p>` : ''}
    <section class="hero">
      <div class="hero-main">
        <span class="eyebrow">Today's pick · ${esc(lv.name)} · ${esc(cat.name)}</span>
        <h1>${rec.number}. ${esc(rec.title)}</h1>
        <span class="meta">Talk ${DB.settings.convMin} min · Correction ${DB.settings.fixMin} min · Quiz ${DB.settings.quizMin} min</span>
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-lg" data-preview="${rec.id}">Start a 30-min session</button>
          <a class="btn btn-lg" href="#/learn">Choose another chapter</a>
        </div>
      </div>
      <section class="card score-box" aria-labelledby="score-h">
        <div class="head">
          <h2 id="score-h">Score</h2>
          <a href="#/score" class="small">See score chart →</a>
        </div>
        <div class="grid-2" style="gap:10px">
          <div class="stat"><div class="label">Last session</div><div class="value">${last ? last.total : '-'}<small>/20</small></div></div>
          <div class="stat"><div class="label">Last 7 average</div><div class="value">${last7.length ? avg(last7).toFixed(1) : '-'}<small>/20</small></div></div>
        </div>
        <p class="small muted" style="margin:12px 0 0">${days} study days · ${DB.sessions.length} sessions</p>
      </section>
    </section>

    <div class="section-head">
      <div><h2 class="section-title">${esc(levelOf(DB.settings.level).name)} courses</h2><span class="muted small">Click a card to see its 20 chapters</span></div>
      <a href="#/learn" class="small">Change level →</a>
    </div>
    <div class="grid-3">${categoryCards(DB.settings.level)}</div>

    <div class="section-head"><h2 class="section-title">Today's Korean news</h2><span class="muted small">Opens at ${esc(levelOf(DB.settings.level).name)} level</span></div>
    <div id="news-box">${newsSectionHtml()}</div>

    <div class="section-head"><h2 class="section-title">FAQ</h2></div>
    <div class="card" style="padding:6px 22px">${faqHtml()}</div>
  `;
  bindCommon(root);
  bindNews(root, () => viewHome(root));
}

function categoryCards(levelId) {
  return CATEGORIES.map(cat => {
    const chs = CHAPTERS.filter(c => c.level === levelId && c.category === cat.id);
    const done = chs.filter(c => bestScore(c.id) !== null).length;
    return `
      <button type="button" class="card c-card" data-course="${levelId}|${cat.id}">
        <span class="c-top"><span class="c-ko">${esc(cat.ko)}</span><span class="tag ${cat.tag}">${cat.tag.toUpperCase()}</span></span>
        <span class="c-name">${esc(cat.name)}</span>
        <span class="c-dsc">${esc(cat.dsc)}</span>
        <span class="progress" aria-hidden="true"><span style="width:${(done / 20) * 100}%"></span></span>
        <span class="c-count">${done}/20 done</span>
      </button>`;
  }).join('');
}

const FAQ = [
  ['How does a session work?', 'Pick a chapter to start a 30-minute session. (1) Conversation, 15 min: press the mic, speak Korean, and press it again; Lee Runi answers in natural Seoul Korean. (2) Correction, 10 min: your sentences are corrected, and Gemini scores your pronunciation word by word. (3) Quiz, 5 min: a spoken quiz (10 pts), multiple choice (5 pts) and a writing task (5 pts).'],
  ['The microphone keeps asking for permission or does not work', 'If you open the file by double-clicking it (file://), the browser may block the mic. Open it from a local server (http://localhost, e.g. VS Code Live Server) or an https address such as GitHub Pages, and allow the mic once. Use Chrome or Edge.'],
  ['Where does my conversation go?', 'Your conversation and pronunciation recordings are sent to the Google Gemini API. With a free-tier key, Google may use them to improve its services, so do not say real names, company names or real amounts. Your records and scores are saved only in this browser.'],
  ['Can I get my report?', 'On the result screen you can copy the report, save it as a PDF, or save it as a text file.'],
  ['How are Business Korean chapters made?', 'In Settings › My job or field, describe your work and press "Save and build my chapters". Gemini builds 20 chapters (3 levels each) for that job and saves them in this browser. If you are a university student, the course becomes Academic Korean with chapters for your major, and your Small Talk partner becomes a college friend. This app is for adults 18 and over.'],
  ["How is today's news chosen?", 'Gemini uses Google Search to find stories from the last 24 hours, from major Korean outlets first (Yonhap, KBS, MBC, SBS, YTN, Korea JoongAng Daily, JoongAng Ilbo, Dong-A Ilbo, Hankyoreh, Kyunghyang, Hankook Ilbo). For the same story it prefers the news agency or a public broadcaster. Summaries are written by Gemini in easy Korean with an English translation and may contain mistakes, so check the original for anything important.'],
  ['Can I move my records to another PC?', 'Yes. Use Settings › Export records, then Import records on the other PC.']
];
function faqHtml() {
  return FAQ.map(([q, a], i) => `
    <div class="faq-item">
      <button type="button" class="faq-q" aria-expanded="false" aria-controls="faq-${i}">${esc(q)}</button>
      <div class="faq-a" id="faq-${i}"><div>${esc(a)}</div></div>
    </div>`).join('');
}

function bindCommon(root) {
  $$('[data-course]', root).forEach(b => b.addEventListener('click', () => {
    const [lv, cat] = b.dataset.course.split('|'); openCourse(lv, cat);
  }));
  $$('[data-preview]', root).forEach(b => b.addEventListener('click', () => openPreview(b.dataset.preview)));
  $$('.faq-q', root).forEach(b => b.addEventListener('click', () => {
    const open = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', String(open));
    $('#' + b.getAttribute('aria-controls')).classList.toggle('open', open);
  }));
}

/* ───────────────────────── 학습(레벨·카테고리) ───────────────────────── */
function viewLearn(root) {
  const lv = DB.settings.level;
  root.innerHTML = `
    <h1 class="section-title" style="font-size:26px">Learn</h1>
    <p class="muted" style="margin:0 0 18px">Choose a level, then a course card.</p>
    <div class="segment" role="tablist" aria-label="Level">
      ${LEVELS.map(l => `<button type="button" role="tab" aria-selected="${l.id === lv}" data-level="${l.id}">${l.name}</button>`).join('')}
    </div>
    <p class="muted small" style="margin:10px 0 22px">CEFR ${esc(levelOf(lv).cefr)} · ${esc(levelOf(lv).ko)}</p>
    <div class="grid-3">${categoryCards(lv)}</div>
  `;
  $$('[data-level]', root).forEach(b => b.addEventListener('click', () => {
    DB.settings.level = b.dataset.level; DB.save(); viewLearn(root);
  }));
  bindCommon(root);
}

function openCourse(levelId, catId) {
  if (catId === 'business' && !hasBiz()) { openModal(bizLockedHtml()); return; }
  const cat = catOf(catId), lv = levelOf(levelId);
  const chs = CHAPTERS.filter(c => c.level === levelId && c.category === catId);
  const nextId = (chs.find(c => !c.news && bestScore(c.id) === null) || {}).id;
  openModal(`
    <h2 id="modal-title" style="font-size:22px">${esc(cat.name)}</h2>
    <p class="muted" style="margin:4px 0 0">${esc(lv.name)} (CEFR ${esc(lv.cefr)}) · ${esc(cat.dsc)}</p>
    ${catId === 'small' ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:12px;flex-wrap:wrap">
      <span class="small muted">${newsToday() ? `Today's news: ${newsToday().items.length} stories · as of ${fmtClock(new Date(newsToday().fetchedAt)).slice(0, 5)}` : "Today's news is not loaded yet. Pick a news chapter to search."}</span>
      <button type="button" class="btn btn-sm" id="course-news">${newsToday() ? 'Reload news' : 'Load today\'s news'}</button>
    </div>` : ''}
    <ul class="chapter-list">
      ${chs.map(c => {
        const best = bestScore(c.id);
        const todayBest = c.news ? Math.max(-1, ...DB.sessions.filter(x => x.chapterId === c.id && localDay(x.date) === todayKey()).map(x => x.total)) : -1;
        const tag = c.news ? (todayBest >= 0 ? `<span class="tag done">${todayBest}/20</span>` : c.newsItem ? `<span class="tag hot">${esc(shortOutlet(c.newsItem.outlet))}</span>` : '<span class="tag off">NEWS</span>')
          : best !== null ? `<span class="tag done">${best}/20</span>`
          : c.id === nextId ? '<span class="tag next">NEXT</span>' : '';
        return `<li><button type="button" data-ch="${c.id}">
          <span class="n">${c.number}</span>
          <span class="t">${esc(c.title)}${c.area ? `<span class="a">${esc(c.area)}</span>` : ''}${c.newsItem ? `<span class="a">${esc(c.newsItem.topic)}</span>` : ''}</span>${tag}
        </button></li>`;
      }).join('')}
    </ul>
    ${catId === 'small' ? entryFrame() : ''}`);
  $$('#modal-body [data-ch]').forEach(b => b.addEventListener('click', () => openPreview(b.dataset.ch)));
  const cn = $('#course-news');
  if (cn) cn.addEventListener('click', async () => {
    cn.disabled = true; cn.innerHTML = '<span class="spinner"></span> Searching…';
    try { await loadNews(!!newsToday()); } catch (e) { toast(e.message, 6000); }
    openCourse(levelId, catId);
  });
}

/* 챕터 자료(상황, 핵심 표현, AI 역할)를 Gemini로 만들고 캐시 */
async function getMeta(ch) {
  if (ch.news) return getNewsMeta(ch);
  if (DB.data.meta[ch.id]) return DB.data.meta[ch.id];
  const lv = levelOf(ch.level), cat = catOf(ch.category);
  const m = await gemini({
    model: DB.settings.liteModel, json: true, temperature: 0.8,
    contents: [userMsg(
`Create material for a Korean speaking lesson for a non-native learner.
Level: ${lv.name} (CEFR ${lv.cefr}). Category: ${cat.name}. Chapter: "${ch.title}".
Learner: ${learnerDesc()}.
${ch.category === 'business'
    ? (isAcademic()
      ? "Make it a realistic situation at a university in Korea for this student's major (classes, office hours with a professor, group projects, KakaoTalk messages or emails read aloud, as fits the title)."
      : "Make it a realistic Korean workplace situation of the learner's job (meetings, calls, messages read aloud, as fits the title), using the real Korean terms of that field and proper workplace honorifics.")
    : ch.category === 'small' && isAcademic()
      ? "The AI partner is the learner's Korean college friend or classmate; set the chat on campus or after class."
      : "Make it a realistic situation of everyday life in Korea. Do not make it about the learner's job unless the title is about work."}
Return JSON only:
{"scenario_ko":"2 English sentences describing the situation and the learner's goal",
 "ai_role":"short English description of the AI partner's role",
 "target_expressions":["5 natural Korean expressions for this level, each followed by its English meaning in parentheses"],
 "opening_line":"the AI partner's first line in Korean (해요체), 1-2 short sentences for this level, ending with a question"}`)]
  });
  const meta = {
    scenario_ko: String(m.scenario_ko || ''),
    ai_role: String(m.ai_role || 'a friendly Korean conversation partner'),
    target_expressions: (m.target_expressions || []).slice(0, 5).map(String),
    opening_line: String(m.opening_line || '안녕하세요! 오늘 어떻게 지냈어요?')
  };
  DB.data.meta[ch.id] = meta; DB.save();
  return meta;
}

async function getNewsMeta(ch) {
  const key = `${ch.id}@${todayKey()}`;
  if (DB.data.meta[key]) return DB.data.meta[key];
  const it = ch.newsItem;
  const lv = levelOf(ch.level);
  const m = await gemini({
    model: DB.settings.liteModel, json: true, temperature: 0.8,
    contents: [userMsg(
`Create material for a Korean small-talk lesson about today's Korean news, for a non-native learner.
Level: ${lv.name} (CEFR ${lv.cefr}). Learner: ${learnerDesc()}.
News (${it.outlet}, ${it.topic}): ${it.headline}. ${it.summary} (English: ${it.summary_en || ''})
Situation: ${isAcademic() ? 'the learner chats about this news with a Korean college friend after class.' : 'the learner chats about this news with a Korean coworker or friend over coffee.'}
Use only the facts in the news summary. Keep it balanced; no political opinions.
Return JSON only:
{"scenario_ko":"2 English sentences: a short summary of the news and the learner's goal in the chat",
 "ai_role":"short English description of the coworker",
 "target_expressions":["5 natural Korean expressions for talking about news at this level, each followed by its English meaning in parentheses"],
 "opening_line":"the partner's first line in Korean (해요체), 1-2 short sentences, mentioning the news and ending with a question"}`)]
  });
  const meta = {
    scenario_ko: String(m.scenario_ko || ''),
    ai_role: String(m.ai_role || (isAcademic() ? 'a friendly Korean classmate' : 'a friendly Korean coworker')),
    target_expressions: (m.target_expressions || []).slice(0, 5).map(String),
    opening_line: String(m.opening_line || '오늘 아침 뉴스 봤어요?'),
    news: it
  };
  DB.data.meta[key] = meta; DB.save();
  return meta;
}

async function openPreview(chId) {
  const ch = chapterOf(chId);
  if (ch.locked) { openModal(bizLockedHtml()); return; }
  const lv = levelOf(ch.level), cat = catOf(ch.category);
  openModal(`<h2 id="modal-title" style="font-size:22px">${ch.number}. ${esc(ch.title)}</h2>
    <p class="muted" style="margin:4px 0 16px">${esc(lv.name)} · ${esc(cat.name)}${ch.area ? ' · ' + esc(ch.area) : ''}</p>
    <p><span class="spinner"></span> ${ch.news && !ch.newsItem ? 'Searching today\'s news… (about a minute)' : 'Preparing the chapter…'}</p>`);
  let meta;
  try {
    if (ch.news && !ch.newsItem) {
      await loadNews();
      if (!ch.newsItem) throw new Error(`Only ${newsToday() ? newsToday().items.length : 0} stories were found today. Please choose another number.`);
    }
    meta = await getMeta(ch);
  }
  catch (e) {
    $('#modal-body').innerHTML = `<h2 id="modal-title" style="font-size:22px">${esc(ch.title)}</h2>
      <p class="notice" style="margin-top:14px">${esc(e.message)}</p>
      <div class="btn-row" style="margin-top:14px"><a class="btn btn-primary" href="#/settings" data-close>Go to Settings</a></div>`;
    return;
  }
  $('#modal-body').innerHTML = `
    <h2 id="modal-title" style="font-size:22px">${ch.number}. ${esc(ch.title)}</h2>
    <p class="muted" style="margin:4px 0 14px">${esc(lv.name)} · ${esc(cat.name)}${ch.area ? ' · ' + esc(ch.area) : ''}</p>
    ${ch.news && ch.newsItem ? `<div class="card" style="box-shadow:none;margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:center"><strong>${esc(ch.newsItem.outlet)}</strong><span class="tag hot">${esc(ch.newsItem.topic)}</span></div>
      <p style="margin:8px 0">${esc(ch.newsItem.summary)}</p>
      ${ch.newsItem.summary_en ? `<p class="small" style="margin:0 0 8px;color:var(--sub)">${esc(ch.newsItem.summary_en)}</p>` : ''}
      <p class="small muted" style="margin:0">Summary written by Gemini. ${ch.newsItem.url ? `<a href="${esc(ch.newsItem.url)}" target="_blank" rel="noopener">Read the original article →</a>` : `<a href="https://www.google.com/search?q=${encodeURIComponent(ch.newsItem.headline + ' ' + ch.newsItem.outlet)}" target="_blank" rel="noopener">Find the original on Google →</a>`}</p>
      ${ch.newsItem.key_words.length ? `<p class="small" style="margin:8px 0 0">Words: ${ch.newsItem.key_words.map(k => typeof k === 'string' ? esc(k) : `${esc(k.en)}${k.ko ? ` (${esc(k.ko)})` : ''}`).join(' · ')}</p>` : ''}
    </div>${entryFrame()}` : ''}
    <div class="reason">${esc(meta.scenario_ko)}</div>
    <h3 style="font-size:16px;margin-top:18px">5 key expressions</h3>
    <ul class="expr-list">${meta.target_expressions.map((x, i) => `
      <li><span>${esc(x)}</span><button type="button" class="btn btn-sm" data-say="${i}">Listen</button></li>`).join('')}
    </ul>
    <div class="btn-row" style="margin-top:20px">
      <button type="button" class="btn btn-primary btn-lg" id="go-session">Start 30-min session</button>
      <button type="button" class="btn btn-lg" data-close>Close</button>
    </div>`;
  $$('#modal-body [data-say]').forEach(b => b.addEventListener('click', () => speak(meta.target_expressions[+b.dataset.say])));
  $('#go-session').addEventListener('click', () => { closeModal(); startSession(ch, meta); });
}

/* ───────────────────────── 세션 ───────────────────────── */
function startSession(ch, meta) {
  if (!SR) { toast('Please open this in Chrome or Edge. Speech recognition is required.'); return; }
  S = {
    active: true, ch, meta, phase: 'talk',
    turns: [{ role: 'ai', text: meta.opening_line }],
    showText: true, showKo: false, listener: new Listener(), timer: null,
    fix: null, fixIdx: 0, pron: [], pronIdx: 0, fixTab: 'grammar',
    quiz: null, quizStep: 0, convQ: null, conv: null, mc: null, short: null,
    scores: { conv: 0, mc: 0, short: 0 }, startedAt: new Date().toISOString()
  };
  location.hash = '#/session';
}
function endSession() {
  if (!S) return;
  S.active = false;
  if (S.timer) S.timer.stop();
  if (S.listener) S.listener.abort();
  if (S.recorder) { try { S.recorder.stop(); } catch { /* ignore */ } }
  stopSpeaking();
}

function stepsHtml(phase) {
  const ph = ['talk', 'fix', 'quiz'];
  const idx = ph.indexOf(phase);
  const names = [`1 Talk ${DB.settings.convMin} min`, `2 Correction ${DB.settings.fixMin} min`, `3 Quiz ${DB.settings.quizMin} min`];
  return `<div class="steps">${names.map((n, i) => `<div class="s ${i === idx ? 'on' : i < idx ? 'done' : ''}"><i></i>${n}</div>`).join('')}</div>`;
}

function viewSession(root) {
  if (!S || !S.active) { location.hash = '#/learn'; return; }
  if (S.phase === 'talk') renderTalk(root);
  else if (S.phase === 'fix') renderFix(root);
  else renderQuiz(root);
}

function setTimer(min, onEnd) {
  if (S.timer) S.timer.stop();
  S.timer = new Countdown(min * 60, left => {
    const el = $('#timer'); if (!el) return;
    el.textContent = fmtTime(left);
    el.classList.toggle('warn', left <= 60);
  }, onEnd);
  S.timer.start();
}

/* 1) 대화 */
function convSystem() {
  const { ch, meta } = S, lv = levelOf(ch.level);
  return `You are 이루니 (Lee Runi), a friendly Korean conversation partner from Seoul. Your family name is 이 (Lee) and your given name is 루니 (Runi); you introduce yourself as "저는 이루니예요", and close friends may call you 루니. If the learner asks about your name, explain briefly in Korean that it comes from the English name Erun: 이룬 → 이룬이 → 이루니. Speak only natural standard Korean (Seoul). Use polite 해요체 unless the scenario needs formal 합니다체 (e.g. business) or the learner's friend role and the learner both use 반말.
Level: ${lv.name} (CEFR ${lv.cefr}). Chapter: ${ch.title}. Scenario: ${meta.scenario_ko}. Your role: ${meta.ai_role}.
Use these expressions naturally: ${meta.target_expressions.join('; ')}.
${meta.news ? `Today's news to talk about (${meta.news.outlet}): ${meta.news.headline}. ${meta.news.summary}
Use only these facts; if asked for details beyond them, say you only read a short summary. Stay neutral and do not share political opinions.` : ''}
Learner: ${learnerDesc()}.
${ch.category === 'business'
  ? (isAcademic() ? "Play a realistic counterpart at the learner's university in Korea (professor, TA, classmate or interviewer, as fits the chapter) and use the Korean academic terms of the learner's major naturally." : "Play a realistic Korean counterpart from the learner's workplace (manager, colleague, client) and use the Korean terms of the learner's field naturally, with proper honorifics.")
  : ch.category === 'small' && isAcademic() ? "You are the learner's Korean college friend or classmate. Keep it casual, like friends talking on campus. Bring up classes only if it fits." : "Outside Business chapters, talk about everyday life; bring up the learner's job only if the learner does."}
This is a spoken conversation: reply in 1-3 short sentences, plain text only, no lists, no emojis, no stage directions.
Keep the learner talking at least 60% of the time; ask one question at a time.
Beginner: very short, simple sentences and basic words; speak slowly. Intermediate: natural sentences, ask why/how. Advanced: natural speed, idioms and 사자성어 where fitting, challenge politely.
Never switch to English. Only if the learner explicitly asks what a word means, give a 2-3 word English gloss in parentheses.
Do not correct mistakes during the conversation. Stay on the scenario.
Each learner message ends with [Elapsed: N of ${DB.settings.convMin} minutes]; start wrapping up near the end. Never mention the elapsed tag.`;
}

function renderTalk(root) {
  const { ch } = S, lv = levelOf(ch.level), cat = catOf(ch.category);
  root.innerHTML = `
    ${stepsHtml('talk')}
    <div class="session-grid">
      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px">
          <h1 style="font-size:20px">${ch.number}. ${esc(ch.title)}</h1>
          <span class="status-pill" id="status">Ready</span>
        </div>
        <div class="chat" id="chat" aria-live="polite"></div>
        <div class="composer">
          <button type="button" class="mic" id="mic" aria-label="Start speaking">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>
          </button>
          <input id="typed" type="text" placeholder="You can also type in Korean (Enter to send)" aria-label="Type in Korean">
          <button type="button" class="btn" id="send">Send</button>
        </div>
        <p class="small muted" style="margin:8px 0 0">Press the mic and speak, then press the red mic or Send. Shortcut: Space bar (outside the text box)</p>
      </section>
      <aside class="side">
        <div class="card" style="text-align:center">
          <div class="muted small">${esc(lv.name)} · ${esc(cat.name)}</div>
          <div class="timer" id="timer">${fmtTime(DB.settings.convMin * 60)}</div>
          <div class="muted small">Time left</div>
        </div>
        <div class="card btn-row" style="flex-direction:column">
          <button type="button" class="btn" id="hint">Show a hint</button>
          <button type="button" class="btn" id="subs" aria-pressed="true">Subtitles on</button>
          <button type="button" class="btn" id="trans" aria-pressed="${S.showKo}">${S.showKo ? 'Hide English' : 'Show English'}</button>
          <button type="button" class="btn" id="pause">Pause</button>
          <button type="button" class="btn btn-dark" id="to-fix">End talk, go to correction</button>
        </div>
        <div class="card">
          <h3 style="font-size:15px;margin-bottom:6px">Key expressions</h3>
          <ul class="expr-list" style="margin:0">${S.meta.target_expressions.map(x => `<li style="font-size:14px">${esc(x)}</li>`).join('')}</ul>
        </div>
      </aside>
    </div>`;

  drawChat();
  const st = t => { const el = $('#status'); el.className = 'status-pill ' + (t[1] || ''); el.textContent = t[0]; };
  S.setStatus = st;

  $('#mic').addEventListener('click', toggleMic);
  $('#send').addEventListener('click', sendTyped);
  $('#typed').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) sendTyped(); });
  S.keyHandler = e => {
    if (e.code === 'Space' && S && S.phase === 'talk' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'BUTTON') {
      e.preventDefault(); toggleMic();
    }
  };
  document.addEventListener('keydown', S.keyHandler);
  $('#subs').addEventListener('click', e => {
    S.showText = !S.showText;
    e.currentTarget.textContent = S.showText ? 'Subtitles on' : 'Subtitles off';
    e.currentTarget.setAttribute('aria-pressed', String(S.showText));
    drawChat();
  });
  $('#trans').addEventListener('click', e => {
    S.showKo = !S.showKo;
    e.currentTarget.textContent = S.showKo ? 'Hide English' : 'Show English';
    e.currentTarget.setAttribute('aria-pressed', String(S.showKo));
    drawChat();
    if (S.showKo) translateTurns();
  });
  $('#pause').addEventListener('click', e => {
    const p = S.timer.toggle();
    e.currentTarget.textContent = p ? 'Resume' : 'Pause';
    if (p) { stopSpeaking(); S.listener.abort(); }
  });
  $('#hint').addEventListener('click', showHint);
  $('#to-fix').addEventListener('click', () => goFix());

  if (!S.talkStarted) {
    S.talkStarted = true;
    setTimer(DB.settings.convMin, () => {
      toast('Talk time is over. Moving to correction.');
      setTimeout(() => goFix(), 1500);
    });
    st(['Speaking', 'speaking']);
    speak(S.turns[0].text).then(() => st(['Your turn', 'listening']));
  } else {
    // 다시 그릴 때 타이머 표시만 갱신
    $('#timer').textContent = fmtTime(S.timer.left);
  }
}

function drawChat(interim) {
  const chat = $('#chat'); if (!chat) return;
  chat.innerHTML = S.turns.map((t, i) => `
    <div class="bubble ${t.role} ${t.role === 'ai' && !S.showText ? 'hidden-text' : ''}">
      <span class="who">${t.role === 'ai' ? 'Lee Runi' : 'Me'}</span>
      <span class="txt">${esc(t.text)}</span>
      ${t.role === 'ai' && S.showKo ? `<span class="ko">${t.ko ? esc(t.ko) : (t.koFail ? 'Could not get the translation.' : 'Translating…')}</span>` : ''}
      ${t.role === 'ai' ? `<div class="replay"><button type="button" class="btn btn-sm" data-replay="${i}">Replay</button></div>` : ''}
    </div>`).join('') + (interim ? `<div class="bubble me interim"><span class="who">Me</span>${esc(interim)}</div>` : '')
    + (S.failed && !interim ? `<div class="notice" style="align-self:stretch">Lee Runi's reply did not come through. <button type="button" class="btn btn-sm btn-primary" id="retry-reply">Try again</button> or just speak again.</div>` : '');
  $$('[data-replay]', chat).forEach(b => b.addEventListener('click', () => speak(S.turns[+b.dataset.replay].text)));
  const rr = $('#retry-reply', chat); if (rr) rr.addEventListener('click', () => { if (!S.busy) getReply(); });
  chat.scrollTop = chat.scrollHeight;
}

async function toggleMic() {
  if (!S || S.phase !== 'talk' || S.busy) return;
  if (S.timer.paused) { toast('Paused. Press Resume to continue.'); return; }
  const mic = $('#mic');
  if (!S.listener.active) {
    try {
      mic.classList.add('rec'); mic.setAttribute('aria-label', 'Stop speaking');
      S.setStatus(['Listening', 'listening']);
      const done = S.listener.start(t => drawChat(t));
      const text = await done; // 버튼을 다시 누르거나 브라우저가 멈추면 끝남
      mic.classList.remove('rec'); mic.setAttribute('aria-label', 'Start speaking');
      if (S.listener.error && S.listener.error !== 'no-speech' && S.listener.error !== 'aborted') {
        toast(S.listener.error === 'not-allowed' ? 'Please allow microphone access.' : 'Speech recognition error: ' + S.listener.error);
      }
      if (text) await userTurn(text); else { drawChat(); S.setStatus(['Your turn', 'listening']); }
    } catch (e) { mic.classList.remove('rec'); toast(e.message); }
  } else {
    S.listener.stop();
  }
}

function sendTyped() {
  // 마이크로 듣는 중이면 보내기 = 말한 내용 보내기
  if (S.listener.active) { S.listener.stop(); return; }
  const el = $('#typed'); const t = el.value.trim();
  if (S.busy) { toast('Lee Runi is preparing a reply. Please wait a moment.'); return; }
  if (!t) { toast('Press the mic to speak, or type in Korean.'); return; }
  el.value = '';
  userTurn(t);
}

async function userTurn(text) {
  S.turns.push({ role: 'me', text });
  drawChat();
  await getReply();
}

async function getReply() {
  S.busy = true; S.failed = false; S.setStatus(['Thinking', 'thinking']);
  const elapsed = Math.round((DB.settings.convMin * 60 - S.timer.left) / 60);
  const contents = S.turns.map((t, i) => ({
    role: t.role === 'ai' ? 'model' : 'user',
    parts: [{ text: t.role === 'me' && i === S.turns.length - 1 ? `${t.text}\n[Elapsed: ${elapsed} of ${DB.settings.convMin} minutes]` : t.text }]
  }));
  // Gemini는 user로 시작해야 해서, 첫 AI 인사 앞에 시작 신호를 넣음
  contents.unshift(userMsg('(The learner joins the conversation.)'));
  // 같은 역할이 연달아 오면 하나로 합침
  const merged = [];
  contents.forEach(c => {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === c.role) prev.parts[0].text += '\n' + c.parts[0].text;
    else merged.push({ role: c.role, parts: [{ text: c.parts[0].text }] });
  });
  onGeminiWait = msg => { if (S && S.phase === 'talk') S.setStatus([msg, 'thinking']); };
  try {
    const reply = await gemini({ model: DB.settings.textModel, contents: merged, system: convSystem(), temperature: 0.8 });
    if (!S || S.phase !== 'talk') return;
    S.turns.push({ role: 'ai', text: reply.replace(/\[Elapsed[^\]]*\]/g, '').trim() });
    drawChat();
    if (S.showKo) translateTurns();
    S.setStatus(['Speaking', 'speaking']);
    await speak(S.turns[S.turns.length - 1].text);
  } catch (e) {
    toast(e.message, 6000);
    if (S) { S.failed = true; drawChat(); }
  } finally {
    onGeminiWait = null;
    if (S) { S.busy = false; if (S.phase === 'talk') S.setStatus(S.failed ? ['No reply', ''] : ['Your turn', 'listening']); }
  }
}

/* Lee Runi가 한 말을 영어로 해석 (Show English를 켰을 때만, 아직 해석 안 된 말만) */
async function translateTurns() {
  if (!S || S.translating) return;
  const todo = S.turns.filter(t => t.role === 'ai' && !t.ko);
  if (!todo.length) return;
  S.translating = true;
  todo.forEach(t => { t.koFail = false; });
  try {
    const r = await gemini({
      model: DB.settings.liteModel, json: true, temperature: 0.2,
      contents: [userMsg(`Translate each Korean line into natural English, keeping the meaning exact. Return JSON only: {"ko":["...", ...]} in the same order (the key is "ko" but the values are English).
${todo.map((t, i) => `${i + 1}. ${t.text}`).join('\n')}`)]
    });
    (r.ko || []).forEach((k, i) => { if (todo[i] && k) todo[i].ko = String(k); });
    todo.forEach(t => { if (!t.ko) t.koFail = true; });
  } catch (e) {
    todo.forEach(t => { t.koFail = true; });
    toast(e.message);
  } finally {
    if (S) { S.translating = false; if (S.phase === 'talk') drawChat(); }
  }
  if (S && S.showKo && S.turns.some(t => t.role === 'ai' && !t.ko && !t.koFail)) translateTurns();
}

async function showHint() {
  const btn = $('#hint'); btn.disabled = true;
  try {
    const h = await gemini({
      model: DB.settings.liteModel, json: true,
      contents: [userMsg(`Conversation so far:\n${S.turns.map(t => (t.role === 'ai' ? 'Lee Runi: ' : 'Learner: ') + t.text).join('\n')}\n\nSuggest ONE natural thing the learner (level ${levelOf(S.ch.level).name}) could say next, in natural Korean. Return JSON {"en":"the Korean sentence","ko":"its English meaning"}.`)]
    });
    openModal(`<h2 id="modal-title" style="font-size:20px">Hint</h2>
      <p style="font-size:18px;margin:14px 0 6px">${esc(h.en)}</p><p class="muted">${esc(h.ko)}</p>
      <div class="btn-row" style="margin-top:14px"><button type="button" class="btn" id="hint-say">Listen</button><button type="button" class="btn btn-primary" data-close>Close</button></div>`);
    $('#hint-say').addEventListener('click', () => speak(h.en));
  } catch (e) { toast(e.message); }
  finally { btn.disabled = false; }
}

/* 2) 교정 */
async function goFix() {
  if (!S || S.phase !== 'talk') return;
  S.listener.abort(); stopSpeaking();
  if (S.keyHandler) document.removeEventListener('keydown', S.keyHandler);
  S.phase = 'fix';
  const root = $('#view');
  root.innerHTML = `${stepsHtml('fix')}<div class="card"><span class="spinner"></span> Analyzing what you said…</div>`;
  const mine = S.turns.filter(t => t.role === 'me').map(t => t.text);
  try {
    if (!mine.length) throw new Error('EMPTY');
    const r = await gemini({
      model: DB.settings.textModel, json: true, temperature: 0.3,
      contents: [userMsg(
`You are a Korean language teacher for foreigners. Learner level: ${levelOf(S.ch.level).name}.
Learner's sentences (spoken, transcribed):
${mine.map((t, i) => `${i + 1}. ${t}`).join('\n')}
Return JSON only:
{"grammar":[{"original":"","corrected":"natural Korean","reason_ko":"one English sentence explaining the fix (particles, endings, honorifics, word choice)"}],
 "vocabulary":[{"expression":"Korean expression","meaning_ko":"English meaning","example_en_us":"a natural Korean example sentence"}],
 "pronunciation_targets":["short sentences"]}
Rules: grammar up to 8 items, most important first; only real errors or very unnatural phrasing.
vocabulary: exactly 5 better, natural Korean expressions related to what the learner tried to say.
pronunciation_targets: exactly 5 short correct Korean sentences (max 25 characters) built from the learner's own sentences, containing sounds learners find hard (ㄱ/ㅋ/ㄲ, ㅓ/ㅗ, batchim, liaison). Standard Seoul Korean only.`)]
    });
    S.fix = {
      grammar: (r.grammar || []).slice(0, 8),
      vocabulary: (r.vocabulary || []).slice(0, 5),
      targets: (r.pronunciation_targets || []).slice(0, 5)
    };
  } catch (e) {
    if (e.message !== 'EMPTY') toast(e.message, 5000);
    S.fix = { grammar: [], vocabulary: [], targets: S.meta.target_expressions.slice(0, 5) };
  }
  if (!S.fix.targets.length) S.fix.targets = S.meta.target_expressions.slice(0, 5);
  S.pron = S.fix.targets.map(t => ({ sentence: t, first: null, after: null }));
  // 교정 시간이 끝나도 자동으로 넘어가지 않음 — 안내만 하고 '퀴즈로' 버튼을 눌러야 넘어감
  setTimer(DB.settings.fixMin, () => {
    S.fixOver = true;
    toast('Correction time is over. Finish up, then go to the quiz when ready.', 6000);
    const n = $('#fix-over'); if (n) n.hidden = false;
  });
  renderFix(root);
}

function renderFix(root) {
  const g = S.fix.grammar;
  root.innerHTML = `
    ${stepsHtml('fix')}
    <div class="session-grid">
      <section class="card">
        <div class="segment" role="tablist" aria-label="Correction" style="margin-bottom:18px">
          <button type="button" role="tab" aria-selected="${S.fixTab === 'grammar'}" data-tab="grammar">Grammar ${g.length ? `${Math.min(S.fixIdx + 1, g.length)}/${g.length}` : ''}</button>
          <button type="button" role="tab" aria-selected="${S.fixTab === 'pron'}" data-tab="pron">Pronunciation & shadowing ${S.pronIdx + 1}/${S.pron.length}</button>
        </div>
        <div id="fix-body"></div>
      </section>
      <aside class="side">
        <div class="card" style="text-align:center">
          <div class="muted small">Correction</div>
          <div class="timer" id="timer">${fmtTime(S.timer.left)}</div>
          <div class="muted small">Time left</div>
        </div>
        <div class="card btn-row" style="flex-direction:column">
          <p class="notice" id="fix-over" ${S.fixOver ? '' : 'hidden'} style="margin:0">Correction time is over. Keep practicing, or start the quiz with the button below when ready.</p>
          <button type="button" class="btn btn-dark" id="to-quiz">End correction, go to quiz</button>
        </div>
        ${S.fix.vocabulary.length ? `<div class="card"><h3 style="font-size:15px;margin-bottom:8px">Today's expressions</h3>
          <ul class="item-list">${S.fix.vocabulary.map(v => `<li><div class="to">${esc(v.expression)}</div><div class="small muted">${esc(v.meaning_ko)}</div></li>`).join('')}</ul></div>` : ''}
      </aside>
    </div>`;
  $$('[data-tab]', root).forEach(b => b.addEventListener('click', () => { S.fixTab = b.dataset.tab; renderFix(root); }));
  $('#to-quiz').addEventListener('click', goQuiz);
  if (S.fixTab === 'grammar') renderGrammar(); else renderPron();
}

function renderGrammar() {
  const body = $('#fix-body'), g = S.fix.grammar;
  if (!g.length) {
    body.innerHTML = `<p class="notice ok">Almost no grammar mistakes. Move on to pronunciation.</p>
      <div class="btn-row" style="margin-top:14px"><button type="button" class="btn btn-primary" id="go-pron">Go to pronunciation</button></div>`;
    $('#go-pron').addEventListener('click', () => { S.fixTab = 'pron'; renderFix($('#view')); });
    return;
  }
  const it = g[S.fixIdx];
  body.innerHTML = `
    <div class="fix-card">
      <div><div class="lbl" style="color:var(--amber)">What you said</div><div class="orig">${esc(it.original)}</div></div>
      <div><div class="lbl" style="color:var(--green)">Corrected (natural Korean)</div><div class="corr">${esc(it.corrected)}</div></div>
      <div class="reason">${esc(it.reason_ko)}</div>
      <div class="btn-row">
        <button type="button" class="btn" id="g-listen">Listen (native)</button>
        <button type="button" class="btn btn-primary" id="g-say">Say the corrected sentence</button>
      </div>
      <div id="g-heard" class="small muted"></div>
      <div class="btn-row" style="justify-content:space-between">
        <button type="button" class="btn" id="g-prev" ${S.fixIdx === 0 ? 'disabled' : ''}>Previous</button>
        ${S.fixIdx < g.length - 1 ? '<button type="button" class="btn btn-dark" id="g-next">Next</button>' : '<button type="button" class="btn btn-dark" id="go-pron">Go to pronunciation</button>'}
      </div>
    </div>`;
  $('#g-listen').addEventListener('click', () => speak(it.corrected));
  $('#g-say').addEventListener('click', async e => {
    const b = e.currentTarget, out = $('#g-heard');
    if (S.listener.active) { S.listener.stop(); return; }
    b.textContent = 'Stop speaking';
    try {
      const heard = await S.listener.start(t => { out.textContent = 'Listening: ' + t; });
      const norm = s => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, '').trim();
      const ok = heard && norm(heard) === norm(it.corrected);
      out.innerHTML = heard ? `${ok ? '<span style="color:var(--green);font-weight:700">Well done!</span>' : '<span style="color:var(--amber);font-weight:700">A little different.</span>'} We heard: ${esc(heard)}` : 'We could not hear you.';
    } catch (err) { toast(err.message); }
    b.textContent = 'Say the corrected sentence';
  });
  $('#g-prev').addEventListener('click', () => { S.fixIdx--; renderFix($('#view')); });
  const nx = $('#g-next'); if (nx) nx.addEventListener('click', () => { S.fixIdx++; renderFix($('#view')); });
  const gp = $('#go-pron'); if (gp) gp.addEventListener('click', () => { S.fixTab = 'pron'; renderFix($('#view')); });
}

async function evaluatePron(sentence, audio) {
  return gemini({
    model: DB.settings.textModel, json: true, temperature: 0.1, timeoutMs: 45000,
    contents: [{ role: 'user', parts: [
      { inlineData: { mimeType: 'audio/wav', data: audio.base64 } },
      { text:
`You are a Korean pronunciation coach. The audio is a non-native learner reading this Korean sentence:
"${sentence}"
Rate each word (어절) against standard Seoul Korean pronunciation, including sound changes (연음, 경음화, 비음화). Be consistent and strict but fair.
Return JSON only:
{"overall":0-100,"heard":"what you heard",
 "words":[{"word":"","score":0-100,"us_ipa":"how it is actually pronounced, in Hangul brackets plus romanization, e.g. [궁물] gungmul","issue_ko":"one short English tip, empty if fine"}],
 "intonation_ko":"one English sentence about rhythm and intonation"}` }
    ] }]
  });
}

function renderPron() {
  const body = $('#fix-body');
  const p = S.pron[S.pronIdx];
  const res = p.after || p.first;
  const sel = S.selWord ?? -1;
  const wordsHtml = res ? res.words.map((w, i) =>
    `<button type="button" class="w ${w.score < 80 ? 'low' : ''} ${i === sel ? 'sel' : ''}" data-w="${i}" title="${w.score} pts">${esc(w.word)}</button>`).join(' ')
    : esc(p.sentence);
  const sw = res && sel >= 0 ? res.words[sel] : null;
  body.innerHTML = `
    <div class="fix-card">
      <div><div class="lbl muted">Read this sentence · click a word for a tip</div><div class="words">${wordsHtml}</div></div>
      ${res ? `<div class="small muted"><span style="color:var(--green);font-weight:700">●</span> 80 or above &nbsp; <span style="color:var(--amber);font-weight:700">●</span> needs work</div>` : ''}
      ${sw ? `<div class="card" style="box-shadow:none;border-color:var(--blue)"><div style="display:flex;justify-content:space-between;align-items:baseline"><strong style="font-size:20px">${esc(sw.word)}</strong><span class="muted">${esc(sw.us_ipa)} · ${sw.score} pts</span></div>
        <p style="margin:6px 0 10px">${esc(sw.issue_ko || 'Good.')}</p><button type="button" class="btn btn-sm" id="w-say">Listen to this word</button></div>` : ''}
      ${res && res.intonation_ko ? `<div class="reason">Intonation: ${esc(res.intonation_ko)}</div>` : ''}
      <div class="score-pair">
        <div class="stat"><div class="label">First try</div><div class="value ${p.first ? (p.first.overall < 80 ? 'low' : 'ok') : ''}">${p.first ? p.first.overall : '-'}</div></div>
        <div class="stat"><div class="label">After shadowing</div><div class="value ${p.after ? (p.after.overall < 80 ? 'low' : 'ok') : ''}">${p.after ? p.after.overall : '-'}</div></div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn" id="p-native">Listen (native)</button>
        <button type="button" class="btn btn-primary" id="p-rec">${p.first ? 'Record shadowing' : 'Read and record'}</button>
      </div>
      <div id="p-status" class="small muted">Scores are Gemini's rough estimate.</div>
      <div class="btn-row" style="justify-content:space-between">
        <button type="button" class="btn" id="p-prev" ${S.pronIdx === 0 ? 'disabled' : ''}>Previous</button>
        ${S.pronIdx < S.pron.length - 1 ? '<button type="button" class="btn btn-dark" id="p-next">Next sentence</button>' : '<button type="button" class="btn btn-dark" id="p-quiz">Go to quiz</button>'}
      </div>
    </div>`;
  $$('[data-w]', body).forEach(b => b.addEventListener('click', () => { S.selWord = +b.dataset.w; renderPron(); }));
  const ws = $('#w-say'); if (ws) ws.addEventListener('click', () => speak(sw.word));
  $('#p-native').addEventListener('click', () => speak(p.sentence));
  $('#p-rec').addEventListener('click', async e => {
    const b = e.currentTarget, st = $('#p-status');
    if (!S.recorder) {
      try {
        S.recorder = new Recorder(); await S.recorder.start();
        b.textContent = 'Stop recording'; b.classList.add('btn-dark'); st.textContent = 'Recording… read the sentence, then press the button.';
      } catch (err) { S.recorder = null; toast('Cannot use the microphone: ' + err.message); }
      return;
    }
    b.disabled = true; st.innerHTML = '<span class="spinner"></span> Scoring your pronunciation…';
    try {
      const audio = await S.recorder.stop(); S.recorder = null;
      if (!audio || audio.seconds < 0.6) throw new Error('The recording is too short. Please try again.');
      const r = await evaluatePron(p.sentence, audio);
      const clean = {
        overall: Math.round(clamp(r.overall, 0, 100)),
        words: (r.words || []).map(w => ({ word: String(w.word || ''), score: Math.round(clamp(w.score, 0, 100)), us_ipa: String(w.us_ipa || ''), issue_ko: String(w.issue_ko || '') })),
        intonation_ko: String(r.intonation_ko || '')
      };
      if (!p.first) p.first = clean; else p.after = clean;
      const lowIdx = clean.words.findIndex(w => w.score < 80);
      S.selWord = lowIdx;
      if (S.phase === 'fix') renderFix($('#view'));
    } catch (err) {
      S.recorder = null; toast(err.message, 5000);
      if ($('#p-rec')) { b.disabled = false; b.textContent = p.first ? 'Record shadowing' : 'Read and record'; st.textContent = ''; }
    }
  });
  $('#p-prev').addEventListener('click', () => { S.pronIdx--; S.selWord = -1; renderFix($('#view')); });
  const pn = $('#p-next'); if (pn) pn.addEventListener('click', () => { S.pronIdx++; S.selWord = -1; renderFix($('#view')); });
  const pq = $('#p-quiz'); if (pq) pq.addEventListener('click', goQuiz);
}

/* 3) 퀴즈 */
async function goQuiz() {
  if (!S || S.phase !== 'fix') return;
  if (S.recorder) { try { await S.recorder.stop(); } catch { /* ignore */ } S.recorder = null; }
  S.listener.abort(); stopSpeaking();
  S.phase = 'quiz';
  const root = $('#view');
  root.innerHTML = `${stepsHtml('quiz')}<div class="card"><span class="spinner"></span> Making a quiz from today's lesson…</div>`;
  try {
    const q = await gemini({
      model: DB.settings.textModel, json: true, temperature: 0.6,
      contents: [userMsg(
`Create a quiz from today's session. Level: ${levelOf(S.ch.level).name}. Chapter: ${S.ch.title}. Scenario: ${S.meta.scenario_ko}.
Corrections: ${JSON.stringify(S.fix.grammar.slice(0, 5))}
Expressions: ${JSON.stringify(S.fix.vocabulary.length ? S.fix.vocabulary.map(v => v.expression) : S.meta.target_expressions)}
Return JSON only:
{"conversation_q":{"question_en":"a spoken question that fits the chapter situation","follow_up_en":"a natural follow-up question","model_answer":"model answer to the first question"},
 "mc":{"question":"question in English about Korean usage","options":["","","",""],"answer_index":0,"explanation_ko":"short English explanation"},
 "short":{"prompt_ko":"English sentence the learner must write in Korean, using the target expression","target_expression":"Korean target expression","model_answer":"model answer in Korean"}}
question_en, follow_up_en and model_answer of conversation_q must be in natural Korean (해요체) for this level. Korean only, standard Seoul Korean.`)]
    });
    S.quiz = q;
  } catch (e) {
    toast(e.message, 5000);
    S.quiz = null;
  }
  S.quizStep = 0;
  S.convQ = { turns: [], stage: 0 };
  setTimer(DB.settings.quizMin, () => toast('Quiz time is over. Please finish the remaining items.', 5000));
  renderQuiz(root);
}

function renderQuiz(root) {
  if (!S.quiz) {
    root.innerHTML = `${stepsHtml('quiz')}<div class="card"><p class="notice">Could not make the quiz.</p>
      <div class="btn-row" style="margin-top:14px"><button type="button" class="btn btn-primary" id="retry">Try again</button><button type="button" class="btn" id="skip">See results without the quiz</button></div></div>`;
    $('#retry').addEventListener('click', () => { S.phase = 'fix'; goQuiz(); });
    $('#skip').addEventListener('click', finishSession);
    return;
  }
  const labels = ['Spoken quiz · listen and answer (10 pts)', 'Multiple choice (5 pts)', 'Writing in Korean (5 pts)'];
  root.innerHTML = `
    ${stepsHtml('quiz')}
    <div class="session-grid">
      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:14px">
          <h1 style="font-size:20px">${labels[S.quizStep]}</h1><span class="muted">${S.quizStep + 1}/3</span>
        </div>
        <div id="quiz-body"></div>
      </section>
      <aside class="side">
        <div class="card" style="text-align:center">
          <div class="muted small">Quiz</div>
          <div class="timer" id="timer">${fmtTime(S.timer.left)}</div>
          <div class="muted small">Time left</div>
        </div>
        <div class="card">
          <div class="bars">
            <span>Talk</span><span class="progress"><span style="width:${S.scores.conv * 10}%"></span></span><span>${S.scores.conv}/10</span>
            <span>Choice</span><span class="progress"><span style="width:${S.scores.mc * 20}%"></span></span><span>${S.scores.mc}/5</span>
            <span>Writing</span><span class="progress"><span style="width:${S.scores.short * 20}%"></span></span><span>${S.scores.short}/5</span>
          </div>
        </div>
      </aside>
    </div>`;
  [quizConv, quizMc, quizShort][S.quizStep]();
}

function quizConv() {
  const body = $('#quiz-body'), q = S.quiz.conversation_q, c = S.convQ;
  const qs = [q.question_en, q.follow_up_en];
  const bubbles = [];
  for (let i = 0; i <= Math.min(c.stage, 1); i++) {
    bubbles.push(`<div class="bubble ai"><span class="who">Lee Runi · ${i === 0 ? 'question' : 'follow-up'}</span>${esc(qs[i])}
      <div class="replay"><button type="button" class="btn btn-sm" data-rq="${i}">Replay</button></div></div>`);
    if (c.turns[i]) bubbles.push(`<div class="bubble me"><span class="who">Me · spoken answer</span>${esc(c.turns[i])}</div>`);
  }
  const graded = S.conv;
  body.innerHTML = `
    <div class="chat" style="min-height:0;max-height:none">${bubbles.join('')}<div id="q-interim"></div></div>
    ${!graded ? `<div class="btn-row" style="margin-top:14px">
        <button type="button" class="btn btn-primary btn-lg" id="q-mic">${c.stage > 1 ? 'Scoring…' : 'Speak your answer'}</button>
      </div>` : `
      <div class="card" style="margin-top:16px;border:2px solid var(--blue)">
        <div style="display:flex;justify-content:space-between;align-items:baseline"><strong>Score</strong><span style="font-size:28px;font-weight:700">${S.scores.conv}<small class="muted" style="font-size:14px">/10</small></span></div>
        <div class="bars" style="margin:12px 0">
          <span>Answers the question</span><span class="progress"><span style="width:${graded.task_fit / 4 * 100}%"></span></span><span>${graded.task_fit}/4</span>
          <span>Grammar</span><span class="progress"><span style="width:${graded.grammar / 3 * 100}%"></span></span><span>${graded.grammar}/3</span>
          <span>Vocabulary</span><span class="progress"><span style="width:${graded.vocabulary / 3 * 100}%"></span></span><span>${graded.vocabulary}/3</span>
        </div>
        ${graded.weak.length ? `<div class="notice">To improve: ${graded.weak.map(esc).join(' / ')}</div>` : ''}
        <p style="margin:10px 0 0"><strong style="color:var(--green)">Model answer</strong> ${esc(graded.model)}</p>
      </div>
      <div class="btn-row" style="margin-top:14px"><button type="button" class="btn btn-dark btn-lg" id="q-next">Next: multiple choice</button></div>`}`;
  $$('[data-rq]', body).forEach(b => b.addEventListener('click', () => speak(qs[+b.dataset.rq])));
  const mic = $('#q-mic');
  if (mic) {
    if (c.stage > 1) mic.disabled = true;
    mic.addEventListener('click', async () => {
      if (S.listener.active) { S.listener.stop(); return; }
      mic.textContent = 'Stop answering'; mic.classList.add('btn-dark');
      try {
        const text = await S.listener.start(t => { $('#q-interim').innerHTML = `<div class="bubble me interim"><span class="who">Me</span>${esc(t)}</div>`; });
        if (!text) { toast('We could not hear you. Please speak again.'); quizConv(); return; }
        c.turns[c.stage] = text; c.stage++;
        if (c.stage === 1) { quizConv(); speak(q.follow_up_en); }
        else { quizConv(); await gradeConv(); }
      } catch (err) { toast(err.message); quizConv(); }
    });
  }
  const nx = $('#q-next'); if (nx) nx.addEventListener('click', () => { S.quizStep = 1; renderQuiz($('#view')); });
  if (!c.spoken) { c.spoken = true; speak(q.question_en); }
}

async function gradeConv() {
  const q = S.quiz.conversation_q, c = S.convQ;
  try {
    const g = await gemini({
      model: DB.settings.textModel, json: true, temperature: 0.2,
      contents: [userMsg(
`Grade a non-native learner's spoken Korean answers (transcribed). Level: ${levelOf(S.ch.level).name}.
Q1: ${q.question_en}
A1: ${c.turns[0]}
Q2: ${q.follow_up_en}
A2: ${c.turns[1]}
Return JSON only: {"task_fit":0-4,"grammar":0-3,"vocabulary":0-3,"weak_points_ko":["short English points with the Korean fix"],"model_answer":"a model answer to Q1 in natural Korean"}`)]
    });
    S.conv = {
      task_fit: Math.round(clamp(g.task_fit, 0, 4)), grammar: Math.round(clamp(g.grammar, 0, 3)), vocabulary: Math.round(clamp(g.vocabulary, 0, 3)),
      weak: (g.weak_points_ko || []).map(String).slice(0, 4), model: String(g.model_answer || q.model_answer || '')
    };
    S.scores.conv = S.conv.task_fit + S.conv.grammar + S.conv.vocabulary;
  } catch (e) {
    toast(e.message, 5000);
    c.stage = 1; c.turns.length = 1;
  }
  if (S && S.phase === 'quiz') renderQuiz($('#view'));
}

function quizMc() {
  const body = $('#quiz-body'), m = S.quiz.mc;
  const answered = S.mc;
  body.innerHTML = `
    <p style="font-size:17px;font-weight:600;margin:0 0 14px">${esc(m.question)}</p>
    <div class="opt-list">${(m.options || []).map((o, i) => {
      let cls = '';
      if (answered) { if (i === Number(m.answer_index)) cls = 'right'; else if (i === answered.pick) cls = 'wrong'; }
      return `<button type="button" data-opt="${i}" class="${cls}" ${answered ? 'disabled' : ''}>${String.fromCharCode(65 + i)}. ${esc(o)}</button>`;
    }).join('')}</div>
    ${answered ? `<p class="notice ${answered.ok ? 'ok' : ''}" style="margin-top:14px">${answered.ok ? 'Correct! +5 pts' : `Not quite. The answer is ${String.fromCharCode(65 + Number(m.answer_index))}.`} ${esc(m.explanation_ko)}</p>
      <div class="btn-row" style="margin-top:14px"><button type="button" class="btn btn-dark btn-lg" id="q-next">Next: writing</button></div>` : ''}`;
  $$('[data-opt]', body).forEach(b => b.addEventListener('click', () => {
    const pick = +b.dataset.opt, ok = pick === Number(m.answer_index);
    S.mc = { pick, ok }; S.scores.mc = ok ? 5 : 0; renderQuiz($('#view'));
  }));
  const nx = $('#q-next'); if (nx) nx.addEventListener('click', () => { S.quizStep = 2; renderQuiz($('#view')); });
}

function quizShort() {
  const body = $('#quiz-body'), s = S.quiz.short, r = S.short;
  body.innerHTML = `
    <p style="font-size:17px;font-weight:600;margin:0 0 6px">Write this in Korean.</p>
    <p style="font-size:18px;margin:0 0 6px">${esc(s.prompt_ko)}</p>
    <p class="muted small" style="margin:0 0 12px">Use this expression: <strong>${esc(s.target_expression)}</strong></p>
    <textarea class="answer" id="short-a" ${r ? 'disabled' : ''} aria-label="Your answer in Korean">${r ? esc(r.answer) : ''}</textarea>
    ${!r ? `<div class="btn-row" style="margin-top:12px"><button type="button" class="btn btn-primary btn-lg" id="short-go">Submit</button></div>` : `
      <div class="card" style="margin-top:14px;border:2px solid var(--blue)">
        <div style="display:flex;justify-content:space-between;align-items:baseline"><strong>Score</strong><span style="font-size:26px;font-weight:700">${S.scores.short}<small class="muted" style="font-size:14px">/5</small></span></div>
        <div class="bars" style="margin:12px 0">
          <span>Meaning</span><span class="progress"><span style="width:${r.meaning / 2 * 100}%"></span></span><span>${r.meaning}/2</span>
          <span>Grammar</span><span class="progress"><span style="width:${r.grammar / 2 * 100}%"></span></span><span>${r.grammar}/2</span>
          <span>Target expression</span><span class="progress"><span style="width:${r.target * 100}%"></span></span><span>${r.target}/1</span>
        </div>
        <p style="margin:0 0 6px"><strong>Corrected</strong> ${esc(r.corrected)}</p>
        <p style="margin:0 0 6px"><strong style="color:var(--green)">Model answer</strong> ${esc(s.model_answer)}</p>
        <p class="muted" style="margin:0">${esc(r.feedback)}</p>
      </div>
      <div class="btn-row" style="margin-top:14px"><button type="button" class="btn btn-dark btn-lg" id="q-done">See results</button></div>`}`;
  const go = $('#short-go');
  if (go) go.addEventListener('click', async () => {
    const ans = $('#short-a').value.trim();
    if (!ans) { toast('Please write your answer.'); return; }
    go.disabled = true; go.innerHTML = '<span class="spinner"></span> Scoring';
    try {
      const g = await gemini({
        model: DB.settings.textModel, json: true, temperature: 0.2,
        contents: [userMsg(
`Grade this Korean writing by a non-native learner. Task (English): ${s.prompt_ko}. Target expression: ${s.target_expression}.
Answer: ${ans}
Return JSON only: {"meaning":0-2,"grammar":0-2,"target_used":0-1,"corrected":"corrected natural Korean sentence","feedback_ko":"one English sentence"}`)]
      });
      S.short = {
        answer: ans, meaning: Math.round(clamp(g.meaning, 0, 2)), grammar: Math.round(clamp(g.grammar, 0, 2)), target: Math.round(clamp(g.target_used, 0, 1)),
        corrected: String(g.corrected || ''), feedback: String(g.feedback_ko || '')
      };
      S.scores.short = S.short.meaning + S.short.grammar + S.short.target;
      renderQuiz($('#view'));
    } catch (e) { toast(e.message, 5000); go.disabled = false; go.textContent = 'Submit'; }
  });
  const done = $('#q-done'); if (done) done.addEventListener('click', finishSession);
}

/* ───────────────────────── 결과 ───────────────────────── */
function finishSession() {
  const sc = S.scores;
  // 교정 단계에서 발음이 약했던 단어를 모두 모음 (처음 녹음과 따라 말한 녹음 둘 다 반영)
  const pronMap = new Map();
  S.pron.forEach(p => {
    ['first', 'after'].forEach(k => {
      const r = p[k]; if (!r) return;
      r.words.forEach(w => {
        const key = String(w.word).toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
        if (!key) return;
        const cur = pronMap.get(key) || { word: String(w.word).replace(/[.,!?;:"]+$/, ''), ipa: '', tip: '', first: null, score: null };
        if (k === 'first') { cur.first = cur.first == null ? w.score : Math.min(cur.first, w.score); cur.score = cur.score == null ? w.score : Math.min(cur.score, w.score); }
        else cur.score = w.score; // 따라 말한 뒤 점수가 최신 점수
        if (w.us_ipa) cur.ipa = w.us_ipa;
        if (w.issue_ko) cur.tip = w.issue_ko;
        pronMap.set(key, cur);
      });
    });
  });
  let pronItems = [...pronMap.values()]
    .filter(x => (x.first ?? x.score) < 80 || x.score < 80)
    .sort((x, y) => (x.first ?? x.score) - (y.first ?? y.score))
    .slice(0, 10)
    .map(x => ({ word: x.word, ipa: x.ipa, score: x.score, first: x.first != null && x.first !== x.score ? x.first : null, tip: x.tip }));
  // 억양: 연습한 문장별 전체 점수와 억양 팁
  const intoItems = S.pron.filter(p => p.after || p.first)
    .map(p => ({ sentence: p.sentence, score: (p.after || p.first).overall, first: p.after ? p.first.overall : null, tip: (p.after || p.first).intonation_ko }));
  const rec = {
    id: Date.now().toString(36),
    date: new Date().toISOString(),
    level: S.ch.level, category: S.ch.category, chapterId: S.ch.id, title: S.ch.title,
    ...(S.ch.category === 'business' ? { biz: bizVer() } : {}),
    conv: sc.conv, mc: sc.mc, short: sc.short, total: sc.conv + sc.mc + sc.short,
    items: {
      grammar: S.fix.grammar.slice(0, 5).map(g => ({ from: g.original, to: g.corrected, why: g.reason_ko })),
      vocab: S.fix.vocabulary.slice(0, 5).map(v => ({ expr: v.expression, ko: v.meaning_ko, ex: v.example_en_us })),
      pron: pronItems.slice(0, 10),
      intonation: intoItems
    },
    transcript: S.turns.map(t => ({ role: t.role, text: t.text }))
  };
  DB.sessions.push(rec); DB.save();
  endSession();
  S = null;
  location.hash = '#/result/' + rec.id;
}

/* 결과 리포트를 인쇄용 페이지로 만들어 브라우저 인쇄 창을 띄움 → 'PDF로 저장' 선택 */
function printReport(r) {
  const lv = levelOf(r.level), cat = catOf(r.category);
  const d = new Date(r.date);
  const when = `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const rows = (arr, f) => arr.length ? arr.map(f).join('') : '<tr><td colspan="3" class="muted">No items this session.</td></tr>';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<title>Erun's Korean Coaching report ${r.date.slice(0, 10)}</title>
<style>
  @page { size: A4; margin: 16mm 15mm; }
  * { box-sizing: border-box; }
  body { -webkit-print-color-adjust: exact; print-color-adjust: exact; font-family: "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; color: #111827; font-size: 11pt; line-height: 1.55; margin: 0; }
  header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3px solid #0B1F4B; padding-bottom: 8px; }
  .brand { background: #1D4ED8; color: #fff; font-weight: 800; letter-spacing: .5px; padding: 4px 10px; border-radius: 6px; font-size: 10pt; }
  h1 { font-size: 17pt; margin: 14px 0 2px; }
  .meta { color: #4B5563; font-size: 10pt; }
  .score { display: flex; gap: 10px; margin: 14px 0 6px; }
  .score div { flex: 1; border: 1px solid #D1D5DB; border-radius: 8px; padding: 8px 12px; }
  .score .main { background: #0B1F4B; color: #fff; border-color: #0B1F4B; }
  .score b { display: block; font-size: 20pt; line-height: 1.2; }
  .score span { font-size: 9.5pt; opacity: .85; }
  h2 { font-size: 12.5pt; margin: 18px 0 6px; color: #1E3A8A; break-after: avoid; }
  table { width: 100%; border-collapse: collapse; font-size: 10.5pt; }
  th, td { text-align: left; vertical-align: top; padding: 6px 8px; border-bottom: 1px solid #E5E7EB; }
  th { background: #EFF4FF; font-size: 9.5pt; color: #1E3A8A; }
  tr { break-inside: avoid; }
  .from { color: #B45309; }
  .to { font-weight: 700; }
  .muted { color: #6B7280; }
  .chat p { margin: 0 0 5px; break-inside: avoid; }
  .chat .who { display: inline-block; width: 46px; font-weight: 700; color: #1D4ED8; }
  .chat .me .who { color: #111827; }
  footer { margin-top: 18px; padding-top: 6px; border-top: 1px solid #E5E7EB; color: #6B7280; font-size: 9pt; }
</style></head><body>
<header><span class="brand">Erun's Korean Coaching</span><span class="meta">${esc(when)}</span></header>
<h1>${esc(r.title)}</h1>
<div class="meta">${esc(lv.name)} (CEFR ${esc(lv.cefr)}) · ${esc(cat.name)} · Chapter ${esc(r.chapterId.split('-').pop())}</div>
<div class="score">
  <div class="main"><span>Today's score</span><b>${r.total} / 20</b></div>
  <div><span>Spoken quiz</span><b>${r.conv} / 10</b></div>
  <div><span>Multiple choice</span><b>${r.mc} / 5</b></div>
  <div><span>Writing</span><b>${r.short} / 5</b></div>
</div>
<h2>Today's Grammar</h2>
<table><thead><tr><th style="width:36%">What you said</th><th style="width:36%">Corrected</th><th>Why</th></tr></thead><tbody>
${rows(r.items.grammar, g => `<tr><td class="from">${esc(g.from)}</td><td class="to">${esc(g.to)}</td><td>${esc(g.why || '')}</td></tr>`)}
</tbody></table>
<h2>Today's Vocabulary</h2>
<table><thead><tr><th style="width:30%">Expression</th><th style="width:25%">Meaning</th><th>Example</th></tr></thead><tbody>
${rows(r.items.vocab, v => `<tr><td class="to">${esc(v.expr)}</td><td>${esc(v.ko)}</td><td>${esc(v.ex || '')}</td></tr>`)}
</tbody></table>
<h2>Today's Pronunciation</h2>
<table><thead><tr><th style="width:36%">Word / sentence</th><th style="width:22%">Pronunciation · score</th><th>Tip</th></tr></thead><tbody>
${rows(r.items.pron, p => `<tr><td class="to">${esc(p.word)}</td><td>${esc(p.ipa || '')} · ${p.first != null ? `${p.first} pts → ` : ''}${p.score} pts</td><td>${esc(p.tip || '')}</td></tr>`)}
</tbody></table>
<h2>Today's Intonation</h2>
<table><thead><tr><th style="width:42%">Sentence</th><th style="width:22%">Score (first → after shadowing)</th><th>Intonation tip</th></tr></thead><tbody>
${rows(r.items.intonation || [], p => `<tr><td class="to">${esc(p.sentence)}</td><td>${p.first != null ? `${p.first} pts → ` : ''}${p.score} pts</td><td>${esc(p.tip || '')}</td></tr>`)}
</tbody></table>
${r.transcript && r.transcript.length ? `<h2>Conversation</h2><div class="chat">${r.transcript.map(t => `<p class="${t.role}"><span class="who">${t.role === 'ai' ? 'Lee Runi' : 'Me'}</span>${esc(t.text)}</p>`).join('')}</div>` : ''}
<footer>Erun's Korean Coaching · personal learning report · © 2026 Erun Education Inc.</footer>
</body></html>`;
  const old = document.getElementById('print-frame'); if (old) old.remove();
  const f = document.createElement('iframe');
  f.id = 'print-frame';
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(f);
  const doc = f.contentWindow.document;
  doc.open(); doc.write(html); doc.close();
  // 문서 제목이 PDF 파일 이름이 되도록 잠깐 바꿈
  const prevTitle = document.title;
  document.title = `Erun's Korean Coaching report ${r.date.slice(0, 10)}`;
  setTimeout(() => {
    f.contentWindow.focus();
    f.contentWindow.print();
    document.title = prevTitle;
  }, 300);
  toast("In the print window, choose 'Save as PDF' as the destination, then press Save.", 6000);
}

function reportText(r) {
  const lv = levelOf(r.level), cat = catOf(r.category);
  const L = [];
  L.push(`[Erun's Korean Coaching] ${fmtDate(r.date)} · ${lv.name} · ${cat.name} · ${r.title}`);
  L.push(`Today's score ${r.total}/20 (spoken ${r.conv}/10, multiple choice ${r.mc}/5, writing ${r.short}/5)`, '');
  L.push("■ Today's Grammar");
  r.items.grammar.forEach((g, i) => L.push(`${i + 1}. ${g.from} → ${g.to}${g.why ? ` (${g.why})` : ''}`));
  if (!r.items.grammar.length) L.push('- No major mistakes');
  L.push('', "■ Today's Vocabulary");
  r.items.vocab.forEach((v, i) => L.push(`${i + 1}. ${v.expr} — ${v.ko}${v.ex ? ` / ${v.ex}` : ''}`));
  L.push('', "■ Today's Pronunciation");
  r.items.pron.forEach((p, i) => L.push(`${i + 1}. ${p.word} ${p.ipa} (${p.first != null ? `${p.first} pts → ` : ''}${p.score} pts) ${p.tip || ''}`.trim()));
  L.push('', "■ Today's Intonation");
  (r.items.intonation || []).forEach((p, i) => L.push(`${i + 1}. ${p.sentence} (${p.first != null ? `${p.first} pts → ` : ''}${p.score} pts) ${p.tip || ''}`.trim()));
  return L.join('\n');
}

function viewResult(root) {
  const id = location.hash.split('/')[2];
  const r = DB.sessions.find(s => s.id === id) || DB.sessions[DB.sessions.length - 1];
  if (!r) { location.hash = '#/home'; return; }
  const lv = levelOf(r.level), cat = catOf(r.category);
  const tab = root.dataset.tab || 'grammar';
  const lists = {
    grammar: r.items.grammar.map(g => `<li><div class="from">${esc(g.from)}</div><div class="to">→ ${esc(g.to)}</div>${g.why ? `<div class="small muted">${esc(g.why)}</div>` : ''}</li>`),
    vocab: r.items.vocab.map(v => `<li><div class="to">${esc(v.expr)} <span class="muted" style="font-weight:400">— ${esc(v.ko)}</span></div>${v.ex ? `<div class="small muted">${esc(v.ex)}</div>` : ''}</li>`),
    pron: r.items.pron.map(p => `<li><div class="to">${esc(p.word)} <span class="muted" style="font-weight:400">${esc(p.ipa)} · ${p.first != null ? `${p.first} pts → ` : ''}${p.score} pts</span></div>${p.tip ? `<div class="small muted">${esc(p.tip)}</div>` : ''}</li>`),
    into: (r.items.intonation || []).map(p => `<li><div class="to">${esc(p.sentence)} <span class="muted" style="font-weight:400">· ${p.first != null ? `${p.first} pts → ` : ''}${p.score} pts</span></div>${p.tip ? `<div class="small muted">${esc(p.tip)}</div>` : ''}</li>`)
  };
  root.innerHTML = `
    <p class="muted" style="margin:0 0 10px">${fmtDate(r.date)} · ${esc(lv.name)} · ${esc(cat.name)} · ${r.chapterId.split('-').pop()}. ${esc(r.title)}</p>
    <section class="result-hero">
      <div><div style="opacity:.9">Today's score</div><div class="big">${r.total}<small>/20</small></div></div>
      <div class="sub"><span>Spoken ${r.conv}/10</span><span>Choice ${r.mc}/5</span><span>Writing ${r.short}/5</span></div>
    </section>
    <div class="grid-2" style="margin-top:18px;align-items:start">
      <section class="card">
        <div class="segment" role="tablist" aria-label="Today's summary" style="margin-bottom:14px">
          <button type="button" role="tab" data-rt="grammar" aria-selected="${tab === 'grammar'}">Grammar</button>
          <button type="button" role="tab" data-rt="vocab" aria-selected="${tab === 'vocab'}">Vocabulary</button>
          <button type="button" role="tab" data-rt="pron" aria-selected="${tab === 'pron'}">Pronunciation</button>
          <button type="button" role="tab" data-rt="into" aria-selected="${tab === 'into'}">Intonation</button>
        </div>
        <ul class="item-list">${lists[tab].join('') || (tab === 'pron' && (r.items.intonation || []).length ? '<li class="muted">No weak words this time. 👍</li>' : '') || '<li class="muted">No items this session.</li>'}</ul>
      </section>
      <section class="card">
        <h2 style="font-size:17px;margin-bottom:10px">Report</h2>
        <p class="muted small" style="margin:0 0 12px">Copy the report, or save it as a PDF or text file.</p>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" id="r-copy">Copy report</button>
          <button type="button" class="btn" id="r-pdf">Save as PDF</button>
          <button type="button" class="btn" id="r-save">Save as text</button>
        </div>
        <div class="btn-row" style="margin-top:18px">
          <a class="btn" href="#/home">Home</a>
          <a class="btn btn-dark" href="#/score">See scores</a>
        </div>
      </section>
    </div>`;
  $$('[data-rt]', root).forEach(b => b.addEventListener('click', () => { root.dataset.tab = b.dataset.rt; viewResult(root); }));
  $('#r-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(reportText(r)); toast(`Report copied · ${fmtClock(new Date())}`); }
    catch { toast('Could not copy. Please save it as a file instead.'); }
  });
  $('#r-pdf').addEventListener('click', () => printReport(r));
  $('#r-save').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([reportText(r)], { type: 'text/plain;charset=utf-8' }));
    a.download = `korean-coach-${r.date.slice(0, 10)}.txt`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  delete root.dataset.tab;
}

/* ───────────────────────── 점수 대시보드 ───────────────────────── */
const scoreFilter = { level: 'all', category: 'all', period: '30' };

function viewScore(root) {
  const f = scoreFilter;
  const since = f.period === 'all' ? 0 : Date.now() - Number(f.period) * 864e5;
  let rows = DB.sessions.filter(s => (f.level === 'all' || s.level === f.level) && (f.category === 'all' || s.category === f.category) && Date.parse(s.date) >= since);
  if (f.period === '7') rows = DB.sessions.filter(s => (f.level === 'all' || s.level === f.level) && (f.category === 'all' || s.category === f.category)).slice(-7);
  const totals = rows.map(r => r.total);
  root.innerHTML = `
    <h1 class="section-title" style="font-size:26px">Scores</h1>
    <div class="filters" style="margin:12px 0 18px">
      <select id="f-level" aria-label="Level"><option value="all">Level: all</option>${LEVELS.map(l => `<option value="${l.id}" ${f.level === l.id ? 'selected' : ''}>${l.name}</option>`).join('')}</select>
      <select id="f-cat" aria-label="Course"><option value="all">Course: all</option>${CATEGORIES.map(c => `<option value="${c.id}" ${f.category === c.id ? 'selected' : ''}>${c.name}</option>`).join('')}</select>
      <select id="f-period" aria-label="Period">
        <option value="7" ${f.period === '7' ? 'selected' : ''}>Last 7 sessions</option>
        <option value="30" ${f.period === '30' ? 'selected' : ''}>Last 30 days</option>
        <option value="all" ${f.period === 'all' ? 'selected' : ''}>All</option>
      </select>
    </div>
    <div class="grid-4">
      <div class="stat card"><div class="label">Overall average</div><div class="value">${totals.length ? avg(totals).toFixed(1) : '-'}<small>/20</small></div></div>
      <div class="stat card"><div class="label">Last 7 average</div><div class="value">${totals.length ? avg(totals.slice(-7)).toFixed(1) : '-'}<small>/20</small></div></div>
      <div class="stat card"><div class="label">Best</div><div class="value">${totals.length ? Math.max(...totals) : '-'}<small>/20</small></div></div>
      <div class="stat card"><div class="label">Sessions</div><div class="value">${rows.length}</div></div>
    </div>
    <section class="card chart-wrap" style="margin-top:18px">
      <h2 style="font-size:17px;margin-bottom:8px">${rows.length >= 2 ? `Total ${rows[0].total} → ${rows[rows.length - 1].total}` : 'Score by session'}</h2>
      ${rows.length ? lineChart(rows) : '<p class="muted">No records yet. Finish a session to see it here.</p>'}
      <div class="legend">
        <span><i style="border-color:var(--blue)"></i>Total /20</span>
        <span><i style="border-color:#6B7280"></i>Spoken /10</span>
        <span><i style="border-color:#9CA3AF;border-top-style:dashed"></i>Choice /5</span>
        <span><i style="border-color:#9CA3AF;border-top-style:dotted"></i>Writing /5</span>
      </div>
    </section>
    <div class="grid-2" style="margin-top:18px;align-items:start">
      <section class="card">
        <h2 style="font-size:17px;margin-bottom:12px">Chapter progress</h2>
        ${LEVELS.map(l => `<div style="margin-bottom:12px"><strong style="font-size:14px">${l.name}</strong>
          ${CATEGORIES.map(c => {
            const n = CHAPTERS.filter(x => x.level === l.id && x.category === c.id && bestScore(x.id) !== null).length;
            return `<div class="bars" style="grid-template-columns:150px minmax(0,1fr) 44px;margin-top:6px"><span class="small">${c.name}</span><span class="progress"><span style="width:${n * 5}%"></span></span><span class="small">${n}/20</span></div>`;
          }).join('')}</div>`).join('')}
      </section>
      <section class="card">
        <h2 style="font-size:17px;margin-bottom:6px">Past reports</h2>
        ${rows.length ? `<table class="hist"><thead><tr><th>Date</th><th>Chapter</th><th>Score</th></tr></thead><tbody>
          ${rows.slice().reverse().slice(0, 15).map(r => `<tr><td>${fmtDate(r.date)}</td><td><a href="#/result/${r.id}">${esc(r.title)}</a></td><td>${r.total}/20</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted">No records.</p>'}
      </section>
    </div>`;
  $('#f-level').addEventListener('change', e => { f.level = e.target.value; viewScore(root); });
  $('#f-cat').addEventListener('change', e => { f.category = e.target.value; viewScore(root); });
  $('#f-period').addEventListener('change', e => { f.period = e.target.value; viewScore(root); });
}

function lineChart(rows) {
  const W = 1000, H = 300, L = 44, R = 20, T = 16, B = 40;
  const n = rows.length;
  const x = i => n === 1 ? L + (W - L - R) / 2 : L + i * (W - L - R) / (n - 1);
  const y = v => T + (H - T - B) * (1 - v / 20);
  const line = (key, color, width, dash) => `<polyline fill="none" stroke="${color}" stroke-width="${width}" ${dash ? `stroke-dasharray="${dash}"` : ''} stroke-linejoin="round" points="${rows.map((r, i) => `${x(i).toFixed(1)},${y(r[key]).toFixed(1)}`).join(' ')}"/>`;
  const grid = [0, 5, 10, 15, 20].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#E5E7EB"/><text x="${L - 10}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="#4B5563">${v}</text>`).join('');
  const step = Math.ceil(n / 10);
  const xl = rows.map((r, i) => i % step === 0 || i === n - 1 ? `<text x="${x(i)}" y="${H - 14}" text-anchor="middle" font-size="12" fill="#4B5563">${fmtDate(r.date)}</text>` : '').join('');
  const dots = rows.map((r, i) => `<circle cx="${x(i)}" cy="${y(r.total)}" r="4.5" fill="#1D4ED8"><title>${fmtDate(r.date)} ${esc(r.title)}: total ${r.total}, conversation ${r.conv}, multiple choice ${r.mc}, writing ${r.short}</title></circle>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Line chart of scores by session">${grid}${xl}
    ${line('short', '#9CA3AF', 1.5, '2 3')}${line('mc', '#9CA3AF', 1.5, '6 4')}${line('conv', '#6B7280', 1.5)}${line('total', '#1D4ED8', 3)}${dots}</svg>`;
}

/* ───────────────────────── 설정 ───────────────────────── */
function viewSettings(root) {
  const s = DB.settings;
  loadVoices();
  root.innerHTML = `
    <h1 class="section-title" style="font-size:26px">Settings</h1>
    <div class="grid-2" style="margin-top:16px;align-items:start">
      <section class="card">
        <h2 style="font-size:17px;margin-bottom:14px">Gemini connection</h2>
        <div class="form-row">
          <label for="s-key">Gemini API key</label>
          <input id="s-key" type="password" value="${esc(s.apiKey)}" autocomplete="off" placeholder="AIza…">
          <span class="hint">Get one free from <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio</a>. The key is saved only in this browser.</span>
        </div>
        <div class="form-row">
          <label for="s-text">Model for talk, correction and scoring</label>
          <input id="s-text" type="text" value="${esc(s.textModel)}">
        </div>
        <div class="form-row">
          <label for="s-lite">Light model (chapter material, hints)</label>
          <input id="s-lite" type="text" value="${esc(s.liteModel)}">
          <span class="hint">If a model is retired, pick a new name from the <a href="https://ai.google.dev/gemini-api/docs/models" target="_blank" rel="noopener">model list</a>.</span>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" id="s-save">Save</button>
          <button type="button" class="btn" id="s-test">Test connection</button>
        </div>
        <p id="s-result" class="small" style="margin:12px 0 0"></p>
        <p class="notice" style="margin-top:14px">With a free-tier key, Google may use what you send to improve its services. Do not say real names, company names or real amounts.</p>
      </section>
      <section class="card">
        <h2 style="font-size:17px;margin-bottom:14px">Voice</h2>
        <div class="form-row">
          <label for="s-voice">Korean voice</label>
          <select id="s-voice">
            <option value="">Automatic</option>
            ${voices.map(v => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === s.voiceURI ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}
          </select>
          <span class="hint">${voices.length ? `Found ${voices.length} Korean voice(s).` : 'No Korean voice found. On Windows, add a Korean voice in Settings › Time & language › Speech.'}</span>
        </div>
        <div class="form-row">
          <label for="s-rate">Speed <span id="s-rate-v">${s.rate}</span></label>
          <input id="s-rate" type="range" min="0.7" max="1.2" step="0.05" value="${s.rate}">
        </div>
        <div class="btn-row"><button type="button" class="btn" id="s-voice-test">Test the voice</button></div>
        <p class="small muted" style="margin:12px 0 0">Speech recognition: ${SR ? '<span style="color:var(--green);font-weight:700">available</span>' : '<span style="color:var(--red);font-weight:700">not supported — use Chrome or Edge</span>'}</p>

        <h2 style="font-size:17px;margin:24px 0 10px">Learning records</h2>
        <p class="small muted" style="margin:0 0 10px">${DB.sessions.length} sessions are saved in this browser.</p>
        <div class="btn-row">
          <button type="button" class="btn" id="d-export">Export records</button>
          <label class="btn" for="d-import" style="cursor:pointer">Import records</label>
          <input id="d-import" type="file" accept="application/json" class="sr">
          <button type="button" class="btn" id="d-reset" style="color:var(--red)">Delete all records</button>
        </div>
      </section>
    </div>
    <section class="card" style="margin-top:18px">
      <h2 style="font-size:17px;margin-bottom:6px">My job or field</h2>
      <p class="small muted" style="margin:0 0 14px">Lee Runi's conversation and your 20 custom chapters follow what you write here. University students get Academic Korean instead of Business Korean. Do not write company names or real names.</p>
      <div class="form-row">
        <label for="s-profile">Your job and what you do</label>
        <textarea id="s-profile" class="answer" style="min-height:80px" placeholder="Describe your job and your daily tasks">${esc(s.profile || '')}</textarea>
        <span class="hint">The more specific, the better: your role, daily tasks, who you work with (clients, managers, teams in Korea) and tools you use. (e.g. Sales manager at a semiconductor company. I have video calls with Korean clients, negotiate prices and delivery dates, and handle claims.) If you are a university student, add your major. (e.g. University student, business major) This app is for adults 18 and over.</span>
      </div>
      <p class="small" id="p-state" style="margin:0 0 12px">${hasBiz()
        ? `Using your <strong>custom ${esc(catOf('business').name)} chapters</strong> (saved ${fmtDate(DB.data.bizCustom.createdAt)}).`
        : '<span style="color:var(--amber);font-weight:700">No custom chapters yet.</span> Describe what you do and press the button below.'}</p>
      <div class="btn-row">
        <button type="button" class="btn btn-primary" id="p-build">Save and build my chapters</button>
      </div>
      <p class="small muted" style="margin:12px 0 0">Building new chapters resets chapter progress marks. Your scores stay on the Scores page.</p>
    </section>`;

  const saveForm = () => {
    s.apiKey = $('#s-key').value.trim();
    s.textModel = $('#s-text').value.trim() || DEFAULT_SETTINGS.textModel;
    s.liteModel = $('#s-lite').value.trim() || DEFAULT_SETTINGS.liteModel;
    s.voiceURI = $('#s-voice').value;
    s.rate = Number($('#s-rate').value);
    DB.save();
  };
  $('#s-save').addEventListener('click', () => { saveForm(); toast('Saved.'); });
  $('#p-build').addEventListener('click', async e => {
    const b = e.currentTarget;
    const v = $('#s-profile').value.trim();
    if (!v) { toast('Please describe your job or field.'); return; }
    saveForm();
    if (hasBiz() && v === profileText() && !confirm('You already have chapters for this description. Build new ones? Progress marks will restart from 0.')) return;
    s.profile = v; DB.save();
    b.disabled = true; b.innerHTML = '<span class="spinner"></span> Building your 20 chapters…';
    try { const ac = await buildBizChapters(); toast(`Your 20 ${ac ? 'Academic' : 'Business'} Korean chapters are ready.`); viewSettings(root); openCourse(DB.settings.level, 'business'); }
    catch (err) { toast(err.message, 7000); applyProfile(); b.disabled = false; b.textContent = 'Save and build my chapters'; }
  });
  $('#s-test').addEventListener('click', async () => {
    saveForm();
    const out = $('#s-result'); out.innerHTML = '<span class="spinner"></span> Checking… (retries automatically if the server is busy)';
    const check = async m => {
      try { await geminiOnceRetry(m); return `<span style="color:var(--green);font-weight:700">● ${esc(m)} OK</span>`; }
      catch (e) {
        const c = e instanceof BusyError ? 'var(--amber)' : 'var(--red)';
        return `<span style="color:${c};font-weight:700">● ${esc(m)}: ${esc(e.message)}</span>`;
      }
    };
    out.innerHTML = `${await check(s.textModel)}<br>${await check(s.liteModel)}`;
  });
  $('#s-rate').addEventListener('input', e => { $('#s-rate-v').textContent = e.target.value; });
  $('#s-voice-test').addEventListener('click', () => { saveForm(); speak('안녕하세요, 저는 이루니예요. 같이 한국어 연습해요.'); });
  $('#d-export').addEventListener('click', () => {
    const a = document.createElement('a');
    const data = { sessions: DB.sessions, meta: DB.data.meta, exportedAt: new Date().toISOString() };
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = 'korean-coach-records.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#d-import').addEventListener('change', async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const d = JSON.parse(await file.text());
      if (!Array.isArray(d.sessions)) throw new Error('Wrong file format');
      const ids = new Set(DB.sessions.map(x => x.id));
      d.sessions.forEach(x => { if (!ids.has(x.id)) DB.sessions.push(x); });
      DB.sessions.sort((a, b) => a.date.localeCompare(b.date));
      Object.assign(DB.data.meta, d.meta || {});
      DB.save(); toast('Records imported.'); viewSettings(root);
    } catch (err) { toast('Could not import: ' + err.message); }
  });
  $('#d-reset').addEventListener('click', () => {
    if (!confirm('Delete all records and scores? This cannot be undone.')) return;
    DB.data.sessions = []; DB.save(); toast('Records deleted.'); viewSettings(root);
  });
}

/* ───────────────────────── 시작 ───────────────────────── */
/* Small Talk 구성 변경(뉴스 10 + 잡담 10 → 뉴스 3 + 잡담 17)에 맞춰 예전 기록 번호를 옮김 */
(function migrateSmallTalk() {
  if (DB.data.smallV2) return;
  DB.sessions.forEach(x => {
    const m = /^(\w+)-small-(\d+)$/.exec(x.chapterId || '');
    if (!m) return;
    const n = Number(m[2]);
    if (n >= 11) x.chapterId = `${m[1]}-small-${n - 7}`;          // 잡담 11~20 → 4~13
    else if (n >= 4) x.chapterId = `${m[1]}-small-oldnews-${n}`;  // 예전 뉴스 4~10번은 진도에서 제외
  });
  Object.keys(DB.data.meta).forEach(k => { if (/-small-/.test(k)) delete DB.data.meta[k]; });
  delete DB.data.news; // 새 형식(단어 뜻 포함)으로 다시 검색
  DB.data.smallV2 = true;
  DB.save();
})();
/* 예전 버전 사용자: 프로필을 회계사 내용으로 저장하고, 기존 회계사 Business 챕터(data.js)를 내 맞춤 챕터로 옮김 */
(function migrateProfile() {
  if (DB.data.profileV2) return;
  if (DB.existed && !profileText()) {
    DB.settings.profile = LEGACY_PROFILE;
    const rows = [];
    for (let n = 1; n <= 20; n++) {
      const t = lv => CHAPTERS.find(c => c.id === `${lv}-business-${n}`).title;
      rows.push([t('beginner'), t('intermediate'), t('advanced'), BUSINESS_AREAS[n - 1]]);
    }
    DB.data.bizCustom = { profile: LEGACY_PROFILE, kind: 'work', rows, ver: 0, createdAt: new Date().toISOString() };
  }
  DB.data.profileV2 = true;
  DB.save();
})();
applyProfile();
applyNews();
navigate();
