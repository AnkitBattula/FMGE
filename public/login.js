const form = document.querySelector('#login-form');
const field = document.querySelector('#phone');
const fieldLabel = document.querySelector('.field-label');
const submit = document.querySelector('#submit');
const submitLabel = submit?.querySelector('.btn-label') || submit;
const toggleSecretBtn = document.querySelector('#toggle-secret');
const error = document.querySelector('#login-error');
const title = document.querySelector('#login-title');
const copy = document.querySelector('#login-copy');
const notice = document.querySelector('.login-notice');
const loginCard = document.querySelector('#login-card');
const libraryCard = document.querySelector('#library-card');
const authSecondary = document.querySelector('#auth-secondary');
const topicList = document.querySelector('#topic-list');
const lessonGrid = document.querySelector('#lesson-grid');
const libraryError = document.querySelector('#library-error');
const search = document.querySelector('#library-search');
const searchClear = document.querySelector('#search-clear');
const playerOverlay = document.querySelector('#player-overlay');
const playerDialog = document.querySelector('#player-dialog');
const playerHost = document.querySelector('#player-host');
const playerTitle = document.querySelector('#player-title');
const playerTopicLabel = document.querySelector('#player-topic-label');
const connectionStatus = document.querySelector('#connection-status');
const subjectSearch = document.querySelector('#subject-search');
const subjectSearchClear = document.querySelector('#subject-search-clear');
const subjectCountPill = document.querySelector('#subject-count-pill');
const sidebarEl = document.querySelector('#subject-sidebar');
const sidebarToggle = document.querySelector('#sidebar-toggle');
const sidebarClose = document.querySelector('#sidebar-close');
const sidebarBackdrop = document.querySelector('#sidebar-backdrop');
const sortBtn = document.querySelector('#sort-btn');
const sortMenu = document.querySelector('#sort-menu');
const sortLabel = document.querySelector('#sort-label');
const sortWrap = document.querySelector('#sort-wrap');
const typeFilterGroup = document.querySelector('#type-filter-group');
const playerFilename = document.querySelector('#player-filename');
const playerMetaLine = document.querySelector('#player-meta-line');
const playerWatchPill = document.querySelector('#player-watch-pill');
const signOutModal = document.querySelector('#signout-modal');
const cancelSignOutBtn = document.querySelector('#cancel-signout');
const confirmSignOutBtn = document.querySelector('#confirm-signout');
const toastContainer = document.querySelector('#toast-container');

let step = 'license';
const libraryChatId = '-1005955747212';
let channelVideos = [];
let selectedTopic = 'All subjects';
let subjects = [];
let selectedSubjectId = '';
let totalCourseCount = null;
let selectedType = 'ALL';
let sortMode = 'title-asc';
let channelsRequestId = 0;
let lessonsRequestId = 0;
let heartbeatTimer = null;
let heartbeatInFlight = false;
const HEARTBEAT_INTERVAL_MS = 120_000;
let lastPlayerTrigger = null;
let activePlayerCleanup = null;
let activeVideoId = null;

// Per-video local storage (watch progress: supports legacy numeric % and { pct, currentTime, duration })
const PROGRESS_KEY = 'fmge-watch-progress';
const MUTED_KEY = 'fmge-player-muted';
const RATE_KEY = 'fmge-player-rate';
function readJsonMap(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}
function writeJsonMap(key, map) {
  try { localStorage.setItem(key, JSON.stringify(map)); } catch { /* ignore */ }
}
let watchProgressMap = readJsonMap(PROGRESS_KEY);
function getProgressPct(videoId) {
  const entry = watchProgressMap[videoId];
  const raw = typeof entry === 'number' ? entry : Number(entry?.pct || 0);
  return Math.min(100, Math.max(0, Math.round(Number.isFinite(raw) ? raw : 0)));
}
function getProgressTime(videoId) {
  const entry = watchProgressMap[videoId];
  const t = typeof entry === 'object' && entry ? Number(entry.currentTime || 0) : 0;
  return Number.isFinite(t) && t > 0 ? t : 0;
}

// Toast Notification Helper (capped at 3 visible items with role="status")
function showToast(message) {
  if (!toastContainer) return;
  while (toastContainer.children.length >= 3) {
    toastContainer.firstElementChild?.remove();
  }
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.setAttribute('role', 'status');
  el.innerHTML = `<span class="toast-dot" aria-hidden="true"></span>`;
  const span = document.createElement('span');
  span.textContent = sanitizeUiText(message);
  el.append(span);
  toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    el.style.transition = 'opacity 200ms ease, transform 200ms ease';
    setTimeout(() => el.remove(), 220);
  }, 2400);
}

// Sidebar Controls (Desktop collapsible >= 960px + Mobile drawer < 960px)
const SIDEBAR_COLLAPSED_KEY = 'fmge-sidebar-collapsed';
const desktopDrawerMedia = window.matchMedia ? window.matchMedia('(min-width: 960px)') : null;
function isDesktopViewport() {
  return Boolean(desktopDrawerMedia ? desktopDrawerMedia.matches : window.innerWidth >= 960);
}
function syncSidebarAria() {
  if (!sidebarToggle) return;
  const expanded = isDesktopViewport()
    ? !libraryCard.classList.contains('is-sidebar-collapsed')
    : libraryCard.classList.contains('is-drawer-open');
  sidebarToggle.setAttribute('aria-expanded', String(expanded));
  sidebarToggle.setAttribute('aria-label', expanded ? 'Hide subjects menu' : 'Show subjects menu');
  sidebarToggle.setAttribute('title', expanded ? 'Hide subjects menu' : 'Show subjects menu');
  if (sidebarEl) {
    sidebarEl.setAttribute('aria-hidden', String(!expanded));
    if (!expanded) sidebarEl.setAttribute('inert', '');
    else sidebarEl.removeAttribute('inert');
  }
}
function setDesktopSidebarCollapsed(collapsed, persist = true) {
  libraryCard.classList.toggle('is-sidebar-collapsed', collapsed);
  if (persist) {
    try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch { /* ignore */ }
  }
  syncSidebarAria();
}
function setDrawerOpen(open) {
  if (isDesktopViewport()) {
    if (!open) return;
    setDesktopSidebarCollapsed(false);
    return;
  }
  libraryCard.classList.toggle('is-drawer-open', open);
  document.body.classList.toggle('drawer-open', open);
  if (sidebarBackdrop) sidebarBackdrop.hidden = !open;
  syncSidebarAria();
}
try {
  if (localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1') {
    libraryCard.classList.add('is-sidebar-collapsed');
  }
} catch { /* ignore */ }
syncSidebarAria();
if (desktopDrawerMedia && typeof desktopDrawerMedia.addEventListener === 'function') {
  desktopDrawerMedia.addEventListener('change', event => {
    if (event.matches && libraryCard.classList.contains('is-drawer-open')) {
      libraryCard.classList.remove('is-drawer-open');
      document.body.classList.remove('drawer-open');
      if (sidebarBackdrop) sidebarBackdrop.hidden = true;
    }
    syncSidebarAria();
  });
}
sidebarToggle?.addEventListener('click', () => {
  if (isDesktopViewport()) {
    setDesktopSidebarCollapsed(!libraryCard.classList.contains('is-sidebar-collapsed'));
  } else {
    setDrawerOpen(!libraryCard.classList.contains('is-drawer-open'));
  }
});
sidebarClose?.addEventListener('click', () => { setDrawerOpen(false); sidebarToggle?.focus(); });
sidebarBackdrop?.addEventListener('click', () => { setDrawerOpen(false); sidebarToggle?.focus(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (signOutModal && !signOutModal.hidden) {
      signOutModal.hidden = true;
      document.querySelector('#logout')?.focus();
      return;
    }
    if (!playerOverlay.hidden) return;
    if (sortMenu && !sortMenu.hidden) {
      setSortMenuOpen(false);
      sortBtn?.focus();
    } else if (libraryCard.classList.contains('is-drawer-open')) {
      setDrawerOpen(false);
      sidebarToggle?.focus();
    }
  }
});

// Custom Sort Dropdown Popover
const SORT_LABELS = {
  'title-asc': 'Title A–Z',
  'duration-desc': 'Duration: Longest',
  'duration-asc': 'Duration: Shortest',
};
function setSortMenuOpen(open) {
  if (!sortMenu || !sortBtn) return;
  sortMenu.hidden = !open;
  sortBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    const active = sortMenu.querySelector('.sort-option.is-active') || sortMenu.querySelector('.sort-option');
    active?.focus();
  }
}
sortBtn?.addEventListener('click', event => {
  event.stopPropagation();
  setSortMenuOpen(sortMenu.hidden);
});
sortMenu?.addEventListener('keydown', event => {
  if (event.key === 'Tab') { setSortMenuOpen(false); return; }
  const opts = [...sortMenu.querySelectorAll('.sort-option')];
  if (!opts.length) return;
  if (event.key === 'Home') { event.preventDefault(); opts[0]?.focus(); return; }
  if (event.key === 'End') { event.preventDefault(); opts[opts.length - 1]?.focus(); return; }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const idx = opts.indexOf(document.activeElement);
  const next = event.key === 'ArrowDown'
    ? (idx + 1) % opts.length
    : (idx - 1 + opts.length) % opts.length;
  opts[next]?.focus();
});
sortMenu?.querySelectorAll('.sort-option').forEach(opt => {
  opt.addEventListener('click', () => {
    sortMode = opt.dataset.sort || 'default';
    if (sortLabel) sortLabel.textContent = SORT_LABELS[sortMode] || 'Default';
    sortMenu.querySelectorAll('.sort-option').forEach(o => {
      const active = o === opt;
      o.classList.toggle('is-active', active);
      o.setAttribute('aria-checked', String(active));
    });
    setSortMenuOpen(false);
    sortBtn?.focus();
    renderLessons();
  });
});
document.addEventListener('click', event => {
  if (sortWrap && !sortWrap.contains(event.target)) setSortMenuOpen(false);
});
subjectSearch?.addEventListener('input', () => {
  if (subjectSearchClear) subjectSearchClear.hidden = !subjectSearch.value;
  renderTopics();
});
subjectSearchClear?.addEventListener('click', () => {
  if (!subjectSearch) return;
  subjectSearch.value = '';
  subjectSearchClear.hidden = true;
  renderTopics();
  subjectSearch.focus();
});

const refreshBtn = document.querySelector('#refresh-library');
const searchFieldWrap = search?.closest('.search-field');

function setConnectionStatus(state, label) {
  if (!connectionStatus) return;
  connectionStatus.classList.toggle('is-error', state === 'error');
  connectionStatus.classList.toggle('is-loading', state === 'loading');
  connectionStatus.setAttribute('title', label);
  connectionStatus.setAttribute('aria-label', label);
  const text = connectionStatus.querySelector('.status-text');
  if (text) text.textContent = label;
  if (refreshBtn) {
    refreshBtn.classList.toggle('is-loading', state === 'loading');
    refreshBtn.setAttribute('aria-busy', String(state === 'loading'));
    refreshBtn.disabled = state === 'loading';
  }
}

// Pressing "/" outside inputs, open player, and sign-out modal focuses lecture search immediately.
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
  if (libraryCard.hidden || !playerOverlay.hidden || (signOutModal && !signOutModal.hidden)) return;
  const tag = event.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable) return;
  event.preventDefault();
  search?.focus();
});

const apiBase = String(window.FMGE_CONFIG?.API_BASE || '').replace(/\/$/, '');
const apiUrl = path => `${apiBase}${path}`;

// ---------------------------------------------------------------------------
// Theme Manager (Zinc + Clinical Teal Light/Dark + View Transitions swipe)
// ---------------------------------------------------------------------------
const THEME_KEY = 'fmge-theme';
const THEME_META_COLOR = { light: '#F1F1F3', dark: '#0A0A0C' };
const themeMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const reducedMotionMedia = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
let activeThemeTransition = null;
let themeFallbackTimer = null;

function currentMode() {
  return document.documentElement.getAttribute('data-mode') === 'dark' ? 'dark' : 'light';
}

function syncThemeMeta(mode) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_META_COLOR[mode] || THEME_META_COLOR.light);
}

function applyTheme(theme, persist = false) {
  const resolved = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-mode', resolved);
  document.documentElement.setAttribute('data-theme', resolved);
  syncThemeMeta(resolved);
  const isDark = resolved === 'dark';
  document.querySelectorAll('input[data-theme-toggle]').forEach(input => {
    input.checked = !isDark;
    input.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  });
  document.querySelectorAll('.signin-theme-btn[data-set-theme]').forEach(btn => {
    const mode = btn.getAttribute('data-set-theme');
    btn.setAttribute('aria-pressed', String(mode === resolved));
  });
  if (persist) {
    try { localStorage.setItem(THEME_KEY, resolved); } catch { /* ignore */ }
  }
}

