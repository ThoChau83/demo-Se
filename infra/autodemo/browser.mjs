// Tự thao tác trình duyệt cho video demo. Dùng Chrome thật, hiện trên màn hình để OBS quay được.
//
//   node browser.mjs login                      Mở Chrome riêng để đăng nhập AWS Console một lần (trước khi quay)
//   node browser.mjs quiz --url <site> --bots <bots.mjs> --questions <questions.json> [--minutes 2]
//                                               Admin key đọc từ stdin, không in ra đâu cả.
//   node browser.mjs s3 --url <link S3 trực tiếp>
//   node browser.mjs console <url> [<url> ...]  Mở lần lượt các trang AWS Console (dùng phiên đã đăng nhập)

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: 'string' },
    bots: { type: 'string' },
    questions: { type: 'string' },
    minutes: { type: 'string', default: '2' },
  },
});

// Màn hình chính (Chrome mở cửa sổ ở toạ độ 0,0 = góc trái trên màn hình chính).
// Máy của nhóm: màn hình chính 1920x1080, scale 100%, trừ taskbar còn cao 1032.
const SCREEN_W = Number(process.env.DEMO_SCREEN_W || 1920);
const SCREEN_H = Number(process.env.DEMO_SCREEN_H || 1032);
const PROFILE_DIR = fileURLToPath(new URL('./.chrome-profile/', import.meta.url));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => console.log(`  [trình duyệt] ${msg}`);

function launchArgs(x, y, w, h) {
  return {
    channel: 'chrome',
    headless: false,
    ignoreDefaultArgs: ['--enable-automation'], // bỏ thanh "Chrome is being controlled..."
    args: [`--window-position=${x},${y}`, `--window-size=${w},${h}`, '--no-first-run', '--no-default-browser-check'],
  };
}

async function openWindow({ x, y, w, h, mobile = false }) {
  const browser = await chromium.launch(launchArgs(x, y, w, h));
  const context = await browser.newContext(
    mobile
      ? {
          viewport: { width: 390, height: h - 120 },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
          locale: 'vi-VN',
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        }
      : { viewport: null, locale: 'vi-VN' },
  );
  const page = await context.newPage();
  return { browser, page };
}

async function readStdin() {
  if (process.stdin.isTTY) return '';
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.trim();
}

async function typeSlow(locator, text) {
  await locator.click();
  await locator.pressSequentially(text, { delay: 90 });
}

async function scrollSlow(page, pixels, steps = 25) {
  for (let i = 0; i < steps; i++) {
    await page.evaluate((dy) => window.scrollBy(0, dy), pixels / steps);
    await sleep(80);
  }
}

// ---------- Cảnh chơi quiz: host.html bên trái, điện thoại bên phải, cùng 30 bot ----------

