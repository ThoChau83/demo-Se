// Logic của quiz. Giả định chỉ chạy MỘT tiến trình Node (một EC2), vì trạng thái
// được giữ thêm trong bộ nhớ để trả lời /api/status mà không cần hỏi database.

import crypto from 'node:crypto';
import { pool } from './db.js';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { buildCsv, saveCsv } from './export.js';

const CHOICES = ['A', 'B', 'C', 'D'];

let state = null; // { status, durationSec, openedAt, closesAt, finalizedAt } - thời gian tính bằng ms
let questions = []; // có cả đáp án, không bao giờ gửi nguyên mảng này cho người chơi khi quiz chưa xong
let resultsPromise = null;
let lastExport = null;

// Các thao tác đổi trạng thái chạy lần lượt, không chen nhau.
let chain = Promise.resolve();
function exclusive(fn) {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}

const toMs = (d) => (d ? new Date(d).getTime() : null);
const fmtTime = (ms) => new Date(ms).toISOString();

function rowToState(r) {
  return {
    status: r.status,
    durationSec: r.duration_sec,
    openedAt: toMs(r.opened_at),
    closesAt: toMs(r.closes_at),
    finalizedAt: toMs(r.finalized_at),
  };
}

export async function init() {
  const s = await pool.query('SELECT * FROM quiz_state WHERE id = 1');
  if (!s.rows.length) throw new Error('Chưa có bảng quiz_state. Chạy: npm run db:setup');
  state = rowToState(s.rows[0]);

  const q = await pool.query('SELECT id, text, options, correct, explanation FROM questions ORDER BY id');
  questions = q.rows.map((r) => ({
    id: r.id,
    text: r.text,
    options: r.options,
    correct: r.correct.trim(),
    explanation: r.explanation,
  }));
  if (!questions.length) throw new Error('Chưa có câu hỏi. Chạy: npm run db:setup');

  let ticking = false;
  setInterval(() => {
    if (ticking) return;
    ticking = true;
    exclusive(tick)
      .catch((err) => console.error('[tick]', err))
      .finally(() => (ticking = false));
  }, 500).unref();

  console.log(`[quiz] ${questions.length} câu hỏi, trạng thái: ${state.status}`);
}

function effectiveStatus(now) {
  if (state.status === 'open' && now >= state.closesAt) return 'closed';
  return state.status;
}

export function getStatus(now = Date.now()) {
  return {
    status: effectiveStatus(now),
    now,
    openedAt: state.openedAt,
    closesAt: state.closesAt,
    durationSec: state.durationSec,
    questionCount: questions.length,
    resultsReady: state.finalizedAt !== null,
  };
}

// Còn nhận câu trả lời và lệnh nộp không (tính cả vài giây ân hạn sau giờ đóng).
function acceptingWrites(now) {
  return (
    state.status !== 'waiting' &&
    state.finalizedAt === null &&
    state.closesAt !== null &&
    now <= state.closesAt + config.graceMs
  );
}

async function tick() {
  const now = Date.now();
  if (state.status === 'open' && now >= state.closesAt) {
    await setClosed(state.closesAt);
  }
  if (state.status === 'closed' && state.finalizedAt === null && now >= state.closesAt + config.graceMs) {
    await finalize();
  }
}

async function setClosed(closesAt) {
  await pool.query("UPDATE quiz_state SET status = 'closed', closes_at = $1 WHERE id = 1", [new Date(closesAt)]);
  state.status = 'closed';
  state.closesAt = closesAt;
  console.log(`[quiz] đóng lúc ${fmtTime(closesAt)}, chấm điểm sau ${config.graceMs / 1000} giây`);
}

async function finalize() {
  const now = Date.now();
  await pool.query('UPDATE quiz_state SET finalized_at = $1 WHERE id = 1', [new Date(now)]);
  state.finalizedAt = now;
  resultsPromise = null;
  const r = await getResults();
  console.log(`[quiz] đã chấm: ${r.startedCount} người làm bài, ${r.submittedCount} người nộp`);
  await runExport();
}

