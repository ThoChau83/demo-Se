#!/usr/bin/env node
// Giả lập N sinh viên làm quiz cùng lúc để đo tải, rồi kiểm tra điểm có được chấm đúng không.
//
//   node loadtest/run.mjs --url http://localhost:3000 --admin-key <key> --users 60 --reset
//   node loadtest/run.mjs --url https://xxxx.cloudfront.net --admin-key <key> --users 60 --reset --cleanup
//
// Bot dùng MSSV bắt đầu bằng 99 để không trùng sinh viên thật.
// --reset   : xóa dữ liệu cũ trước khi chạy (bắt buộc nếu quiz không ở trạng thái chờ)
// --cleanup : xóa dữ liệu bot sau khi chạy xong
// --think   : thời gian nghĩ tối đa mỗi câu, mili giây (mặc định 2000; đặt 0 để dồn tải tối đa)

import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    'admin-key': { type: 'string', default: process.env.ADMIN_KEY ?? '' },
    users: { type: 'string', default: '60' },
    think: { type: 'string', default: '2000' },
    duration: { type: 'string', default: '300' },
    reset: { type: 'boolean', default: false },
    cleanup: { type: 'boolean', default: false },
  },
});

const BASE = opt.url.replace(/\/+$/, '') + '/api';
const USERS = Number(opt.users);
const THINK = Number(opt.think);
const DURATION = Number(opt.duration);
const ADMIN_KEY = opt['admin-key'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

// ---------- Đo đạc ----------

const metrics = new Map(); // nhãn -> { lat: [], codes: Map }
function record(label, ms, code) {
  if (!metrics.has(label)) metrics.set(label, { lat: [], codes: new Map() });
  const m = metrics.get(label);
  m.lat.push(ms);
  m.codes.set(code, (m.codes.get(code) ?? 0) + 1);
}

async function call(label, method, path, { token, body, admin } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Player-Token'] = token;
  if (admin) headers['X-Admin-Key'] = ADMIN_KEY;
  const t0 = performance.now();
  let code;
  let data = null;
  try {
    const res = await fetch(BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    code = res.status;
    data = code === 204 ? null : await res.json().catch(() => null);
  } catch (e) {
    code = e.name === 'TimeoutError' ? 'timeout' : 'network';
  }
  record(label, performance.now() - t0, code);
  return { code, data };
}

const adminCall = (method, path, body) => call('admin', method, '/admin' + path, { admin: true, body });

// ---------- Một sinh viên giả ----------

let joined = 0;

async function bot(i) {
  const mssv = '99' + String(i).padStart(6, '0');
  await sleep(rand(0, 3000)); // mọi người quét QR không cùng một lúc

  const j = await call('POST /join', 'POST', '/join', { body: { mssv, name: `Bot ${String(i).padStart(3, '0')}` } });
  if (j.code !== 201) return { ok: false, why: `join → ${j.code} ${j.data?.error ?? ''}` };
  const token = j.data.token;
  joined++;

  for (;;) {
    const s = await call('GET /status', 'GET', '/status');
    if (s.data?.status === 'open') break;
    if (s.data?.status === 'closed') return { ok: false, why: 'quiz đóng trước khi bot bắt đầu' };
    await sleep(2000);
  }

  const q = await call('GET /questions', 'GET', '/questions', { token });
  if (q.code !== 200) return { ok: false, why: `questions → ${q.code}` };

  const choices = {};
  for (const question of q.data.questions) {
    if (THINK > 0) await sleep(rand(THINK / 4, THINK));
    const c = 'ABCD'[Math.floor(Math.random() * 4)];
    const r = await call('PUT /answers/:id', 'PUT', `/answers/${question.id}`, { token, body: { choice: c } });
    if (r.code === 204) choices[question.id] = c;
  }

  const sub = await call('POST /submit', 'POST', '/submit', { token });
  if (sub.code !== 200) return { ok: false, why: `submit → ${sub.code}` };

  for (;;) {
    await sleep(3000);
    const s = await call('GET /status', 'GET', '/status');
    if (s.data?.resultsReady) break;
  }
  const res = await call('GET /results', 'GET', '/results', { token });
  if (res.code !== 200) return { ok: false, why: `results → ${res.code}` };

  // Tự chấm lại từ đáp án công bố, so với điểm server trả về.
  const key = Object.fromEntries(res.data.questions.map((x) => [x.id, x.correct]));
  const expected = Object.entries(choices).filter(([id, c]) => key[id] === c).length;
  const okScore = sub.data.correct === expected && res.data.me?.correct === expected;
  return okScore
    ? { ok: true, rank: res.data.me.rank }
    : { ok: false, why: `chấm sai: server ${sub.data.correct}/${res.data.me?.correct}, đúng ra ${expected}` };
}

// ---------- Chạy ----------

function pct(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

async function main() {
  console.log(`Mục tiêu: ${BASE}, ${USERS} người, nghĩ tối đa ${THINK} ms mỗi câu`);

  const st = await adminCall('GET', '/stats');
  if (st.code === 401) throw new Error('Sai admin key (--admin-key).');
  if (st.code !== 200) throw new Error(`Không gọi được server: ${st.code}`);

  if (opt.reset) {
    await adminCall('POST', '/reset', { confirm: 'RESET' });
    console.log('Đã reset dữ liệu cũ.');
  } else if (st.data.status !== 'waiting' || st.data.joined > 0) {
    throw new Error('Quiz đang có dữ liệu. Chạy lại với --reset (sẽ xóa dữ liệu cũ).');
  }

  const t0 = Date.now();
  const bots = Array.from({ length: USERS }, (_, i) => bot(i + 1));

  // Chờ mọi bot vào phòng rồi mới mở quiz, giống trên lớp.
  const joinDeadline = Date.now() + 30_000;
  while (joined < USERS && Date.now() < joinDeadline) await sleep(500);
  console.log(`${joined}/${USERS} bot đã vào phòng sau ${((Date.now() - t0) / 1000).toFixed(1)} giây. Mở quiz.`);
  const openAt = Date.now();
  const op = await adminCall('POST', '/open', { durationSec: DURATION });
  if (op.code !== 200) throw new Error(`Không mở được quiz: ${op.data?.error}`);

  // Ai cũng nộp rồi thì đóng sớm, không chờ hết giờ.
  for (;;) {
    await sleep(1000);
    const s = await adminCall('GET', '/stats');
    if (s.data?.status !== 'open') break;
    if (s.data?.submitted >= joined) {
      await adminCall('POST', '/close');
      break;
    }
  }
  const closedAt = Date.now();

  const results = await Promise.all(bots);
  const elapsed = (Date.now() - t0) / 1000;

  // ---------- Báo cáo ----------
  console.log(`\nQuiz mở ${((closedAt - openAt) / 1000).toFixed(1)} giây, tổng thời gian chạy ${elapsed.toFixed(1)} giây.\n`);
  const rows = [];
  let total = 0;
  let errors = 0;
  for (const [label, m] of metrics) {
    if (label === 'admin') continue;
    const sorted = [...m.lat].sort((a, b) => a - b);
    const bad = [...m.codes].filter(([c]) => !(typeof c === 'number' && c < 300));
    const badCount = bad.reduce((s, [, n]) => s + n, 0);
    total += sorted.length;
    errors += badCount;
    rows.push({
      'API': label,
      'Số request': sorted.length,
      'Lỗi': badCount ? `${badCount} (${bad.map(([c, n]) => `${c}×${n}`).join(', ')})` : 0,
      'p50 ms': Math.round(pct(sorted, 50)),
      'p95 ms': Math.round(pct(sorted, 95)),
      'p99 ms': Math.round(pct(sorted, 99)),
      'max ms': Math.round(sorted.at(-1)),
    });
  }
  console.table(rows);
  console.log(`Tổng: ${total} request, ${errors} lỗi, trung bình ${(total / elapsed).toFixed(1)} request/giây.`);

  const ok = results.filter((r) => r.ok).length;
  console.log(`Bot hoàn thành và được chấm đúng: ${ok}/${USERS}`);
  const fails = results.filter((r) => !r.ok);
  if (fails.length) {
    const why = new Map();
    for (const f of fails) why.set(f.why, (why.get(f.why) ?? 0) + 1);
    for (const [w, n] of why) console.log(`  ${n} bot lỗi: ${w}`);
  }

  if (opt.cleanup) {
    await adminCall('POST', '/reset', { confirm: 'RESET' });
    console.log('Đã xóa dữ liệu bot (--cleanup).');
  } else {
    console.log('Dữ liệu bot vẫn còn. Nhớ bấm Reset trên trang /host.html trước buổi thật.');
  }
  process.exitCode = ok === USERS && errors === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('Dừng:', err.message);
  process.exitCode = 1;
});