async function quiz() {
  const site = opt.url.replace(/\/+$/, '');
  const minutes = Number(opt.minutes);
  const adminKey = await readStdin();
  if (!adminKey) throw new Error('Không nhận được admin key qua stdin');

  const questions = JSON.parse(fs.readFileSync(opt.questions, 'utf8'));
  const byText = new Map(questions.map((q) => [q.text.trim(), q]));

  const phoneW = 470;
  const hostW = SCREEN_W - phoneW - 10;
  const host = await openWindow({ x: 0, y: 0, w: hostW, h: SCREEN_H });
  const phone = await openWindow({ x: hostW + 10, y: 0, w: phoneW, h: SCREEN_H, mobile: true });
  const hp = host.page;
  const pp = phone.page;

  // Người điều khiển đăng nhập và reset dữ liệu cũ.
  log('mở trang điều khiển');
  await hp.goto(`${site}/host.html`);
  await pp.goto(`${site}/`);
  await hp.locator('#key').waitFor({ state: 'visible' });
  await sleep(1500);
  await hp.locator('#key').click();
  await hp.locator('#key').pressSequentially(adminKey, { delay: 25 });
  await sleep(400);
  await hp.click('#login-form button[type=submit]');
  await hp.locator('#dash').waitFor({ state: 'visible' });
  await sleep(2000);

  hp.once('dialog', (d) => d.accept('RESET'));
  await hp.click('#btn-reset');
  await hp.waitForFunction(() => document.querySelector('#action-msg')?.textContent.includes('Đã reset'));
  await sleep(1500);
  await hp.locator('#minutes').fill(String(minutes));
  await sleep(1000);

  // Người chơi vào phòng bằng điện thoại.
  log('người chơi vào phòng');
  await pp.reload();
  await pp.locator('#screen-join').waitFor({ state: 'visible' });
  await sleep(1000);
  await typeSlow(pp.locator('#mssv'), '24529999');
  await typeSlow(pp.locator('#name'), 'Người chơi demo');
  await sleep(600);
  await pp.click('#join-btn');
  await pp.locator('#screen-wait').waitFor({ state: 'visible' });

  // 30 bot vào phòng chờ. Bot làm xong trước giờ đóng khoảng 20 giây.
  log('thả 30 bot vào phòng');
  const bots = spawn(
    process.execPath,
    [opt.bots, '--url', site, '--users', '30', '--min-sec', '40', '--max-sec', String(Math.max(50, minutes * 60 - 20))],
    { stdio: 'inherit' },
  );
  const botsDone = new Promise((r) => bots.on('exit', r));
  await hp
    .waitForFunction(() => Number(document.querySelector('#t-joined')?.textContent) >= 31, null, { timeout: 40_000 })
    .catch(() => log('chưa đủ 31 người trong phòng, vẫn mở quiz'));
  await sleep(2500);

  log('mở quiz');
  await hp.click('#btn-open');
  await pp.locator('#screen-quiz').waitFor({ state: 'visible', timeout: 20_000 });

  // Làm 15 câu như người thật: đọc vài giây rồi chọn, phần lớn đúng.
  for (let i = 0; i < questions.length; i++) {
    await sleep(2200 + Math.random() * 1600);
    const text = (await pp.locator('#q-text').textContent()).trim();
    const q = byText.get(text);
    let letter = q?.correct ?? 'A';
    if (Math.random() > 0.87) letter = ['A', 'B', 'C', 'D'].filter((c) => c !== letter)[Math.floor(Math.random() * 3)];
    await pp.locator('#options .option').nth('ABCD'.indexOf(letter)).click();
    await sleep(500);
  }
  await sleep(1500);
  pp.once('dialog', (d) => d.accept());
  await pp.click('#submit');
  await pp.locator('#screen-done').waitFor({ state: 'visible' });
  log('người chơi đã nộp bài');

  // Chờ bot nộp hết rồi đóng quiz sớm, không phải chờ hết giờ.
  await hp
    .waitForFunction(
      () => {
        const joined = Number(document.querySelector('#t-joined')?.textContent);
        const submitted = Number(document.querySelector('#t-submitted')?.textContent);
        return joined > 0 && submitted >= joined;
      },
      null,
      { timeout: minutes * 60_000 + 15_000 },
    )
    .catch(() => {});
  await sleep(2000);
  if (await hp.locator('#btn-close').isVisible()) {
    log('đóng quiz');
    hp.once('dialog', (d) => d.accept());
    await hp.click('#btn-close');
  }

  // Server chấm sau khoảng 10 giây ân hạn.
  await hp.locator('#results').waitFor({ state: 'visible', timeout: 90_000 });
  log('đã có kết quả');
  await sleep(3000);
  await scrollSlow(hp, 450);
  await sleep(3500);
  await scrollSlow(hp, 600);
  await sleep(3500);

  await pp.locator('#screen-results').waitFor({ state: 'visible', timeout: 30_000 });
  await sleep(2500);
  await scrollSlow(pp, 700, 35);
  await sleep(2500);
  await scrollSlow(pp, 900, 45);
  await sleep(3000);

  await botsDone;
  await host.browser.close();
  await phone.browser.close();
}