async function runExport() {
  try {
    const r = await getResults();
    const location = await saveCsv(buildCsv(r, questions));
    lastExport = { at: Date.now(), location };
    console.log(`[export] đã lưu ${location}`);
  } catch (err) {
    lastExport = { at: Date.now(), error: err.message };
    console.error('[export] lỗi:', err);
  }
  return lastExport;
}

// ---------- Thao tác của người điều khiển ----------

export const openQuiz = (durationSec) =>
  exclusive(async () => {
    if (state.status !== 'waiting') {
      throw new HttpError(409, 'Quiz không ở trạng thái chờ. Reset trước khi mở lại.');
    }
    const duration = durationSec ?? state.durationSec;
    if (!Number.isInteger(duration) || duration < 30 || duration > 3600) {
      throw new HttpError(400, 'Thời gian làm bài phải từ 30 đến 3600 giây.');
    }
    const openedAt = Date.now();
    const closesAt = openedAt + duration * 1000;
    await pool.query(
      "UPDATE quiz_state SET status = 'open', duration_sec = $1, opened_at = $2, closes_at = $3, finalized_at = NULL WHERE id = 1",
      [duration, new Date(openedAt), new Date(closesAt)],
    );
    state = { status: 'open', durationSec: duration, openedAt, closesAt, finalizedAt: null };
    resultsPromise = null;
    lastExport = null;
    console.log(`[quiz] mở lúc ${fmtTime(openedAt)}, làm trong ${duration} giây`);
  });

export const closeQuiz = () =>
  exclusive(async () => {
    if (state.status === 'waiting') throw new HttpError(409, 'Quiz chưa mở.');
    if (state.status === 'closed') return;
    await setClosed(Math.min(Date.now(), state.closesAt));
  });

export const resetQuiz = () =>
  exclusive(async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM players');
      await client.query(
        "UPDATE quiz_state SET status = 'waiting', opened_at = NULL, closes_at = NULL, finalized_at = NULL WHERE id = 1",
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    state = { ...state, status: 'waiting', openedAt: null, closesAt: null, finalizedAt: null };
    resultsPromise = null;
    lastExport = null;
    console.log('[quiz] đã reset, xóa toàn bộ người chơi');
  });

export const exportNow = () =>
  exclusive(async () => {
    if (state.finalizedAt === null) throw new HttpError(409, 'Quiz chưa chấm xong.');
    return runExport();
  });

export async function adminStats() {
  const { rows } = await pool.query(`
    SELECT COUNT(*)::int AS joined,
           COUNT(started_at)::int AS started,
           COUNT(submitted_at)::int AS submitted,
           (SELECT COUNT(*)::int FROM answers) AS answers
    FROM players`);
  return { ...getStatus(), ...rows[0], lastExport };
}

// ---------- Thao tác của người chơi ----------

export async function findPlayer(token) {
  const { rows } = await pool.query(
    'SELECT id, mssv, name, started_at, submitted_at FROM players WHERE token = $1',
    [token],
  );
  return rows[0] ?? null;
}

export async function join(mssv, name) {
  if (effectiveStatus(Date.now()) === 'closed') throw new HttpError(403, 'Quiz đã kết thúc.');
  const token = crypto.randomBytes(16).toString('hex');
  const { rows } = await pool.query(
    `INSERT INTO players (mssv, name, token, joined_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (mssv) DO NOTHING RETURNING id`,
    [mssv, name, token, new Date()],
  );
  if (!rows.length) throw new HttpError(409, 'MSSV này đã tham gia. Mỗi MSSV chỉ chơi một lượt.');
  return { token, mssv, name };
}

export async function me(player) {
  const { rows } = await pool.query('SELECT question_id, choice FROM answers WHERE player_id = $1', [player.id]);
  const answers = Object.fromEntries(rows.map((r) => [r.question_id, r.choice]));
  return {
    mssv: player.mssv,
    name: player.name,
    startedAt: toMs(player.started_at),
    submittedAt: toMs(player.submitted_at),
    answers,
    score: player.submitted_at ? await scoreFor(player.id) : null,
  };
}

