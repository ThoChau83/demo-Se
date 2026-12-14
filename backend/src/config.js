const env = process.env;

export const config = {
  port: Number(env.PORT) || 3000,
  databaseUrl: env.DATABASE_URL ?? '',
  // off: không mã hóa (máy local). require: mã hóa, không kiểm tra chứng chỉ.
  // verify: mã hóa và kiểm tra chứng chỉ bằng file CA của RDS (nên dùng trên AWS).
  dbSsl: (env.DB_SSL ?? 'off').toLowerCase(),
  dbSslCa: env.DB_SSL_CA ?? '',
  adminKey: env.ADMIN_KEY ?? '',
  // Để trống thì file CSV được ghi vào thư mục backend/exports thay vì S3.
  resultsBucket: env.RESULTS_BUCKET ?? '',
  awsRegion: env.AWS_REGION ?? 'ap-southeast-1',
  // Chỉ bật khi chạy local. Trên AWS, giao diện nằm ở S3 sau CloudFront.
  serveFrontend: env.SERVE_FRONTEND === '1',
  // Sau giờ đóng vẫn nhận câu trả lời và lệnh nộp thêm vài giây, vì mạng điện thoại có độ trễ.
  graceMs: 10_000,
};

export function assertServerConfig() {
  const problems = [];
  if (!config.databaseUrl) problems.push('DATABASE_URL chưa có');
  if (config.adminKey.length < 12) problems.push('ADMIN_KEY phải dài ít nhất 12 ký tự');
  if (!['off', 'require', 'verify'].includes(config.dbSsl)) problems.push('DB_SSL phải là off, require hoặc verify');
  if (config.dbSsl === 'verify' && !config.dbSslCa) problems.push('DB_SSL=verify cần DB_SSL_CA');
  if (problems.length) {
    console.error('Cấu hình sai:\n- ' + problems.join('\n- '));
    process.exit(1);
  }
}