// ---------- Mở thẳng link S3: phải ra AccessDenied ----------

async function s3() {
  const w = await openWindow({ x: 0, y: 0, w: SCREEN_W, h: SCREEN_H });
  log('mở thẳng file trên S3');
  await w.page.goto(opt.url).catch(() => {});
  await sleep(7000);
  await w.browser.close();
}

// ---------- AWS Console: dùng hồ sơ Chrome riêng đã đăng nhập bằng lệnh "login" ----------

async function persistent() {
  return chromium.launchPersistentContext(PROFILE_DIR, { ...launchArgs(0, 0, SCREEN_W, SCREEN_H), viewport: null });
}

async function login() {
  const ctx = await persistent();
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto('https://console.aws.amazon.com/');
  console.log('Đăng nhập AWS Console trong cửa sổ vừa mở. Đăng nhập xong thì ĐÓNG cửa sổ đó.');
  await new Promise((r) => ctx.on('close', r));
  console.log('Đã lưu phiên đăng nhập.');
}

// Đổi thông tin đăng nhập tạm thời (sts get-federation-token) thành link đăng nhập Console,
// theo cách "custom identity broker" trong tài liệu IAM. Không cần gõ mật khẩu.
async function federatedLoginUrl(creds, destination) {
  const session = JSON.stringify({
    sessionId: creds.AccessKeyId,
    sessionKey: creds.SecretAccessKey,
    sessionToken: creds.SessionToken,
  });
  const r = await fetch(
    `https://signin.aws.amazon.com/federation?Action=getSigninToken&Session=${encodeURIComponent(session)}`,
  );
  if (!r.ok) throw new Error(`getSigninToken trả về ${r.status}`);
  const { SigninToken } = await r.json();
  return (
    'https://signin.aws.amazon.com/federation?Action=login' +
    `&Issuer=${encodeURIComponent('quiz-demo')}` +
    `&Destination=${encodeURIComponent(destination)}` +
    `&SigninToken=${encodeURIComponent(SigninToken)}`
  );
}

async function awsConsole(urls) {
  const stdin = await readStdin();
  let ctx;
  let first = urls[0];
  if (stdin) {
    // Có thông tin đăng nhập tạm thời: mở cửa sổ sạch rồi đăng nhập qua federation.
    const browser = await chromium.launch(launchArgs(0, 0, SCREEN_W, SCREEN_H));
    ctx = await browser.newContext({ viewport: null, locale: 'vi-VN' });
    ctx.on('close', () => browser.close());
    first = await federatedLoginUrl(JSON.parse(stdin), urls[0]);
  } else {
    ctx = await persistent();
  }
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  for (const [i, url] of urls.entries()) {
    log(`mở ${url.split('#')[0].split('?')[0]}`);
    await page.goto(i === 0 ? first : url, { waitUntil: 'load', timeout: 60_000 }).catch(() => {});
    if (/signin\.aws|\/signin|login/.test(page.url())) {
      log('chưa đăng nhập AWS Console. Chạy "node browser.mjs login" trước khi quay.');
      break;
    }
    await sleep(9000);
    await page.mouse.move(SCREEN_W / 2, SCREEN_H / 2);
    for (let i = 0; i < 12; i++) {
      await page.mouse.wheel(0, 40);
      await sleep(100);
    }
    await sleep(4000);
  }
  await ctx.close();
}

const command = positionals[0];
try {
  if (command === 'quiz') await quiz();
  else if (command === 's3') await s3();
  else if (command === 'login') await login();
  else if (command === 'console') await awsConsole(positionals.slice(1));
  else {
    console.error('Lệnh: login | quiz | s3 | console');
    process.exitCode = 1;
  }
} catch (err) {
  console.error('  [trình duyệt] lỗi:', err.message);
  process.exitCode = 1;
}