// Trả về câu hỏi (không kèm đáp án). Lần gọi đầu tiên được tính là lúc bắt đầu làm bài.
export async function startQuiz(player) {
  const now = Date.now();
  if (player.submitted_at) throw new HttpError(409, 'Bạn đã nộp bài.');
  if (effectiveStatus(now) !== 'open') throw new HttpError(409, 'Quiz chưa mở hoặc đã kết thúc.');
  if (!player.started_at) {
    await pool.query('UPDATE players SET started_at = $1 WHERE id = $2 AND started_at IS NULL', [
      new Date(now),
      player.id,
    ]);
  }
  return questions.map(({ id, text, options }) => ({ id, text, options }));
}

export async function saveAnswer(player, questionId, choice) {
  const now = Date.now();
  if (!questions.some((q) => q.id === questionId)) throw new HttpError(404, 'Không có câu hỏi này.');
  if (!CHOICES.includes(choice)) throw new HttpError(400, 'Đáp án phải là A, B, C hoặc D.');
  if (!player.started_at) throw new HttpError(409, 'Bạn chưa bắt đầu làm bài.');
  if (player.submitted_at) throw new HttpError(409, 'Bạn đã nộp bài.');
  if (!acceptingWrites(now)) throw new HttpError(409, 'Đã hết giờ làm bài.');

  // Điều kiện EXISTS chặn trường hợp lệnh nộp bài vừa chạy xong trước câu lệnh này.
  const r = await pool.query(
    `INSERT INTO answers (player_id, question_id, choice, answered_at)
     SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM players WHERE id = $1 AND submitted_at IS NULL)
     ON CONFLICT (player_id, question_id) DO UPDATE SET choice = EXCLUDED.choice, answered_at = EXCLUDED.answered_at`,
    [player.id, questionId, choice, new Date(now)],
  );
  if (r.rowCount === 0) throw new HttpError(409, 'Bạn đã nộp bài.');
}

export async function submit(player) {
  const now = Date.now();
  if (!player.started_at) throw new HttpError(409, 'Bạn chưa bắt đầu làm bài.');
  // Gửi lại lệnh nộp (do mạng chập chờn) thì trả lại kết quả cũ.
  if (player.submitted_at) return scoreFor(player.id);
  if (!acceptingWrites(now)) {
    throw new HttpError(409, 'Đã hết giờ nộp bài. Các câu bạn đã chọn vẫn được tính.');
  }
  const submittedAt = Math.min(now, state.closesAt);
  await pool.query('UPDATE players SET submitted_at = $1 WHERE id = $2 AND submitted_at IS NULL', [
    new Date(submittedAt),
    player.id,
  ]);
  console.log(`[submit] ${player.mssv}`);
  return scoreFor(player.id);
}

async function scoreFor(playerId) {
  const { rows } = await pool.query(
    `SELECT p.started_at, p.submitted_at,
            COUNT(*) FILTER (WHERE a.choice = q.correct)::int AS correct
     FROM players p
     LEFT JOIN answers a ON a.player_id = p.id
     LEFT JOIN questions q ON q.id = a.question_id
     WHERE p.id = $1
     GROUP BY p.id`,
    [playerId],
  );
  const r = rows[0];
  const end = toMs(r.submitted_at) ?? state.closesAt;
  return { correct: r.correct, total: questions.length, durationMs: end - toMs(r.started_at) };
}

// ---------- Kết quả ----------