function pulseThemeToggleIcons() {
  document.querySelectorAll('.sky-theme-switch').forEach(el => {
    el.classList.remove('is-swiping');
    void el.offsetWidth;
    el.classList.add('is-swiping');
    setTimeout(() => el.classList.remove('is-swiping'), 420);
  });
}

function clearThemeTransitionState() {
  if (themeFallbackTimer) {
    clearTimeout(themeFallbackTimer);
    themeFallbackTimer = null;
  }
  document.querySelectorAll('.theme-curtain').forEach(el => el.remove());
  document.documentElement.classList.remove('is-theme-switching');
  document.documentElement.removeAttribute('data-theme-swipe');
}

function runFadeTransition(targetTheme, applyFn) {
  const root = document.documentElement;
  const reduceMotion = Boolean(reducedMotionMedia?.matches);

  if (activeThemeTransition) {
    try { activeThemeTransition.skipTransition(); } catch { /* ignore */ }
    activeThemeTransition = null;
  }
  clearThemeTransitionState();

  if (reduceMotion) {
    applyFn();
    return;
  }

  // Primary path: immediate GPU-composited cross-fade via View Transitions API
  if (typeof document.startViewTransition === 'function') {
    root.classList.add('is-theme-switching');
    const transition = document.startViewTransition(applyFn);
    activeThemeTransition = transition;
    transition.ready?.catch(() => {});
    transition.finished.catch(() => {}).finally(() => {
      if (activeThemeTransition === transition) {
        activeThemeTransition = null;
        clearThemeTransitionState();
      }
    });
    return;
  }

  // Fallback path: smooth opacity fade for browsers without View Transitions API
  const curtain = document.createElement('div');
  curtain.className = 'theme-curtain';
  curtain.setAttribute('aria-hidden', 'true');
  curtain.style.backgroundColor = targetTheme === 'dark' ? THEME_META_COLOR.dark : THEME_META_COLOR.light;
  document.body.appendChild(curtain);
  void curtain.offsetWidth;
  curtain.classList.add('is-covering');

  themeFallbackTimer = setTimeout(() => {
    root.classList.add('is-theme-switching');
    applyFn();
    curtain.classList.remove('is-covering');
    curtain.classList.add('is-exiting');
    themeFallbackTimer = setTimeout(() => {
      curtain.remove();
      root.classList.remove('is-theme-switching');
      themeFallbackTimer = null;
    }, 180);
  }, 180);
}

function switchThemeWithFade(nextTheme, persist = true) {
  const target = nextTheme === 'dark' ? 'dark' : 'light';
  if (target === currentMode()) return;
  runFadeTransition(target, () => applyTheme(target, persist));
}

function initTheme() {
  applyTheme(currentMode(), false);
  document.querySelectorAll('input[data-theme-toggle]').forEach(input => {
    input.addEventListener('change', () => {
      const target = input.checked ? 'light' : 'dark';
      document.querySelectorAll('input[data-theme-toggle]').forEach(other => {
        if (other !== input) other.checked = input.checked;
      });
      switchThemeWithFade(target, true);
    });
  });
  document.querySelectorAll('.signin-theme-btn[data-set-theme]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-set-theme') === 'dark' ? 'dark' : 'light';
      const next = target === currentMode() ? (currentMode() === 'dark' ? 'light' : 'dark') : target;
      switchThemeWithFade(next, true);
    });
  });
  if (themeMedia && typeof themeMedia.addEventListener === 'function') {
    themeMedia.addEventListener('change', event => {
      let saved = null;
      try { saved = localStorage.getItem(THEME_KEY); } catch { /* ignore */ }
      if (!saved) switchThemeWithFade(event.matches ? 'dark' : 'light', false);
    });
  }
}
initTheme();

// ---------------------------------------------------------------------------
// View Switcher (Grid / List syllabus layout)
// ---------------------------------------------------------------------------
const VIEW_KEY = 'fmge-view-mode';
let viewMode = 'grid';
try {
  const savedView = localStorage.getItem(VIEW_KEY);
  if (savedView === 'list' || savedView === 'grid') viewMode = savedView;
} catch { /* ignore */ }

