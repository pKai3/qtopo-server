// Auth and prepared-study ownership are enforced by the review HTTP handler.
const path = require('node:path');
const {spawn} = require('node:child_process');

const MAX_BODY_BYTES = 2 * 1024 ** 2;
const MAX_REPLY_BYTES = 44 * 1024 ** 2;
const MAX_POINTS = 20_000;
const MAX_LENGTH_METRES = 60_000;
const RADIANS = Math.PI / 180;
const RADIUS = 6_371_008.8;
const REGION_BOUNDS = Object.freeze({
  qld: [138, -29.5, 155, -9],
  canada: [-141, 41, -52, 83],
});
const inside = (bounds, [x, y], pad = 0) =>
  x >= bounds[0] - pad && x <= bounds[2] + pad && y >= bounds[1] - pad && y <= bounds[3] + pad;
function serviceError(message, statusCode = 400) {
  return Object.assign(new Error(message), {statusCode});
}

function validateCorridorRequest(body, studyBounds) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['caseId', 'points', 'widthMetres'].includes(key)) ||
      typeof body.caseId !== 'string' || !/^[a-z0-9-]{1,128}$/.test(body.caseId)) {
    throw serviceError('Choose an open study to validate its route.');
  }
  const {points, widthMetres = 40} = body;
  if (!Number.isFinite(widthMetres) || widthMetres < 10 || widthMetres > 150) {
    throw serviceError('Choose a corridor width of 10–150 m on each side.');
  }
  if (!Array.isArray(points) || points.length < 2 || points.length > MAX_POINTS) {
    throw serviceError('Choose a completed route with between 2 and 20,000 points.');
  }
  if (!Array.isArray(studyBounds) || studyBounds.length !== 4 || !studyBounds.every(Number.isFinite)) {
    throw serviceError('Study terrain is not ready.', 409);
  }
  let length = 0, previous;
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) ||
        !inside([-180, -85, 180, 85], point) || !inside(studyBounds, point, 1e-6)) {
      throw serviceError('The route must lie within the prepared study terrain.');
    }
    if (previous) {
      const lat1 = previous[1] * RADIANS, lat2 = point[1] * RADIANS;
      const hav = Math.sin((lat2 - lat1) / 2) ** 2 +
        Math.cos(lat1) * Math.cos(lat2) * Math.sin((point[0] - previous[0]) * RADIANS / 2) ** 2;
      length += 2 * RADIUS * Math.asin(Math.min(1, Math.sqrt(hav)));
      if (length > MAX_LENGTH_METRES) throw serviceError('Validate one route section of up to 60 km at a time.', 413);
    }
    previous = point;
  }
  if (length < 1) throw serviceError('The route needs at least two distinct points.');
  const provider = Object.keys(REGION_BOUNDS).find(id => points.every(point => inside(REGION_BOUNDS[id], point)));
  if (!provider) throw serviceError('Direct high-resolution terrain checks are available for Queensland and Canada.', 422);
  return {provider, points, widthMetres};
}

function runCorridorWorker(input, {signal, studyCacheDir, onProgress} = {}) {
  if (signal?.aborted) return Promise.reject(serviceError('Terrain check cancelled.', 499));
  return new Promise((resolve, reject) => {
    const posix = process.platform !== 'win32';
    const child = spawn('python3', [path.join(__dirname, 'prepare-route-corridor.py')], {
      detached: posix, stdio: ['pipe', 'pipe', 'pipe'], env: {
        ...process.env, PYTHONDONTWRITEBYTECODE: '1',
        ...(studyCacheDir ? {QTOPO_STUDY_CACHE_DIR: studyCacheDir} : {}),
      },
    });
    let bytes = 0, terminalError;
    const chunks = [];
    const stop = error => {
      if (terminalError) return;
      terminalError = error;
      try { if (posix && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {}
    };
    const abort = () => stop(serviceError('Terrain check cancelled.', 499));
    const timer = setTimeout(() => stop(serviceError('Terrain provider timed out. Try a shorter corridor.', 504)), 180_000);
    signal?.addEventListener('abort', abort, {once: true});
    if (signal?.aborted) abort();
    child.stdin.on('error', () => {}); // a failing worker can exit before consuming stdin
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_REPLY_BYTES) stop(serviceError('Checked terrain exceeds the transfer limit. Try a shorter corridor.', 413));
      else if (!terminalError) chunks.push(chunk);
    });
    let pending = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => {
      if (!onProgress || terminalError) return;
      pending += text;
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.length > 32_768) continue;
        try {
          const update = JSON.parse(line);
          if (update?.type === 'plan' && Array.isArray(update.chunks) ||
              update?.type === 'chunk' && Number.isInteger(update.id)) onProgress(update);
        } catch { /* Native provider diagnostics are not progress events. */ }
      }
      if (pending.length > 32_768) pending = '';
    });
    child.on('error', () => { terminalError ||= serviceError('Terrain check worker is unavailable.', 503); });
    child.on('close', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (terminalError) return reject(terminalError);
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (code || !Array.isArray(result.tiles) || !Array.isArray(result.missing)) {
          if (result.code === 'corridor-limit') return reject(serviceError('This corridor needs too many terrain blocks. Try a shorter section or narrower corridor.', 413));
          throw new Error('Terrain worker returned an invalid result');
        }
        resolve(result);
      } catch {
        reject(serviceError('Could not check high-resolution terrain. The route has not changed.', 502));
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

function createCorridorChecks({studyCacheDir, runner = runCorridorWorker} = {}) {
  let active = 0;
  const users = new Set();
  return async (request, {studyBounds, client = '', signal, onProgress} = {}) => {
    const input = validateCorridorRequest(request, studyBounds);
    if (active >= 2 || users.has(client)) throw serviceError('Terrain checks are busy. Try again shortly.', 429);
    active++; users.add(client);
    try { return await runner(input, {signal, studyCacheDir, onProgress}); }
    finally { active--; users.delete(client); }
  };
}

module.exports = {MAX_BODY_BYTES, REGION_BOUNDS, validateCorridorRequest, createCorridorChecks};