async function computeResults() {
  const closesAt = new Date(state.closesAt);
  // Người hết giờ mà chưa bấm nộp: tính thời gian đến lúc đóng quiz, các câu đã chọn vẫn được chấm.
  const ranked = await pool.query(
    `SELECT p.id, p.mssv, p.name, p.started_at, p.submitted_at,
            COUNT(a.question_id)::int AS answered,
            COUNT(*) FILTER (WHERE a.choice = q.correct)::int AS correct,
            (EXTRACT(EPOCH FROM (COALESCE(p.submitted_at, $1) - p.started_at)) * 1000)::int AS duration_ms
     FROM players p
     LEFT JOIN answers a ON a.player_id = p.id
     LEFT JOIN questions q ON q.id = a.question_id
     WHERE p.started_at IS NOT NULL
     GROUP BY p.id
     ORDER BY correct DESC, duration_ms ASC, p.id ASC`,
    [closesAt],
  );
  const counts = await pool.query(
    'SELECT COUNT(*)::int AS joined, COUNT(submitted_at)::int AS submitted FROM players',
  );
  const all = await pool.query('SELECT player_id, question_id, choice FROM answers');

  const choicesByPlayer = new Map();
  for (const a of all.rows) {
    if (!choicesByPlayer.has(a.player_id)) choicesByPlayer.set(a.player_id, {});
    choicesByPlayer.get(a.player_id)[a.question_id] = a.choice;
  }

  const players = ranked.rows.map((p, i) => ({
    rank: i + 1,
    id: p.id,
    mssv: p.mssv,
    name: p.name,
    correct: p.correct,
    answered: p.answered,
    durationMs: p.duration_ms,
    startedAt: toMs(p.started_at),
    submittedAt: toMs(p.submitted_at),
    choices: choicesByPlayer.get(p.id) ?? {},
  }));

  const startedCount = players.length;
  const questionStats = questions.map((q) => {
    const correctCount = players.filter((p) => p.choices[q.id] === q.correct).length;
    return {
      id: q.id,
      correctCount,
      // Bỏ trống cũng tính là sai.
      wrongRate: startedCount ? (startedCount - correctCount) / startedCount : 0,
    };
  });

  return {
    total: questions.length,
    closesAt: state.closesAt,
    joinedCount: counts.rows[0].joined,
    submittedCount: counts.rows[0].submitted,
    startedCount,
    players,
    questionStats,
  };
}

function getResults() {
  if (!resultsPromise) {
    resultsPromise = computeResults().catch((err) => {
      resultsPromise = null;
      throw err;
    });
  }
  return resultsPromise;
}

const maskMssv = (m) => m.slice(0, 2) + '****' + m.slice(-2);

function answerKey(r) {
  return questions.map((q) => ({
    id: q.id,
    text: q.text,
    options: q.options,
    correct: q.correct,
    explanation: q.explanation,
    wrongRate: r.questionStats.find((s) => s.id === q.id).wrongRate,
  }));
}

export async function publicResults(player) {
  if (state.finalizedAt === null) throw new HttpError(409, 'Đang chấm điểm, thử lại sau vài giây.');
  const r = await getResults();
  let mine = null;
  if (player) {
    const p = r.players.find((x) => x.id === player.id);
    mine = p
      ? { rank: p.rank, correct: p.correct, durationMs: p.durationMs, choices: p.choices }
      : { rank: null, correct: 0, durationMs: null, choices: {} };
  }
  return {
    total: r.total,
    participants: r.startedCount,
    leaderboard: r.players.slice(0, 10).map((p) => ({
      rank: p.rank,
      name: p.name,
      mssv: maskMssv(p.mssv),
      correct: p.correct,
      durationMs: p.durationMs,
    })),
    questions: answerKey(r),
    me: mine,
  };
}

export async function adminResults() {
  if (state.finalizedAt === null) throw new HttpError(409, 'Quiz chưa chấm xong.');
  const r = await getResults();
  return {
    total: r.total,
    joinedCount: r.joinedCount,
    startedCount: r.startedCount,
    submittedCount: r.submittedCount,
    players: r.players.map(({ choices, id, ...p }) => p),
    questions: answerKey(r),
    lastExport,
  };
}

export async function resultsCsv() {
  if (state.finalizedAt === null) throw new HttpError(409, 'Quiz chưa chấm xong.');
  return buildCsv(await getResults(), questions);
}