function applyViewMode(mode, persist = false) {
  viewMode = mode === 'list' ? 'list' : 'grid';
  lessonGrid.classList.toggle('is-list-view', viewMode === 'list');
  document.querySelectorAll('[data-view]').forEach(btn => {
    const active = btn.getAttribute('data-view') === viewMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  if (persist) {
    try { localStorage.setItem(VIEW_KEY, viewMode); } catch { /* ignore */ }
  }
  if (channelVideos.length) renderLessons();
}
applyViewMode(viewMode, false);
document.querySelectorAll('[data-view]').forEach(btn => {
  btn.addEventListener('click', () => applyViewMode(btn.getAttribute('data-view'), true));
});

// ---------------------------------------------------------------------------
// SVG Icon Helper (consistent stroke set across cards & video player)
// ---------------------------------------------------------------------------
function svgIcon(name, size = 16) {
  const paths = {
    play: '<polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/>',
    pause: '<rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/>',
    back10: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><text x="12" y="15.8" font-size="8.5" font-family="JetBrains Mono,monospace" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">10</text>',
    fwd10: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/><text x="12" y="15.8" font-size="8.5" font-family="JetBrains Mono,monospace" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">10</text>',
    volHigh: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    volLow: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>',
    volMute: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="m22 9-6 6M16 9l6 6"/>',
    pip: '<rect x="3" y="4" width="18" height="14" rx="2"/><rect x="12" y="10" width="7" height="5" rx="1" fill="currentColor" stroke="none"/>',
    expand: '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m10 0h3a2 2 0 0 0 2-2v-3"/>',
    compress: '<path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3m10 0v-3a2 2 0 0 1 2-2h3"/>',
    external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14 21 3"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    film: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m10 9 5 3-5 3V9Z"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    retry: '<path d="M3 12a9 9 0 0 1 15.36-6.36L21 8"/><path d="M21 3v5h-5"/>',
    layers: '<rect x="3" y="3" width="7" height="7" rx="1.2"/><rect x="14" y="3" width="7" height="7" rx="1.2"/><rect x="3" y="14" width="7" height="7" rx="1.2"/><rect x="14" y="14" width="7" height="7" rx="1.2"/>',
    bookOpen: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
    bone: '<path d="M17 10c.7-.7 1.69 0 2.5 0a2.5 2.5 0 1 0 0-5 .5.5 0 0 1-.5-.5 2.5 2.5 0 1 0-5 0c0 .81.7 1.8 0 2.5l-7 7c-.7.7-1.69 0-2.5 0a2.5 2.5 0 0 0 0 5c.28 0 .5.22.5.5a2.5 2.5 0 1 0 5 0c0-.81-.7-1.8 0-2.5Z"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    flask: '<path d="M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2"/><path d="M8.5 2h7"/><path d="M7 16h10"/>',
    microscope: '<path d="M6 18h8"/><path d="M3 22h18"/><path d="M14 22a7 7 0 1 0 0-14h-1"/><path d="M9 14h2"/><path d="M9 12a2 2 0 0 1-2-2V6h6v4a2 2 0 0 1-2 2Z"/><path d="M12 6V3a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v3"/>',
    pill: '<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>',
    bug: '<path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
    scale: '<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10"/><path d="M12 3v18"/><path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
    ear: '<path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0"/><path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"/>',
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
    heartPulse: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>',
    scissors: '<circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/>',
    baby: '<path d="M9 12h.01"/><path d="M15 12h.01"/><path d="M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5"/><path d="M19 6.3a9 9 0 0 1 1.8 3.9 2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1"/>',
    heartHandshake: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M12 5 9.04 7.96a2.17 2.17 0 0 0 0 3.08c.82.82 2.13.85 3 .07l2.07-1.9a2.82 2.82 0 0 1 3.79 0l2.96 2.66"/>',
    brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M12 5v13"/>',
    shieldCheck: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    wind: '<path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2"/><path d="M9.6 4.6A2 2 0 1 1 11 8H2"/><path d="M12.6 19.4A2 2 0 1 0 14 16H2"/>',
    scanLine: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>',
    stethoscope: '<path d="M11 2v2"/><path d="M5 2v2"/><path d="M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1"/><path d="M8 15a6 6 0 0 0 12 0v-3"/><circle cx="20" cy="10" r="2"/>',
    droplet: '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
  };
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.bookOpen}</svg>`;
}

function stripEmojis(text) {
  return String(text || '')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Emoji_Modifier}\p{Regional_Indicator}\u20E3\uFE0E\uFE0F\u200D]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function subjectIconName(name, isAll = false) {
  if (isAll) return 'layers';
  const n = stripEmojis(name).toLowerCase();
  if (/anatom/.test(n)) return 'bone';
  if (/ortho/.test(n)) return 'bone';
  if (/physio/.test(n)) return 'activity';
  if (/biochem/.test(n)) return 'flask';
  if (/patho/.test(n)) return 'microscope';
  if (/pharma/.test(n)) return 'pill';
  if (/micro/.test(n)) return 'bug';
  if (/forensic|\bfmt\b|toxic/.test(n)) return 'scale';
  if (/\bpsm\b|prevent|social|community/.test(n)) return 'globe';
  if (/\bent\b|otolaryng|ear|nose|throat/.test(n)) return 'ear';
  if (/ophthalm|eye/.test(n)) return 'eye';
  if (/obstet|gynaec|gynec|\bobg\b/.test(n)) return 'baby';
  if (/pediat|paediat|child/.test(n)) return 'heartHandshake';
  if (/psych|mental|neuro/.test(n)) return 'brain';
  if (/derma|skin/.test(n)) return 'droplet';
  if (/anesthe|anaesthe/.test(n)) return 'wind';
  if (/radio|imaging/.test(n)) return 'scanLine';
  if (/surg/.test(n)) return 'scissors';
  if (/medicin|cardio|internal/.test(n)) return 'heartPulse';
  if (/dental|dentist/.test(n)) return 'shieldCheck';
  if (/clinical|review|revision|rapid/.test(n)) return 'stethoscope';
  return 'bookOpen';
}

// ---------------------------------------------------------------------------
// Password Visibility Toggle
// ---------------------------------------------------------------------------
let secretRevealed = false;
function secretToggleLabels() {
  return step === 'license'
    ? { show: 'Show license key', hide: 'Hide license key' }
    : { show: 'Show password', hide: 'Hide password' };
}
function syncSecretToggle(supportsToggle) {
  if (!toggleSecretBtn) return;
  toggleSecretBtn.hidden = !supportsToggle;
  const labels = secretToggleLabels();
  if (!supportsToggle) {
    secretRevealed = false;
    toggleSecretBtn.setAttribute('aria-pressed', 'false');
    toggleSecretBtn.setAttribute('aria-label', labels.show);
    return;
  }
  field.type = secretRevealed ? 'text' : 'password';
  toggleSecretBtn.setAttribute('aria-pressed', String(secretRevealed));
  toggleSecretBtn.setAttribute('aria-label', secretRevealed ? labels.hide : labels.show);
}
toggleSecretBtn?.addEventListener('click', () => {
  secretRevealed = !secretRevealed;
  syncSecretToggle(true);
  field.focus();
});

// ---------------------------------------------------------------------------
// Auth Stepper Sync
// ---------------------------------------------------------------------------
function updateAuthStepper(mode) {
  const verifyStep = document.querySelector('[data-step-group="verification"]');
  const licStep = document.querySelector('[data-step-group="license"]');
  const lineFill = document.querySelector('#step-line-fill');
  if (!verifyStep || !licStep) return;
  const verifyNum = verifyStep.querySelector('.step-num');
  const licNum = licStep.querySelector('.step-num');
  const checkSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  if (mode === 'license') {
    verifyStep.classList.remove('active');
    verifyStep.classList.add('done');
    if (verifyNum) verifyNum.innerHTML = checkSvg;
    licStep.classList.remove('done');
    licStep.classList.add('active');
    if (licNum) licNum.textContent = '2';
    if (lineFill) lineFill.style.width = '100%';
  } else {
    verifyStep.classList.remove('done');
    verifyStep.classList.add('active');
    if (verifyNum) verifyNum.textContent = '1';
    licStep.classList.remove('active', 'done');
    if (licNum) licNum.textContent = '2';
    if (lineFill) lineFill.style.width = '0%';
  }
}

function triggerAuthShake() {
  if (!field) return;
  field.classList.add('is-error');
  field.classList.remove('shake');
  void field.offsetWidth;
  field.classList.add('shake');
}

function setSubmitBusy(isBusy, labelText) {
  if (!submit) return;
  submit.disabled = isBusy;
  const spinner = submit.querySelector('.btn-spinner');
  const arrow = submit.querySelector('.btn-arrow');
  if (spinner) spinner.hidden = !isBusy;
  if (arrow) arrow.hidden = isBusy;
  if (typeof labelText === 'string') setSubmitText(labelText);
}

function setSubmitText(text) {
  if (submitLabel) submitLabel.textContent = text;
}

// Remove sensitive query parameters left by older launch links without a reload.
if (new URLSearchParams(window.location.search).has('phone')) {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
}

function sanitizeUiText(text) {
  return stripEmojis(text)
    .replace(/arise\s+medical\s+academy/gi, 'FMGE')
    .replace(/\bcg\s*auth\b/gi, 'license service')
    .replace(/\btelegram\b/gi, 'verification service')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function readableNetworkError(failure) {
  if (failure instanceof TypeError && failure.message.toLowerCase().includes('fetch')) {
    return 'Cannot reach the FMGE server. Check your connection and try again.';
  }
  return sanitizeUiText(failure?.message || 'Request failed. Please try again.');
}

async function readJsonSafe(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: response.ok ? 'Received an invalid server response.' : `Server error (${response.status}).` };
  }
}

// After account verification succeeds, check access key session status.
async function afterVerificationLogin() {
  try {
    const response = await fetch(apiUrl('/api/license/status'), { credentials: 'include' });
    const status = await readJsonSafe(response);
    if (!response.ok || !status.configured) throw new Error(status.error || 'License service is not configured on the server.');
    if (status.authenticated) enterLibrary();
    else showLicense();
  } catch (failure) {
    showLicense();
    error.textContent = readableNetworkError(failure);
    error.hidden = false;
  }
}

function stopLicenseHeartbeat() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

function resetLibraryFilters() {
  selectedTopic = 'All subjects';
  selectedSubjectId = '';
  selectedType = 'ALL';
  sortMode = 'default';
  if (sortLabel) sortLabel.textContent = SORT_LABELS.default;
  sortMenu?.querySelectorAll('.sort-option').forEach(o => {
    const active = o.dataset.sort === 'default';
    o.classList.toggle('is-active', active);
    o.setAttribute('aria-checked', String(active));
  });
  if (search) search.value = '';
  if (searchClear) searchClear.hidden = true;
  if (searchFieldWrap) searchFieldWrap.classList.remove('has-value');
  if (subjectSearch) subjectSearch.value = '';
  if (subjectSearchClear) subjectSearchClear.hidden = true;
}

function handleSessionExpired(message = 'Your session has expired. Please sign in again.') {
  stopLicenseHeartbeat();
  if (signOutModal) signOutModal.hidden = true;
  closePlayer();
  channelsRequestId += 1;
  lessonsRequestId += 1;
  channelVideos = [];
  subjects = [];
  totalCourseCount = null;
  resetLibraryFilters();
  setDrawerOpen(false);
  setSortMenuOpen(false);
  setLibraryError('');
  setConnectionStatus('error', 'Signed out');
  showLicense();
  error.textContent = readableNetworkError(message);
  error.hidden = false;
}

async function runLicenseHeartbeat() {
  if (step !== 'ready' || document.hidden || heartbeatInFlight) return;
  heartbeatInFlight = true;
  try {
    const response = await fetch(apiUrl('/api/license/heartbeat'), { credentials: 'include' });
    const status = await readJsonSafe(response);
    if (step !== 'ready') return;
    if (response.ok && status.authenticated === false) {
      handleSessionExpired(status.error || 'Your license is no longer active. Please sign in again.');
    }
  } catch { /* Transient offline — do not kick user immediately */ }
  finally { heartbeatInFlight = false; }
}

function startLicenseHeartbeat() {
  stopLicenseHeartbeat();
  heartbeatTimer = setInterval(runLicenseHeartbeat, HEARTBEAT_INTERVAL_MS);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && step === 'ready') runLicenseHeartbeat();
});

function enterLibrary() {
  step = 'ready';
  loginCard.hidden = true;
  libraryCard.hidden = false;
  startLicenseHeartbeat();
  loadChannels();
}

function shouldAutoFocusAuthField() {
  return Boolean(window.matchMedia && window.matchMedia('(pointer: fine)').matches);
}

function showStep(next) {
  const previous = step;
  step = next;
  if (next === 'ready') {
    afterVerificationLogin();
    return;
  }
  stopLicenseHeartbeat();
  loginCard.hidden = false;
  libraryCard.hidden = true;
  error.hidden = true;
  form.hidden = false;
  setSubmitBusy(false);
  field.classList.remove('is-error');
  secretRevealed = false;
  updateAuthStepper('verification');
  field.value = next === 'phone' || next === previous ? field.value : '';
  field.name = next === 'phone' ? 'phone' : next === 'code' ? 'code' : 'password';
  field.type = next === 'password' ? 'password' : next === 'phone' ? 'tel' : 'text';
  field.autocomplete = next === 'phone' ? 'tel' : next === 'code' ? 'one-time-code' : 'current-password';
  field.inputMode = next === 'code' ? 'numeric' : next === 'phone' ? 'tel' : 'text';
  fieldLabel.textContent = next === 'phone' ? 'Phone number' : next === 'code' ? 'Verification code' : 'Account password';
  field.placeholder = next === 'phone' ? 'Enter your phone number…' : next === 'code' ? 'Enter verification code…' : 'Enter account password…';
  title.textContent = next === 'phone' ? 'Account sign in' : next === 'code' ? 'Enter verification code' : 'Two-step verification';
  copy.textContent = next === 'phone' ? 'Sign in with your phone number to continue.' : next === 'code' ? 'Enter the one-time code sent to your account.' : 'Enter your two-step verification password.';
  setSubmitText(next === 'phone' ? 'Continue' : next === 'code' ? 'Verify code' : 'Sign in');
  notice.textContent = next === 'phone' ? 'A verification code will be sent after continuing.' : next === 'code' ? 'Check your account messages for the latest code.' : 'Credentials are sent securely to the server.';
  syncSecretToggle(next === 'password');
  sendOtpBtn.hidden = next !== 'code';
  if (shouldAutoFocusAuthField() && previous !== next) field.focus();
}

function showLicense() {
  step = 'license';
  stopLicenseHeartbeat();
  loginCard.hidden = false;
  libraryCard.hidden = true;
  error.hidden = true;
  form.hidden = false;
  setSubmitBusy(false);
  field.classList.remove('is-error');
  secretRevealed = false;
  updateAuthStepper('license');
  field.value = '';
  field.name = 'licenseKey';
  field.type = 'password';
  field.autocomplete = 'off';
  field.inputMode = 'text';
  fieldLabel.textContent = 'Access license key';
  field.placeholder = 'Enter your license key…';
  title.textContent = 'Sign in to FMGE Library';
  copy.textContent = 'Enter the license key issued for your account.';
  setSubmitText('Verify license');
  notice.textContent = 'Your access key is verified securely.';
  syncSecretToggle(true);
  sendOtpBtn.hidden = true;
  if (shouldAutoFocusAuthField()) field.focus();
}

function showSkeletons() {
  lessonGrid.innerHTML = '<div class="skeleton-grid" aria-hidden="true"><div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div></div>';
}

async function loadChannels(fromRefresh = false) {
  const reqId = ++channelsRequestId;
  setLibraryError('');
  setConnectionStatus('loading', 'Loading…');
  showSkeletons();
  try {
    const response = await fetch(apiUrl('/api/subjects'), { credentials: 'include' });
    const result = await readJsonSafe(response);
    if (reqId !== channelsRequestId || step !== 'ready') return;
    if (response.status === 401 || response.status === 403) {
      handleSessionExpired(result.error || 'Please sign in again.');
      return;
    }
    if (!response.ok) throw new Error(result.error || 'Could not load subjects.');
    subjects = result.subjects || [];
    renderTopics();
    await loadLessons();
    if (fromRefresh && reqId === channelsRequestId && step === 'ready') {
      showToast('Library synced');
    }
  } catch (failure) {
    if (reqId !== channelsRequestId || step !== 'ready') return;
    setConnectionStatus('error', 'Offline');
    setLibraryError(readableNetworkError(failure));
    showEmpty('Your course library could not be loaded.');
    if (fromRefresh) showToast('Could not sync library');
  }
}

async function loadLessons() {
  const reqId = ++lessonsRequestId;
  const requestedSubjectId = selectedSubjectId;
  setLibraryError('');
  setConnectionStatus('loading', 'Loading…');
  showSkeletons();
  try {
    const topicQuery = requestedSubjectId ? `&topicId=${encodeURIComponent(requestedSubjectId)}` : '';
    const response = await fetch(apiUrl(`/api/media?chatId=${encodeURIComponent(libraryChatId)}${topicQuery}`), { credentials: 'include' });
    const result = await readJsonSafe(response);
    if (reqId !== lessonsRequestId || step !== 'ready') return;
    if (response.status === 401 || response.status === 403) {
      handleSessionExpired(result.error || 'Please sign in again.');
      return;
    }
    if (!response.ok) throw new Error(result.error || 'Could not load video lessons.');
    channelVideos = result.videos || [];
    if (!requestedSubjectId) totalCourseCount = channelVideos.length;
    setConnectionStatus('ready', 'Connected');
    renderTopics();
    renderLessons();
  } catch (failure) {
    if (reqId !== lessonsRequestId || step !== 'ready') return;
    channelVideos = [];
    setConnectionStatus('error', 'Error');
    renderTopics();
    showEmpty('Video lessons could not be loaded.');
    setLibraryError(readableNetworkError(failure));
  }
}

function allTopics() {
  return subjects.length
    ? subjects.map(subject => sanitizeUiText(subject.name))
    : [...new Set(channelVideos.flatMap(video => (video.topics || []).map(t => sanitizeUiText(t))).filter(Boolean))];
}

// Classify lecture type from real title/caption
function classifyVideoType(video) {
  const text = `${video.title || ''} ${video.fileName || ''} ${video.caption || ''}`;
  if (/\bqrp\b/i.test(text)) return 'QRP';
  if (/\bdiscuss/i.test(text)) return 'DISCUSSION';
  return 'LECTURE';
}

function badgeClassForType(type) {
  if (type === 'QRP') return 'badge-qrp';
  if (type === 'DISCUSSION') return 'badge-discussion';
  return 'badge-lecture';
}

// Subject dot accent colors
function cleanDisplayTitle(rawTitle) {
  return sanitizeUiText(rawTitle)
    .replace(/\.(mp4|m4v|webm|mov|mkv|avi|ts|flv)$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const SUBJECT_INFER_RULES = [
  [/anaesthe|anesthe/, 'Anaesthesiology'],
  [/patho/, 'Pathology'],
  [/biochem/, 'Biochemistry'],
  [/pharma/, 'Pharmacology'],
  [/micro/, 'Microbiology'],
  [/physio/, 'Physiology'],
  [/anatom/, 'Anatomy'],
  [/ortho/, 'Orthopaedics'],
  [/ophthalm|\beye\b/, 'Ophthalmology'],
  [/\bent\b|otolaryng/, 'ENT'],
  [/forensic|\bfmt\b|toxic/, 'Forensic Medicine'],
  [/\bpsm\b|community\s*med|preventive/, 'PSM'],
  [/obstet|gynaec|gynec|\bobg\b/, 'OBG'],
  [/pediat|paediat/, 'Paediatrics'],
  [/psychiat/, 'Psychiatry'],
  [/dermat/, 'Dermatology'],
  [/radiol|imaging/, 'Radiology'],
  [/surg/, 'Surgery'],
  [/medicin|cardio|internal/, 'Medicine'],
  [/dental|dentist/, 'Dental'],
];

function inferSubjectFromText(title, fileName) {
  const haystack = `${sanitizeUiText(title)} ${sanitizeUiText(fileName)}`.toLowerCase();
  for (const [pattern, label] of SUBJECT_INFER_RULES) {
    if (pattern.test(haystack)) return label;
  }
  return '';
}

function resolveVideoSubject(video) {
  if (video.topics && video.topics[0]) return sanitizeUiText(video.topics[0]);
  if (selectedTopic !== 'All subjects') return sanitizeUiText(selectedTopic);
  return inferSubjectFromText(video.title, video.fileName) || 'Lecture';
}

function subjectDotColor(name) {
  const n = sanitizeUiText(name).toLowerCase();
  if (/patho/.test(n)) return '#BE123C';
  if (/anesthe|anaesthe/.test(n)) return '#0F766E';
  return 'var(--accent)';
}

function cardSubjectKey(subjectLabel) {
  const n = sanitizeUiText(subjectLabel).toLowerCase();
  if (/biochem|pharma/.test(n)) return 'biochem';
  if (/patho|micro|forensic|\bfmt\b|obg|obstet|gynaec/.test(n)) return 'patho';
  return 'anaesth';
}

function cardProgressFillClass(type) {
  if (type === 'QRP') return 'fill-qrp';
  if (type === 'DISCUSSION') return 'fill-discussion';
  return 'fill-lecture';
}

function cardWatermarkArt(key) {
  if (key === 'biochem') {
    return '<svg class="thumb-art" viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M46 18h28M50 18v26L26 92a8 8 0 0 0 7.2 11.5h53.6A8 8 0 0 0 94 92L70 44V18"/>' +
      '<path d="M36 74c14-5 34 5 48 0" stroke-width="2"/></svg>';
  }
  if (key === 'patho') {
    return '<svg class="thumb-art" viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M48 24h16v30H48zM44 54h24M36 74h34M26 98h68M68 40a22 22 0 0 1 10 42"/></svg>';
  }
  return '<svg class="thumb-art" viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 64h22l10-20 12 40 10-28 8 8h34"/>' +
    '<circle cx="76" cy="40" r="10" stroke-dasharray="4 4"/></svg>';
}

function extractDateBadge(titleText) {
  const m = String(titleText || '').match(/\b(\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*|S\d+|Session\s*\d+)\b/i);
  return m ? m[1].replace(/\b(\d+)(?:st|nd|rd|th)\b/i, '$1') : '';
}

function lectureStatusText(video, pct) {
  if (video.protected) return 'Protected lesson';
  if (pct >= 100) return 'Completed';
  if (pct > 0 && video.duration) {
    const watchedSec = Math.max(60, Math.round((pct / 100) * Number(video.duration)));
    return `Resume · ${formatDuration(watchedSec)}`;
  }
  if (pct > 0) return `Resume · ${pct}%`;
  return 'Video lesson · MP4';
}

function renderTopics() {
  const rawTopics = subjects.length
    ? subjects.map(subject => ({ id: subject.id, name: sanitizeUiText(subject.name) || 'Subject' }))
    : allTopics().map(name => ({ id: '', name }));
  const subjectQuery = (subjectSearch?.value || '').trim().toLowerCase();
  const filteredTopics = subjectQuery
    ? rawTopics.filter(t => t.name.toLowerCase().includes(subjectQuery))
    : rawTopics;

  if (subjectCountPill) subjectCountPill.textContent = String(rawTopics.length);
  topicList.replaceChildren();

  // "All subjects" top button
  const allActive = subjects.length ? !selectedSubjectId : selectedTopic === 'All subjects';
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `topic-chip topic-chip-all${allActive ? ' active' : ''}`;
  if (allActive) allBtn.setAttribute('aria-current', 'true');
  const allBadgeCount = totalCourseCount !== null ? totalCourseCount : channelVideos.length;
  allBtn.innerHTML = `<span class="topic-chip-main"><span class="topic-icon">${svgIcon('layers', 16)}</span><span class="topic-label">All subjects</span></span><span class="topic-badge">${allBadgeCount}</span>`;
  allBtn.addEventListener('click', () => {
    selectedTopic = 'All subjects';
    selectedSubjectId = '';
    setDrawerOpen(false);
    renderTopics();
    loadLessons();
  });
  topicList.append(allBtn);

  if (!filteredTopics.length) {
    const emptyNote = document.createElement('p');
    emptyNote.className = 'topic-empty';
    emptyNote.textContent = 'No matching subjects';
    topicList.append(emptyNote);
  } else {
    filteredTopics.forEach(topic => {
      const isActive = subjects.length ? topic.id === selectedSubjectId : topic.name === selectedTopic;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `topic-chip${isActive ? ' active' : ''}`;
      if (isActive) btn.setAttribute('aria-current', 'true');
      btn.setAttribute('aria-label', topic.name);
      btn.title = topic.name;
      btn.innerHTML = `<span class="topic-chip-main"><span class="topic-icon" aria-hidden="true">${svgIcon(subjectIconName(topic.name, false), 16)}</span><span class="topic-label"></span></span>`;
      btn.querySelector('.topic-label').textContent = topic.name;
      btn.addEventListener('click', () => {
        selectedTopic = topic.name;
        selectedSubjectId = topic.id;
        setDrawerOpen(false);
        renderTopics();
        loadLessons();
      });
      topicList.append(btn);
    });
  }

  const titleEl = document.querySelector('#current-subject-title');
  if (titleEl) titleEl.textContent = selectedTopic === 'All subjects' ? 'All subjects' : sanitizeUiText(selectedTopic);
}

function renderTypeChips(baseList) {
  if (!typeFilterGroup) return;
  const counts = {
    ALL: baseList.length,
    LECTURE: baseList.filter(v => classifyVideoType(v) === 'LECTURE').length,
    QRP: baseList.filter(v => classifyVideoType(v) === 'QRP').length,
    DISCUSSION: baseList.filter(v => classifyVideoType(v) === 'DISCUSSION').length,
  };
  const chips = [
    { key: 'ALL', label: `All (${counts.ALL})` },
    { key: 'LECTURE', label: `Lecture (${counts.LECTURE})` },
    { key: 'QRP', label: `QRP (${counts.QRP})` },
    { key: 'DISCUSSION', label: `Discussion (${counts.DISCUSSION})` },
  ];
  typeFilterGroup.replaceChildren();
  chips.forEach(c => {
    const active = selectedType === c.key;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `type-chip${active ? ' is-active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(active));
    btn.textContent = c.label;
    btn.addEventListener('click', () => {
      selectedType = c.key;
      renderLessons();
    });
    typeFilterGroup.append(btn);
  });
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_LOOKUP = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function extractMonthGroup(video) {
  const source = `${video.title || ''} ${video.fileName || ''} ${video.caption || ''}`;
  
  // Helper to get fallback year from Telegram date
  const getFallbackYear = () => {
    if (!video.date) return new Date().getFullYear();
    const d = new Date(Number(video.date) > 1e12 ? Number(video.date) : Number(video.date) * 1000);
    return !Number.isNaN(d.getTime()) ? d.getFullYear() : new Date().getFullYear();
  };

  // 1. Match "2026-03-14" or "2026_03_14"
  let m = source.match(/\b(20\d{2})[-_/.\s](0?[1-9]|1[0-2])(?:[-_/.\s](?:0?[1-9]|[12]\d|3[01]))?\b/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    return { key: `${year}-${String(month + 1).padStart(2, '0')}`, label: `${MONTH_NAMES[month]} ${year}`, sortValue: year * 12 + month };
  }

  // 2. Match "14-03-2026" or "14/03/2026"
  m = source.match(/\b(?:0?[1-9]|[12]\d|3[01])[-_/.](0?[1-9]|1[0-2])[-_/.](20\d{2})\b/);
  if (m) {
    const year = Number(m[2]);
    const month = Number(m[1]) - 1;
    return { key: `${year}-${String(month + 1).padStart(2, '0')}`, label: `${MONTH_NAMES[month]} ${year}`, sortValue: year * 12 + month };
  }

  // 3. Match Month Name: "March 2026", "Mar 26", "Dec Part 1", "22nd Dec"
  // Broaden regex to find month name anywhere, then optionally a year nearby
  // Added support for patterns like "17th Nov"
  m = source.match(/(?:\d{1,2}(?:st|nd|rd|th)?\s+)?\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
  if (m) {
    const month = MONTH_LOOKUP[m[1].toLowerCase()];
    // Look for a 4-digit or 2-digit year within 20 characters after the month
    const postMonth = source.slice(m.index + m[0].length, m.index + m[0].length + 20);
    const yearMatch = postMonth.match(/\b(20\d{2}|\d{2})\b/);
    let year = 0;
    if (yearMatch) {
      const yr = yearMatch[1];
      year = yr.length === 2 ? 2000 + Number(yr) : Number(yr);
    } else {
      // Also look slightly BEFORE the month (e.g. "2026 December")
      const preMonth = source.slice(Math.max(0, m.index - 10), m.index);
      const yearPreMatch = preMonth.match(/\b(20\d{2})\b/);
      if (yearPreMatch) year = Number(yearPreMatch[1]);
      else year = getFallbackYear(); // Fallback to message date year if none in title
    }

    if (month !== undefined) {
      const label = `${MONTH_NAMES[month]} ${year}`;
      const key = `${year}-${String(month + 1).padStart(2, '0')}`;
      return { key, label, sortValue: year * 12 + month };
    }
  }

  // 4. Fallback to Telegram message timestamp
  if (video.date) {
    const d = new Date(Number(video.date) > 1e12 ? Number(video.date) : Number(video.date) * 1000);
    if (!Number.isNaN(d.getTime())) {
      const year = d.getFullYear();
      const month = d.getMonth();
      return { key: `${year}-${String(month + 1).padStart(2, '0')}`, label: `${MONTH_NAMES[month]} ${year}`, sortValue: year * 12 + month };
    }
  }
  return { key: 'undated', label: 'Other / Undated', sortValue: -99999 };
}

function renderLessons() {
  lessonGrid.replaceChildren();
  const query = search.value.trim().toLowerCase();
  if (searchClear) searchClear.hidden = !query;
  if (searchFieldWrap) searchFieldWrap.classList.toggle('has-value', Boolean(query));

  const baseFiltered = channelVideos.filter(video => {
    const cleanVideoTopics = (video.topics || []).map(t => sanitizeUiText(t));
    const matchesTopic = subjects.length ? true : selectedTopic === 'All subjects' || cleanVideoTopics.includes(selectedTopic);
    const haystack = `${video.title || ''} ${video.fileName || ''} ${video.caption || ''} ${(video.topics || []).join(' ')}`.toLowerCase();
    return matchesTopic && haystack.includes(query);
  });

  renderTypeChips(baseFiltered);

  const filtered = selectedType === 'ALL'
    ? [...baseFiltered]
    : baseFiltered.filter(v => classifyVideoType(v) === selectedType);

  if (sortMode === 'title-asc') {
    filtered.sort((a, b) => cleanDisplayTitle(a.title).localeCompare(cleanDisplayTitle(b.title)));
  } else if (sortMode === 'duration-desc') {
    filtered.sort((a, b) => (Number(b.duration) || 0) - (Number(a.duration) || 0));
  } else if (sortMode === 'duration-asc') {
    filtered.sort((a, b) => (Number(a.duration) || 0) - (Number(b.duration) || 0));
  }

  // -------------------------------------------------------------------------
  // Flat list (A-Z)
  // -------------------------------------------------------------------------
  const groupedItems = filtered.map(video => ({ kind: 'video', video }));

  const totalSeconds = filtered.reduce((sum, v) => sum + (Number(v.duration) || 0), 0);
  const subtitleEl = document.querySelector('#lesson-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'lecture' : 'lectures'} · ${totalSeconds > 0 ? formatDuration(totalSeconds) : '0m'} total`;
  }

  if (!groupedItems.length) {
    showEmpty(channelVideos.length ? 'No lectures matched your current filter or search.' : 'No video lessons found in this subject yet.');
    return;
  }

  let runningIndex = 0;
  groupedItems.forEach(item => {
    const video = item.video;
    const index = runningIndex++;
    const cleanTitle = cleanDisplayTitle(video.title) || 'Untitled lesson';
    const cleanCategory = resolveVideoSubject(video);
    const rawFn = sanitizeUiText(video.fileName || video.title || cleanTitle);
    const vType = classifyVideoType(video);
    const pct = getProgressPct(video.id);
    const dateBadge = extractDateBadge(cleanTitle);
    const idxLabel = String(index + 1).padStart(2, '0');
    const subKey = cardSubjectKey(cleanCategory);
    const fillCls = cardProgressFillClass(vType);
    const isCompleted = !video.protected && pct >= 100;
    const durationText = video.duration ? formatDuration(video.duration) : (video.protected ? 'Protected' : '—');
    const ctaText = video.protected ? 'Open' : (pct > 0 && pct < 100 ? 'Resume' : 'Watch');
    const ctaIcon = video.protected ? svgIcon('external', 11) : '<svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';

    const activate = event => {
      event.preventDefault();
      event.stopPropagation();
      if (video.protected) openProtected(video);
      else openPlayer(video, event.currentTarget);
    };

    if (viewMode === 'list') {
      const row = document.createElement('article');
      row.className = `list-row${video.protected ? ' is-protected' : ''}`;

      const thumbBtn = document.createElement('button');
      thumbBtn.type = 'button';
      thumbBtn.className = `list-thumb-btn sub-${subKey}`;
      thumbBtn.setAttribute('aria-label', video.protected ? `Open protected lesson ${cleanTitle}` : `Play ${cleanTitle}`);
      thumbBtn.innerHTML = `<span class="play-circle">${video.protected ? svgIcon('lock', 11) : '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" style="margin-left:1px;" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>'}</span>`;

      const main = document.createElement('div');
      main.className = 'list-main';
      const tEl = document.createElement('div');
      tEl.className = 'list-title';
      tEl.textContent = cleanTitle;
      const fEl = document.createElement('div');
      fEl.className = 'list-file';
      fEl.textContent = rawFn;
      fEl.title = rawFn;
      main.append(tEl, fEl);

      const badgeCol = document.createElement('div');
      badgeCol.className = 'list-badge-col';
      badgeCol.innerHTML = `<span class="card-type-tag ${badgeClassForType(vType)}">${vType}</span>`;

      const durEl = document.createElement('div');
      durEl.className = 'list-duration';
      durEl.textContent = durationText;

      const progEl = document.createElement('div');
      progEl.className = 'list-progress';
      const progMeta = dateBadge ? `${pct}% · ${dateBadge}` : `${pct}%`;
      progEl.innerHTML = `
        <div class="list-progress-text${isCompleted ? ' is-completed' : ''}">${isCompleted ? 'Completed' : progMeta}</div>
        <div class="list-progress-track"><div class="thumb-progress-fill ${fillCls}" style="width:${pct}%"></div></div>
      `;

      const watchBtn = document.createElement('button');
      watchBtn.type = 'button';
      watchBtn.className = 'card-watch-btn';
      watchBtn.setAttribute('aria-label', `${ctaText} ${cleanTitle}`);
      watchBtn.innerHTML = `${ctaIcon}<span>${ctaText}</span>`;

      row.append(thumbBtn, main, badgeCol, durEl, progEl, watchBtn);
      thumbBtn.tabIndex = -1;
      thumbBtn.addEventListener('click', activate);
      watchBtn.addEventListener('click', activate);
      row.addEventListener('click', event => {
        if (event.target.closest('button')) return;
        if (video.protected) openProtected(video);
        else openPlayer(video, watchBtn);
      });
      lessonGrid.append(row);
      return;
    }

    const card = document.createElement('article');
    card.className = `lecture-card${video.protected ? ' is-protected' : ''}`;

    const thumbBtn = document.createElement('button');
    thumbBtn.type = 'button';
    thumbBtn.className = `card-thumb-btn sub-${subKey}`;
    thumbBtn.setAttribute('aria-label', video.protected ? `Open protected lesson ${cleanTitle}` : `Play ${cleanTitle}`);
    thumbBtn.innerHTML = `
      ${cardWatermarkArt(subKey)}
      <span class="thumb-top-pills">
        <span class="thumb-pill thumb-pill-index">${idxLabel}</span>
        <span class="thumb-pill thumb-pill-subject"></span>
      </span>
      <span class="play-bloom" aria-hidden="true"><span class="play-circle">${video.protected ? svgIcon('lock', 16) : '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="margin-left:2px;"><polygon points="6 4 20 12 6 20 6 4"/></svg>'}</span></span>
      <span class="card-duration-pill">${durationText}</span>
      <span class="thumb-progress-track"><span class="thumb-progress-fill ${fillCls}" style="width:${pct}%"></span></span>
    `;
    const subjectPill = thumbBtn.querySelector('.thumb-pill-subject');
    if (subjectPill) subjectPill.textContent = cleanCategory;

    const body = document.createElement('div');
    body.className = 'card-body';

    const metaTop = document.createElement('div');
    metaTop.className = 'card-meta-top';
    const typeSpan = document.createElement('span');
    typeSpan.className = `card-type-tag ${badgeClassForType(vType)}`;
    typeSpan.textContent = vType;
    metaTop.append(typeSpan);
    if (dateBadge) {
      const dateEl = document.createElement('span');
      dateEl.className = 'card-date-label';
      dateEl.textContent = dateBadge;
      metaTop.append(dateEl);
    }

    const titleBlock = document.createElement('div');
    titleBlock.className = 'card-title-block';
    const heading = document.createElement('h3');
    heading.textContent = cleanTitle;
    titleBlock.append(heading);
    if (rawFn) {
      const fn = document.createElement('p');
      fn.className = 'card-filename';
      fn.textContent = rawFn;
      fn.title = rawFn;
      titleBlock.append(fn);
    }

    const footer = document.createElement('div');
    footer.className = 'card-footer';
    const footLabel = document.createElement('span');
    footLabel.className = `card-footer-label${isCompleted ? ' is-completed' : ''}`;
    if (isCompleted) {
      footLabel.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
      const doneText = document.createElement('span');
      doneText.textContent = 'Completed';
      footLabel.append(doneText);
    } else {
      footLabel.textContent = lectureStatusText(video, pct);
    }

    const watchBtn = document.createElement('button');
    watchBtn.type = 'button';
    watchBtn.className = 'card-watch-btn';
    watchBtn.setAttribute('aria-label', `${ctaText} ${cleanTitle}`);
    watchBtn.innerHTML = `${ctaIcon}<span>${ctaText}</span>`;

    footer.append(footLabel, watchBtn);
    body.append(metaTop, titleBlock, footer);
    card.append(thumbBtn, body);

    thumbBtn.tabIndex = -1;
    thumbBtn.addEventListener('click', activate);
    watchBtn.addEventListener('click', activate);
    card.addEventListener('click', event => {
      if (event.target.closest('button')) return;
      if (video.protected) openProtected(video);
      else openPlayer(video, watchBtn);
    });
    lessonGrid.append(card);
  });
}

function formatDuration(seconds) {
  const mins = Math.floor(Number(seconds) / 60);
  const hours = Math.floor(mins / 60);
  return hours ? `${hours}h ${String(mins % 60).padStart(2, '0')}m` : `${mins} min`;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${minutes}:${String(secs).padStart(2, '0')}`;
}

function showEmpty(message) {
  lessonGrid.replaceChildren();
  const empty = document.createElement('div');
  empty.className = 'library-empty';
  empty.innerHTML = `<span class="empty-icon">${svgIcon('film', 18)}</span>`;
  const text = document.createElement('p');
  text.textContent = message;
  empty.append(text);
  lessonGrid.append(empty);
  const subtitleEl = document.querySelector('#lesson-subtitle');
  if (subtitleEl) subtitleEl.textContent = '0 lectures';
}

function setLibraryError(message) {
  libraryError.textContent = message;
  libraryError.hidden = !message;
}

// ---------------------------------------------------------------------------
// Custom Responsive Video Player
// ---------------------------------------------------------------------------
const VOLUME_KEY = 'fmge-player-volume';
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function openPlayer(video, triggerEl = null) {
  setSortMenuOpen(false);
  if (activePlayerCleanup) activePlayerCleanup();
  lastPlayerTrigger = triggerEl;
  activeVideoId = video.id;

  const vType = classifyVideoType(video);
  const cleanTitle = cleanDisplayTitle(video.title) || 'Lesson video';
  const cleanCategory = resolveVideoSubject(video);

  playerTitle.textContent = cleanTitle;
  if (playerTopicLabel) {
    playerTopicLabel.textContent = vType;
    playerTopicLabel.className = `player-status-label ${badgeClassForType(vType)}`;
  }
  if (playerFilename) playerFilename.textContent = sanitizeUiText(video.fileName || cleanTitle);
  if (playerMetaLine) playerMetaLine.textContent = `${cleanCategory}${video.duration ? ` · ${formatDuration(video.duration)}` : ''}`;
  const savedPct = getProgressPct(video.id);
  const savedTime = savedPct > 0 && savedPct < 95 ? getProgressTime(video.id) : 0;
  if (playerWatchPill) playerWatchPill.textContent = `${savedPct}% watched`;
  playerHost.replaceChildren();
  playerHost.classList.remove('is-controls-hidden');

  const player = document.createElement('video');
  player.controls = false;
  player.controlsList = 'nodownload';
  player.playsInline = true;
  player.setAttribute('playsinline', '');
  player.setAttribute('webkit-playsinline', '');
  player.preload = 'metadata';

  let savedVolume = 1;
  let savedMuted = false;
  try {
    const rawStr = localStorage.getItem(VOLUME_KEY);
    if (rawStr !== null && rawStr !== '') {
      const parsed = Number(rawStr);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1) savedVolume = parsed;
    }
    savedMuted = localStorage.getItem(MUTED_KEY) === '1';
  } catch { /* ignore */ }
  player.defaultMuted = false;
  player.volume = savedVolume;
  player.muted = savedMuted;
  try {
    const savedRate = Number(localStorage.getItem(RATE_KEY));
    if (SPEED_OPTIONS.includes(savedRate)) player.playbackRate = savedRate;
  } catch { /* ignore */ }

  const sourceUrl = apiUrl(`/api/video?chatId=${encodeURIComponent(libraryChatId)}&messageId=${encodeURIComponent(video.id)}`);
  // Chromium-based Edge resolves ranges more reliably through the media element
  // itself than through a <source> element with Telegram-derived MIME metadata.
  player.src = sourceUrl;
  if (typeof player.load === 'function') player.load();
  if (savedTime > 3) {
    player.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(player.duration) && savedTime < player.duration - 5) {
        try { player.currentTime = savedTime; } catch { /* ignore */ }
      }
    }, { once: true });
  }

  let stalledRetryTimer = null;
  let stalledRetryCount = 0;
  const recoverStalledEdgePlayback = () => {
    if (stalledRetryTimer || stalledRetryCount >= 2) return;
    stalledRetryTimer = setTimeout(() => {
      stalledRetryTimer = null;
      if (!player.isConnected || player.readyState >= 3 || player.paused) return;
      stalledRetryCount++;
      const resumeAt = player.currentTime;
      player.addEventListener('loadedmetadata', () => {
        if (resumeAt > 0 && Number.isFinite(player.duration) && resumeAt < player.duration - 1) {
          try { player.currentTime = resumeAt; } catch { /* ignore */ }
        }
        player.play().catch(() => {});
      }, { once: true });
      player.src = sourceUrl;
      player.load();
    }, 5000);
  };
  player.addEventListener('waiting', recoverStalledEdgePlayback);
  player.addEventListener('stalled', recoverStalledEdgePlayback);
  player.addEventListener('playing', () => {
    if (stalledRetryTimer) clearTimeout(stalledRetryTimer);
    stalledRetryTimer = null;
    stalledRetryCount = 0;
  });

  // Buffering Overlay
  const buffering = document.createElement('div');
  buffering.className = 'player-buffering';
  buffering.setAttribute('role', 'status');
  buffering.setAttribute('aria-live', 'polite');
  buffering.innerHTML = '<span class="player-buffering-spinner" aria-hidden="true"></span><span class="player-buffering-label">Buffering…</span>';
  let bufferingVisible = true;
  const setBuffering = visible => {
    if (bufferingVisible === visible) return;
    bufferingVisible = visible;
    buffering.hidden = !visible;
  };
  player.addEventListener('loadstart', () => setBuffering(true));
  player.addEventListener('waiting', () => setBuffering(true));
  player.addEventListener('stalled', () => setBuffering(true));
  player.addEventListener('seeking', () => setBuffering(true));
  player.addEventListener('play', () => { if (player.readyState < 3) setBuffering(true); });
  player.addEventListener('playing', () => setBuffering(false));
  player.addEventListener('canplay', () => setBuffering(false));
  player.addEventListener('canplaythrough', () => setBuffering(false));
  player.addEventListener('seeked', () => { if (player.readyState >= 3) setBuffering(false); });
  player.addEventListener('pause', () => setBuffering(false));
  player.addEventListener('ended', () => setBuffering(false));
  player.addEventListener('error', () => setBuffering(false));

  // Inline Playback Error Overlay
  const errorOverlay = document.createElement('div');
  errorOverlay.className = 'player-error-overlay';
  errorOverlay.hidden = true;
  const errorMessage = document.createElement('p');
  const retryButton = document.createElement('button');
  retryButton.type = 'button';
  retryButton.className = 'btn btn--primary btn--sm';
  retryButton.innerHTML = `${svgIcon('retry', 14)}<span>Retry stream</span>`;
  retryButton.addEventListener('click', () => {
    const resumeAt = player.currentTime || savedTime || 0;
    errorOverlay.hidden = true;
    setBuffering(true);
    errorRetries = 0;
    stalledRetryCount = 0;
    if (stalledRetryTimer) { clearTimeout(stalledRetryTimer); stalledRetryTimer = null; }
    if (resumeAt > 0) {
      player.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(player.duration) && resumeAt < player.duration - 1) {
          try { player.currentTime = resumeAt; } catch { /* ignore */ }
        }
      }, { once: true });
    }
    player.src = sourceUrl;
    player.load();
    player.play().catch(() => {});
  });
  errorOverlay.append(errorMessage, retryButton);

  // Compact Cache Progress Pill (lives in player header, outside video frame)
  const downloadStatus = document.querySelector('#player-download-status');
  const downloadLabel = downloadStatus?.querySelector('.player-download-label');
  const downloadPercent = downloadStatus?.querySelector('.player-download-percent');
  const downloadBar = downloadStatus?.querySelector('.player-download-track span');
  if (downloadStatus) downloadStatus.hidden = true;
  if (downloadBar) downloadBar.style.width = '0%';

  const formatBytes = bytes => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };
  let progressTimer = null;
  let downloadInFlight = false;
  let downloadFailures = 0;
  let downloadAbort = null;
  const isFullscreen = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  const stopDownloadPolling = () => {
    if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
    if (downloadAbort) { downloadAbort.abort(); downloadAbort = null; }
  };
  const updateDownloadProgress = async () => {
    if (!downloadStatus || downloadInFlight || document.hidden || !player.isConnected || activeVideoId !== video.id) return;
    if (isFullscreen()) {
      downloadStatus.hidden = true;
      return;
    }
    downloadInFlight = true;
    const controller = new AbortController();
    downloadAbort = controller;
    try {
      const response = await fetch(
        apiUrl(`/api/video-progress?chatId=${encodeURIComponent(libraryChatId)}&messageId=${encodeURIComponent(video.id)}`),
        { credentials: 'include', signal: controller.signal }
      );
      if (activeVideoId !== video.id || !player.isConnected) return;
      if (response.status === 401 || response.status === 403) {
        const result = await readJsonSafe(response);
        if (response.status === 401 || result.authRequired || result.revoked) {
          handleSessionExpired(result.error || 'Your session expired. Please sign in again.');
          return;
        }
      }
      if (!response.ok) {
        downloadFailures += 1;
        if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404 || downloadFailures >= 3) {
          stopDownloadPolling();
          downloadStatus.hidden = true;
        }
        return;
      }
      downloadFailures = 0;
      const status = await readJsonSafe(response);
      if (activeVideoId !== video.id || !player.isConnected) return;
      const total = Number(status.total || 0);
      const downloaded = Number(status.downloaded || 0);
      const percent = total ? Math.min(100, Math.max(0, Math.round(downloaded / total * 100))) : 0;
      if (status.completed || percent >= 100) {
        downloadStatus.hidden = true;
        stopDownloadPolling();
      } else if (!isFullscreen()) {
        downloadStatus.hidden = false;
        if (downloadLabel) downloadLabel.textContent = `${formatBytes(downloaded)} / ${formatBytes(total)}`;
        if (downloadPercent) downloadPercent.textContent = `${percent}%`;
        if (downloadBar) downloadBar.style.width = `${percent}%`;
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        downloadFailures += 1;
        if (downloadFailures >= 3) stopDownloadPolling();
      }
    } finally {
      if (downloadAbort === controller) downloadAbort = null;
      downloadInFlight = false;
    }
  };
  updateDownloadProgress();
  progressTimer = setInterval(updateDownloadProgress, 1000);

  let errorRetries = 0;
  player.addEventListener('error', async () => {
    if (!player.isConnected) return;
    if (stalledRetryTimer) { clearTimeout(stalledRetryTimer); stalledRetryTimer = null; }
    const code = player.error?.code;
    const reason = code === 1 ? 'Playback was aborted.'
      : code === 2 ? 'Network error while streaming.'
      : code === 3 ? 'This video format cannot be decoded on this device.'
      : code === 4 ? 'This video source is not supported on this device.'
      : 'Streaming failed.';
    console.error('Video playback error:', code, player.error?.message || '');
    // Probe license session so revoked/expired licenses redirect cleanly instead of showing a dead retry.
    try {
      const res = await fetch(apiUrl('/api/license/heartbeat'), { credentials: 'include' });
      const st = await readJsonSafe(res);
      if (!player.isConnected) return;
      if (res.ok && st.authenticated === false) {
        handleSessionExpired(st.error || 'Your license is no longer active. Please sign in again.');
        return;
      }
    } catch { /* ignore network errors here */ }
    if (code === 4 && player.src && errorRetries < 1) {
      errorRetries++;
      player.removeAttribute('src');
      player.load();
      player.src = sourceUrl;
      player.load();
      player.play().catch(() => {});
      return;
    }
    errorMessage.textContent = reason;
    errorOverlay.hidden = false;
  });

  // iOS Safari Sound Prompt
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const soundButton = document.createElement('button');
  soundButton.type = 'button';
  soundButton.className = 'player-sound-btn';
  soundButton.innerHTML = `${svgIcon('volHigh', 15)}<span>Tap for sound</span>`;
  let soundTapped = false;
  const syncSoundButton = () => {
    const hidden = soundTapped ? !(player.muted || player.volume === 0) : !(player.muted || player.volume === 0);
    soundButton.hidden = hidden;
  };
  soundButton.addEventListener('click', async () => {
    soundTapped = true;
    player.muted = false;
    player.defaultMuted = false;
    player.volume = player.volume || 1;
    try { localStorage.setItem(MUTED_KEY, '0'); } catch { /* ignore */ }
    try { await player.play(); } catch { /* ignore */ }
    syncSoundButton();
  });
  syncSoundButton();

  // Controls Overlay Container
  const controls = document.createElement('div');
  controls.className = 'player-controls';

  // Custom Seek Bar with Buffered Track & Hover Time Preview
  const seekWrap = document.createElement('div');
  seekWrap.className = 'player-seek-wrap';
  const seekTrack = document.createElement('div');
  seekTrack.className = 'player-seek-track';
  const seekBuffered = document.createElement('div');
  seekBuffered.className = 'player-seek-buffered';
  const seekPlayed = document.createElement('div');
  seekPlayed.className = 'player-seek-played';
  seekTrack.append(seekBuffered, seekPlayed);

  const timeline = document.createElement('input');
  timeline.type = 'range';
  timeline.className = 'player-timeline';
  timeline.min = '0';
  timeline.max = '10000';
  timeline.step = '1';
  timeline.value = '0';
  timeline.setAttribute('aria-label', 'Seek video');

  const seekTooltip = document.createElement('span');
  seekTooltip.className = 'player-seek-tooltip';
  seekTooltip.hidden = true;
  seekTooltip.textContent = '0:00';

  seekWrap.append(seekTrack, timeline, seekTooltip);

  const showSeekTooltipAtRatio = ratio => {
    if (!Number.isFinite(player.duration) || player.duration <= 0) {
      seekTooltip.hidden = true;
      return;
    }
    const clamped = Math.min(1, Math.max(0, ratio));
    const width = seekWrap.getBoundingClientRect().width || 1;
    const px = Math.min(Math.max(26, clamped * width), Math.max(26, width - 26));
    seekTooltip.hidden = false;
    seekTooltip.style.left = `${px}px`;
    seekTooltip.textContent = formatTime(clamped * player.duration);
  };

  let isScrubbing = false;
  let pendingScrubCommit = false;

  seekWrap.addEventListener('pointermove', event => {
    if (isScrubbing) {
      const ratio = Number(timeline.value) / 10000;
      showSeekTooltipAtRatio(ratio);
      return;
    }
    if (event.pointerType !== 'mouse' || !Number.isFinite(player.duration) || player.duration <= 0) {
      seekTooltip.hidden = true;
      return;
    }
    const rect = seekWrap.getBoundingClientRect();
    if (rect.width <= 0) return;
    showSeekTooltipAtRatio((event.clientX - rect.left) / rect.width);
  });
  seekWrap.addEventListener('pointerleave', () => {
    if (!isScrubbing) seekTooltip.hidden = true;
  });

  // Transport Row
  const transport = document.createElement('div');
  transport.className = 'player-transport';
  const leftGroup = document.createElement('div');
  leftGroup.className = 'player-group';
  const rightGroup = document.createElement('div');
  rightGroup.className = 'player-group';

  const playPauseButton = document.createElement('button');
  playPauseButton.type = 'button';
  playPauseButton.className = 'player-icon-btn player-toggle';
  playPauseButton.setAttribute('aria-label', 'Play');
  playPauseButton.innerHTML = svgIcon('play', 16);

  const makeSkipButton = seconds => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'player-icon-btn';
    const amount = Math.abs(seconds);
    button.setAttribute('aria-label', seconds < 0 ? `Back ${amount} seconds` : `Forward ${amount} seconds`);
    button.innerHTML = svgIcon(seconds < 0 ? 'back10' : 'fwd10', 20);
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      seekBy(seconds);
    });
    return button;
  };
  const backButton = makeSkipButton(-10);
  const forwardButton = makeSkipButton(10);

  const timeLabel = document.createElement('span');
  timeLabel.className = 'player-time';
  timeLabel.textContent = '0:00 / 0:00';

  // Volume Control
  const volumeWrap = document.createElement('div');
  volumeWrap.className = 'player-volume';
  const muteButton = document.createElement('button');
  muteButton.type = 'button';
  muteButton.className = 'player-icon-btn';
  muteButton.setAttribute('aria-label', 'Mute');
  muteButton.innerHTML = svgIcon('volHigh', 18);

  const volumeSlider = document.createElement('input');
  volumeSlider.type = 'range';
  volumeSlider.className = 'player-volume-slider';
  volumeSlider.min = '0';
  volumeSlider.max = '1';
  volumeSlider.step = '0.05';
  volumeSlider.value = String(player.muted ? 0 : player.volume);
  volumeSlider.setAttribute('aria-label', 'Volume');

  const syncVolume = () => {
    const effective = player.muted ? 0 : player.volume;
    const pct = Math.round(effective * 100);
    volumeSlider.value = String(effective);
    volumeSlider.style.background = `linear-gradient(to right, #2DD4BF ${pct}%, rgba(255, 255, 255, 0.28) ${pct}%)`;
    volumeSlider.setAttribute('aria-valuetext', `${pct}%`);
    muteButton.innerHTML = effective === 0 ? svgIcon('volMute', 18) : effective < 0.5 ? svgIcon('volLow', 18) : svgIcon('volHigh', 18);
    muteButton.setAttribute('aria-label', effective === 0 ? 'Unmute' : 'Mute');
    syncSoundButton();
  };
  muteButton.addEventListener('click', () => {
    if (player.muted || player.volume === 0) {
      player.muted = false;
      player.volume = player.volume > 0 ? player.volume : 1;
    } else {
      player.muted = true;
    }
    try {
      localStorage.setItem(MUTED_KEY, player.muted ? '1' : '0');
      if (player.volume > 0) localStorage.setItem(VOLUME_KEY, String(player.volume));
    } catch { /* ignore */ }
    syncVolume();
  });
  volumeSlider.addEventListener('input', () => {
    const value = Number(volumeSlider.value);
    player.volume = value;
    player.muted = value === 0;
    try {
      if (value > 0) localStorage.setItem(VOLUME_KEY, String(value));
      localStorage.setItem(MUTED_KEY, value === 0 ? '1' : '0');
    } catch { /* ignore */ }
    syncVolume();
  });
  player.addEventListener('volumechange', syncVolume);
  volumeWrap.append(muteButton, volumeSlider);

  // Custom Playback Speed Popover Menu (no raw <select>)
  const speedWrap = document.createElement('div');
  speedWrap.className = 'player-speed-wrap';
  const speedBtn = document.createElement('button');
  speedBtn.type = 'button';
  speedBtn.className = 'player-speed-btn';
  speedBtn.setAttribute('aria-label', 'Playback speed');
  speedBtn.setAttribute('aria-haspopup', 'menu');
  speedBtn.setAttribute('aria-expanded', 'false');
  speedBtn.textContent = '1x';

  const speedMenu = document.createElement('div');
  speedMenu.className = 'player-speed-menu';
  speedMenu.setAttribute('role', 'menu');
  speedMenu.hidden = true;

  const setSpeedMenuOpen = open => {
    speedMenu.hidden = !open;
    speedBtn.setAttribute('aria-expanded', String(open));
    if (open) showControlsTemporarily(true);
  };
  const setPlaybackRate = rate => {
    player.playbackRate = rate;
    try { localStorage.setItem(RATE_KEY, String(rate)); } catch { /* ignore */ }
    speedBtn.textContent = `${rate}x`;
    speedMenu.querySelectorAll('.player-speed-option').forEach(opt => {
      const active = Number(opt.dataset.speed) === rate;
      opt.classList.toggle('is-active', active);
      opt.setAttribute('aria-checked', String(active));
      opt.querySelector('.speed-check').innerHTML = active ? svgIcon('check', 13) : '';
    });
  };
  SPEED_OPTIONS.forEach(rate => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = `player-speed-option${rate === 1 ? ' is-active' : ''}`;
    option.setAttribute('role', 'menuitemradio');
    option.setAttribute('aria-checked', String(rate === 1));
    option.dataset.speed = String(rate);
    option.innerHTML = `<span>${rate}x</span><span class="speed-check">${rate === 1 ? svgIcon('check', 13) : ''}</span>`;
    option.addEventListener('click', event => {
      event.stopPropagation();
      setPlaybackRate(rate);
      setSpeedMenuOpen(false);
      speedBtn.focus();
    });
    speedMenu.append(option);
  });
  // Initial playback rate sync from persisted preference
  const initialRate = player.playbackRate;
  if (initialRate !== 1) setPlaybackRate(initialRate);
  const toggleSpeedOpen = open => {
    setSpeedMenuOpen(open);
    if (open) {
      const active = speedMenu.querySelector('.player-speed-option.is-active') || speedMenu.querySelector('.player-speed-option');
      active?.focus();
    }
  };
  speedBtn.addEventListener('click', event => {
    event.stopPropagation();
    toggleSpeedOpen(speedMenu.hidden);
  });
  speedWrap.append(speedBtn, speedMenu);

  // Picture-in-Picture Button
  let pipButton = null;
  if (document.pictureInPictureEnabled && !player.disablePictureInPicture) {
    pipButton = document.createElement('button');
    pipButton.type = 'button';
    pipButton.className = 'player-icon-btn player-pip-btn';
    pipButton.setAttribute('aria-label', 'Picture in Picture');
    pipButton.innerHTML = svgIcon('pip', 18);
    pipButton.addEventListener('click', async () => {
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await player.requestPictureInPicture();
      } catch { /* ignore */ }
    });
  }

  // Fullscreen Button (targets playerHost so custom controls stay usable!)
  const fullscreenButton = document.createElement('button');
  fullscreenButton.type = 'button';
  fullscreenButton.className = 'player-icon-btn';
  fullscreenButton.setAttribute('aria-label', 'Enter fullscreen');
  fullscreenButton.innerHTML = svgIcon('expand', 18);

  const getFullscreenEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  const exitFullscreenSafe = () => {
    if (document.exitFullscreen) return document.exitFullscreen();
    if (document.webkitExitFullscreen) return document.webkitExitFullscreen();
    return Promise.resolve();
  };
  const toggleFullscreen = async () => {
    try {
      if (getFullscreenEl()) {
        await exitFullscreenSafe();
      } else if (playerHost.requestFullscreen) {
        await playerHost.requestFullscreen();
      } else if (playerHost.webkitRequestFullscreen) {
        playerHost.webkitRequestFullscreen();
      } else if (player.webkitEnterFullscreen) {
        player.webkitEnterFullscreen();
      }
    } catch (err) {
      console.error('Fullscreen unavailable:', err);
    }
  };
  fullscreenButton.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    toggleFullscreen();
  });
  const onFullscreenChange = () => {
    const active = Boolean(getFullscreenEl());
    fullscreenButton.setAttribute('aria-label', active ? 'Exit fullscreen' : 'Enter fullscreen');
    fullscreenButton.innerHTML = svgIcon(active ? 'compress' : 'expand', 18);
    if (downloadStatus && active) downloadStatus.hidden = true;
    else if (!active && progressTimer) updateDownloadProgress();
  };
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);

  leftGroup.append(playPauseButton, backButton, forwardButton, timeLabel);
  rightGroup.append(volumeWrap, speedWrap);
  if (pipButton) rightGroup.append(pipButton);
  rightGroup.append(fullscreenButton);
  transport.append(leftGroup, rightGroup);
  controls.append(seekWrap, transport);

  // Sync helpers
  const syncBuffered = () => {
    if (!Number.isFinite(player.duration) || player.duration <= 0 || !player.buffered.length) {
      seekBuffered.style.width = '0%';
      return;
    }
    const cur = player.currentTime || 0;
    let end = 0;
    for (let i = 0; i < player.buffered.length; i++) {
      const start = player.buffered.start(i);
      const stop = player.buffered.end(i);
      if (start <= cur + 0.5 && stop >= cur) {
        end = stop;
        break;
      }
    }
    if (!end) end = player.buffered.end(player.buffered.length - 1);
    seekBuffered.style.width = `${Math.min(100, Math.max(0, (end / player.duration) * 100))}%`;
  };

  let lastSavedTime = getProgressTime(video.id);
  const saveProgress = (force = false) => {
    if (!Number.isFinite(player.duration) || player.duration <= 0) return;
    const current = Math.max(0, Math.min(player.duration, player.currentTime));
    const pct = Math.min(100, Math.max(0, Math.round((current / player.duration) * 100)));
    if (!force && Math.abs(current - lastSavedTime) < 5) return;
    lastSavedTime = current;
    watchProgressMap[video.id] = { pct, currentTime: Math.round(current), duration: Math.round(player.duration) };
    writeJsonMap(PROGRESS_KEY, watchProgressMap);
    if (playerWatchPill) playerWatchPill.textContent = `${pct}% watched`;
  };
  const syncTransport = () => {
    const playing = !player.paused && !player.ended;
    playPauseButton.innerHTML = svgIcon(playing ? 'pause' : 'play', 16);
    playPauseButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    if (isScrubbing) {
      syncBuffered();
      return;
    }
    timeLabel.textContent = `${formatTime(player.currentTime)} / ${formatTime(player.duration)}`;
    if (Number.isFinite(player.duration) && player.duration > 0) {
      const ratio = Math.min(1, Math.max(0, player.currentTime / player.duration));
      seekPlayed.style.width = `${ratio * 100}%`;
      timeline.value = String(Math.round(ratio * 10000));
      timeline.setAttribute('aria-valuetext', `${formatTime(player.currentTime)} of ${formatTime(player.duration)}`);
      saveProgress(false);
    } else {
      seekPlayed.style.width = '0%';
      timeline.value = '0';
    }
    syncBuffered();
  };

  const togglePlay = async () => {
    if (player.paused || player.ended) {
      try { await player.play(); } catch (err) { console.error('Could not play video:', err); }
    } else {
      player.pause();
    }
    syncTransport();
  };

  const seekBy = delta => {
    const duration = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : Infinity;
    const upperBound = Number.isFinite(duration) ? Math.max(0, duration - 0.25) : Infinity;
    const target = Math.min(Math.max(0, player.currentTime + delta), upperBound);
    try { player.currentTime = target; } catch { /* not seekable yet */ }
    syncTransport();
    showControlsTemporarily();
  };

  playPauseButton.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    togglePlay();
  });
  let lastPointerType = 'mouse';
  const onVideoPointerDown = event => { lastPointerType = event.pointerType || 'mouse'; };
  player.addEventListener('pointerdown', onVideoPointerDown);
  player.addEventListener('click', () => {
    if (!speedMenu.hidden) { setSpeedMenuOpen(false); return; }
    if (lastPointerType === 'touch' && playerHost.classList.contains('is-controls-hidden')) {
      showControlsTemporarily();
      return;
    }
    togglePlay();
  });
  player.addEventListener('dblclick', () => toggleFullscreen());
  player.addEventListener('play', syncTransport);
  player.addEventListener('pause', () => { saveProgress(true); syncTransport(); showControlsTemporarily(true); });
  player.addEventListener('ended', () => { saveProgress(true); syncTransport(); showControlsTemporarily(true); });
  player.addEventListener('loadedmetadata', syncTransport);
  player.addEventListener('progress', syncBuffered);
  player.addEventListener('timeupdate', syncTransport);
  const commitScrub = () => {
    if (!isScrubbing && !pendingScrubCommit) return;
    isScrubbing = false;
    pendingScrubCommit = false;
    seekWrap.classList.remove('is-scrubbing');
    seekTooltip.hidden = true;
    if (Number.isFinite(player.duration) && player.duration > 0) {
      const ratio = Math.min(1, Math.max(0, Number(timeline.value) / 10000));
      const target = Math.min(Math.max(0, ratio * player.duration), Math.max(0, player.duration - 0.1));
      try { player.currentTime = target; } catch { /* not seekable yet */ }
      saveProgress(true);
    }
    syncTransport();
    showControlsTemporarily();
  };
  const startScrub = () => {
    isScrubbing = true;
    pendingScrubCommit = true;
    seekWrap.classList.add('is-scrubbing');
    showControlsTemporarily(true);
    if (Number.isFinite(player.duration) && player.duration > 0) {
      showSeekTooltipAtRatio(Number(timeline.value) / 10000);
    }
  };
  timeline.addEventListener('pointerdown', startScrub);
  timeline.addEventListener('touchstart', startScrub, { passive: true });
  timeline.addEventListener('input', () => {
    pendingScrubCommit = true;
    if (Number.isFinite(player.duration) && player.duration > 0) {
      const ratio = Math.min(1, Math.max(0, Number(timeline.value) / 10000));
      seekPlayed.style.width = `${ratio * 100}%`;
      timeLabel.textContent = `${formatTime(ratio * player.duration)} / ${formatTime(player.duration)}`;
      timeline.setAttribute('aria-valuetext', `${formatTime(ratio * player.duration)} of ${formatTime(player.duration)}`);
      showSeekTooltipAtRatio(ratio);
    }
    showControlsTemporarily(true);
  });
  timeline.addEventListener('change', commitScrub);
  const onGlobalScrubEnd = () => {
    if (isScrubbing) commitScrub();
  };
  window.addEventListener('pointerup', onGlobalScrubEnd);
  window.addEventListener('pointercancel', onGlobalScrubEnd);
  window.addEventListener('touchend', onGlobalScrubEnd);
  window.addEventListener('touchcancel', onGlobalScrubEnd);

  // Auto-hide controls while playing (never hides while hovered, focused, or scrubbing)
  let hideTimer = null;
  let controlsHovered = false;
  const showControlsTemporarily = (keepOpen = false) => {
    playerHost.classList.remove('is-controls-hidden');
    if (hideTimer) clearTimeout(hideTimer);
    if (keepOpen || isScrubbing || controlsHovered || player.paused || player.ended || !speedMenu.hidden) return;
    hideTimer = setTimeout(() => {
      if (!isScrubbing && !controlsHovered && !player.paused && !player.ended && speedMenu.hidden) {
        playerHost.classList.add('is-controls-hidden');
      }
    }, 2800);
  };
  const onHostPointerMove = () => showControlsTemporarily();
  const onHostPointerLeave = () => {
    controlsHovered = false;
    if (!player.paused && !player.ended && speedMenu.hidden) {
      playerHost.classList.add('is-controls-hidden');
    }
  };
  const onControlsEnter = event => {
    if (event.pointerType === 'mouse') {
      controlsHovered = true;
      showControlsTemporarily(true);
    }
  };
  const onControlsLeave = event => {
    if (event.pointerType === 'mouse') {
      controlsHovered = false;
      showControlsTemporarily();
    }
  };
  const onControlsFocusIn = () => showControlsTemporarily(true);
  playerHost.addEventListener('pointermove', onHostPointerMove);
  playerHost.addEventListener('pointerleave', onHostPointerLeave);
  controls.addEventListener('pointerenter', onControlsEnter);
  controls.addEventListener('pointerleave', onControlsLeave);
  controls.addEventListener('focusin', onControlsFocusIn);
  player.addEventListener('playing', () => showControlsTemporarily());

  // Close speed menu on outside click
  const onDocClick = event => {
    if (!speedWrap.contains(event.target)) setSpeedMenuOpen(false);
  };
  document.addEventListener('click', onDocClick);

  // Keyboard shortcuts + focus trap while player dialog is open
  const onKeyDown = event => {
    if (playerOverlay.hidden) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const target = event.target;
    const tag = target?.tagName;
    if (tag === 'INPUT' && target !== timeline && target !== volumeSlider) return;
    if (tag === 'TEXTAREA') return;

    // Focus trap inside player dialog (or playerHost when fullscreen)
    if (event.key === 'Tab' && playerDialog) {
      const trapRoot = getFullscreenEl() === playerHost ? playerHost : playerDialog;
      const focusable = [...trapRoot.querySelectorAll('button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])')].filter(el => el.offsetParent !== null);
      if (focusable.length) {
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!trapRoot.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
      return;
    }

    if (event.key === 'Escape') {
      if (!speedMenu.hidden) {
        event.preventDefault();
        setSpeedMenuOpen(false);
        speedBtn.focus();
      } else if (getFullscreenEl()) {
        event.preventDefault();
        exitFullscreenSafe().catch(() => {});
      } else {
        closePlayer();
      }
      return;
    }

    // Arrow key navigation inside open speed menu
    if (!speedMenu.hidden && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const opts = [...speedMenu.querySelectorAll('.player-speed-option')];
      const idx = opts.indexOf(document.activeElement);
      const next = event.key === 'ArrowDown'
        ? (idx + 1) % opts.length
        : (idx - 1 + opts.length) % opts.length;
      opts[next]?.focus();
      return;
    }

    if (event.key === ' ' && (tag === 'BUTTON' || tag === 'A')) return;

    if (event.key === ' ' || event.key.toLowerCase() === 'k') {
      event.preventDefault();
      togglePlay();
      showControlsTemporarily();
    } else if (event.key === 'ArrowLeft' && target !== volumeSlider) {
      event.preventDefault();
      seekBy(-10);
    } else if (event.key === 'ArrowRight' && target !== volumeSlider) {
      event.preventDefault();
      seekBy(10);
    } else if (event.key === 'ArrowUp' && target !== timeline && target !== volumeSlider) {
      event.preventDefault();
      player.muted = false;
      player.volume = Math.min(1, Math.round((player.volume + 0.1) * 10) / 10);
      try { localStorage.setItem(VOLUME_KEY, String(player.volume)); localStorage.setItem(MUTED_KEY, '0'); } catch { /* ignore */ }
      syncVolume();
      showControlsTemporarily();
    } else if (event.key === 'ArrowDown' && target !== timeline && target !== volumeSlider) {
      event.preventDefault();
      player.volume = Math.max(0, Math.round((player.volume - 0.1) * 10) / 10);
      player.muted = player.volume === 0;
      try {
        if (player.volume > 0) localStorage.setItem(VOLUME_KEY, String(player.volume));
        localStorage.setItem(MUTED_KEY, player.muted ? '1' : '0');
      } catch { /* ignore */ }
      syncVolume();
      showControlsTemporarily();
    } else if (event.key.toLowerCase() === 'm') {
      event.preventDefault();
      muteButton.click();
      showControlsTemporarily();
    } else if (event.key.toLowerCase() === 'f') {
      event.preventDefault();
      toggleFullscreen();
    } else if (event.key === '>') {
      const idx = SPEED_OPTIONS.indexOf(player.playbackRate);
      if (idx >= 0 && idx < SPEED_OPTIONS.length - 1) {
        setPlaybackRate(SPEED_OPTIONS[idx + 1]);
        showControlsTemporarily();
      }
    } else if (event.key === '<') {
      const idx = SPEED_OPTIONS.indexOf(player.playbackRate);
      if (idx > 0) {
        setPlaybackRate(SPEED_OPTIONS[idx - 1]);
        showControlsTemporarily();
      }
    }
  };
  document.addEventListener('keydown', onKeyDown);

  activePlayerCleanup = () => {
    saveProgress(true);
    stopDownloadPolling();
    if (stalledRetryTimer) clearTimeout(stalledRetryTimer);
    if (hideTimer) clearTimeout(hideTimer);
    playerHost.removeEventListener('pointermove', onHostPointerMove);
    playerHost.removeEventListener('pointerleave', onHostPointerLeave);
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
    document.removeEventListener('click', onDocClick);
    window.removeEventListener('pointerup', onGlobalScrubEnd);
    window.removeEventListener('pointercancel', onGlobalScrubEnd);
    window.removeEventListener('touchend', onGlobalScrubEnd);
    window.removeEventListener('touchcancel', onGlobalScrubEnd);
    if (document.pictureInPictureElement === player) {
      document.exitPictureInPicture().catch(() => {});
    }
    if (getFullscreenEl() === playerHost) {
      exitFullscreenSafe().catch(() => {});
    }
    if (downloadStatus) downloadStatus.hidden = true;
    if (downloadBar) downloadBar.style.width = '0%';
    player.pause();
    player.remove();
    player.removeAttribute('src');
    player.load();
    activePlayerCleanup = null;
  };

  playerHost.append(player, buffering, errorOverlay, soundButton, controls);
  syncTransport();
  syncVolume();
  playerOverlay.hidden = false;
  document.body.classList.add('player-open');
  playPauseButton.focus();

  try {
    const started = player.play();
    if (started && typeof started.catch === 'function') started.catch(() => {});
  } catch { /* user can press play */ }
}

