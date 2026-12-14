// Tạo bảng và nạp câu hỏi từ db/questions.json. Chạy lại được nhiều lần.
// Không chạy lúc quiz đang diễn ra: đổi câu hỏi giữa chừng sẽ làm sai kết quả.

import fs from 'node:fs/promises';
import { config } from '../src/config.js';
import { pool } from '../src/db.js';

if (!config.databaseUrl) {
  console.error('Thiếu DATABASE_URL trong file .env');
  process.exit(1);
}

const schema = await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
const questions = JSON.parse(await fs.readFile(new URL('../db/questions.json', import.meta.url), 'utf8'));

for (const q of questions) {
  const ok =
    Number.isInteger(q.id) &&
    typeof q.text === 'string' &&
    Array.isArray(q.options) &&
    q.options.length === 4 &&
    ['A', 'B', 'C', 'D'].includes(q.correct);
  if (!ok) {
    console.error('Câu hỏi sai định dạng:', JSON.stringify(q));
    process.exit(1);
  }
}

const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query(schema);
  for (const q of questions) {
    await client.query(
      `INSERT INTO questions (id, text, options, correct, explanation)
       VALUES ($1, $2, $3::jsonb, $4, $5)
       ON CONFLICT (id) DO UPDATE SET text = EXCLUDED.text, options = EXCLUDED.options,
         correct = EXCLUDED.correct, explanation = EXCLUDED.explanation`,
      [q.id, q.text, JSON.stringify(q.options), q.correct, q.explanation ?? ''],
    );
  }
  await client.query('DELETE FROM questions WHERE id <> ALL($1::int[])', [questions.map((q) => q.id)]);
  await client.query('COMMIT');
  console.log(`Đã tạo bảng và nạp ${questions.length} câu hỏi.`);
} catch (err) {
  await client.query('ROLLBACK');
  console.error('Lỗi:', err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
