#!/usr/bin/env node
/**
 * 中立渲染与客观量测脚本（A/B 两组完全共用，不附带任何设计倾向建议）。
 *
 * 用法：
 *   node experiments/evaluate.mjs --source <待测目录，含 index.html> --out <输出目录> [--channel msedge]
 *
 * 输出：
 *   desktop.png / mobile.png（全页截图）、metrics.json（客观量测数据）、dom-summary.txt（结构与文本摘要）
 */
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

function argValue(name, fallback) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && process.argv[idx + 1] !== undefined ? process.argv[idx + 1] : fallback;
}

const sourceDir = path.resolve(argValue('--source', ''));
const outDir = path.resolve(argValue('--out', ''));
const channel = argValue('--channel', process.env.PLAYWRIGHT_CHANNEL || 'msedge');
if (!sourceDir || !outDir) {
  console.error('Usage: node evaluate.mjs --source <dir> --out <dir> [--channel msedge]');
  process.exit(2);
}

function loadPlaywright() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.cwd(),
    path.resolve(here, '..'),
    path.resolve(here, '../..'),
    process.env.DS_REPO_ROOT || '',
  ].filter(Boolean);
  for (const dir of candidates) {
    const req = createRequire(path.join(dir, 'package.json'));
    for (const pkg of ['playwright', '@playwright/test']) {
      try { return req(pkg).chromium || req(pkg).chromium; } catch { /* try next */ }
    }
  }
  throw new Error('Cannot find playwright module. Run `npm ci` in repo root or set DS_REPO_ROOT.');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

const indexHtml = await readFile(path.join(sourceDir, 'index.html'));
const st = await stat(sourceDir);
if (!st.isDirectory()) throw new Error('source must be a directory');

const server = createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const abs = path.resolve(sourceDir, rel);
    if (!abs.startsWith(sourceDir + path.sep) && abs !== path.join(sourceDir, 'index.html')) {
      res.writeHead(403).end(); return;
    }
    const data = abs.endsWith('index.html') && urlPath === '/' ? indexHtml : await readFile(abs);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const chromium = loadPlaywright();
const browser = await chromium.launch({ channel });
await mkdir(outDir, { recursive: true });

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 664 },
];

const report = { generatedAt: new Date().toISOString(), browserChannel: channel, viewports: {} };
let domSummary = '';

for (const vp of viewports) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await page.goto(baseUrl + '/', { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(outDir, `${vp.name}.png`), fullPage: true, animations: 'disabled' });

  const m = await page.evaluate(() => {
    const parseColor = (s) => {
      const parts = String(s).match(/[\d.]+/g);
      if (!parts) return { r: 255, g: 255, b: 255, a: 0 };
      return { r: Number(parts[0]), g: Number(parts[1]), b: Number(parts[2]), a: parts.length > 3 ? Number(parts[3]) : 1 };
    };
    const blend = (fg, bg) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1,
    });
    const bgOf = (el) => {
      let bg = { r: 255, g: 255, b: 255, a: 1 };
      const chain = [];
      for (let e = el; e; e = e.parentElement) chain.unshift(e);
      for (const e of chain) {
        const cs = getComputedStyle(e);
        if (cs.display === 'none') return null;
        const c = cs.backgroundColor;
        if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') bg = blend(parseColor(c), bg);
      }
      return bg;
    };
    const lum = (c) => {
      const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };

    let minTextContrast = null;
    let minContrastSnippet = '';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const txt = node.textContent.trim();
      if (!txt) continue;
      const el = node.parentElement;
      if (!el || el.closest('svg, script, style, head')) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const bg = bgOf(el);
      if (!bg) continue;
      const fg = blend(parseColor(cs.color), bg);
      const ratio = (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
      const fontSize = parseFloat(cs.fontSize) || 16;
      const weight = parseInt(cs.fontWeight, 10) || 400;
      const isLarge = fontSize >= 24 || (fontSize >= 18.66 && weight >= 700);
      if (!isLarge && (minTextContrast === null || ratio < minTextContrast)) {
        minTextContrast = Number(ratio.toFixed(2));
        minContrastSnippet = txt.slice(0, 20);
      }
    }

    const interactive = [...document.querySelectorAll('a[href], button, input, select, textarea, [role="button"]')]
      .filter((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      })
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height) };
      });

    const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
      .map((h) => `${h.tagName}: ${(h.innerText || '').trim().replace(/\s+/g, ' ')}`);

    const anchorsBroken = [...document.querySelectorAll('a[href^="#"]')]
      .map((a) => a.getAttribute('href'))
      .filter((href) => href && href.length > 1 && !document.getElementById(decodeURIComponent(href.slice(1))));

    const imgMissingAlt = [...document.querySelectorAll('img:not([alt])')].length;

    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      horizontalOverflowPx: document.documentElement.scrollWidth - window.innerWidth,
      pageHeight: document.documentElement.scrollHeight,
      minSmallTextContrast: minTextContrast,
      minContrastSnippet,
      interactiveCount: interactive.length,
      minInteractiveHeight: interactive.length ? Math.min(...interactive.map((i) => i.h)) : null,
      headings,
      brokenInternalAnchors: [...new Set(anchorsBroken)],
      imgMissingAlt,
      textLength: (document.body.innerText || '').trim().length,
    };
  });

  report.viewports[vp.name] = { ...vp, ...m, consoleErrors };
  domSummary += `=== ${vp.name} (${vp.width}x${vp.height}) ===\n`;
  domSummary += `横向溢出: ${m.horizontalOverflowPx}px; 页面高度: ${m.pageHeight}px; 最小正文对比度: ${m.minSmallTextContrast} (${m.minContrastSnippet}); 最小交互高度: ${m.minInteractiveHeight}px; 失效内链: ${m.brokenInternalAnchors.join(',') || '无'}\n`;
  domSummary += `标题层级:\n${m.headings.map((h) => '  ' + h).join('\n')}\n\n`;
  await page.close();
}

await browser.close();
server.close();

await writeFile(path.join(outDir, 'metrics.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
await writeFile(path.join(outDir, 'dom-summary.txt'), domSummary, 'utf8');
console.log(`Evaluation done -> ${outDir} (overflow desktop=${report.viewports.desktop.horizontalOverflowPx}, mobile=${report.viewports.mobile.horizontalOverflowPx})`);