function openProtected(video) {
  setSortMenuOpen(false);
  const telegramId = libraryChatId.startsWith('-100') ? libraryChatId.slice(4) : libraryChatId;
  const numericId = Number(video.id);
  const postId = Number.isSafeInteger(numericId) && numericId >= 1048576 ? Math.floor(numericId / 1048576) : video.id;
  window.open(`https://t.me/c/${telegramId}/${postId}`, '_blank', 'noopener,noreferrer');
}

function closePlayer() {
  if (activePlayerCleanup) activePlayerCleanup();
  activeVideoId = null;
  playerHost.replaceChildren();
  playerOverlay.hidden = true;
  document.body.classList.remove('player-open');
  if (channelVideos.length) renderLessons();
  if (lastPlayerTrigger && typeof lastPlayerTrigger.focus === 'function' && lastPlayerTrigger.isConnected) {
    lastPlayerTrigger.focus();
  }
  lastPlayerTrigger = null;
}

document.querySelector('#refresh-library')?.addEventListener('click', () => {
  showToast('Syncing video library…');
  loadChannels(true);
});
document.querySelector('.academy-brand')?.addEventListener('click', event => {
  event.preventDefault();
  resetLibraryFilters();
  setDrawerOpen(false);
  renderTopics();
  loadLessons();
});
let searchDebounceTimer = null;
search.addEventListener('input', () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(renderLessons, 120);
});
searchClear?.addEventListener('click', () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  search.value = '';
  renderLessons();
  search.focus();
});
document.querySelector('#player-close').addEventListener('click', closePlayer);
playerOverlay.addEventListener('click', event => {
  if (event.target === playerOverlay) closePlayer();
});

