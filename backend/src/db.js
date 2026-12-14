import fs from 'node:fs';
import pg from 'pg';
import { config } from './config.js';

function sslOption() {
  if (config.dbSsl === 'verify') {
    return { rejectUnauthorized: true, ca: fs.readFileSync(config.dbSslCa, 'utf8') };
  }
  if (config.dbSsl === 'require') return { rejectUnauthorized: false };
  return false;
}

// Không ghi sslmode trong DATABASE_URL, vì nó sẽ đè lên cấu hình ssl ở đây.
export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: sslOption(),
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

pool.on('error', (err) => console.error('[db] lỗi kết nối nền:', err.message));
