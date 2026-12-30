#!/usr/bin/env node
/**
 * Clean-room API Experiment Runner（DeepSeek 官方 API 脱敏沙箱执行器）
 *
 * 设计原则：
 * 1. A/B 两组共用同一 Runner、同一评估脚本、同一反馈模板、同一轮次预算与采样参数；唯一差别是首条 user 消息是否附带框架文本。
 * 2. 模型只能通过 DeepSeek 官方 API 对话，不接触本机 Bash / 文件系统工具，无法偷看仓库其他分支或工作区历史。
 * 3. 密钥脱敏：仅从环境变量 DEEPSEEK_API_KEY 或本地 --key-file（默认 G:/workbuddy/.secrets/deepseek-api-key）读取；
 *    所有落盘的 trace 只保存请求体与响应体（绝不保存含 Authorization 的请求头），并对错误文本做密钥字符串替换脱敏。
 * 4. 可追溯性：保存每轮原始请求体 JSON 与原始响应字节，计算 SHA-256 与滚动哈希链，写入 manifest.json。
 *
 * 用法：
 *   node experiments/runner.mjs models [--key-file <path>]
 *   node experiments/runner.mjs run --config <config.json> [--dry-run]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_KEY_FILE = 'G:/workbuddy/.secrets/deepseek-api-key';

function sha256(input) {
  return createHash('sha256').update(input).digest('hex');
}

function getArg(name, fallback = undefined) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && process.argv[idx + 1] !== undefined ? process.argv[idx + 1] : fallback;
}

function loadKey({ allowDummy = false } = {}) {
  const keyFile = getArg('--key-file') || process.env.DS_KEY_FILE || DEFAULT_KEY_FILE;
  if (process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_API_KEY.trim()) {
    return { key: process.env.DEEPSEEK_API_KEY.trim(), source: 'env:DEEPSEEK_API_KEY' };
  }
  if (existsSync(keyFile)) {
    const k = readFileSync(keyFile, 'utf8').trim();
    if (k) return { key: k, source: `file:${keyFile}` };
  }
  if (allowDummy) return { key: 'sk-dryrun-placeholder-key', source: 'dry-run-placeholder' };
  throw new Error(`未找到 API Key。请设置环境变量 DEEPSEEK_API_KEY，或将密钥写入本地文件 ${keyFile}（切勿把密钥贴进对话或提交进仓库）。`);
}

function redact(text, key) {
  if (!key) return String(text);
  return String(text).split(key).join('***REDACTED-API-KEY***');
}

function collectTextFiles(dir) {
  const results = [];
  const walk = (cur) => {
    for (const name of readdirSync(cur).sort()) {
      const p = path.join(cur, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(md|txt|json|yaml|yml|mjs|js)$/i.test(name)) results.push(p);
    }
  };
  walk(dir);
  return results;
}

function buildFrameworkBlock(skillDir) {
  const abs = path.resolve(skillDir);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error(`skillDir 不存在或不是目录: ${abs}`);
  const files = collectTextFiles(abs);
  if (!files.length) throw new Error(`skillDir 内没有可用文本文件: ${abs}`);
  let block = '';
  const fileHashes = {};
  for (const f of files) {
    const content = readFileSync(f, 'utf8');
    const rel = path.relative(abs, f).split(path.sep).join('/');
    fileHashes[rel] = sha256(Buffer.from(content, 'utf8'));
    block += `\n--- BEGIN FRAMEWORK FILE: ${rel} ---\n${content}\n--- END FRAMEWORK FILE: ${rel} ---\n`;
  }
  return { block, files: fileHashes, combinedSha256: sha256(block) };
}

function safeFilesFromContent(content) {
  let parsed = null;
  try { parsed = JSON.parse(content); } catch {
    const m = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (m) { try { parsed = JSON.parse(m[1]); } catch { /* ignore */ } }
  }
  if (!parsed || typeof parsed.files !== 'object' || !parsed.files || Array.isArray(parsed.files)) {
    throw new Error('模型输出不是包含 files 对象的有效 JSON（或 ```json 代码块），无法解析页面文件。原始响应已保存在 trace 中供人工排查。');
  }
  const allowedExt = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.json', '.svg', '.txt', '.md']);
  const out = {};
  for (const [rawName, text] of Object.entries(parsed.files)) {
    const norm = String(rawName).replace(/\\/g, '/');
    if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').includes('..')) {
      throw new Error(`不安全的文件路径被拒绝写入: ${rawName}`);
    }
    const ext = path.posix.extname(norm).toLowerCase();
    if (!allowedExt.has(ext)) throw new Error(`不允许生成的文件类型: ${rawName}`);
    if (typeof text !== 'string') throw new Error(`文件内容必须是字符串: ${rawName}`);
    out[norm] = text;
  }
  if (!Object.keys(out).some((k) => path.basename(k) === 'index.html')) {
    throw new Error('模型输出缺少根级 index.html。');
  }
  return { files: out, critique: typeof parsed.critique === 'string' ? parsed.critique : '' };
}