// ---------------------------------------------------------------------------
// API Helper & Browser Device Binding (unchanged contract)
// ---------------------------------------------------------------------------
async function request(path, payload) {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await readJsonSafe(response);
  if (!response.ok) throw new Error(result.error || 'The request failed.');
  return result;
}

function getBrowserHwid() {
  const storageKey = 'fmge-cgauth-device-id';
  let hwid = localStorage.getItem(storageKey);
  if (!/^[a-f0-9]{64}$/i.test(hwid || '')) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    hwid = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(storageKey, hwid);
  }
  return hwid;
}

async function requestLoginCode() {
  if (step !== 'code') showStep('code');
  error.hidden = true;
  notice.textContent = 'Requesting a one-time code for your account…';
  try {
    const result = await request('/api/send-code', {});
    const next = result.step === 'phone' || !result.step ? 'code' : result.step;
    showStep(next);
    if (result.message) notice.textContent = sanitizeUiText(result.message);
  } catch (failure) {
    showStep('code');
    notice.textContent = 'Could not send the code. Reload to try again.';
    error.textContent = readableNetworkError(failure);
    error.hidden = false;
  }
}

async function loadVerificationStatus() {
  const response = await fetch(apiUrl('/api/status'), { credentials: 'include' });
  const status = await readJsonSafe(response);
  if (!response.ok) throw new Error(status.error || 'The verification session could not be loaded.');
  if (!status.configured) {
    showStep('code');
    notice.textContent = 'Verification is unavailable right now.';
    error.textContent = 'The verification service is not configured on the server yet.';
    error.hidden = false;
    return;
  }
  const next = status.step || 'code';
  if (next === 'phone') await requestLoginCode();
  else showStep(next);
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const value = field.value.trim();
  if (!value) {
    error.textContent = step === 'license' ? 'Enter your license key.' : step === 'code' ? 'Enter the verification code.' : 'Enter your two-step verification password.';
    error.hidden = false;
    triggerAuthShake();
    field.focus();
    return;
  }
  if (step === 'license') {
    error.hidden = true;
    field.classList.remove('is-error');
    setSubmitBusy(true, 'Checking license…');
    try {
      const result = await request('/api/license/login', { licenseKey: value, hwid: getBrowserHwid() });
      notice.textContent = `License verified${result.identifier ? ` for ${sanitizeUiText(result.identifier)}` : ''}.`;
      await loadVerificationStatus();
    } catch (failure) {
      error.textContent = readableNetworkError(failure);
      error.hidden = false;
      triggerAuthShake();
      setSubmitBusy(false, 'Verify license');
    }
    return;
  }
  if (step === 'phone') {
    await requestLoginCode();
    return;
  }
  error.hidden = true;
  field.classList.remove('is-error');
  setSubmitBusy(true, 'Checking…');
  try {
    const result = step === 'code'
      ? await request('/api/verify-code', { code: value })
      : await request('/api/verify-password', { password: value });
    showStep(result.step || 'code');
    if (result.message) notice.textContent = sanitizeUiText(result.message);
  } catch (failure) {
    error.textContent = readableNetworkError(failure);
    error.hidden = false;
    triggerAuthShake();
    setSubmitBusy(false, step === 'code' ? 'Verify code' : 'Sign in');
  }
});

