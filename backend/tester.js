#!/usr/bin/env node
// Node.js port of backend/cmd/tester/main.go.
//
// Windows-side worker that runs manual stream checks queued from the Lounge TV
// admin panel. It runs standalone with:
//   node backend/tester.js --server http://HOST:8080 --token TOKEN

import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import path from 'node:path';
import { Probe, checkEnv } from './src/tester/probe.js';

const VERSION = '1.0.0';
const USAGE = 'Usage: lounge-tester --server http://HOST:8080 --token TESTER_TOKEN [--once] [--concurrency 2]';

class UsageError extends Error {}
class HelpRequested extends Error {}

class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

function envOr(key, fallback) {
  const v = process.env[key];
  return v !== undefined && v !== '' ? v : fallback;
}

function parseArgs(argv) {
  const opts = {
    server: envOr('LOUNGE_SERVER', ''),
    token: envOr('LOUNGE_TESTER_TOKEN', ''),
    ffmpeg: 'ffmpeg',
    ffprobe: 'ffprobe',
    concurrency: 2,
    once: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('-') || arg === '-') {
      throw new UsageError(`unexpected argument: ${arg}`);
    }
    const body = arg.replace(/^-+/, '');
    const eq = body.indexOf('=');
    const name = eq >= 0 ? body.slice(0, eq) : body;
    const inlineValue = eq >= 0 ? body.slice(eq + 1) : null;

    const takeValue = () => {
      if (inlineValue !== null) return inlineValue;
      if (i + 1 >= argv.length) throw new UsageError(`flag needs an argument: -${name}`);
      return argv[++i];
    };

    switch (name) {
      case 'server':
        opts.server = takeValue();
        break;
      case 'token':
        opts.token = takeValue();
        break;
      case 'ffmpeg':
        opts.ffmpeg = takeValue();
        break;
      case 'ffprobe':
        opts.ffprobe = takeValue();
        break;
      case 'concurrency': {
        const raw = takeValue().trim();
        if (!/^[+-]?\d+$/.test(raw)) {
          throw new UsageError(`invalid value "${raw}" for flag -concurrency: parse error`);
        }
        opts.concurrency = Number(raw);
        break;
      }
      case 'once':
        if (inlineValue === null) {
          opts.once = true;
        } else if (/^(true|1)$/i.test(inlineValue)) {
          opts.once = true;
        } else if (/^(false|0)$/i.test(inlineValue)) {
          opts.once = false;
        } else {
          throw new UsageError(`invalid boolean value "${inlineValue}" for -once`);
        }
        break;
      case 'h':
      case 'help':
        throw new HelpRequested();
      default:
        throw new UsageError(`flag provided but not defined: -${name}`);
    }
  }
  return opts;
}

function runnableFile(candidate) {
  try {
    const st = statSync(candidate);
    if (!st.isFile()) return null;
    if (process.platform !== 'win32') accessSync(candidate, fsConstants.X_OK);
    return path.resolve(candidate);
  } catch {
    return null;
  }
}

// Equivalent of Go's exec.LookPath for the ffmpeg/ffprobe flags.
function resolveExecutable(raw) {
  const cmd = String(raw == null ? '' : raw).trim();
  if (cmd === '') return null;
  const hasSeparator = cmd.includes('/') || cmd.includes('\\') || path.isAbsolute(cmd);
  if (hasSeparator) return runnableFile(cmd);

  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? [''].concat(String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean))
    : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      let name = cmd;
      if (ext && !name.toLowerCase().endsWith(ext.toLowerCase())) name += ext;
      const hit = runnableFile(path.join(dir, name));
      if (hit) return hit;
    }
  }
  return null;
}

function describeError(err) {
  if (err && err.name === 'TimeoutError') return 'request timed out';
  if (err && err.cause && err.cause.code) return `${err.message}: ${err.cause.code}`;
  if (err && err.message) return err.message;
  return String(err);
}

function isUnauthorized(err) {
  return err instanceof ApiError && (err.code === 401 || err.code === 403);
}

class ApiClient {
  constructor(base, token) {
    this.base = base;
    this.token = token;
  }

