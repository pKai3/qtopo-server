'use strict';
const $ = id => document.getElementById(id);
const refreshMs = 250;
const text = (element, value) => { if (element.textContent !== String(value)) element.textContent = value; };
const number = value => Number.isFinite(value) ? value.toLocaleString() : '—';
const ms = value => Number.isFinite(value) ? value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(2)} s` : '—';
const bytes = value => value >= 1073741824 ? `${(value / 1073741824).toFixed(2)} GiB` : `${(value / 1048576).toFixed(1)} MiB`;
function rows(element, values, definition = false) {
  if (!element.children.length) {
    element.replaceChildren(...values.flatMap(values => {
      if (definition) return values.map((_, index) => document.createElement(index ? 'dd' : 'dt'));
      const row = document.createElement('tr');
      row.append(...values.map(() => document.createElement('td')));
      return [row];
    }));
  }
  const cells = definition ? [...element.children] : [...element.querySelectorAll('td')];
  values.flat().forEach((value, index) => text(cells[index], value));
}
function renderStorage(storage = {}, retained) {
  text($('storage-status'), storage.readFailed ? 'Disk checks failed.' : storage.running ? 'Removing expired or old cached files where needed.' : storage.blocked ? 'Limits exceeded. Active files and non-cache data are protected.' : 'Old cached files are removed when either cache limit is reached.');
  const amount = value => Number.isFinite(value) && value >= 0 ? bytes(value) : 'Checking';
  rows($('storage'), [['Ordinary cache / limit', `${amount(storage.evictableBytes ?? storage.cacheBytes)} / ${storage.maxBytes ? bytes(storage.maxBytes) : 'No size limit'}`],
    ['Protected by saved studies', amount(storage.pinnedBytes || 0)], ['All managed cached files', amount(storage.cacheBytes)],
    ['Least free space across cache disks', amount(storage.freeBytes)], ['Minimum free space', storage.minFreeBytes ? bytes(storage.minFreeBytes) : 'Disabled'],
    ['Space reclaimed this session', amount(storage.reclaimedBytes || 0)], ['Last cache scan', storage.lastScanAt ? new Date(storage.lastScanAt).toLocaleString() : 'Pending']], true);
  const partial = retained?.measuredAt && !retained.complete;
  rows($('data-storage'), [['NSW source archives', 'nswArchives'], ['NSW prepared sheets', 'nswPrepared'],
    ['NSW published maps', 'nswPublished'], ['NSW temporary work', 'nswWork'], ['NSW metadata and other files', 'nswOther'],
    ['Saved routing studies', 'routingStudies']].map(([label, id]) => [label,
    `${partial ? 'At least ' : ''}${amount(retained?.categories?.[id])}`]), true);
  const detail = !retained?.measuredAt ? 'Measuring retained files in the background.'
    : `${retained.running ? 'Refreshing; showing previous measurement. ' : ''}${partial ? 'Partial measurement: some files could not be counted. ' : ''}Measured ${new Date(retained.measuredAt).toLocaleString()}.`;
  text($('data-storage-status'), detail);
  const totalReady = retained?.complete && !retained.overlapsCache && !storage.sourcePoolPinnedBytes && storage.lastScanAt && !storage.readFailed
    && Number.isFinite(storage.cacheBytes) && Number.isFinite(retained.bytes);
  text($('storage-total'), totalReady ? `Tracked storage: ${bytes(storage.cacheBytes + retained.bytes)} · managed cache + retained data`
    : retained?.overlapsCache || storage.sourcePoolPinnedBytes ? 'Tracked total unavailable because shared storage areas overlap.' : 'Tracked total available after complete measurements.');
}
function renderContours(contours) {
  $('contours-panel').hidden = !contours;
  if (!contours) return;
  const phases = { starting: 'Starting preparation', downloading: 'Downloading source archives',
    preparing: 'Preparing map sheets', assembling: 'Assembling the complete map', ready: 'Ready',
    'waiting-space': 'Paused · waiting for free disk space', error: 'Paused · preparation encountered an error',
    disabled: 'Automatic NSW contour preparation is disabled' };
  const phase = contours.enabled === false ? 'disabled' : contours.phase;
  text($('contours-status'), Object.hasOwn(phases, phase) ? phases[phase] : 'Preparation status unavailable');
  text($('contours-availability'), contours.available
    ? phase === 'ready' ? 'Published contours are available on the map.' : 'Published contours remain available while this update is prepared.'
    : phase === 'disabled' ? '' : 'The map will switch to these contours after preparation and final checks finish.');
  $('contours-progress').hidden = phase === 'disabled';
  const count = value => Number.isSafeInteger(value) && value >= 0 ? number(value) : '—';
  const amount = value => Number.isFinite(value) && value >= 0 ? bytes(value) : '—';
  rows($('contours-progress'), [
    ['Prepared sheets', `${count(contours.completedSheets)} / ${count(contours.totalSheets)}`],
    ['Source downloaded', `${amount(contours.downloadedBytes)} / ${amount(contours.totalBytes)}`],
    ['Active workers', `${count(contours.activeDownloads)} downloading · ${count(contours.activeVerifications)} verifying · ${count(contours.activePreparations)} preparing`],
    ['Download / verification workers', count(contours.downloadWorkers)],
    ['Preparation workers', `${count(contours.preparationWorkers)} × ${count(contours.preparationThreads)} threads`],
  ], true);
  const details = [];
  const active = Array.isArray(contours.activeSheets) ? contours.activeSheets.slice(0, 5)
    .filter(item => item && typeof item.id === 'string' && ['downloading', 'verifying', 'preparing'].includes(item.phase)) : [];
  if (active.length) details.push(active.map(item => `${item.id.slice(0, 150)} (${item.phase})`).join(' · '));
  else if (typeof contours.currentSheet === 'string') details.push(`Current sheet: ${contours.currentSheet.slice(0, 150)}`);
  if (phase === 'assembling' && contours.assembly) {
    const a = contours.assembly;
    const stages = { 'checking-inputs': 'Checking input databases', merging: 'Merging tiles', validating: 'Validating merged map',
      hashing: 'Checking map checksum', publishing: 'Publishing map', complete: 'Assembly complete' };
    if (Object.hasOwn(stages, a.stage)) details.push(stages[a.stage]);
    if (a.stage === 'checking-inputs') details.push(`${count(a.checkedFiles)} / ${count(a.totalFiles)} databases checked`);
    if (a.stage === 'merging' && a.countersAvailable === true) details.push(`${count(a.inputTiles)} / ${count(a.totalInputTiles)} input tiles processed`);
    if (Number.isFinite(a.etaSeconds) && a.etaSeconds > 0) details.push(`About ${number(Math.ceil(a.etaSeconds / 60))} min for this stage; later checks are additional`);
  }
  text($('contours-detail'), details.join(' · '));
  $('contours-detail').hidden = phase === 'disabled' || !details.length;
  const retryAt = typeof contours.nextRetryAt === 'string' ? new Date(contours.nextRetryAt) : null;
  const retry = retryAt && Number.isFinite(retryAt.getTime()) && ['error', 'waiting-space'].includes(phase)
    ? retryAt > new Date() ? `Automatic retry at ${retryAt.toLocaleString()}. Completed sheets and downloads are retained.`
      : 'Automatic retry is due. Completed sheets and downloads are retained.' : '';
  text($('contours-retry'), retry);
  $('contours-retry').hidden = !retry;
}
function stack(id, counts, capacity) {
  const total = counts.requested + counts.neighbours + counts.zoom;
  const scale = Math.max(1, capacity, total);
  const bar = $(`${id}-stack`), slotSize = `${100 / scale}%`;
  if (bar.style.getPropertyValue('--slot-size') !== slotSize) bar.style.setProperty('--slot-size', slotSize);
  for (const key of ['requested', 'neighbours', 'zoom']) {
    const segment = $(`${id}-${key}`), width = `${100 * counts[key] / scale}%`;
    if (segment.style.width !== width) segment.style.width = width;
    text($(`${id}-${key}-count`), number(counts[key]));
  }
  const remaining = Math.max(0, capacity - total);
  $(`${id}-stack`).setAttribute('aria-label', `${id === 'rendering' ? 'Rendering' : 'Waiting'}: ${counts.requested} requested, ${counts.neighbours} nearby prefetch, ${counts.zoom} zoom prefetch. ${remaining} ${id === 'rendering' ? 'idle workers' : 'unused queue spaces'}.`);
  text($(`${id}-total`), id === 'rendering' ? `${number(total)} of ${number(capacity)} workers busy` : `${number(total)} work items waiting`);
  text($(`${id}-space`), id === 'rendering' ? `${number(remaining)} idle ${remaining === 1 ? 'worker' : 'workers'} · grey space` : `Scale: ${number(capacity)} combined queue spaces · grey is unused`);
}
let splitClients = false, clientSession;
try { splitClients = localStorage.getItem('qtopo-client-queues') === 'on'; } catch {}
const clientRows = new Map();
function renderClientQueues(data) {
  if (!splitClients) return;
  const list = $('client-queue-list'), now = performance.now();
  if (clientSession !== data.startedAt) {
    for (const row of clientRows.values()) row.element.remove();
    clientRows.clear(); clientSession = data.startedAt;
  }
  const live = new Map((data.clientQueues || []).map(row => [row.id, row]));
  for (const [id, counts] of live) {
    if (!clientRows.has(id)) {
      const element = document.createElement('article'), title = document.createElement('h4');
      element.className = 'client-queue';
      title.textContent = id === 'shared' ? 'Shared' : id === 'other' ? 'Other work' : `Client ${id.slice(7)}`;
      element.append(title);
      const stages = {};
      for (const state of ['rendering', 'waiting']) {
        const section = document.createElement('div'), heading = document.createElement('div');
        const bar = document.createElement('div'), legend = document.createElement('ul');
        heading.className = 'stack-heading'; bar.className = 'stack'; bar.setAttribute('role', 'img');
        legend.className = 'stack-counts';
        const parts = {};
        for (const [key, label] of [['requested', 'Requested'], ['neighbours', 'Nearby'], ['zoom', 'Zoom']]) {
          const segment = document.createElement('span'), item = document.createElement('li');
          const swatch = document.createElement('i'), count = document.createElement('strong');
          segment.className = swatch.className = key; swatch.setAttribute('aria-hidden', 'true');
          item.append(swatch, label + ' ', count); legend.append(item); bar.append(segment);
          parts[key] = { segment, count };
        }
        section.append(heading, bar, legend); element.append(section);
        stages[state] = { heading, bar, parts };
      }
      clientRows.set(id, { element, stages });
      list.append(element);
    }
    clientRows.get(id).seen = now;
  }
  for (const [id, row] of clientRows) {
    // Keep brief gaps from making the rows flicker between successive pans.
    if (!live.has(id) && (now - row.seen > 10000 || clientRows.size > Math.max(32, live.size))) { row.element.remove(); clientRows.delete(id); continue; }
    for (const [state, stage] of Object.entries(row.stages)) {
      const counts = live.get(id)?.[state] || { requested: 0, neighbours: 0, zoom: 0 };
      const total = counts.requested + counts.neighbours + counts.zoom;
      const capacity = state === 'rendering' ? data.renderer.concurrency : data.settings.renderQueueLimit + (data.prefetch.enabled ? data.settings.prefetchQueueLimit : 0);
      const scale = Math.max(1, capacity, total), label = state === 'rendering' ? 'Rendering' : 'Waiting';
      text(stage.heading, `${label} · ${total}`);
      stage.bar.style.setProperty('--slot-size', `${100 / scale}%`);
      stage.bar.setAttribute('aria-label', `${label}: ${counts.requested} requested, ${counts.neighbours} nearby, ${counts.zoom} zoom`);
      for (const [key, part] of Object.entries(stage.parts)) {
        part.segment.style.width = `${100 * counts[key] / scale}%`; text(part.count, counts[key]);
      }
    }
  }
  $('clients-empty').hidden = clientRows.size > 0;
}
$('clients-toggle').checked = splitClients;
$('client-queues').hidden = !splitClients;
$('clients-toggle').addEventListener('change', () => {
  splitClients = $('clients-toggle').checked;
  $('client-queues').hidden = !splitClients;
  try { localStorage.setItem('qtopo-client-queues', splitClients ? 'on' : 'off'); } catch {}
  refresh();
});

let previous, timer, loading = false;
async function refresh() {
  clearTimeout(timer);
  if (document.hidden || loading) return;
  loading = true;
  try {
    const response = await fetch('/readyz' + (splitClients ? '?clients=1' : ''), { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok && response.status !== 503) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const r = data.renderer, c = data.cache, p = data.prefetch, q = data.requests, s = data.settings;
    const busy = q.active || r.active || c.activeDownloads || (data.contours?.enabled && ['starting', 'downloading', 'preparing', 'assembling'].includes(data.contours.phase));
    $('activity').textContent = data.health?.ready === false ? 'Needs attention' : r.memory?.limited ? 'Memory limited' : busy ? 'Working' : r.queued || p.queued ? 'Waiting' : 'Idle';
    text($('updated'), `Updated ${new Date().toLocaleTimeString()}`);
    $('error').hidden = data.health?.ready !== false;
    if (data.health?.ready === false) text($('error'), data.health.reasons.map(reason => reason.message).join(' '));
    const warnings = data.health?.warnings || [];
    $('provider-warning').hidden = !warnings.length;
    text($('provider-warning'), warnings.map(warning => warning.message).join(' '));
    renderStorage(data.storage, data.dataStorage);
    $('workers').textContent = `${r.active} / ${r.concurrency}`;
    $('workers-detail').textContent = r.active ? `${r.workers} processes · ${r.idleWorkers ?? 0} idle · peak ${r.peakActive} busy` : `${r.idleWorkers ?? r.workers} workers kept ready · peak ${r.peakActive} busy`;
    $('memory-detail').textContent = r.memory?.enabled
      ? r.memory.readFailed ? 'Waiting for a valid memory reading.'
        : `Memory ${bytes(r.memory.workingBytes)} / ${bytes(r.memory.limitBytes)} · peak ${bytes(r.memory.peakWorkingBytes)}. Concurrency adjusts to available memory.`
      : r.memory?.guardEnabled === false ? 'Memory guard is disabled. Docker still enforces the container RAM limit.'
        : 'Set a container memory limit to enable memory-aware concurrency.';
    $('workers-meter').style.width = `${100 * r.active / r.concurrency}%`;
    $('hit-rate').textContent = q.hitPercent == null ? '—' : `${q.hitPercent}%`;
    $('cache-detail').textContent = `${number(q.hits)} cached · ${number(q.misses)} required preparation`;
    const waiting = {
      requested: r.queuedByPriority.requested,
      neighbours: r.queuedByPriority.neighbours + p.queuedNeighbours,
      zoom: r.queuedByPriority.zoom + p.queuedZoom,
    };
    $('queued').textContent = number(r.queued + p.queued);
    $('queue-detail').textContent = `${waiting.requested} requested · ${waiting.neighbours + waiting.zoom} prefetch`;
    $('downloads').textContent = `${c.activeDownloads} / ${s.upstreamConcurrency}`;
    const vectors=data.vectorTransforms;
    $('vector-workers').textContent=vectors?`${number(vectors.active)} / ${number(vectors.workers)}`:'—';
    $('vector-worker-detail').textContent=vectors?`${number(vectors.queued)} queued · ${number(vectors.cacheHits)} reused transforms`:'Regional clipping and contour masking';
    $('download-detail').textContent = `${number(c.downloads.queued)} queued · ${number(c.errors)} errors since restart`;
    renderContours(data.contours);
    const summaries = [
      ['Cached tile ready', q.cachedTimings.readyMs], ['Cached response', q.cachedTimings.responseMs],
      ['All tile responses', q.timings.responseMs], ['Requested render queue', r.requestedTimings?.queueMs], ['All render queue', r.timings.queueMs],
      ['First tile ready', r.timings.firstTileMs], ['Worker elapsed', r.timings.workerMs], ['Resource waiting', r.timings.resourceWaitMs],
      ['PNG encoding', r.timings.encodeMs], ['Worker CPU', r.timings.cpuMs],
    ];
    rows($('timings'), summaries.map(([label, value]) => [label, ms(value?.p50), ms(value?.p95)]));
    $('samples').textContent = `Recent samples: ${q.cachedTimings.samples} cached responses, ${q.timings.samples} total responses, ${r.timings.samples} renders. Each window holds up to 256 samples.`;
    renderClientQueues(data);
    stack('rendering', r.activeByPriority, r.concurrency);
    stack('waiting', waiting, s.renderQueueLimit + (p.enabled ? s.prefetchQueueLimit : 0));
    $('prefetch').textContent = p.enabled ? `Radius ${s.prefetchRadius} · up to ${p.concurrency} workers · zoom prefetch ${p.zoomEnabled ? 'enabled, lowest priority' : 'disabled'}.` : 'Prefetch is disabled.';
    $('prefetch-use').textContent = `${number(p.completed)} prefetch checks completed; ${number(q.prefetchUsed)} subsequently served from cache to clients. Reuse tracking covers the most recent 1,024 newly prefetched files.`;
    const now = performance.now();
    const rate = previous?.startedAt === data.startedAt ? `${Math.max(0, (q.completed - previous.completed) * 1000 / (now - previous.time)).toFixed(1)} tiles/s` : '—';
    previous = { startedAt: data.startedAt, completed: q.completed, time: now };
    rows($('session'), [['Active tile requests', number(q.active)], ['Completed responses', number(q.completed)], ['Recent delivery rate', rate], ['PNG data sent', bytes(q.bytes)], ['Failed responses', number(q.errors)], ['Client disconnects', number(q.disconnected)]], true);
    rows($('settings'), [['Tile resolution', `${s.tilePx} × ${s.tilePx}`], ['Vector render grid', `${s.metatileSize} × ${s.metatileSize} tiles`], ['Render border', `${s.renderBufferPx * s.tilePx / 512}px at this resolution`], ['PNG compression', `${s.pngCompression} / 9 · lossless`], ['Render concurrency', number(s.renderConcurrency)],
      ['Memory guard', s.renderMemoryGuard ? 'Enabled' : 'Disabled'],
      ['Memory headroom', `${number(s.renderMemoryHeadroomMb)} MiB or ${number(s.renderMemoryHeadroomPercent)}%, whichever is larger`],
      ['Initial worker allowance', `${number(s.renderMemoryInitialWorkerMb)} MiB`],
      ['Worker recycling threshold', `${number(s.renderWorkerMaxRssMb)} MiB resident memory`],
      ['Pan/zoom reprioritization', s.requestReprioritize ? 'Enabled' : 'Disabled'],
      ['Pan threshold', `${number(s.requestPanThreshold)} tiles`],
      ['Interrupt prefetch for requests', s.prefetchPreempt ? 'Enabled' : 'Disabled'],
      ['Tile request deadline', `${number(s.requestTimeoutSeconds)} seconds`],
      ['Prefetch concurrency', number(s.prefetchConcurrency)], ['Render queue limit', number(s.renderQueueLimit)], ['Download concurrency', number(s.upstreamConcurrency)], ['Zoom prefetch', s.prefetchZoom && s.prefetchRadius ? 'Enabled · lowest priority' : 'Disabled'], ['Started', new Date(data.startedAt).toLocaleString()]], true);
    $('release').textContent = `QTopo ${data.version} · ${data.revision.slice(0, 12)}`;
    $('logs-panel').hidden = !data.logsAvailable;
    setFlybyAccess(!!data.flybyAvailable);
  } catch (error) {
    $('activity').textContent = 'Unavailable';
    $('error').textContent = `Could not refresh server activity (${error.message}). Any figures shown are from the last successful update.`;
    $('error').hidden = false;
  } finally { loading = false; if (!document.hidden) timer = setTimeout(refresh, refreshMs); }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else refresh(); });

let logTimer, logLoading = false, logPaused = false, logCursor = 0, logSession, logEntries = [];
async function refreshLogs() {
  clearTimeout(logTimer);
  if (document.hidden || $('logs-panel').hidden || !$('logs-panel').open || logPaused || logLoading) return;
  logLoading = true;
  try {
    const params = new URLSearchParams({ after: String(logCursor) });
    if (logSession) params.set('session', logSession);
    const response = await fetch('/api/logs?' + params, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json(), output = $('logs-output');
    const follow = output.scrollHeight - output.scrollTop - output.clientHeight < 40;
    if (data.reset || data.truncated) logEntries = [];
    if (data.entries.length || data.reset) {
      logEntries = [...logEntries, ...data.entries].slice(-data.limit);
      output.textContent = logEntries.map(entry => entry.line).join('\n') || 'No application log entries yet.';
      if (follow || logCursor === 0) output.scrollTop = output.scrollHeight;
    } else if (!logCursor) output.textContent = 'No application log entries yet.';
    logCursor = data.next; logSession = data.session;
    text($('logs-status'), `${logPaused ? 'Paused' : 'Live'} · ${logEntries.length} recent entries${data.truncated ? ' · older entries have rotated out' : ''}`);
  } catch (error) {
    $('logs-status').textContent = `Could not refresh the log (${error.message}). Previously loaded entries are retained.`;
  } finally {
    logLoading = false;
    if (!document.hidden && $('logs-panel').open && !logPaused) logTimer = setTimeout(refreshLogs, refreshMs);
  }
}
$('logs-panel').addEventListener('toggle', () => { clearTimeout(logTimer); if ($('logs-panel').open) refreshLogs(); });
$('logs-pause').addEventListener('click', () => {
  logPaused = !logPaused; clearTimeout(logTimer);
  $('logs-pause').textContent = logPaused ? 'Resume' : 'Pause';
  $('logs-pause').setAttribute('aria-pressed', String(logPaused));
  $('logs-status').textContent = logPaused ? 'Paused · resume to load new entries' : 'Resuming…';
  if (!logPaused) refreshLogs();
});
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(logTimer); else refreshLogs(); });

let flybyWanted = false;
try { flybyWanted = localStorage.getItem('qtopo-tile-flyby') === 'on'; } catch {}
let flybyAllowed = false, flybyTimer, flybyController, flybySession, flybyCursor = 0;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function stopFlyby() {
  clearTimeout(flybyTimer);
  flybyController?.abort(); flybyController = null;
  $('flyby-tiles').replaceChildren();
  flybySession = undefined; flybyCursor = 0;
}
function setFlybyAccess(allowed) {
  if (flybyAllowed === allowed) return;
  flybyAllowed = allowed;
  $('flyby-toggle').disabled = !allowed;
  updateFlyby();
}
function updateFlyby() {
  stopFlyby();
  const enabled = flybyWanted && flybyAllowed;
  $('flyby-toggle').checked = enabled;
  $('flyby-lane').hidden = !enabled;
  text($('flyby-state'), !flybyAllowed ? 'Unavailable' : 'Waiting for renders');
  if (enabled && !document.hidden) refreshFlyby();
}
function showTile(entry) {
  const lane = $('flyby-tiles');
  while (lane.children.length >= (reducedMotion.matches ? 3 : 12)) lane.firstElementChild.remove();
  const card = document.createElement('figure'), image = document.createElement('img'), caption = document.createElement('figcaption');
  card.className = 'flyby-tile ' + (['requested', 'nearby', 'zoom'].includes(entry.priority) ? entry.priority : 'requested');
  card.style.setProperty('--tilt', `${(entry.id % 5 - 2) * 1.5}deg`);
  image.alt = ''; image.width = 160; image.height = 160;
  image.src = entry.image;
  caption.textContent = `z${entry.zoom} · ${entry.profile}`;
  card.append(image, caption); lane.append(card);
  card.addEventListener('animationend', () => card.remove(), { once: true });
  setTimeout(() => card.remove(), 4500);
}
async function refreshFlyby() {
  clearTimeout(flybyTimer);
  if (!flybyWanted || !flybyAllowed || document.hidden || flybyController) return;
  const controller = new AbortController(); flybyController = controller;
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const params = new URLSearchParams({ after: String(flybyCursor) });
    if (flybySession) params.set('session', flybySession);
    const response = await fetch('/api/render-flyby?' + params, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (controller.signal.aborted) return;
    flybySession = data.session; flybyCursor = data.next;
    for (const entry of data.entries) showTile(entry);
    if (data.entries.length) text($('flyby-state'), 'Live');
  } catch (error) {
    if (!controller.signal.aborted) text($('flyby-state'), 'Unavailable');
  } finally {
    clearTimeout(timeout);
    if (flybyController === controller) {
      flybyController = null;
      if (flybyWanted && flybyAllowed && !document.hidden) flybyTimer = setTimeout(refreshFlyby, 500);
    }
  }
}
$('flyby-toggle').addEventListener('change', () => {
  flybyWanted = $('flyby-toggle').checked;
  try { localStorage.setItem('qtopo-tile-flyby', flybyWanted ? 'on' : 'off'); } catch {}
  updateFlyby();
});
document.addEventListener('visibilitychange', () => { if (document.hidden) stopFlyby(); else updateFlyby(); });
refresh();
