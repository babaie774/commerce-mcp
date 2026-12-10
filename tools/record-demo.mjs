// Records a GIF from the real output of a demo script.
//   node tools/record-demo.mjs [out.gif] [script.js] [args...]
// Default: docs/demo.gif from dist/scripts/demo-client.js (`npm run demo`).
// Needs: a running server, Chrome/Chromium (CHROME_PATH) and ffmpeg.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const chrome = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const out = process.argv[2] ?? 'docs/demo.gif';
const script = process.argv[3] ?? 'dist/scripts/demo-client.js';
const scriptArgs = process.argv.slice(4);
const label = process.env.DEMO_LABEL ?? '$ npm run demo';

// 1. Run the real demo and capture its output (with colors).
const raw = execFileSync('node', [script, ...scriptArgs], {
  env: { ...process.env, DEMO_PAUSE_MS: '0', FORCE_COLOR: '1' },
  encoding: 'utf8',
});
const lines = raw.replace(/\n$/, '').split('\n');

// 2. Tiny ANSI -> HTML converter for the few codes the demo uses.
const colors = {
  1: 'font-weight:bold',
  2: 'opacity:.6',
  32: 'color:#7ee787',
  33: 'color:#e3b341',
  36: 'color:#79c0ff',
};
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function ansiToHtml(line) {
  let html = '';
  let open = 0;
  for (const part of line.split(/(\x1b\[\d+m)/)) {
    const m = part.match(/^\x1b\[(\d+)m$/);
    if (!m) html += esc(part);
    else if (m[1] === '0') {
      html += '</span>'.repeat(open);
      open = 0;
    } else if (colors[m[1]]) {
      html += `<span style="${colors[m[1]]}">`;
      open++;
    }
  }
  return html + '</span>'.repeat(open);
}

// Like a real terminal: when the output is taller than the window, old lines scroll away.
const MAX_LINES = 28;
const page = (visible, cursor) => `<!doctype html><html><body style="margin:0;background:#0d1117">
<div style="font:15px/1.5 'DejaVu Sans Mono',monospace;color:#c9d1d9;padding:18px 22px;width:1100px;height:820px;box-sizing:border-box;white-space:pre-wrap">
<div style="color:#8b949e;margin-bottom:8px">${esc(label)}</div>${visible.slice(-MAX_LINES).map(ansiToHtml).join('\n')}${cursor ? '<span style="background:#c9d1d9">&nbsp;</span>' : ''}</div></body></html>`;

// 3. One frame per line reveal; hold longer on blank lines (pauses between steps).
const dir = mkdtempSync(join(tmpdir(), 'demo-'));
const browser = await puppeteer.launch({ executablePath: chrome, args: ['--no-sandbox'] });
const tab = await browser.newPage();
await tab.setViewport({ width: 1100, height: 820 });
let frame = 0;
const durations = [];
async function shot(visible, ms, cursor = true) {
  await tab.setContent(page(visible, cursor));
  await tab.screenshot({ path: join(dir, `f${String(frame++).padStart(4, '0')}.png`) });
  durations.push(ms);
}
await shot([], 700);
for (let i = 1; i <= lines.length; i++) {
  const nextBlank = lines[i] === '' || i === lines.length;
  await shot(lines.slice(0, i), nextBlank ? 1400 : 350);
}
await shot(lines, 2500, false);
await browser.close();

// 4. ffmpeg concat with per-frame durations, then palette for a small, sharp GIF.
const list = durations
  .map(
    (ms, i) => `file '${join(dir, `f${String(i).padStart(4, '0')}.png`)}'\nduration ${ms / 1000}`,
  )
  .join('\n');
execFileSync('bash', ['-c', `cat > ${dir}/list.txt`], {
  input: list + `\nfile '${join(dir, `f${String(frame - 1).padStart(4, '0')}.png`)}'\n`,
});
execFileSync('ffmpeg', [
  '-y',
  '-loglevel',
  'error',
  '-f',
  'concat',
  '-safe',
  '0',
  '-i',
  `${dir}/list.txt`,
  '-vf',
  'fps=10,scale=900:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none',
  out,
]);
rmSync(dir, { recursive: true });
console.log(`Wrote ${out} (${frame} frames)`);