const BASE_SYSTEM_PROMPT = `你是一个前端设计实现模型。你必须按用户提供的任务简报（以及若提供的框架文件）独立完成页面设计。

硬性输出契约（仅输出格式约束，不含审美指导）：
1. 直接给出可运行的静态前端文件，至少包含根目录 index.html，样式放在独立的 style.css（或按你判断拆分的本地文件）。
2. 页面使用简体中文（除非简报另有要求），不得依赖外部 CDN 脚本或字体才能正常显示。
3. 你的回复必须是一个合法 JSON 对象（不要附加多余解释文字），结构如下：
{
  "critique": "本轮自检发现的问题与本轮修改说明（首轮可写你的设计思路要点）",
  "files": {
    "index.html": "<完整 HTML 内容>",
    "style.css": "<完整 CSS 内容>"
  }
}
4. 每次回复都必须给出完整、可直接运行的文件全文，不要省略或写“同上一版”。`;

function buildInitialMessages(cfg, briefText, framework) {
  const messages = [{ role: 'system', content: cfg.systemPromptOverride || BASE_SYSTEM_PROMPT }];
  let user = '';
  if (cfg.group === 'framework') {
    user += `# 设计框架（本实验需遵循的工作流与约束）\n\n以下是你必须阅读的框架材料：\n${framework.block}\n\n---\n\n`;
  }
  user += `# 设计任务简报\n\n${briefText.trim()}\n`;
  messages.push({ role: 'user', content: user });
  return messages;
}

function buildFeedbackMessage(round, metrics, domSummary, vision, screenshotBuffers, group) {
  const refTarget = group === 'framework' ? '任务简报与你的设计目标（含框架流程中要求的规格文档）' : '任务简报与你自己的设计目标';
  const text =
    `第 ${round} 轮本地浏览器渲染反馈（由统一中立脚本生成的原始量测数据与截图，不含任何设计建议）：\n\n` +
    `metrics.json:\n\`\`\`json\n${JSON.stringify(metrics, null, 2)}\n\`\`\`\n\n` +
    `结构摘要:\n\`\`\`text\n${domSummary}\n\`\`\`\n\n` +
    (vision ? '随消息附上了 desktop.png 与 mobile.png 两张真实渲染截图，请结合看图与数据自检。\n' : '') +
    `请对照${refTarget}自行审查本轮成品。若发现问题请修改，若你判断已达到你的目标也请完整输出所有文件。回复格式与之前完全相同（JSON 对象含 critique 和 files）。`;
  if (vision && screenshotBuffers.length) {
    const content = [{ type: 'text', text }];
    for (const buf of screenshotBuffers) content.push({ type: 'image_url', image_url: { url: `data:image/png;base64,${buf.toString('base64')}` } });
    return { role: 'user', content };
  }
  return { role: 'user', content: text };
}

async function listModels() {
  const { key } = loadKey();
  const base = (getArg('--api-base', 'https://api.deepseek.com')).replace(/\/+$/, '');
  const res = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` }, cache: 'no-store' });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET /models 失败 HTTP ${res.status}: ${redact(text, key)}`);
  const data = JSON.parse(text);
  console.log(JSON.stringify(data, null, 2));
}

