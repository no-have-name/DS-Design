import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

test('页面展示、导航与截图版本', async ({ page }, testInfo) => {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const sha = git('rev-parse', 'HEAD');
  const changes = git('status', '--porcelain', '--untracked-files=all', '--', 'projects/demo/source', 'scripts/serve.mjs', 'tests/demo.spec.mjs', 'playwright.config.mjs');
  if (changes) throw new Error('测试源文件尚未提交，无法将截图归属到当前提交。');
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  const dir = path.join('projects', 'demo', 'screenshots', sha);
  await mkdir(dir, { recursive: true });
  const name = testInfo.project.name;
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true, animations: 'disabled' });
  await writeFile(path.join(dir, `${name}.json`), JSON.stringify({ taskId: 'DS-001', commit: sha, project: name, viewport: page.viewportSize(), screenshot: `${name}.png`, browser: page.context().browser().version() }, null, 2) + '\n');
  await page.getByRole('link', { name: '浏览精选档案' }).click();
  await expect(page.getByRole('heading', { name: '精选档案' })).toBeInViewport();
});
