'use strict';

// Màn hình người chơi. Mỗi người tự làm theo tốc độ riêng; trình duyệt chỉ hỏi server
// trạng thái quiz (chờ / đang mở / đã đóng) theo chu kỳ, không cần đồng bộ từng câu.

const API = '/api';
const TOKEN_KEY = 'quiz_token';
const ANSWERS_KEY = 'quiz_answers';
const SCREENS = ['loading', 'join', 'wait', 'quiz', 'done', 'results'];

const el = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let status = null; // trạng thái mới nhất từ /api/status
let clockOffset = 0; // giờ server - giờ máy
let me = null;
let questions = [];
let answers = {}; // id câu -> 'A'..'D'
let current = 0;
let submitting = false;

// Mỗi lần chuyển màn hình tăng gen, các vòng lặp cũ thấy gen đổi thì tự dừng.
let gen = 0;
const enter = () => ++gen;

function show(name, loadingText) {
  for (const s of SCREENS) el('screen-' + s).classList.toggle('hidden', s !== name);
  if (name === 'loading') el('loading-text').textContent = loadingText || 'Đang tải…';
  window.scrollTo(0, 0);
}

function fmtDuration(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const serverNow = () => Date.now() + clockOffset;

// ---------- Gọi API ----------

async function api(method, path, body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) headers['X-Player-Token'] = token;

  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    el('net').classList.remove('hidden');
    const err = new Error('Mất kết nối, thử lại sau.');
    err.network = true;
    throw err;
  }
  el('net').classList.toggle('hidden', res.status < 500);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error((data && data.error) || `Lỗi ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function refreshStatus() {
  const t0 = Date.now();
  const s = await api('GET', '/status');
  clockOffset = s.now - (t0 + Date.now()) / 2;
  status = s;
  return s;
}

// Gọi fn mỗi ms mili giây cho đến khi fn trả về true hoặc màn hình đổi.
function poll(ms, fn) {
  const my = gen;
  const loop = async () => {
    if (my !== gen) return;
    let stop = false;
    try {
      stop = await fn();
    } catch {
      /* lỗi mạng: thử lại ở vòng sau */
    }
    if (!stop && my === gen) setTimeout(loop, ms);
  };
  setTimeout(loop, ms);
}

// ---------- Khởi động ----------

async function boot() {
  enter();
  show('loading');
  try {
    await refreshStatus();
  } catch {
    await sleep(2000);
    return boot();
  }

  if (!localStorage.getItem(TOKEN_KEY)) {
    return status.status === 'closed' ? goResults() : show('join');
  }

  try {
    me = await api('GET', '/me');
  } catch (e) {
    if (e.status === 401) {
      // Quiz đã được reset, phải tham gia lại.
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(ANSWERS_KEY);
      return boot();
    }
    await sleep(2000);
    return boot();
  }
  route();
}

function route() {
  if (me.submittedAt || status.status === 'closed') return goDone();
  if (status.status === 'waiting') return goWait();
  return goQuiz();
}

// ---------- Tham gia ----------

el('join-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const mssv = el('mssv').value.trim();
  const name = el('name').value.trim();
  const box = el('join-error');
  const fail = (msg) => {
    box.textContent = msg;
    box.classList.remove('hidden');
  };
  if (!/^\d{8}$/.test(mssv)) return fail('MSSV phải gồm 8 chữ số.');
  if (name.length < 2) return fail('Bạn nhập họ tên nhé.');

  const btn = el('join-btn');
  btn.disabled = true;
  try {
    const r = await api('POST', '/join', { mssv, name });
    localStorage.setItem(TOKEN_KEY, r.token);
    localStorage.removeItem(ANSWERS_KEY);
    me = { mssv: r.mssv, name: r.name, startedAt: null, submittedAt: null, answers: {}, score: null };
    box.classList.add('hidden');
    await refreshStatus().catch(() => {});
    route();
  } catch (e) {
    fail(e.message);
  } finally {
    btn.disabled = false;
  }
});

// ---------- Phòng chờ ----------

function goWait() {
  enter();
  el('wait-who').textContent = `${me.name} · ${me.mssv}`;
  show('wait');
  poll(2000, async () => {
    const s = await refreshStatus();
    if (s.status === 'waiting') return false;
    route();
    return true;
  });
}

// ---------- Làm bài ----------

// Lưu từng câu ngay khi chọn. Các lệnh lưu chạy lần lượt để lựa chọn mới nhất luôn thắng.
let saveChain = Promise.resolve();
const pending = new Map(); // id câu -> lựa chọn chưa lưu được

function queueSave(qid, choice) {
  pending.set(qid, choice);
  saveChain = saveChain.then(() => saveOne(qid)).catch(() => {});
}

async function saveOne(qid) {
  if (!pending.has(qid)) return;
  const choice = pending.get(qid);
  try {
    await api('PUT', `/answers/${qid}`, { choice });
    if (pending.get(qid) === choice) pending.delete(qid);
  } catch (e) {
    // Lỗi 4xx (hết giờ, đã nộp) thì thử lại cũng vô ích.
    if (e.status && e.status < 500) pending.delete(qid);
    else throw e;
  }
}

function flushPending() {
  saveChain = saveChain
    .then(async () => {
      for (const qid of [...pending.keys()]) await saveOne(qid).catch(() => {});
    })
    .catch(() => {});
  return saveChain;
}

async function goQuiz() {
  const my = enter();
  show('loading', 'Đang tải câu hỏi…');
  try {
    questions = (await api('GET', '/questions')).questions;
  } catch (e) {
    if (my !== gen) return;
    if (e.status === 409) {
      // Đã nộp bài hoặc quiz vừa đóng.
      await refreshStatus().catch(() => {});
      me = await api('GET', '/me').catch(() => me);
      if (!me.submittedAt && status.status === 'open') me.submittedAt = Date.now();
      return route();
    }
    await sleep(2000);
    if (my === gen) goQuiz();
    return;
  }
  if (my !== gen) return;

  // Ghép câu trả lời trên server với câu đã chọn trên máy (phòng khi tải lại trang lúc mất mạng).
  const local = JSON.parse(localStorage.getItem(ANSWERS_KEY) || '{}');
  answers = { ...me.answers, ...local };
  for (const [qid, c] of Object.entries(local)) {
    if (me.answers[qid] !== c) queueSave(Number(qid), c);
  }
  const firstOpen = questions.findIndex((q) => !answers[q.id]);
  current = firstOpen === -1 ? questions.length - 1 : firstOpen;

  renderQuestion();
  show('quiz');

  const updateTimer = () => {
    const left = status.closesAt - serverNow();
    el('timer').textContent = fmtDuration(left);
    el('timer').classList.toggle('urgent', left <= 30_000);
    if (left <= 0) {
      submit(true);
      return false;
    }
    return true;
  };
  updateTimer();
  const timerId = setInterval(() => {
    if (my !== gen || !updateTimer()) clearInterval(timerId);
  }, 250);

  // Hỏi trạng thái để biết nhóm 8 có đóng quiz sớm không, đồng thời gửi lại câu chưa lưu được.
  poll(5000, async () => {
    if (pending.size) flushPending();
    const s = await refreshStatus();
    if (s.status === 'open') return false;
    submit(true);
    return true;
  });
}

function renderQuestion() {
  const q = questions[current];
  el('q-progress').textContent = `Câu ${current + 1}/${questions.length}`;
  el('q-text').textContent = q.text;

  const box = el('options');
  box.replaceChildren();
  q.options.forEach((text, i) => {
    const letter = 'ABCD'[i];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'option' + (answers[q.id] === letter ? ' selected' : '');
    const l = document.createElement('span');
    l.className = 'letter';
    l.textContent = letter;
    const t = document.createElement('span');
    t.textContent = text;
    b.append(l, t);
    b.addEventListener('click', () => choose(q.id, letter));
    box.append(b);
  });

  const dots = el('dots');
  dots.replaceChildren();
  questions.forEach((qq, i) => {
    const d = document.createElement('button');
    d.type = 'button';
    d.className = 'dot' + (answers[qq.id] ? ' done' : '') + (i === current ? ' current' : '');
    d.textContent = i + 1;
    d.addEventListener('click', () => {
      current = i;
      renderQuestion();
    });
    dots.append(d);
  });

  el('prev').disabled = current === 0;
  el('next').disabled = current === questions.length - 1;
  const done = questions.filter((qq) => answers[qq.id]).length;
  el('submit').textContent = `Nộp bài (${done}/${questions.length} câu)`;
}

function choose(qid, letter) {
  answers[qid] = letter;
  localStorage.setItem(ANSWERS_KEY, JSON.stringify(answers));
  queueSave(qid, letter);
  renderQuestion();
  // Tự sang câu tiếp theo cho nhanh, vẫn quay lại sửa được.
  const at = current;
  if (current < questions.length - 1) {
    setTimeout(() => {
      if (current === at && !el('screen-quiz').classList.contains('hidden')) {
        current++;
        renderQuestion();
      }
    }, 250);
  }
}

el('prev').addEventListener('click', () => {
  if (current > 0) current--;
  renderQuestion();
});
el('next').addEventListener('click', () => {
  if (current < questions.length - 1) current++;
  renderQuestion();
});
el('submit').addEventListener('click', () => submit(false));

async function submit(auto) {
  if (submitting) return;
  if (!auto) {
    const missing = questions.filter((q) => !answers[q.id]).length;
    const msg = missing
      ? `Bạn còn ${missing} câu chưa trả lời. Vẫn nộp bài?`
      : 'Nộp bài? Sau khi nộp sẽ không sửa được.';
    if (!confirm(msg)) return;
  }
  submitting = true;
  enter();
  show('loading', auto ? 'Hết giờ, đang nộp bài…' : 'Đang nộp bài…');

  await flushPending();
  let result = null;
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      result = await api('POST', '/submit');
      break;
    } catch (e) {
      if (e.status && e.status < 500) break; // hết giờ: các câu đã lưu vẫn được tính
      await sleep(2000);
    }
  }
  submitting = false;
  me.submittedAt = me.submittedAt || Date.now();
  me.score = result;
  goDone();
}

// ---------- Đã nộp, chờ kết quả ----------

function goDone() {
  enter();
  const scoreBox = el('done-score');
  scoreBox.replaceChildren();
  if (me && me.score) {
    const strong = document.createElement('strong');
    strong.textContent = `${me.score.correct}/${me.score.total}`;
    scoreBox.append(strong, `câu đúng · ${fmtDuration(me.score.durationMs)}`);
  }
  el('done-msg').textContent = 'Đáp án và bảng xếp hạng sẽ hiện khi quiz kết thúc.';
  show('done');

  const check = async () => {
    const s = await refreshStatus();
    if (s.resultsReady) {
      goResults();
      return true;
    }
    if (s.status === 'closed') el('done-msg').textContent = 'Quiz đã kết thúc, đang chấm điểm…';
    return false;
  };
  check().catch(() => {});
  poll(3000, check);
}

// ---------- Kết quả ----------

async function goResults() {
  const my = enter();
  show('loading', 'Đang tải kết quả…');
  let r;
  try {
    r = await api('GET', '/results');
  } catch {
    await sleep(2000);
    if (my === gen) goResults();
    return;
  }
  if (my !== gen) return;

  const meBox = el('me-result');
  meBox.replaceChildren();
  if (r.me && r.me.rank) {
    const strong = document.createElement('strong');
    strong.textContent = `Hạng ${r.me.rank}/${r.participants}`;
    meBox.append(strong, `${r.me.correct}/${r.total} câu đúng · ${fmtDuration(r.me.durationMs)}`);
  } else if (r.me) {
    meBox.textContent = 'Bạn chưa làm bài.';
  } else {
    meBox.textContent = `Quiz đã kết thúc với ${r.participants} người tham gia.`;
  }

  const board = el('leaderboard');
  board.replaceChildren();
  const medals = ['🥇', '🥈', '🥉'];
  for (const p of r.leaderboard) {
    const li = document.createElement('li');
    const rank = document.createElement('span');
    rank.className = 'rank';
    rank.textContent = medals[p.rank - 1] || p.rank;
    const who = document.createElement('div');
    who.className = 'who-col';
    const n = document.createElement('div');
    n.textContent = p.name;
    const m = document.createElement('div');
    m.textContent = p.mssv;
    who.append(n, m);
    const pts = document.createElement('div');
    pts.className = 'pts';
    const c = document.createElement('div');
    c.textContent = `${p.correct}/${r.total}`;
    const t = document.createElement('div');
    t.textContent = fmtDuration(p.durationMs);
    pts.append(c, t);
    li.append(rank, who, pts);
    board.append(li);
  }

  const keyBox = el('answer-key');
  keyBox.replaceChildren();
  const mine = (r.me && r.me.choices) || {};
  for (const q of r.questions) {
    const card = document.createElement('div');
    card.className = 'card';
    const h = document.createElement('h3');
    h.textContent = `Câu ${q.id}. ${q.text}`;
    const ul = document.createElement('ul');
    q.options.forEach((text, i) => {
      const letter = 'ABCD'[i];
      const li = document.createElement('li');
      li.textContent = `${letter}. ${text}`;
      if (letter === q.correct) li.classList.add('correct');
      else if (mine[q.id] === letter) li.classList.add('picked-wrong');
      if (mine[q.id] === letter) {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = '← bạn chọn';
        li.append(tag);
      }
      ul.append(li);
    });
    const p = document.createElement('p');
    p.className = 'explain';
    p.textContent = `${q.explanation} (${Math.round(q.wrongRate * 100)}% trả lời sai)`;
    card.append(h, ul, p);
    keyBox.append(card);
  }
  show('results');
}

boot();