  async post(route, payload, signal, timeoutMs = 100000) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const hasBody = payload !== undefined && payload !== null;
    let resp;
    try {
      resp = await fetch(this.base + route, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': `LoungeTester/${VERSION}`,
        },
        body: hasBody ? JSON.stringify(payload) : undefined,
        signal: requestSignal,
      });
    } catch (err) {
      throw err;
    }

    const rawBuffer = Buffer.from(await resp.arrayBuffer());
    const raw = rawBuffer.subarray(0, 8 * 1024 * 1024).toString('utf8');
    if (resp.status < 200 || resp.status >= 300) {
      let msg = raw.trim();
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.error === 'string' && parsed.error.trim() !== '') {
          msg = parsed.error.trim();
        }
      } catch {
        // keep raw body
      }
      if (msg.length > 400) msg = msg.slice(0, 400);
      if (msg === '') msg = `${resp.status} ${resp.statusText}`.trim();
      throw new ApiError(resp.status, msg);
    }
    if (raw.length > 0) {
      try {
        return JSON.parse(raw);
      } catch (err) {
        throw new Error(`backend returned invalid JSON: ${err.message}`);
      }
    }
    return null;
  }
}

function sleep(ms, signal) {
  return new Promise(resolve => {
    if (signal && signal.aborted) {
      resolve();
      return;
    }
    let timer = null;
    const onAbort = () => {
      if (timer !== null) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    };
    timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function modeTarget(mode) {
  return mode === 'deep' ? 12 : 3;
}

function modeLabel(mode) {
  return mode === 'deep' ? 'deep 12s' : 'quick 3s';
}

async function postResult(signal, api, jobId, itemId, status, result) {
  return api.post(`/api/tester/jobs/${jobId}/items/${itemId}/result`, { status, result }, signal);
}

async function testItem(signal, api, tools, jobId, mode, item) {
  let rr;
  try {
    rr = await api.post(`/api/tester/jobs/${jobId}/items/${item.id}/resolve`, {}, signal);
  } catch (err) {
    const result = {
      mode,
      target_seconds: modeTarget(mode),
      decoded_seconds: 0,
      startup_ms: 0,
      probe_ms: 0,
      wall_ms: 0,
      has_audio: false,
      error: 'resolve failed: ' + describeError(err),
    };
    return { status: 'failed', result };
  }
  if (rr && typeof rr.mode === 'string' && rr.mode !== '') mode = rr.mode;
  return Probe(signal, tools, mode, rr && rr.url ? rr.url : '', rr && rr.headers ? rr.headers : {});
}

function describe(status, res) {
  const parts = [
    `startup ${Math.trunc(Number(res.startup_ms) || 0)}ms`,
    `decoded ${(Number(res.decoded_seconds) || 0).toFixed(1)}s/${(Number(res.target_seconds) || 0).toFixed(1)}s`,
  ];
  if (res.video_codec) parts.push(`${res.width}x${res.height} ${res.video_codec}`);
  if (res.has_audio) parts.push('audio ' + (res.audio_codec || ''));
  else parts.push('no audio');
  if (Number(res.bitrate_kbps) > 0) parts.push(`${Math.trunc(Number(res.bitrate_kbps))}kbps`);
  if (res.error) parts.push('error: ' + res.error);
  return parts.join(', ');
}

async function runJob(signal, api, tools, job, concurrency) {
  const items = Array.isArray(job.items) ? job.items : [];
  console.log(`Job #${job.id}: ${modeLabel(job.mode)} test, ${items.length} item(s)`);
  let workerCount = concurrency < 1 ? 1 : Math.trunc(concurrency);
  if (!Number.isFinite(workerCount) || workerCount < 1) workerCount = 1;

  let next = 0;
  const counts = Object.create(null);

  const worker = async () => {
    for (;;) {
      if (signal.aborted) return;
      const idx = next++;
      if (idx >= items.length) return;
      const item = items[idx];
      let label = item.title || '';
      if (item.provider_name) label += ` [${item.provider_name}]`;
      const { status, result } = await testItem(signal, api, tools, job.id, job.mode, item);
      counts[status] = (counts[status] || 0) + 1;
      console.log(`  [${status}] ${label} — ${describe(status, result)}`);
      try {
        await postResult(signal, api, job.id, item.id, status, result);
      } catch (err) {
        console.log(`    ! could not post result for item ${item.id}: ${describeError(err)}`);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (signal.aborted) return;

  try {
    await api.post(`/api/tester/jobs/${job.id}/complete`, {}, signal);
  } catch (err) {
    console.log(`  ! could not complete job #${job.id}: ${describeError(err)}`);
    return;
  }
  console.log(`Job #${job.id} done: ok=${counts.ok || 0} slow=${counts.slow || 0} failed=${counts.failed || 0}`);
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (err instanceof HelpRequested) {
      console.log(USAGE);
      return 0;
    }
    if (err instanceof UsageError) {
      console.error(err.message);
      console.error(USAGE);
      return 2;
    }
    throw err;
  }

  let base = String(opts.server || '').trim().replace(/\/+$/, '');
  const token = String(opts.token || '').trim();
  if (base === '' || token === '') {
    console.error(USAGE);
    return 2;
  }
  if (!base.includes('://')) base = 'http://' + base;

  const ffmpegPath = resolveExecutable(opts.ffmpeg);
  if (!ffmpegPath) {
    console.error(`ffmpeg not found ("${opts.ffmpeg}"). Install it or pass --ffmpeg PATH.`);
    return 1;
  }
  const ffprobePath = resolveExecutable(opts.ffprobe);
  if (!ffprobePath) {
    console.error(`ffprobe not found ("${opts.ffprobe}"). Install it or pass --ffprobe PATH.`);
    return 1;
  }

  const tools = { ffmpeg: ffmpegPath, ffprobe: ffprobePath };
  let ffVersion;
  try {
    ffVersion = checkEnv(tools);
  } catch (err) {
    console.error(err && err.message ? err.message : String(err));
    return 1;
  }

  const api = new ApiClient(base, token);
  const stop = new AbortController();
  let stopping = false;
  const onSignal = () => {
    stopping = true;
    stop.abort();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const info = `Lounge tester ${VERSION} | ${ffVersion} | concurrency=${opts.concurrency}`;

  // Heartbeat keeps this tester marked online even during a long deep test.
  const heartbeatLoop = async () => {
    while (!stopping) {
      await sleep(15000, stop.signal);
      if (stopping) return;
      try {
        await api.post('/api/tester/heartbeat', { info }, stop.signal, 10000);
      } catch {
        // A failed heartbeat is ignored, matching the Go loop.
      }
    }
  };

  try {
    let hb;
    try {
      hb = await api.post('/api/tester/heartbeat', { info }, stop.signal);
    } catch (err) {
      if (stopping) return 0;
      console.error(`could not connect to backend: ${describeError(err)}`);
      if (isUnauthorized(err)) {
        console.error('Check that the tester token is current (Admin → Testers).');
      }
      return 1;
    }

    console.log(`Connected to ${base} — tester "${info}"`);
    const pending = hb && Number.isFinite(Number(hb.pending_jobs)) ? Number(hb.pending_jobs) : 0;
    if (pending > 0) console.log(`${pending} test job(s) waiting.`);

    void heartbeatLoop();

    for (;;) {
      if (stopping) return 0;
      let claim;
      try {
        claim = await api.post('/api/tester/claim', {}, stop.signal);
      } catch (err) {
        if (stopping) return 0;
        console.log(`claim failed: ${describeError(err)}`);
        if (isUnauthorized(err)) {
          console.error('Check that the tester token is current (Admin → Testers).');
          return 1;
        }
        if (opts.once) return 1;
        await sleep(3000, stop.signal);
        continue;
      }

      const job = claim && claim.job ? claim.job : null;
      if (!job) {
        if (opts.once) {
          console.log('No pending test jobs.');
          return 0;
        }
        await sleep(2500, stop.signal);
        continue;
      }

      await runJob(stop.signal, api, tools, job, opts.concurrency);
      if (opts.once) return 0;
    }
  } finally {
    stopping = true;
    stop.abort();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

main(process.argv.slice(2))
  .then(code => {
    process.exitCode = typeof code === 'number' ? code : 0;
  })
  .catch(err => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
