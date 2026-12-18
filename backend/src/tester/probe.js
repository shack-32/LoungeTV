// Node.js port of backend/internal/tester/probe.go.
//
// This module probes one direct stream URL with ffprobe/ffmpeg. It never
// proxies video; it only watches the same URL the TV would play. ffprobe is
// used for metadata enrichment only. The ffmpeg decode is authoritative.

import { spawn, spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

/**
 * Return the timing thresholds for "quick" or "deep" mode. Durations are in
 * milliseconds, matching AbortSignal.timeout() and result startup_ms.
 */
export function specFor(mode) {
  if (mode === 'deep') {
    return {
      target: 12,
      minOK: 9,
      minSlow: 4,
      fullDecode: 10.5,
      maxStartupOK: 10000,
      probeTimeout: 18000,
      decodeTimeout: 55000,
    };
  }
  return {
    target: 3,
    minOK: 1.5,
    minSlow: 0.5,
    fullDecode: 0,
    maxStartupOK: 7000,
    probeTimeout: 10000,
    decodeTimeout: 22000,
  };
}

function toolPath(tools, which) {
  if (!tools) return '';
  if (which === 'ffprobe') {
    if (tools.ffprobe != null) return String(tools.ffprobe);
    if (tools.FFprobe != null) return String(tools.FFprobe);
    return '';
  }
  if (tools.ffmpeg != null) return String(tools.ffmpeg);
  if (tools.FFmpeg != null) return String(tools.FFmpeg);
  return '';
}

function formatDuration(ms) {
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

function cleanError(s) {
  let text = String(s == null ? '' : s).trim().split(/\s+/).filter(Boolean).join(' ');
  if (text.length > 450) text = '…' + text.slice(-450);
  return text;
}

function inputArgs(url, headers) {
  const args = [];
  const map = headers && typeof headers === 'object' ? headers : {};
  const keys = Object.keys(map).sort();
  let ua = '';
  const headerLines = [];
  for (const k of keys) {
    const v = String(map[k] == null ? '' : map[k]).trim();
    if (v === '') continue;
    if (k.toLowerCase() === 'user-agent') {
      ua = v;
      continue;
    }
    headerLines.push(`${k}: ${v}\r\n`);
  }
  if (ua !== '') args.push('-user_agent', ua);
  if (headerLines.length > 0) args.push('-headers', headerLines.join(''));
  args.push('-rw_timeout', '15000000');
  return args;
}

function parseClock(v) {
  const parts = String(v == null ? '' : v).trim().split(':');
  if (parts.length !== 3) return 0;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2]);
  if (parts.some(p => p === '') || !Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return 0;
  return h * 3600 + m * 60 + s;
}

function strictInt(v) {
  const t = String(v == null ? '' : v).trim();
  if (!/^[+-]?\d+$/.test(t)) return NaN;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : NaN;
}

function resolveParentSignal(ctxish) {
  if (!ctxish) return null;
  if (typeof ctxish === 'object' && typeof ctxish.aborted === 'boolean' && typeof ctxish.addEventListener === 'function') {
    return ctxish;
  }
  if (typeof ctxish === 'object' && ctxish.signal && typeof ctxish.signal.aborted === 'boolean') {
    return ctxish.signal;
  }
  return null;
}

function phaseSignal(parent, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!parent) return { signal: timeout, timeout };
  return { signal: AbortSignal.any([parent, timeout]), timeout };
}

function isParentAborted(parent) {
  return !!(parent && parent.aborted);
}

function isPhaseTimeout(timeoutSignal, parent) {
  return !!timeoutSignal.aborted && !isParentAborted(parent);
}

function exitDescription(run) {
  if (run.spawnError && run.spawnError.name !== 'AbortError') return run.spawnError.message;
  if (run.code !== null && run.code !== undefined) return `exit status ${run.code}`;
  if (run.exitSignal) return `signal: ${run.exitSignal}`;
  if (run.spawnError) return run.spawnError.message;
  return 'unknown error';
}