async function runExperiment(cfg, { dryRun = false } = {}) {
  if (cfg.group !== 'baseline' && cfg.group !== 'framework') throw new Error('config.group 必须是 "baseline" 或 "framework"');
  if (cfg.group === 'baseline' && cfg.skillDir) throw new Error('安全拒绝：baseline（裸跑组）配置不得指定 skillDir，防止框架泄漏。');
  if (cfg.group === 'framework' && !cfg.skillDir) throw new Error('framework 组必须指定 config.skillDir。');
  const briefText = readFileSync(path.resolve(cfg.briefFile), 'utf8');
  const briefSha = sha256(Buffer.from(briefText, 'utf8'));
  const framework = cfg.group === 'framework' ? buildFrameworkBlock(cfg.skillDir) : null;
  const messages = buildInitialMessages(cfg, briefText, framework);

  const runCfg = {
    model: cfg.model || 'deepseek-chat',
    apiBase: (cfg.apiBase || 'https://api.deepseek.com').replace(/\/+$/, ''),
    maxGenerations: cfg.maxGenerations ?? 3,
    temperature: cfg.temperature ?? 0.7,
    maxTokens: cfg.maxTokens ?? 16000,
    jsonMode: cfg.jsonMode !== false,
    vision: Boolean(cfg.vision),
    browserChannel: cfg.browserChannel || 'msedge',
  };

  if (dryRun) {
    const summary = {
      dryRun: true,
      group: cfg.group,
      runCfg,
      briefSha256: briefSha,
      briefChars: briefText.length,
      framework: framework ? { combinedSha256: framework.combinedSha256, files: Object.keys(framework.files) } : null,
      initialMessagesSha256: sha256(JSON.stringify(messages)),
      note: 'dry-run 未调用 API、未写入 outDir、未读取真实密钥。',
    };
    const out = JSON.stringify(summary, null, 2);
    if (out.includes('sk-') && cfg.key) throw new Error('dry-run 检测到疑似密钥字符串，中止。');
    console.log(out);
    return;
  }

  const outDir = path.resolve(cfg.outDir || '');
  if (!cfg.outDir) throw new Error('config.outDir 必填。');
  if (existsSync(outDir) && readdirSync(outDir).length > 0) {
    throw new Error(`outDir 已存在且非空，为防止覆盖冻结证据拒绝运行: ${outDir}`);
  }
  mkdirSync(path.join(outDir, 'trace'), { recursive: true });

  const { key, source: keySource } = loadKey();
  const traceFiles = [];
  let chainHash = sha256('ds-clean-room-chain-v1');
  const roundsInfo = [];
  const totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

  for (let r = 1; r <= runCfg.maxGenerations; r++) {
    const body = {
      model: runCfg.model,
      messages,
      temperature: runCfg.temperature,
      max_tokens: runCfg.maxTokens,
      stream: false,
    };
    if (runCfg.jsonMode) body.response_format = { type: 'json_object' };

    const reqPath = path.join(outDir, 'trace', `round-${r}-request.json`);
    const reqRaw = JSON.stringify({ timestamp: new Date().toISOString(), request: body }, null, 2);
    writeFileSync(reqPath, reqRaw, 'utf8');
    traceFiles.push({ file: `trace/round-${r}-request.json`, sha256: sha256(Buffer.from(reqRaw, 'utf8')) });

    const startedAt = Date.now();
    let res, rawText;
    try {
      res = await fetch(`${runCfg.apiBase}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      rawText = await res.text();
    } catch (e) {
      throw new Error(`第 ${r} 轮网络请求失败: ${redact(e.message, key)}`);
    }
    const durationMs = Date.now() - startedAt;

    const respPath = path.join(outDir, 'trace', `round-${r}-response.json`);
    writeFileSync(respPath, rawText, 'utf8');
    const respSha = sha256(Buffer.from(rawText, 'utf8'));
    chainHash = sha256(`${chainHash}\n${respSha}`);
    traceFiles.push({ file: `trace/round-${r}-response.json`, sha256: respSha });

    if (!res.ok) {
      const safeErr = redact(rawText, key);
      writeFileSync(path.join(outDir, 'trace', `round-${r}-error.json`), JSON.stringify({ status: res.status, body: safeErr }, null, 2), 'utf8');
      throw new Error(`API 返回 HTTP ${res.status}（已脱敏记录）: ${safeErr.slice(0, 500)}`);
    }

    const respJson = JSON.parse(rawText);
    if (respJson.usage) {
      totalUsage.prompt_tokens += respJson.usage.prompt_tokens || 0;
      totalUsage.completion_tokens += respJson.usage.completion_tokens || 0;
      totalUsage.total_tokens += respJson.usage.total_tokens || 0;
    }
    const choice = respJson.choices?.[0];
    const content = choice?.message?.content || '';
    if (!content.trim()) throw new Error(`第 ${r} 轮响应 content 为空（trace 已保存: ${respPath}）。`);

    // 注意：追加到后续 messages 的 assistant 消息只带 content（按 DeepSeek 多轮规范不带 reasoning_content）
    messages.push({ role: 'assistant', content });

    const roundDir = path.join(outDir, `round-${r}`);
    const srcDir = path.join(roundDir, 'source');
    const evalDir = path.join(roundDir, 'evaluation');
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(evalDir, { recursive: true });

    const { files, critique } = safeFilesFromContent(content);
    writeFileSync(path.join(roundDir, 'critique.md'), critique || '', 'utf8');
    const fileHashes = {};
    for (const [rel, text] of Object.entries(files)) {
      const abs = path.join(srcDir, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, text, 'utf8');
      fileHashes[rel] = sha256(Buffer.from(text, 'utf8'));
    }

    execFileSync(process.execPath, [
      path.join(HERE, 'evaluate.mjs'),
      '--source', srcDir,
      '--out', evalDir,
      '--channel', runCfg.browserChannel,
    ], {
      cwd: path.resolve(HERE, '..'),
      stdio: 'inherit',
      env: { ...process.env, PLAYWRIGHT_CHANNEL: runCfg.browserChannel, DS_REPO_ROOT: path.resolve(HERE, '..') },
    });

    const metrics = JSON.parse(readFileSync(path.join(evalDir, 'metrics.json'), 'utf8'));
    const domSummary = readFileSync(path.join(evalDir, 'dom-summary.txt'), 'utf8');

    roundsInfo.push({
      round: r,
      durationMs,
      servedModel: respJson.model || null,
      systemFingerprint: respJson.system_fingerprint || null,
      created: respJson.created || null,
      responseSha256: respSha,
      filesSha256: fileHashes,
      critique,
      metricsSummary: {
        desktopOverflow: metrics.viewports.desktop.horizontalOverflowPx,
        mobileOverflow: metrics.viewports.mobile.horizontalOverflowPx,
        minSmallTextContrastDesktop: metrics.viewports.desktop.minSmallTextContrast,
        minSmallTextContrastMobile: metrics.viewports.mobile.minSmallTextContrast,
      },
    });

    console.log(`[${cfg.group}] Round ${r}/${runCfg.maxGenerations} 完成 (${durationMs}ms, model=${respJson.model}): overflow D=${roundsInfo[r - 1].metricsSummary.desktopOverflow} M=${roundsInfo[r - 1].metricsSummary.mobileOverflow}`);

    if (r < runCfg.maxGenerations) {
      const shots = [];
      if (runCfg.vision) {
        for (const n of ['desktop.png', 'mobile.png']) shots.push(readFileSync(path.join(evalDir, n)));
      }
      messages.push(buildFeedbackMessage(r, metrics, domSummary, runCfg.vision, shots, cfg.group));
    }
  }

  const manifest = {
    runId: cfg.runId || path.basename(outDir),
    group: cfg.group,
    finishedAt: new Date().toISOString(),
    keySource,
    config: { ...cfg, key: undefined, apiKey: undefined, token: undefined },
    modelRequest: runCfg.model,
    briefSha256: briefSha,
    framework: framework ? { combinedSha256: framework.combinedSha256, fileSha256: framework.files } : null,
    initialMessagesSha256: traceFiles.length ? undefined : undefined,
    totalUsage,
    rounds: roundsInfo,
    traceChainFinalSha256: chainHash,
    traceFiles,
    provenanceNote: 'trace/round-*-request.json 与 trace/round-*-response.json 为本机直接收发 DeepSeek 官方 API 的原始请求体与响应体（不含 HTTP Authorization 头）。响应中的 model、created、system_fingerprint、usage 由服务端返回。',
  };
  delete manifest.initialMessagesSha256;
  writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Experiment finished. Manifest: ${path.join(outDir, 'manifest.json')}`);
}

const [cmd, ...rest] = process.argv.slice(2);
void rest;
if (cmd === 'models') {
  listModels().catch((e) => { console.error(e.message); process.exit(1); });
} else if (cmd === 'run') {
  const cfgPath = getArg('--config');
  if (!cfgPath) { console.error('请提供 --config <config.json>'); process.exit(2); }
  const cfg = JSON.parse(readFileSync(path.resolve(cfgPath), 'utf8'));
  const dryRun = process.argv.includes('--dry-run');
  runExperiment(cfg, { dryRun }).catch((e) => { console.error(e.message); process.exit(1); });
} else {
  console.error('Usage: node runner.mjs models [--key-file <path>] | run --config <config.json> [--dry-run]');
  process.exit(2);
}
