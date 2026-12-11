// Records a GIF of the real demo store in a real browser.
//   node tools/record-web-demo.mjs [out.gif] [web-url]
// Flow: search the shop -> ask the agent to buy -> open approvals -> approve the exact total.
// Needs: the API on :3000 and the store on :3001 running, Chrome/Chromium (CHROME_PATH) and ffmpeg.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const chrome = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const out = process.argv[2] ?? 'docs/demo-store.gif';
const web = (process.argv[3] ?? 'http://localhost:3001').replace(/\/$/, '');

const dir = mkdtempSync(join(tmpdir(), 'web-demo-'));
const frames = []; // [file, seconds to show it]
const browser = await puppeteer.launch({
  executablePath: chrome,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 720 });

  async function shot(seconds) {
    const file = join(dir, `f${String(frames.length).padStart(3, '0')}.png`);
    await page.screenshot({ path: file });
    frames.push([file, seconds]);
  }

  // 1. Shop page, then a search typed like a person would.
  await page.goto(`${web}/`, { waitUntil: 'networkidle0' });
  await shot(1.5);
  await page.type('#q', 'sapphire pendant', { delay: 40 });
  await shot(0.8);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle0' }),
    page.keyboard.press('Enter'),
  ]);
  await shot(1.8);

  // 2. Ask the agent to buy. It searches, makes a cart, adds the items and checks out.
  const message = 'Buy two sapphire pendants under $2,000';
  await page.type('#chat-input', message, { delay: 30 });
  await shot(1);
  await page.keyboard.press('Enter');
  await page.waitForSelector('a[href="/approvals"].block', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 400));
  await shot(3.5);

  // 3. The human opens the approvals page and approves the exact total.
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle0' }),
    page.click('a[href="/approvals"].block'),
  ]);
  await shot(2.5);
  const [approve] = await page.$$('xpath/.//button[starts-with(normalize-space(.), "Approve")]');
  if (!approve) throw new Error('no Approve button on /approvals');
  await approve.hover();
  await shot(1);
  await approve.click();
  await page.waitForSelector('p[role="status"]', { timeout: 10000 });
  await shot(2.5);
  await new Promise((r) => setTimeout(r, 3000)); // the page refreshes: the order leaves the queue
  await shot(2);

  // 4. ffmpeg: concat with per-frame durations, then a palette for a small, sharp GIF.
  const list = join(dir, 'frames.txt');
  const lines = frames.flatMap(([f, s]) => [`file '${f}'`, `duration ${s}`]);
  lines.push(`file '${frames.at(-1)[0]}'`); // concat demuxer needs the last file twice
  writeFileSync(list, lines.join('\n'));
  execFileSync('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    list,
    '-vf',
    'fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer',
    out,
  ]);
  console.log(`${out}: ${frames.length} frames, ${(statSync(out).size / 1024).toFixed(0)} KB`);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
