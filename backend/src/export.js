import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';

const TZ = 'Asia/Ho_Chi_Minh';
const exportsDir = fileURLToPath(new URL('../exports/', import.meta.url));

// "2026-11-30 09:05:12" theo giờ Việt Nam
const localTime = (ms) => (ms ? new Date(ms).toLocaleString('sv-SE', { timeZone: TZ }) : '');

function cell(value) {
  let s = value == null ? '' : String(value);
  // Chặn CSV injection: Excel coi ô bắt đầu bằng = + - @ là công thức.
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsv(results, questions) {
  const header = [
    'hang', 'mssv', 'ho_ten', 'so_cau_dung', 'so_cau_da_tra_loi', 'tong_so_cau',
    'thoi_gian_giay', 'bat_dau', 'nop_bai',
    ...questions.map((q) => `cau_${q.id}`),
  ];
  const rows = results.players.map((p) => [
    p.rank, p.mssv, p.name, p.correct, p.answered, results.total,
    (p.durationMs / 1000).toFixed(1),
    localTime(p.startedAt),
    p.submittedAt ? localTime(p.submittedAt) : 'het_gio',
    ...questions.map((q) => p.choices[q.id] ?? ''),
  ]);
  // BOM để Excel đọc đúng tiếng Việt.
  return '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

// Lưu CSV lên S3 nếu có RESULTS_BUCKET, nếu không thì ghi vào backend/exports.
// Trên EC2, quyền ghi S3 lấy từ IAM Role gắn với máy, trong code không có access key.
export async function saveCsv(csv) {
  const stamp = localTime(Date.now()).replace(/[-: ]/g, '').replace(/^(\d{8})(\d{6})$/, '$1-$2');
  const name = `quiz-results-${stamp}.csv`;

  if (!config.resultsBucket) {
    await fs.mkdir(exportsDir, { recursive: true });
    const file = path.join(exportsDir, name);
    await fs.writeFile(file, csv);
    return file;
  }

  const { S3Client, PutObjectCommand } = await import('@aws-sdk/client-s3');
  const s3 = new S3Client({ region: config.awsRegion });
  const key = `results/${name}`;
  await s3.send(
    new PutObjectCommand({
      Bucket: config.resultsBucket,
      Key: key,
      Body: csv,
      ContentType: 'text/csv; charset=utf-8',
    }),
  );
  return `s3://${config.resultsBucket}/${key}`;
}
