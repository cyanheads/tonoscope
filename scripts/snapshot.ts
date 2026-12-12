#!/usr/bin/env bun
/**
 * @fileoverview Headless-Chrome stills of the running app, for visual review and README images.
 * Drives the page over the DevTools Protocol (no npm dependencies) through the `window.tonoscope`
 * debug handle, plays scripted notes, and saves PNGs.
 *
 *   bun run snapshot                          # every vessel, default notes → stills/
 *   bun run snapshot --url http://127.0.0.1:5199/ --out stills --width 1600 --height 1000
 *   bun run snapshot --scenes "0:9,2:14+17" --settle 4
 *   bun run snapshot --width 390 --height 844 --about   # phone width, plus the about panel
 *
 * A scene is `<vessel>:<degree>[+<degree>...]`. The dev server (`bun run dev`) must be running.
 * @module scripts/snapshot
 */

import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const args = process.argv.slice(2);
const flag = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : (args[i + 1] ?? fallback);
};

const url = flag('url', 'http://127.0.0.1:5199/');
const outDir = resolve(flag('out', 'stills'));
const width = Number(flag('width', '1600'));
const height = Number(flag('height', '1000'));
const settle = Number(flag('settle', '4.5'));
const scenes = flag('scenes', '0:10,1:12,2:13,3:12')
  .split(',')
  .map((scene) => {
    const [vessel, degrees] = scene.split(':');
    return { vessel: Number(vessel), degrees: (degrees ?? '9').split('+').map(Number) };
  });

interface CdpReply {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
}

const run = new AbortController();
const { signal } = run;
const wait = (ms: number) => delay(ms, undefined, { signal });
let sceneName = 'startup';

async function devtoolsTarget(profile: string): Promise<string> {
  while (true) {
    signal.throwIfAborted();
    const file = Bun.file(join(profile, 'DevToolsActivePort'));
    if (await file.exists()) {
      const [port] = (await file.text()).split('\n');
      if (port && /^\d+$/.test(port)) {
        const response = await fetch(`http://127.0.0.1:${port}/json`, { signal });
        const targets: unknown = await response.json();
        if (!Array.isArray(targets)) throw new Error('Invalid DevTools target list');
        const page = targets.find((target) => target.type === 'page');
        if (typeof page?.webSocketDebuggerUrl === 'string') return page.webSocketDebuggerUrl;
      }
    }
    await wait(100);
  }
}

function launch(profile: string) {
  return Bun.spawn(
    [
      CHROME,
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      '--enable-unsafe-webgpu',
      '--enable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      'about:blank',
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  );
}

let ws: WebSocket | undefined;
let seq = 0;
let resolveReply: ((reply: CdpReply) => void) | undefined;
const errors: string[] = [];
function logEvent(reply: CdpReply): void {
  if (reply.method === 'Log.entryAdded') {
    const entry = reply.params?.entry as { level: string; text: string };
    if (entry.level === 'error') errors.push(entry.text);
  }
  if (reply.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(reply.params));
  if (reply.method === 'Runtime.consoleAPICalled') {
    const params = reply.params as { type: string; args: { value?: unknown }[] };
    const text = params.args.map((a) => String(a.value ?? '')).join(' ');
    if (params.type === 'error' || params.type === 'warning')
      errors.push(`${params.type}: ${text}`);
    else console.log(`page: ${text}`);
  }
}

/** The script issues one command at a time. Only its matching response completes this wait. */
async function send(
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  const id = ++seq;
  const timer = setTimeout(() => run.abort(new Error(`${method} timed out`)), 30_000);
  try {
    const socket = ws;
    if (!socket) throw new Error('DevTools is not connected');
    const reply = await new Promise<CdpReply>((resolve, reject) => {
      resolveReply = resolve;
      signal.onabort = () => reject(signal.reason);
      socket.send(JSON.stringify({ id, method, params }));
    });
    if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
    return reply.result ?? {};
  } finally {
    resolveReply = undefined;
    signal.onabort = null;
    clearTimeout(timer);
  }
}

async function evaluate(expression: string): Promise<unknown> {
  const reply = (await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })) as { result?: { value?: unknown }; exceptionDetails?: unknown };
  if (reply.exceptionDetails)
    throw new Error(`page threw: ${JSON.stringify(reply.exceptionDetails)}`);
  return reply.result?.value;
}