// Spawn one child, collecting a bounded amount of stdout/stderr (or streaming
// stdout to onStdout). Resolves even when the child is aborted or cannot start.
function runProcess(file, args, options = {}) {
  const { signal, stdoutLimit = 0, stderrLimit = 8192, onStdout = null } = options;
  return new Promise(resolve => {
    let child;
    let finished = false;
    let stdout = '';
    let stderr = '';
    let spawnError = null;

    const finish = (code, exitSignal) => {
      if (finished) return;
      finished = true;
      resolve({ code, exitSignal, stdout, stderr, spawnError });
    };

    try {
      child = spawn(file, args, { signal, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      spawnError = err;
      finish(null, null);
      return;
    }

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        if (onStdout) {
          onStdout(chunk);
          return;
        }
        const room = stdoutLimit > 0 ? stdoutLimit - stdout.length : Infinity;
        if (room > 0) stdout += room === Infinity ? chunk : chunk.slice(0, room);
      });
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => {
        const room = stderrLimit > 0 ? stderrLimit - stderr.length : Infinity;
        if (room > 0) stderr += room === Infinity ? chunk : chunk.slice(0, room);
      });
    }

    child.on('error', err => {
      spawnError = err;
      finish(null, null);
    });
    child.on('close', (code, exitSignal) => {
      finish(code, exitSignal);
    });
  });
}

/**
 * Run ffprobe with a per-probe timeout. Returns
 *   { info, durationMs, error }
 * where info is parsed JSON (or null) and error is an Error (or null).
 */
export async function probeStream(ctxish, tools, url, headers = {}, spec = specFor('quick')) {
  const parent = resolveParentSignal(ctxish);
  const started = performance.now();
  const { signal, timeout } = phaseSignal(parent, spec.probeTimeout);
  const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams'];
  args.push(...inputArgs(url, headers));
  args.push(url);

  const run = await runProcess(toolPath(tools, 'ffprobe'), args, {
    signal,
    stdoutLimit: 8192,
    stderrLimit: 8192,
  });
  const durationMs = Math.floor(performance.now() - started);

  if (isPhaseTimeout(timeout, parent)) {
    return { info: null, durationMs, error: new Error(`ffprobe timed out after ${formatDuration(spec.probeTimeout)}`) };
  }
  if (isParentAborted(parent)) {
    const msg = run.spawnError ? run.spawnError.message : 'context canceled';
    return { info: null, durationMs, error: new Error(`ffprobe could not read the stream: ${msg}`) };
  }
  if (run.spawnError) {
    return { info: null, durationMs, error: new Error(`ffprobe could not read the stream: ${run.spawnError.message}`) };
  }
  if (run.code !== 0) {
    let msg = cleanError(run.stderr);
    if (msg === '') msg = exitDescription(run);
    return { info: null, durationMs, error: new Error(`ffprobe could not read the stream: ${msg}`) };
  }
  let info;
  try {
    info = JSON.parse(run.stdout);
  } catch {
    return { info: null, durationMs, error: new Error('ffprobe returned unreadable JSON') };
  }
  return { info, durationMs, error: null };
}

function makeProgressParser(startedAt) {
  let startup = 0;
  let maxDecoded = 0;
  let maxFrames = 0;
  let buffer = '';

  const handleLine = rawLine => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const eq = line.indexOf('=');
    if (eq < 0) return;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1);
    switch (key) {
      case 'out_time_us':
      case 'out_time_ms': {
        const n = strictInt(val);
        if (!Number.isNaN(n) && n > 0) {
          const sec = n / 1e6;
          if (sec > maxDecoded) maxDecoded = sec;
          if (startup === 0) startup = performance.now() - startedAt;
        }
        break;
      }
      case 'out_time': {
        const sec = parseClock(val);
        if (sec > maxDecoded) {
          maxDecoded = sec;
          if (startup === 0) startup = performance.now() - startedAt;
        }
        break;
      }
      case 'frame': {
        const n = strictInt(val);
        if (!Number.isNaN(n) && n > maxFrames) {
          maxFrames = n;
          if (startup === 0 && n > 0) startup = performance.now() - startedAt;
        }
        break;
      }
      default:
        break;
    }
  };

  return {
    feed(chunk) {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
      }
    },
    flush() {
      if (buffer.length > 0) {
        handleLine(buffer);
        buffer = '';
      }
    },
    values() {
      return { maxDecoded, maxFrames, startup };
    },
  };
}