field.addEventListener('input', () => {
  error.hidden = true;
  field.classList.remove('is-error');
});

// Sign-out Confirmation Modal
document.querySelector('#logout')?.addEventListener('click', () => {
  if (signOutModal) {
    signOutModal.hidden = false;
    cancelSignOutBtn?.focus();
  }
});
cancelSignOutBtn?.addEventListener('click', () => {
  if (signOutModal) signOutModal.hidden = true;
  document.querySelector('#logout')?.focus();
});
signOutModal?.addEventListener('click', event => {
  if (event.target === signOutModal) {
    signOutModal.hidden = true;
    document.querySelector('#logout')?.focus();
  }
});
confirmSignOutBtn?.addEventListener('click', async () => {
  if (signOutModal) signOutModal.hidden = true;
  stopLicenseHeartbeat();
  closePlayer();
  channelsRequestId += 1;
  lessonsRequestId += 1;
  channelVideos = [];
  subjects = [];
  totalCourseCount = null;
  resetLibraryFilters();
  setDrawerOpen(false);
  setSortMenuOpen(false);
  setLibraryError('');
  setConnectionStatus('loading', 'Signed out');
  try { await request('/api/license/logout', {}); } catch { /* Local UI can still return to sign-in. */ }
  showLicense();
  showToast('Signed out');
});