async function shoot(name: string): Promise<void> {
  const { data } = (await send('Page.captureScreenshot', { format: 'png' })) as { data: string };
  const file = join(outDir, `${name}.png`);
  await Bun.write(file, Buffer.from(data, 'base64'));
  console.log(file);
}

async function capture(): Promise<void> {
  await mkdir(outDir, { recursive: true });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  sceneName = '00-title';
  const navigation = await send('Page.navigate', { url });
  if (navigation.errorText) throw new Error(`Navigation failed: ${navigation.errorText}`);
  await wait(1500);
  const ready = await evaluate(
    `new Promise((ok) => { const t = setInterval(() => { if (window.tonoscope || document.querySelector('.unsupported:not([hidden])')) { clearInterval(t); ok(!!window.tonoscope); } }, 100); })`,
  );
  if (!ready) {
    await shoot('unsupported');
    throw new Error('The page reported that WebGPU is unavailable in headless Chrome');
  }
  await wait(settle * 1000);
  await shoot(sceneName);
  await evaluate(
    `document.querySelector('[data-action="begin-silent"]').click(); document.querySelector('[data-way="play"]').click();`,
  );

  for (const [i, scene] of scenes.entries()) {
    sceneName = `${String(i + 1).padStart(2, '0')}-vessel${scene.vessel}-deg${scene.degrees.join('+')}`;
    await evaluate(`window.tonoscope.setVessel(${scene.vessel})`);
    await wait(3800);
    await evaluate(
      `(() => { const t = window.tonoscope; const now = performance.now() / 1000;
        ${JSON.stringify(scene.degrees)}.forEach((d) => t.instrument.noteOn(now, d, { velocity: 0.9, pan: 0, bowed: true, source: 'key', holdFor: ${settle} })); })()`,
    );
    await wait(settle * 1000);
    await shoot(sceneName);
  }
  if (args.includes('--about')) {
    sceneName = '99-about';
    await evaluate(`document.querySelector('.utilities [data-action="about"]').click()`);
    await wait(900);
    await shoot(sceneName);
  }
  const stats = await evaluate(`({ grains: window.tonoscope.particles.count })`);
  console.log('stats', JSON.stringify(stats));
  if (errors.length) console.error(`page errors:\n  ${errors.join('\n  ')}`);
}

const profile = await mkdtemp(join(tmpdir(), 'tonoscope-chrome-'));
const interrupt = (name: string) => run.abort(new Error(name));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
let chrome: ReturnType<typeof launch> | undefined;
const startup = setTimeout(() => run.abort(new Error('DevTools startup timed out')), 30_000);
try {
  chrome = launch(profile);
  const exited = chrome.exited.then((code) => run.abort(new Error(`Chrome exited (${code})`)));
  try {
    const target = await devtoolsTarget(profile);
    sceneName = 'DevTools connection';
    ws = new WebSocket(target);
    ws.onclose = () => run.abort(new Error('DevTools disconnected'));
    ws.onerror = () => run.abort(new Error('DevTools socket failed'));
    ws.onmessage = (event) => {
      const reply = JSON.parse(String(event.data)) as CdpReply;
      if (reply.id === seq) resolveReply?.(reply);
      else logEvent(reply);
    };
    await once(ws, 'open', { signal });
    clearTimeout(startup);
    await capture();
  } catch (cause) {
    throw new Error(`Snapshot failed at ${sceneName}`, { cause: signal.reason ?? cause });
  } finally {
    ws?.close();
    chrome.kill();
    const force = setTimeout(() => chrome?.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(force);
  }
} finally {
  clearTimeout(startup);
  await rm(profile, { recursive: true, force: true });
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