function finalizeResult(res) {
  // Key order mirrors the Go Result struct / JSON field order.
  const out = {
    mode: res.mode,
    target_seconds: res.target_seconds,
    decoded_seconds: res.decoded_seconds,
    startup_ms: res.startup_ms,
    probe_ms: res.probe_ms,
    wall_ms: res.wall_ms,
  };
  if (res.width) out.width = res.width;
  if (res.height) out.height = res.height;
  if (res.video_codec) out.video_codec = res.video_codec;
  if (res.audio_codec) out.audio_codec = res.audio_codec;
  out.has_audio = !!res.has_audio;
  if (res.bitrate_kbps) out.bitrate_kbps = res.bitrate_kbps;
  if (res.fps) out.fps = res.fps;
  if (res.timed_out) out.timed_out = true;
  if (res.error) out.error = res.error;
  return out;
}

/**
 * Probe a stream. Quick decodes ~3 seconds; Deep decodes ~12 seconds and flags
 * a slow start. Resolves to { status: "ok" | "slow" | "failed", result }.
 *
 * ctxish may be an AbortSignal, an AbortController, { signal }, or null.
 */
export async function Probe(ctxish, tools, mode, url, headers = {}) {
  const spec = specFor(mode);
  const parent = resolveParentSignal(ctxish);
  const started = performance.now();

  const res = {
    mode,
    target_seconds: spec.target,
    decoded_seconds: 0,
    startup_ms: 0,
    probe_ms: 0,
    wall_ms: 0,
    width: 0,
    height: 0,
    video_codec: '',
    audio_codec: '',
    has_audio: false,
    bitrate_kbps: 0,
    fps: '',
    timed_out: false,
    error: '',
  };

  const finish = status => {
    res.wall_ms = Math.floor(performance.now() - started);
    return { status, result: finalizeResult(res) };
  };

  const probe = await probeStream(parent, tools, url, headers, spec);
  res.probe_ms = probe.durationMs;
  const probeErr = probe.error;
  if (!probeErr && probe.info) {
    const info = probe.info;
    const streams = Array.isArray(info.streams) ? info.streams : [];
    for (const st of streams) {
      if (!st || typeof st !== 'object') continue;
      if (st.codec_type === 'video') {
        if (res.video_codec === '') {
          res.video_codec = typeof st.codec_name === 'string' ? st.codec_name : '';
          const w = Number(st.width);
          const h = Number(st.height);
          res.width = Number.isFinite(w) ? Math.trunc(w) : 0;
          res.height = Number.isFinite(h) ? Math.trunc(h) : 0;
          res.fps = typeof st.avg_frame_rate === 'string' ? st.avg_frame_rate : '';
          if (st.bit_rate !== undefined && st.bit_rate !== null && String(st.bit_rate) !== '') {
            const n = strictInt(st.bit_rate);
            if (!Number.isNaN(n)) res.bitrate_kbps = Math.trunc(n / 1000);
          }
        }
      } else if (st.codec_type === 'audio') {
        if (!res.has_audio) {
          res.has_audio = true;
          res.audio_codec = typeof st.codec_name === 'string' ? st.codec_name : '';
        }
      }
    }
    if (res.bitrate_kbps === 0 && info.format && info.format.bit_rate !== undefined && String(info.format.bit_rate) !== '') {
      const n = strictInt(info.format.bit_rate);
      if (!Number.isNaN(n)) res.bitrate_kbps = Math.trunc(n / 1000);
    }
  }

  // ---------- ffmpeg decode (authoritative) ----------
  const decStarted = performance.now();
  const decodePhase = phaseSignal(parent, spec.decodeTimeout);
  const parser = makeProgressParser(decStarted);
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats'];
  args.push(...inputArgs(url, headers));
  args.push(
    '-i', url,
    '-map', '0:v:0',
    '-an', '-sn', '-dn',
    '-t', spec.target.toFixed(1),
    '-f', 'null', '-',
  );

  const run = await runProcess(toolPath(tools, 'ffmpeg'), args, {
    signal: decodePhase.signal,
    stderrLimit: 8192,
    onStdout: chunk => parser.feed(chunk),
  });
  parser.flush();

  const timedOut = isPhaseTimeout(decodePhase.timeout, parent);
  const parentAborted = isParentAborted(parent);

  if (run.spawnError && !timedOut && !parentAborted) {
    res.error = 'could not start ffmpeg: ' + run.spawnError.message;
    return finish('failed');
  }

  const { maxDecoded, maxFrames, startup } = parser.values();
  res.decoded_seconds = maxDecoded;
  if (maxDecoded === 0 && maxFrames > 0) {
    // Some builds/containers only print frame counts for the first batch.
    res.decoded_seconds = maxFrames / 25.0;
  }
  res.startup_ms = Math.floor(startup);
  res.timed_out = timedOut;

  let ffErr = '';
  if (timedOut) {
    ffErr = `decode timed out after ${formatDuration(spec.decodeTimeout)}`;
  } else if (run.spawnError || run.code !== 0) {
    ffErr = cleanError(run.stderr);
    if (ffErr === '') ffErr = exitDescription(run);
  }

  let status = 'failed';
  if (
    res.decoded_seconds >= spec.minOK &&
    res.startup_ms <= spec.maxStartupOK &&
    (spec.fullDecode === 0 || res.decoded_seconds >= spec.fullDecode)
  ) {
    status = 'ok';
  } else if (res.decoded_seconds >= spec.minSlow) {
    status = 'slow';
  }

  if (status === 'ok') {
    return finish(status);
  }
  if (status === 'slow') {
    if (res.startup_ms > spec.maxStartupOK) {
      res.error = `slow start: first picture after ${(res.startup_ms / 1000).toFixed(1)}s`;
    } else if (timedOut && res.decoded_seconds < spec.target) {
      res.error = ffErr;
    } else if (res.decoded_seconds < spec.target) {
      res.error = `only decoded ${res.decoded_seconds.toFixed(1)}s of the ${spec.target.toFixed(1)}s target before the stream stopped`;
    }
    return finish(status);
  }

  // Failed: prefer ffmpeg's decode error, falling back to ffprobe's reason.
  if (ffErr !== '') {
    res.error = ffErr;
    if (probeErr && res.decoded_seconds === 0) {
      res.error += ' (metadata probe: ' + probeErr.message + ')';
    }
  } else if (probeErr) {
    res.error = probeErr.message;
  } else {
    res.error = 'stream did not produce a decodable video picture';
  }
  return finish(status);
}

/**
 * Check that ffmpeg and ffprobe run and return the first line of ffmpeg
 * -version (matching Go CheckEnv). Throws on failure.
 */
export function checkEnv(tools) {
  const ffmpeg = toolPath(tools, 'ffmpeg');
  const ffprobe = toolPath(tools, 'ffprobe');
  if (ffmpeg === '' || ffprobe === '') {
    throw new Error('ffmpeg and ffprobe paths are required');
  }

  const probe = spawnSync(ffmpeg, ['-version'], { encoding: 'utf8', windowsHide: true });
  if (probe.error || probe.status !== 0) {
    const detail = probe.error ? probe.error.message : `exit status ${probe.status}`;
    throw new Error(`ffmpeg is not runnable: ${detail}`);
  }
  const check = spawnSync(ffprobe, ['-version'], { encoding: 'utf8', windowsHide: true });
  if (check.error || check.status !== 0) {
    const detail = check.error ? check.error.message : `exit status ${check.status}`;
    throw new Error(`ffprobe is not runnable: ${detail}`);
  }
  const line = String(probe.stdout || '').split('\n')[0];
  return line.trim();
}
