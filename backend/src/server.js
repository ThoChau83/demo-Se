import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config, assertServerConfig } from './config.js';
import { pool } from './db.js';
import { HttpError } from './errors.js';
import * as quiz from './quiz.js';

assertServerConfig();
await quiz.init();

const app = express();
app.disable('x-powered-by');

// Đếm request của người chơi (không tính màn hình điều khiển) để đưa vào slide kết quả.
let requestCount = 0;
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.path.startsWith('/admin')) requestCount++;
  next();
});
app.use(express.json({ limit: '10kb' }));

// ---------- Xác thực ----------

const TOKEN_RE = /^[a-f0-9]{32}$/;

async function requirePlayer(req, res, next) {
  const token = req.get('x-player-token') ?? '';
  if (!TOKEN_RE.test(token)) throw new HttpError(401, 'Bạn chưa tham gia quiz.');
  const player = await quiz.findPlayer(token);
  if (!player) throw new HttpError(401, 'Phiên chơi không còn hợp lệ, hãy tham gia lại.');
  req.player = player;
  next();
}

async function optionalPlayer(req, res, next) {
  const token = req.get('x-player-token') ?? '';
  req.player = TOKEN_RE.test(token) ? await quiz.findPlayer(token) : null;
  next();
}

// So sánh băm SHA-256 để hai chuỗi luôn dài bằng nhau, tránh lộ thông tin qua thời gian so sánh.
const adminKeyHash = crypto.createHash('sha256').update(config.adminKey).digest();
function requireAdmin(req, res, next) {
  const given = crypto.createHash('sha256').update(req.get('x-admin-key') ?? '').digest();
  if (!crypto.timingSafeEqual(given, adminKeyHash)) throw new HttpError(401, 'Sai admin key.');
  next();
}

// ---------- API người chơi ----------

app.get('/api/health', async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true });
});

app.get('/api/status', (req, res) => res.json(quiz.getStatus()));

app.post('/api/join', async (req, res) => {
  const mssv = String(req.body?.mssv ?? '').trim();
  const name = String(req.body?.name ?? '').trim().replace(/\s+/g, ' ');
  if (!/^\d{8}$/.test(mssv)) throw new HttpError(400, 'MSSV phải gồm 8 chữ số.');
  if (name.length < 2 || name.length > 60) throw new HttpError(400, 'Họ tên dài từ 2 đến 60 ký tự.');
  const result = await quiz.join(mssv, name);
  console.log(`[join] ${mssv}`);
  res.status(201).json(result);
});

app.get('/api/me', requirePlayer, async (req, res) => res.json(await quiz.me(req.player)));

app.get('/api/questions', requirePlayer, async (req, res) => {
  res.json({ questions: await quiz.startQuiz(req.player) });
});

app.put('/api/answers/:questionId', requirePlayer, async (req, res) => {
  const questionId = Number(req.params.questionId);
  const choice = String(req.body?.choice ?? '');
  await quiz.saveAnswer(req.player, questionId, choice);
  res.status(204).end();
});

app.post('/api/submit', requirePlayer, async (req, res) => res.json(await quiz.submit(req.player)));

app.get('/api/results', optionalPlayer, async (req, res) => res.json(await quiz.publicResults(req.player)));

// ---------- API điều khiển ----------

const admin = express.Router();
admin.use(requireAdmin);

admin.get('/stats', async (req, res) => {
  res.json({ ...(await quiz.adminStats()), requests: requestCount });
});

admin.post('/open', async (req, res) => {
  const d = req.body?.durationSec;
  await quiz.openQuiz(d === undefined ? undefined : Number(d));
  res.json(quiz.getStatus());
});

admin.post('/close', async (req, res) => {
  await quiz.closeQuiz();
  res.json(quiz.getStatus());
});

admin.post('/reset', async (req, res) => {
  if (req.body?.confirm !== 'RESET') throw new HttpError(400, 'Gửi {"confirm":"RESET"} để xác nhận.');
  await quiz.resetQuiz();
  requestCount = 0;
  res.json(quiz.getStatus());
});

admin.get('/results', async (req, res) => res.json(await quiz.adminResults()));

admin.post('/export', async (req, res) => res.json(await quiz.exportNow()));

admin.get('/results.csv', async (req, res) => {
  const csv = await quiz.resultsCsv();
  res.type('text/csv; charset=utf-8').attachment('quiz-results.csv').send(csv);
});

app.use('/api/admin', admin);
app.use('/api', (req, res) => res.status(404).json({ error: 'Không có API này.' }));

// ---------- Giao diện (chỉ khi chạy local) ----------

if (config.serveFrontend) {
  app.use(express.static(fileURLToPath(new URL('../../frontend/', import.meta.url))));
}

// ---------- Xử lý lỗi ----------

app.use((err, req, res, next) => {
  const status = err.status ?? err.statusCode ?? 500;
  if (status >= 500) console.error('[error]', req.method, req.originalUrl, err);
  res.status(status).json({ error: status >= 500 ? 'Lỗi máy chủ, thử lại sau.' : err.message });
});

const server = app.listen(config.port, () => {
  console.log(`[server] chạy ở cổng ${config.port}${config.serveFrontend ? ', có phục vụ giao diện' : ''}`);
});

function shutdown(signal) {
  console.log(`[server] nhận ${signal}, đang tắt`);
  server.close(() => pool.end().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