// Send OTP resend button – styled with the design system and shown on the OTP step.
let otpCooldownTimer = null;
const sendOtpBtn = document.createElement('button');
sendOtpBtn.id = 'sendOtpBtn';
sendOtpBtn.type = 'button';
sendOtpBtn.className = 'btn btn--secondary btn--full';
sendOtpBtn.textContent = 'Resend OTP code';
sendOtpBtn.hidden = true;
(authSecondary || loginCard)?.appendChild(sendOtpBtn);

function startOtpCooldown(seconds = 30) {
  let remaining = seconds;
  sendOtpBtn.disabled = true;
  sendOtpBtn.textContent = `Resend in ${remaining}s`;
  if (otpCooldownTimer) clearInterval(otpCooldownTimer);
  otpCooldownTimer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(otpCooldownTimer);
      otpCooldownTimer = null;
      sendOtpBtn.disabled = false;
      sendOtpBtn.textContent = 'Resend OTP code';
    } else {
      sendOtpBtn.textContent = `Resend in ${remaining}s`;
    }
  }, 1000);
}

sendOtpBtn.addEventListener('click', async () => {
  if (step !== 'code') showStep('code');
  error.hidden = true;
  sendOtpBtn.disabled = true;
  notice.textContent = 'Requesting a one-time code for your account…';
  try {
    const result = await request('/api/send-code', {});
    const next = result.step === 'phone' || !result.step ? 'code' : result.step;
    showStep(next);
    if (result.message) notice.textContent = sanitizeUiText(result.message);
    startOtpCooldown(30);
  } catch (failure) {
    showStep('code');
    notice.textContent = 'Could not send the code. Reload to try again.';
    error.textContent = readableNetworkError(failure);
    error.hidden = false;
    sendOtpBtn.disabled = false;
  }
});

// Start on the OTP screen while checking session status in parallel.
step = 'license';
showStep('code');
notice.textContent = 'Requesting a one-time code for your account…';
loadVerificationStatus().catch(failure => {
  showStep('code');
  notice.textContent = 'Could not reach the server. Reload to try again.';
  error.textContent = readableNetworkError(failure);
  error.hidden = false;
});
