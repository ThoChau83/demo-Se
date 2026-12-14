'use strict';

// Màn hình điều khiển cho Thọ: mở, đóng, theo dõi số người và xem kết quả.

const KEY_STORE = 'quiz_admin_key';
const el = (id) => document.getElementById(id);

let stats = null;
let clockOffset = 0;
let resultsShownFor = null; // finalized: chỉ tải kết quả một lần mỗi lượt quiz

// Màn hình này chiếu cho cả lớp nên che bớt MSSV. File CSV vẫn có MSSV đầy đủ.
const maskMssv = (m) => m.slice(0, 2) + '****' + m.slice(-2);

function fmtDuration(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

async function adminApi(method, path, body) {
  const headers = { 'X-Admin-Key': localStorage.getItem(KEY_STORE) || '' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch('/api/admin' + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  if (path.endsWith('.csv') && res.ok) return res.blob();
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error((data && data.error) || `Lỗi ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- Đăng nhập ----------

function showLogin(msg) {
  el('dash').classList.add('hidden');
  el('login').classList.remove('hidden');
  const box = el('login-error');
  box.textContent = msg || '';
  box.classList.toggle('hidden', !msg);
}

el('login-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  localStorage.setItem(KEY_STORE, el('key').value.trim());
  start();
});

el('btn-logout').addEventListener('click', () => {
  localStorage.removeItem(KEY_STORE);
  location.reload();
});

// ---------- Theo dõi ----------

let pollTimer = null;
async function refresh() {
  try {
    const t0 = Date.now();
    stats = await adminApi('GET', '/stats');
    clockOffset = stats.now - (t0 + Date.now()) / 2;
    render();
  } catch (e) {
    if (e.status === 401) {
      clearInterval(pollTimer);
      localStorage.removeItem(KEY_STORE);
      return showLogin('Sai admin key.');
    }
    el('action-msg').textContent = 'Không kết nối được server, đang thử lại…';
  }
}

function render() {
  const s = stats;
  const labels = { waiting: 'Đang chờ', open: 'Đang mở', closed: 'Đã đóng' };
  const badge = el('status-badge');
  badge.textContent = labels[s.status];
  badge.className = 'badge ' + s.status;

  el('t-joined').textContent = s.joined;
  el('t-started').textContent = s.started;
  el('t-submitted').textContent = s.submitted;
  el('t-requests').textContent = s.requests.toLocaleString('vi-VN');

  el('open-group').classList.toggle('hidden', s.status !== 'waiting');
  el('btn-close').classList.toggle('hidden', s.status !== 'open');
  el('btn-export').classList.toggle('hidden', !s.resultsReady);
  el('btn-csv').classList.toggle('hidden', !s.resultsReady);

  const ex = s.lastExport;
  el('export-info').textContent = !ex
    ? ''
    : ex.error
      ? `Lưu CSV lỗi: ${ex.error}. Bấm "Tải CSV về máy" để lấy bản dự phòng.`
      : `CSV đã lưu: ${ex.location}`;

  if (s.status === 'closed' && !s.resultsReady) el('action-msg').textContent = 'Đã đóng, đang chấm điểm…';
  else if (el('action-msg').textContent.startsWith('Đã đóng') || el('action-msg').textContent.startsWith('Không kết nối'))
    el('action-msg').textContent = '';

  if (s.resultsReady && resultsShownFor !== s.openedAt) {
    resultsShownFor = s.openedAt;
    loadResults();
  }
  if (!s.resultsReady) {
    resultsShownFor = null;
    el('results').classList.add('hidden');
  }
  updateCountdown();
}

function updateCountdown() {
  if (!stats) return;
  const c = el('countdown');
  if (stats.status === 'open') c.textContent = fmtDuration(stats.closesAt - (Date.now() + clockOffset));
  else if (stats.status === 'waiting') c.textContent = fmtDuration(Number(el('minutes').value || 0) * 60000);
  else c.textContent = '0:00';
}

async function loadResults() {
  let r;
  try {
    r = await adminApi('GET', '/results');
  } catch {
    resultsShownFor = null; // thử lại ở lần refresh sau
    return;
  }

  const podium = el('podium');
  podium.replaceChildren();
  ['🥇', '🥈', '🥉'].forEach((medal, i) => {
    const p = r.players[i];
    const box = document.createElement('div');
    const m = document.createElement('div');
    m.className = 'medal';
    m.textContent = medal;
    const n = document.createElement('div');
    n.className = 'pname';
    n.textContent = p ? p.name : '—';
    const meta = document.createElement('div');
    meta.className = 'pmeta';
    meta.textContent = p ? `${maskMssv(p.mssv)} · ${p.correct}/${r.total} câu · ${fmtDuration(p.durationMs)}` : '';
    box.append(m, n, meta);
    podium.append(box);
  });

  const body = el('rank-body');
  body.replaceChildren();
  for (const p of r.players.slice(0, 10)) {
    const tr = document.createElement('tr');
    for (const v of [p.rank, maskMssv(p.mssv), p.name, `${p.correct}/${r.total}`, fmtDuration(p.durationMs)]) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.append(td);
    }
    body.append(tr);
  }

  const hard = el('hard');
  hard.replaceChildren();
  const top = [...r.questions].sort((a, b) => b.wrongRate - a.wrongRate).slice(0, 3);
  for (const q of top) {
    const card = document.createElement('div');
    card.className = 'card';
    const h = document.createElement('h3');
    h.textContent = `Câu ${q.id} · ${Math.round(q.wrongRate * 100)}% sai`;
    const t = document.createElement('p');
    t.textContent = q.text;
    const a = document.createElement('p');
    a.className = 'explain';
    a.textContent = `Đáp án ${q.correct}: ${q.options['ABCD'.indexOf(q.correct)]}. ${q.explanation}`;
    card.append(h, t, a);
    hard.append(card);
  }
  el('results').classList.remove('hidden');
}

// ---------- Nút bấm ----------

async function action(fn, okMsg) {
  const msg = el('action-msg');
  try {
    await fn();
    msg.textContent = okMsg || '';
    await refresh();
  } catch (e) {
    msg.textContent = e.message;
  }
}

el('minutes').addEventListener('input', updateCountdown);

el('btn-open').addEventListener('click', () => {
  const minutes = Number(el('minutes').value);
  if (!(minutes >= 0.5 && minutes <= 60)) return (el('action-msg').textContent = 'Thời gian từ 0,5 đến 60 phút.');
  action(() => adminApi('POST', '/open', { durationSec: Math.round(minutes * 60) }), 'Đã mở quiz.');
});

el('btn-close').addEventListener('click', () => {
  if (!confirm('Đóng quiz ngay? Ai chưa nộp sẽ bị tính đến thời điểm này.')) return;
  action(() => adminApi('POST', '/close'), 'Đã đóng quiz.');
});

el('btn-export').addEventListener('click', () => action(() => adminApi('POST', '/export')));

el('btn-csv').addEventListener('click', () =>
  action(async () => {
    const blob = await adminApi('GET', '/results.csv');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'quiz-results.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }),
);

el('btn-reset').addEventListener('click', () => {
  const typed = prompt('Reset sẽ XÓA toàn bộ người chơi và kết quả. Gõ RESET để xác nhận.');
  if (typed !== 'RESET') return;
  action(() => adminApi('POST', '/reset', { confirm: 'RESET' }), 'Đã reset.');
});

// ---------- Khởi động ----------

function start() {
  if (!localStorage.getItem(KEY_STORE)) return showLogin();
  el('login').classList.add('hidden');
  el('dash').classList.remove('hidden');
  el('join-url').textContent = location.host;
  clearInterval(pollTimer);
  refresh();
  pollTimer = setInterval(refresh, 2000);
}

setInterval(updateCountdown, 250);
start();
