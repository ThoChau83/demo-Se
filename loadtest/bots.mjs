#!/usr/bin/env node
// Người chơi ảo cho video demo: vào phòng chờ, đợi người điều khiển bấm "Mở quiz" trên host.html,
// trả lời chậm như người thật rồi nộp bài. Khác run.mjs: không reset, không tự mở hay đóng quiz,
// nên người thật vẫn chơi chung được.
//
//   node loadtest/bots.mjs --url https://xxxx.cloudfront.net --users 30
//
// --users     số bot (mặc định 30)
// --min-sec   thời gian làm bài ngắn nhất của một bot, giây (mặc định 30)
// --max-sec   thời gian làm bài dài nhất, giây (mặc định 90). Nên nhỏ hơn thời gian quiz.
// --accuracy  tỉ lệ trả lời đúng, 0..1 (mặc định 0.6). Bot đọc đáp án từ backend/db/questions.json
//             để bảng xếp hạng có điểm cao thấp khác nhau; không có file đó thì chọn ngẫu nhiên.
//
// Bot dùng MSSV bắt đầu bằng 98 và tên "Bot 01", "Bot 02"... để không lẫn với người thật.

import fs from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({
  options: {
    url: { type: 'string' },
    users: { type: 'string', default: '30' },
    'min-sec': { type: 'string', default: '30' },
    'max-sec': { type: 'string', default: '90' },
    accuracy: { type: 'string', default: '0.6' },
  },
});

if (!opt.url) {
  console.error('Thiếu --url, ví dụ: --url https://xxxx.cloudfront.net');
  process.exit(1);
}

const BASE = opt.url.replace(/\/+$/, '') + '/api';
const USERS = Number(opt.users);
const MIN_MS = Number(opt['min-sec']) * 1000;
const MAX_MS = Number(opt['max-sec']) * 1000;
const ACCURACY = Number(opt.accuracy);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

let answerKey = {};
try {
  const file = new URL('../backend/db/questions.json', import.meta.url);
  answerKey = Object.fromEntries(JSON.parse(fs.readFileSync(file, 'utf8')).map((q) => [q.id, q.correct]));
} catch {
  console.log('Không đọc được questions.json, bot sẽ chọn đáp án ngẫu nhiên.');
}

function pick(questionId) {
  const correct = answerKey[questionId];
  if (correct && Math.random() < ACCURACY) return correct;
  const others = ['A', 'B', 'C', 'D'].filter((c) => c !== correct);
  return others[Math.floor(Math.random() * others.length)];
}

async function call(method, path, { token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Player-Token'] = token;
  try {
    const res = await fetch(BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    return { code: res.status, data };
  } catch (e) {
    return { code: 'network', data: { error: e.message } };
  }
}

const count = { joined: 0, started: 0, submitted: 0, late: 0, failed: 0 };

async function bot(i) {
  const num = String(i).padStart(2, '0');
  const mssv = '98' + String(i).padStart(6, '0');
  await sleep(rand(0, 10_000)); // vào phòng rải rác như cả lớp quét QR

  const j = await call('POST', '/join', { body: { mssv, name: `Bot ${num}` } });
  if (j.code !== 201) {
    count.failed++;
    console.log(`Bot ${num} không vào được: ${j.code} ${j.data?.error ?? ''}`);
    return;
  }
  count.joined++;
  const token = j.data.token;

  // Chờ người điều khiển mở quiz.
  for (;;) {
    const s = await call('GET', '/status');
    if (s.data?.status === 'open') break;
    if (s.data?.status === 'closed') return;
    await sleep(2000);
  }

  const q = await call('GET', '/questions', { token });
  if (q.code !== 200) {
    count.failed++;
    return;
  }
  count.started++;

  const total = rand(MIN_MS, MAX_MS);
  const perQuestion = total / q.data.questions.length;
  for (const question of q.data.questions) {
    await sleep(rand(perQuestion * 0.5, perQuestion * 1.5));
    const r = await call('PUT', `/answers/${question.id}`, { token, body: { choice: pick(question.id) } });
    if (r.code === 409) {
      count.late++; // hết giờ trước khi bot làm xong: các câu đã chọn vẫn được chấm
      return;
    }
  }

  const sub = await call('POST', '/submit', { token });
  if (sub.code === 200) count.submitted++;
  else count.late++;
}

console.log(`Thả ${USERS} bot vào ${BASE}. Bot sẽ chờ tới khi bấm "Mở quiz" trên host.html.`);
const timer = setInterval(() => {
  console.log(`  vào phòng ${count.joined} · đang làm ${count.started - count.submitted - count.late} · đã nộp ${count.submitted}`);
}, 5000);

await Promise.all(Array.from({ length: USERS }, (_, i) => bot(i + 1)));
clearInterval(timer);
console.log(
  `Xong: ${count.joined} bot vào phòng, ${count.submitted} nộp bài, ${count.late} hết giờ, ${count.failed} lỗi.`,
);
