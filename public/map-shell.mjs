// The controls remain the same DOM while the map gets the whole viewport.
// CSS expansion also works in mobile browsers without the Fullscreen API.
export const COMPACT_MAP_QUERY = '(max-width:760px), (max-width:1000px) and (max-height:500px)';
export function attachMapShell({panel, toggle, fullscreen, storageKey = 'qtopo-map-panel', onResize = () => {}, onChange = () => {}, document = globalThis.document} = {}) {
  const win = document.defaultView || globalThis;
  const element = value => typeof value === 'string' ? document.querySelector(value) : value;
  panel = element(panel); toggle = element(toggle); fullscreen = element(fullscreen);
  if (!panel || !toggle || !fullscreen) throw new Error('Map panel controls are missing');
  const phone = win.matchMedia(COMPACT_MAP_QUERY), listeners = [];
  let expanded = false, wasOpen = false, destroyed = false, ownsNative = false, resizeFrame, resizeTimer;
  const key = () => `${storageKey}:${phone.matches ? 'phone' : 'desktop'}`;
  const savedOpen = () => {
    try { const saved = win.localStorage.getItem(key()); if (saved !== null) return saved === 'open'; } catch {}
    return !phone.matches;
  };
  let opened = savedOpen();
  function listen(target, name, fn) { target.addEventListener(name, fn); listeners.push(() => target.removeEventListener(name, fn)); }
  function positionHandle() {
    const rect=panel.getBoundingClientRect?.();
    if(rect)toggle.style.top=`${rect.top+rect.height/2}px`;
  }
  const panelObserver=win.ResizeObserver?new win.ResizeObserver(positionHandle):null;
  panelObserver?.observe(panel);
  const toolbar=document.querySelector('#map-toolbar');
  if(toolbar)panelObserver?.observe(toolbar);
  function resize() {
    win.cancelAnimationFrame(resizeFrame); win.clearTimeout(resizeTimer);
    resizeFrame = win.requestAnimationFrame(() => { if (!destroyed) {positionHandle();onResize();} });
    resizeTimer = win.setTimeout(() => { if (!destroyed) {positionHandle();onResize();} }, 240);
  }
  function apply() {
    // Move focus before making the old control inert (also dismisses a phone keyboard).
    if (!opened && panel.contains(document.activeElement)) toggle.focus({preventScroll:true});
    document.body.classList.toggle('map-shell-ready', true);
    panel.inert = !opened;
    panel.setAttribute('aria-hidden', String(!opened));
    document.body.classList.toggle('map-panel-closed', !opened);
    document.body.classList.toggle('map-fullscreen', expanded);
    toggle.setAttribute('aria-expanded', String(opened));
    toggle.setAttribute('aria-label', opened ? 'Hide map panels' : 'Show map panels');
    toggle.title = opened ? 'Hide map panels' : 'Show map panels';
    fullscreen.setAttribute('aria-pressed', String(expanded));
    fullscreen.setAttribute('aria-label', expanded ? 'Exit fullscreen' : 'Enter fullscreen');
    fullscreen.title = expanded ? 'Exit fullscreen' : 'Enter fullscreen';
    onChange({isOpen:opened,isFullscreen:expanded});
    resize();
  }
  function setOpen(value, {persist = true} = {}) {
    opened = !!value;
    if (persist) try { win.localStorage.setItem(key(), opened ? 'open' : 'closed'); } catch {}
    apply();
  }
  const nativeFullscreen = () => document.fullscreenElement || document.webkitFullscreenElement;
  const ownsNativeFullscreen = () => ownsNative && nativeFullscreen() === document.documentElement;
  async function releaseNativeFullscreen() {
    try { if (ownsNativeFullscreen()) await (document.exitFullscreen || document.webkitExitFullscreen)?.call(document); } catch {}
  }
  function finishFullscreen() {
    if (!expanded) return;
    expanded = false; ownsNative = false; opened = wasOpen; apply();
    fullscreen.focus({preventScroll:true});
  }
  async function enterFullscreen() {
    if (expanded || destroyed) return;
    wasOpen = opened; expanded = true; opened = false; apply();
    const root = document.documentElement;
    const request = root.requestFullscreen || root.webkitRequestFullscreen;
    // A denial or an unsupported API still leaves a usable edge-to-edge map.
    const previousNative = nativeFullscreen();
    try { if (request && !previousNative) { await request.call(root); ownsNative = nativeFullscreen() === root; } } catch {}
    if (destroyed || !expanded) {
      await releaseNativeFullscreen();
    }
  }
  async function exitFullscreen() {
    if (!expanded) return;
    if (ownsNativeFullscreen()) await releaseNativeFullscreen();
    if (ownsNativeFullscreen()) return;
    finishFullscreen();
  }
  listen(toggle, 'click', () => setOpen(!opened));
  listen(fullscreen, 'click', () => { void (expanded ? exitFullscreen() : enterFullscreen()); });
  // Escape must work for CSS fullscreen as well as native fullscreen.
  listen(document, 'keydown', event => {
    if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    // Let the browser dismiss its topmost auto popover and restore focus
    // before the next Escape can collapse the drawer behind it.
    try { if (document.querySelector('[popover="auto"]:popover-open,[popover=""]:popover-open')) return; }
    catch { /* Older browsers have no native popover selector. */ }
    if (expanded) { event.preventDefault(); void exitFullscreen(); }
    else if (opened) { event.preventDefault(); setOpen(false); toggle.focus({preventScroll:true}); }
  });
  const fullscreenChanged = () => { if (expanded && !nativeFullscreen()) finishFullscreen(); else resize(); };
  listen(document, 'fullscreenchange', fullscreenChanged);
  listen(document, 'webkitfullscreenchange', fullscreenChanged);
  listen(phone, 'change', () => { if (!expanded) opened = savedOpen(); apply(); });
  listen(panel, 'transitionend', event => { if (event.target === panel) resize(); });
  apply();
  return {
    open: options => setOpen(true, options), close: options => setOpen(false, options), toggle: () => setOpen(!opened),
    enterFullscreen, exitFullscreen,
    get isOpen() { return opened; }, get isFullscreen() { return expanded; }, get isPhone() { return phone.matches; },
    destroy() {
      destroyed = true; listeners.forEach(remove => remove());
      panelObserver?.disconnect();toggle.style?.removeProperty('top');
      void releaseNativeFullscreen(); expanded = false;
      win.cancelAnimationFrame(resizeFrame); win.clearTimeout(resizeTimer);
      panel.inert = false; panel.removeAttribute('aria-hidden');
      document.body.classList.remove('map-panel-closed', 'map-fullscreen', 'map-shell-ready');
    },
  };
}
