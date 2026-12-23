const form = document.querySelector('#login-form');
const field = document.querySelector('#phone');
const fieldLabel = document.querySelector('.field-label');
const submit = document.querySelector('#submit');
const error = document.querySelector('#login-error');
const title = document.querySelector('#login-title');
const copy = document.querySelector('#login-copy');
const notice = document.querySelector('.login-notice');
const loginCard = document.querySelector('#login-card');
const libraryCard = document.querySelector('#library-card');
const topicList = document.querySelector('#topic-list');
const lessonGrid = document.querySelector('#lesson-grid');
const libraryError = document.querySelector('#library-error');
const search = document.querySelector('#library-search');
const playerOverlay = document.querySelector('#player-overlay');
const playerHost = document.querySelector('#player-host');
const playerTitle = document.querySelector('#player-title');
let step = 'license';
const libraryChatId = '-1005955747212';
let channelVideos = [];
let selectedTopic = 'All subjects';
let subjects = [];
let selectedSubjectId = '';
const apiBase = String(window.FMGE_CONFIG?.API_BASE || '').replace(/\/$/, '');
const apiUrl = path => `${apiBase}${path}`;

// Remove sensitive query parameters left by older launch links without a reload.
if (new URLSearchParams(window.location.search).has('phone')) {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
}

function readableNetworkError(failure) {
  return failure instanceof TypeError && failure.message.toLowerCase().includes('fetch')
    ? 'Cannot reach the FMGE server. Confirm the Render service is running and try again.'
    : failure.message || 'Telegram request failed.';
}

// Telegram is signed in; only now ask for the CGAuth license key (unless the
// browser already holds a valid license session).
async function afterTelegramLogin() {
  try {
    const response = await fetch(apiUrl('/api/license/status'), { credentials: 'include' });
    const status = await response.json();
    if (!response.ok || !status.configured) throw new Error(status.error || 'CGAuth is not configured on the server.');
    if (status.authenticated) enterLibrary();
    else showLicense();
  } catch (failure) {
    showLicense();
    error.textContent = readableNetworkError(failure);
    error.hidden = false;
  }
}

function enterLibrary() {
  step = 'ready';
  loginCard.hidden = true;
  libraryCard.hidden = false;
  loadChannels();
}

function showStep(next) {
  const previous = step;
  step = next;
  if (next === 'ready') {
    afterTelegramLogin();
    return;
  }
  loginCard.hidden = false;
  libraryCard.hidden = true;
  error.hidden = true;
  form.hidden = false;
  submit.disabled = false;
  // Keep anything the user already typed when the screen stays the same.
  field.value = next === 'phone' || next === previous ? field.value : '';
  field.type = next === 'code' ? 'text' : 'password';
  field.autocomplete = next === 'phone' ? 'tel' : next === 'code' ? 'one-time-code' : 'current-password';
  field.inputMode = next === 'code' ? 'numeric' : next === 'phone' ? 'tel' : 'text';
  fieldLabel.textContent = next === 'phone' ? 'Phone number' : next === 'code' ? 'Login code' : 'Two-step verification password';
  field.placeholder = next === 'phone' ? 'Enter your phone number' : next === 'code' ? 'Code from Telegram' : 'Your Telegram password';
  title.textContent = next === 'phone' ? 'Sign in to Telegram' : next === 'code' ? 'Check your Telegram' : 'Two-step verification';
  copy.textContent = next === 'phone' ? 'The course account needs Telegram sign-in to finish loading the library.' : next === 'code' ? 'Enter the login code Telegram sent to the course account.' : 'Enter the two-step password for the course account.';
  submit.firstChild.textContent = next === 'phone' ? 'Continue ' : next === 'code' ? 'Verify code ' : 'Sign in ';
  notice.textContent = next === 'phone' ? 'Telegram will send a sign-in code to your account after you continue.' : next === 'code' ? 'Check Telegram for the code. It may arrive in the Telegram app instead of SMS.' : 'Your sign-in details are sent directly to Telegram by this local server.';
  field.focus();
}

function showLicense() {
  step = 'license';
  loginCard.hidden = false;
  libraryCard.hidden = true;
  error.hidden = true;
  form.hidden = false;
  submit.disabled = false;
  field.value = '';
  field.type = 'password';
  field.autocomplete = 'off';
  field.inputMode = 'text';
  fieldLabel.textContent = 'CGAuth license key';
  field.placeholder = 'Enter your license key';
  title.textContent = 'Unlock your FMGE library';
  copy.textContent = 'Telegram is signed in. Enter the license key issued for your FMGE account.';
  submit.firstChild.textContent = 'Verify license ';
  notice.textContent = 'Your license key is verified securely by CGAuth.';
  field.focus();
}

function showSending() {
  step = 'sending';
  loginCard.hidden = false;
  libraryCard.hidden = true;
  error.hidden = true;
  form.hidden = true;
  submit.disabled = true;
  title.textContent = 'Sending your login code';
  copy.textContent = 'Telegram is sending a sign-in code to the course account.';
  notice.textContent = 'The code is never shown by this website. Enter it only if you control the course account.';
}

async function loadChannels() {
  setLibraryError('');
  lessonGrid.innerHTML = '<div class="library-loading"><span class="loading-spinner"></span>Loading your library…</div>';
  try {
    const response = await fetch(apiUrl('/api/subjects'), { credentials: 'include' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load subjects.');
    subjects = result.subjects || [];
    renderTopics();
    await loadLessons();
  } catch (failure) {
    setLibraryError(readableNetworkError(failure));
    showEmpty('Your course library could not be loaded.');
  }
}

async function loadLessons() {
  setLibraryError('');
  lessonGrid.innerHTML = '<div class="library-loading"><span class="loading-spinner"></span>Loading video lessons…</div>';
  try {
    const topicQuery = selectedSubjectId ? `&topicId=${encodeURIComponent(selectedSubjectId)}` : '';
    const response = await fetch(apiUrl(`/api/media?chatId=${encodeURIComponent(libraryChatId)}${topicQuery}`), { credentials: 'include' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load video lessons.');
    channelVideos = result.videos || [];
    selectedTopic = 'All subjects';
    renderTopics();
    renderLessons();
  } catch (failure) {
    channelVideos = [];
    renderTopics();
    showEmpty('Video lessons could not be loaded.');
    setLibraryError(readableNetworkError(failure));
  }
}

function allTopics() {
  return subjects.length ? subjects.map(subject => subject.name) : [...new Set(channelVideos.flatMap(video => video.topics || []))];
}

function renderTopics() {
  const topics = [{ id: '', name: 'All subjects' }, ...subjects.map(subject => ({ id: subject.id, name: subject.name }))];
  if (!subjects.length) topics.push(...allTopics().map(name => ({ id: '', name })));
  topicList.replaceChildren();
  topics.forEach(topic => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `topic-chip${topic.id === selectedSubjectId ? ' active' : ''}`;
    button.textContent = topic.name;
    button.addEventListener('click', () => {
      selectedTopic = topic.name;
      selectedSubjectId = topic.id;
      renderTopics();
      loadLessons();
    });
    topicList.append(button);
  });
  document.querySelector('#topic-count').textContent = String(subjects.length || allTopics().length);
  document.querySelector('#current-subject-title').textContent = selectedTopic === 'All subjects' ? 'Explore your lessons' : selectedTopic;
}

function renderLessons() {
  lessonGrid.replaceChildren();
  const query = search.value.trim().toLowerCase();
  const filtered = channelVideos.filter(video => {
    const matchesTopic = subjects.length ? !selectedSubjectId || Boolean(selectedSubjectId) : selectedTopic === 'All subjects' || (video.topics || []).includes(selectedTopic);
    const haystack = `${video.title || ''} ${video.caption || ''} ${(video.topics || []).join(' ')}`.toLowerCase();
    return matchesTopic && haystack.includes(query);
  });
  document.querySelector('#lesson-count').textContent = String(channelVideos.length);
  document.querySelector('#lesson-total').textContent = `${filtered.length} ${filtered.length === 1 ? 'VIDEO' : 'VIDEOS'}`;
  document.querySelector('#lesson-subtitle').textContent = `${filtered.length} lesson${filtered.length === 1 ? '' : 's'} in this selection`;
  if (!filtered.length) {
    showEmpty(channelVideos.length ? 'No lessons match this search or topic.' : 'No video lessons found in this course yet.');
    return;
  }
  filtered.forEach((video, index) => {
    const card = document.createElement('article');
    card.className = `lesson-card${video.protected ? ' is-protected' : ''}`;
    const visual = document.createElement('button');
    visual.type = 'button';
    visual.className = 'lesson-visual';
    visual.setAttribute('aria-label', video.protected ? 'Open protected lesson in Telegram' : `Play ${video.title}`);
    const art = document.createElement('span');
    art.className = `lesson-art art-${index % 4}`;
    const icon = document.createElement('span');
    icon.className = 'lesson-play';
    icon.textContent = video.protected ? '↗' : '▶';
    art.append(icon);
    const duration = document.createElement('span');
    duration.className = 'lesson-duration';
    duration.textContent = video.duration ? formatDuration(video.duration) : (video.protected ? 'PROTECTED' : 'VIDEO LESSON');
    art.append(duration);
    visual.append(art);
    const details = document.createElement('div');
    details.className = 'lesson-details';
    const category = document.createElement('p');
    category.className = 'lesson-category';
    category.textContent = (video.topics && video.topics[0]) ? `#${video.topics[0]}` : 'MEDICAL LECTURE';
    const heading = document.createElement('h3');
    heading.textContent = video.title || 'Untitled video lesson';
    const meta = document.createElement('div');
    meta.className = 'lesson-meta';
    const type = document.createElement('span');
    type.textContent = video.protected ? 'Telegram protected' : 'Video lesson';
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'lesson-action';
    action.textContent = video.protected ? 'Open in Telegram ↗' : 'Watch lesson →';
    meta.append(type, action);
    details.append(category, heading, meta);
    card.append(visual, details);
    const activate = event => {
      event.preventDefault();
      event.stopPropagation();
      if (video.protected) openProtected(video); else openPlayer(video);
    };
    visual.addEventListener('click', activate);
    action.addEventListener('click', activate);
    lessonGrid.append(card);
  });
}

function formatDuration(seconds) {
  const mins = Math.floor(Number(seconds) / 60);
  const hours = Math.floor(mins / 60);
  return hours ? `${hours}h ${String(mins % 60).padStart(2, '0')}m` : `${mins} min`;
}

function showEmpty(message) {
  lessonGrid.replaceChildren();
  const empty = document.createElement('div');
  empty.className = 'library-empty';
  empty.innerHTML = '<span class="empty-icon">✳</span>';
  const text = document.createElement('p');
  text.textContent = message;
  empty.append(text);
  lessonGrid.append(empty);
  document.querySelector('#lesson-total').textContent = '0 VIDEOS';
  document.querySelector('#lesson-subtitle').textContent = 'Choose another course or topic';
}

function setLibraryError(message) {
  libraryError.textContent = message;
  libraryError.hidden = !message;
}

function openPlayer(video) {
  playerTitle.textContent = video.title || 'Lesson video';
  playerHost.replaceChildren();
  const player = document.createElement('video');
  player.controls = false;
  player.controlsList = 'nodownload';
  player.defaultMuted = false;
  player.muted = false;
  player.volume = 1;
  player.playsInline = true;
  player.setAttribute('playsinline', '');
  player.setAttribute('webkit-playsinline', '');
  player.preload = 'auto';
  const sourceUrl = apiUrl(`/api/video?chatId=${encodeURIComponent(libraryChatId)}&messageId=${encodeURIComponent(video.id)}`);
  const mimeType = video.mimeType || 'video/mp4';
  // Chromium-based Edge resolves ranges more reliably through the media element
  // itself than through a <source> element with Telegram-derived MIME metadata.
  player.src = sourceUrl;
  if (typeof player.load === 'function') player.load();

  let stalledRetryTimer = null;
  let stalledRetryCount = 0;
  const recoverStalledEdgePlayback = () => {
    if (stalledRetryTimer || stalledRetryCount >= 2) return;
    stalledRetryTimer = setTimeout(() => {
      stalledRetryTimer = null;
      if (!player.isConnected || player.readyState >= 3 || player.paused) return;
      stalledRetryCount++;
      player.play().catch(() => {});
    }, 3500);
  };
  player.addEventListener('waiting', recoverStalledEdgePlayback);
  player.addEventListener('stalled', recoverStalledEdgePlayback);
  player.addEventListener('playing', () => {
    if (stalledRetryTimer) clearTimeout(stalledRetryTimer);
    stalledRetryTimer = null;
  });
  player.__stalledRetryTimer = () => {
    if (stalledRetryTimer) clearTimeout(stalledRetryTimer);
  };

  // Centered buffering sign shown whenever the player has to wait for data
  // (initial load, mid-playback stall, seek) and hidden as soon as it plays.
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

  const downloadStatus = document.createElement('div');
  downloadStatus.className = 'player-download-status';
  downloadStatus.hidden = true;
  downloadStatus.innerHTML = '<span class="player-download-label">Preparing video...</span><span class="player-download-percent">0%</span><div class="player-download-track"><span></span></div>';
  const downloadLabel = downloadStatus.querySelector('.player-download-label');
  const downloadPercent = downloadStatus.querySelector('.player-download-percent');
  const downloadBar = downloadStatus.querySelector('.player-download-track span');

  const formatBytes = bytes => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };
  let lastDownload = null;
  const updateDownloadProgress = async () => {
    try {
      const response = await fetch(apiUrl(`/api/video-progress?chatId=${encodeURIComponent(libraryChatId)}&messageId=${encodeURIComponent(video.id)}`), { credentials: 'include' });
      if (!response.ok) return;
      const status = await response.json();
      const total = Number(status.total || 0);
      const downloaded = Number(status.downloaded || 0);
      const percent = total ? Math.min(100, Math.max(0, Math.round(downloaded / total * 100))) : 0;
      const changed = lastDownload !== `${downloaded}/${total}/${status.completed}`;
      lastDownload = `${downloaded}/${total}/${status.completed}`;
      if (status.completed || (percent >= 100)) {
        downloadStatus.hidden = true;
      } else {
        downloadStatus.hidden = false;
        downloadLabel.textContent = `Downloading video · ${formatBytes(downloaded)} of ${formatBytes(total)}`;
        downloadPercent.textContent = `${percent}%`;
        downloadBar.style.width = `${percent}%`;
      }
      if (changed && status.completed) downloadStatus.hidden = true;
    } catch { /* The stream may still be starting. */ }
  };
  updateDownloadProgress();
  const progressTimer = setInterval(updateDownloadProgress, 1000);
  player.__progressTimer = progressTimer;

  player.addEventListener('play', () => { player.defaultMuted = false; player.muted = false; if (!player.volume) player.volume = 1; });
  let errorRetries = 0;
  player.addEventListener('error', () => {
    const code = player.error?.code;
    const reason = code === 1 ? 'Playback was aborted' : code === 2 ? 'Network error while streaming' : code === 3 ? 'This video format cannot be decoded on this device' : code === 4 ? 'This video source is not supported on this device' : 'Streaming failed';
    console.error('Video playback error:', code, player.error?.message || '', 'source:', sourceUrl);
    // Retry a rejected source at most once; a permanent failure must not
    // reload the stream in an endless loop.
    if (code === 4 && player.src && errorRetries < 1) {
      errorRetries++;
      player.removeAttribute('src');
      player.load();
      player.src = sourceUrl;
      player.load();
    }
    setLibraryError(`${reason}. Refresh the library and try again.`);
  });
  // iOS Safari can start inline playback muted (hardware Ring/Silent switch or
  // autoplay policy); offer an explicit user-gesture unmute button.
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const soundButton = document.createElement('button');
  soundButton.type = 'button';
  soundButton.textContent = '🔊 Tap for sound';
  soundButton.style.cssText = 'position:absolute;right:14px;bottom:14px;z-index:2;padding:9px 13px;border:0;border-radius:9px;background:#7d70df;color:#fff;font:600 12px Manrope,sans-serif;cursor:pointer;box-shadow:0 4px 16px #0006';
  let soundTapped = false;
  // On iOS show the button even when Safari reports unmuted, because inline
  // playback can be silent (autoplay policy or the hardware Ring/Silent switch).
  const syncSoundButton = () => { soundButton.hidden = soundTapped ? !(player.muted || player.volume === 0) : !(isIOS || player.muted || player.volume === 0); };
  soundButton.addEventListener('click', async () => {
    soundTapped = true;
    player.muted = false;
    player.defaultMuted = false;
    player.volume = 1;
    try { await player.play(); } catch { /* user can use native controls */ }
    syncSoundButton();
  });
  player.addEventListener('volumechange', syncSoundButton);
  player.addEventListener('play', () => { if (!soundTapped && isIOS) soundButton.hidden = false; });
  playerHost.style.position = 'relative';
  if (isIOS) {
    const note = document.querySelector('.player-note');
    if (note) note.textContent = 'No sound on iPhone? Turn off Silent mode (side switch), raise the volume, or tap "Tap for sound".';
  }
  syncSoundButton();

  const transport = document.createElement('div');
  transport.className = 'player-transport';
  const playPauseButton = document.createElement('button');
  playPauseButton.type = 'button';
  playPauseButton.className = 'player-toggle';
  playPauseButton.setAttribute('aria-label', 'Play');
  playPauseButton.textContent = '▶';
  const timeline = document.createElement('input');
  timeline.type = 'range';
  timeline.className = 'player-timeline';
  timeline.min = '0';
  timeline.max = '1000';
  timeline.value = '0';
  timeline.setAttribute('aria-label', 'Seek video');
  const timeLabel = document.createElement('span');
  timeLabel.className = 'player-time';
  timeLabel.textContent = '0:00 / 0:00';
  const speedControl = document.createElement('select');
  speedControl.className = 'player-speed';
  speedControl.setAttribute('aria-label', 'Playback speed');
  for (const speed of [0.75, 1, 1.25, 1.5, 2]) {
    const option = document.createElement('option');
    option.value = String(speed);
    option.textContent = `${speed}x`;
    if (speed === 1) option.selected = true;
    speedControl.append(option);
  }
  speedControl.addEventListener('change', () => {
    player.playbackRate = Number(speedControl.value) || 1;
  });
  const fullscreenButton = document.createElement('button');
  fullscreenButton.type = 'button';
  fullscreenButton.className = 'player-fullscreen';
  fullscreenButton.setAttribute('aria-label', 'Enter fullscreen');
  fullscreenButton.textContent = '⛶';
  fullscreenButton.addEventListener('click', async event => {
    event.preventDefault();
    event.stopPropagation();
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (player.requestFullscreen) {
        await player.requestFullscreen();
      } else if (player.webkitEnterFullscreen) {
        player.webkitEnterFullscreen();
      }
    } catch (error) {
      console.error('Fullscreen unavailable:', error);
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    fullscreenButton.setAttribute('aria-label', active ? 'Exit fullscreen' : 'Enter fullscreen');
    fullscreenButton.textContent = active ? '×' : '⛶';
  });

  const formatTime = seconds => {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}` : `${minutes}:${String(secs).padStart(2, '0')}`;
  };
  const syncTransport = () => {
    const playing = !player.paused && !player.ended;
    playPauseButton.textContent = playing ? '❚❚' : '▶';
    playPauseButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    timeLabel.textContent = `${formatTime(player.currentTime)} / ${formatTime(player.duration)}`;
  };
  playPauseButton.addEventListener('click', async event => {
    event.preventDefault();
    event.stopPropagation();
    if (player.paused || player.ended) {
      player.muted = false;
      player.defaultMuted = false;
      player.volume = 1;
      try { await player.play(); } catch (error) { console.error('Could not play video:', error); }
    } else {
      player.pause();
    }
    syncTransport();
  });
  player.addEventListener('play', syncTransport);
  player.addEventListener('pause', syncTransport);
  player.addEventListener('ended', syncTransport);
  player.addEventListener('loadedmetadata', syncTransport);
  player.addEventListener('timeupdate', () => {
    syncTransport();
    if (Number.isFinite(player.duration) && player.duration > 0) {
      timeline.value = String(Math.round((player.currentTime / player.duration) * 1000));
    }
  });
  timeline.addEventListener('input', () => {
    if (Number.isFinite(player.duration) && player.duration > 0) {
      player.currentTime = (Number(timeline.value) / 1000) * player.duration;
      syncTransport();
    }
  });
  // 10-second skip buttons. Clamped to the video bounds so back never goes
  // below 0:00 and forward never jumps past the end.
  const makeSkipButton = seconds => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'player-skip';
    const amount = Math.abs(seconds);
    const label = seconds < 0 ? `Back ${amount} seconds` : `Forward ${amount} seconds`;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.textContent = seconds < 0 ? `-${amount}s` : `+${amount}s`;
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const duration = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : Infinity;
      const upperBound = Number.isFinite(duration) ? Math.max(0, duration - 0.25) : Infinity;
      const target = Math.min(Math.max(0, player.currentTime + seconds), upperBound);
      try { player.currentTime = target; } catch { /* not seekable yet */ }
      if (Number.isFinite(duration) && duration > 0) timeline.value = String(Math.round((target / duration) * 1000));
      syncTransport();
    });
    return button;
  };
  const backButton = makeSkipButton(-10);
  const forwardButton = makeSkipButton(10);

  transport.append(playPauseButton, backButton, timeline, forwardButton, timeLabel, speedControl, fullscreenButton);

  playerHost.append(player, buffering, downloadStatus, transport, soundButton);
  syncTransport();
  playerOverlay.hidden = false;
  document.body.classList.add('player-open');
  player.focus();
  // Start playback right away from the user's click gesture instead of waiting
  // for a second tap on the play button. If the browser blocks it, the play
  // button remains available.
  try {
    const started = player.play();
    if (started && typeof started.catch === 'function') started.catch(() => {});
  } catch { /* user can press play */ }
}

function openProtected(video) {
  const chatId = libraryChatId;
  const telegramId = chatId.startsWith('-100') ? chatId.slice(4) : chatId;
  window.open(`https://t.me/c/${telegramId}/${video.id}`, '_blank', 'noopener,noreferrer');
}

function closePlayer() {
  const currentPlayer = playerHost.querySelector('video');
  if (currentPlayer?.__progressTimer) clearInterval(currentPlayer.__progressTimer);
  if (currentPlayer?.__stalledRetryTimer) currentPlayer.__stalledRetryTimer();
  currentPlayer?.pause();
  playerHost.replaceChildren();
  playerOverlay.hidden = true;
  document.body.classList.remove('player-open');
}

document.querySelector('#refresh-library').addEventListener('click', loadChannels);
document.querySelector('.academy-brand')?.addEventListener('click', event => {
  event.preventDefault();
  event.stopPropagation();
});
search.addEventListener('input', renderLessons);
document.querySelector('#player-close').addEventListener('click', closePlayer);
playerOverlay.addEventListener('click', event => { if (event.target === playerOverlay) closePlayer(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !playerOverlay.hidden) closePlayer(); });

async function request(path, payload) {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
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

// Never show a phone-number field: the server knows the course account's
// number and sends the login code itself, so the user goes straight to the OTP.
async function requestLoginCode() {
  // Keep the OTP input visible while the code is being requested.
  if (step !== 'code') showStep('code');
  error.hidden = true;
  notice.textContent = 'Requesting a login code from Telegram for the course account…';
  try {
    const result = await request('/api/send-code', {});
    const next = result.step === 'phone' || !result.step ? 'code' : result.step;
    showStep(next);
    if (result.message) notice.textContent = result.message;
  } catch (failure) {
    showStep('code');
    notice.textContent = 'Telegram could not send the code. Reload the page to try again.';
    error.textContent = readableNetworkError(failure);
    error.hidden = false;
  }
}

async function loadTelegramStatus() {
  const response = await fetch(apiUrl('/api/status'), { credentials: 'include' });
  const status = await response.json();
  if (!response.ok) throw new Error(status.error || 'The course Telegram session could not be loaded.');
  if (!status.configured) {
    showStep('code');
    notice.textContent = 'Telegram sign-in is unavailable right now. Reload the page to try again.';
    error.textContent = 'The course Telegram account is not configured on the server yet.';
    error.hidden = false;
    return;
  }
  const next = status.step || 'code';
  if (next === 'phone') await requestLoginCode();
  else showStep(next);
}

async function sendLoginCode(phone) {
  submit.disabled = true;
  error.hidden = true;
  const result = await request('/api/send-code', phone ? { phone } : {});
  const next = result.step === 'phone' || !result.step ? 'code' : result.step;
  showStep(next);
  if (result.message) notice.textContent = result.message;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const value = field.value.trim();
  if (step === 'license') {
    error.hidden = true;
    submit.disabled = true;
    submit.firstChild.textContent = 'Checking license ';
    try {
      const result = await request('/api/license/login', { licenseKey: value, hwid: getBrowserHwid() });
      notice.textContent = `License verified${result.identifier ? ` for ${result.identifier}` : ''}.`;
      await loadTelegramStatus();
    } catch (failure) {
      error.textContent = readableNetworkError(failure);
      error.hidden = false;
      submit.disabled = false;
      submit.firstChild.textContent = 'Verify license ';
    }
    return;
  }
  error.hidden = true;
  submit.disabled = true;
  submit.firstChild.textContent = 'Checking ';
  try {
    const result = step === 'code'
      ? await request('/api/verify-code', { code: value })
      : await request('/api/verify-password', { password: value });
    showStep(result.step || 'code');
    if (result.message) notice.textContent = result.message;
  } catch (failure) {
    error.textContent = readableNetworkError(failure);
    error.hidden = false;
    submit.disabled = false;
    submit.firstChild.textContent = step === 'code' ? 'Verify code ' : 'Sign in ';
  }
});

field.addEventListener('input', () => { error.hidden = true; });
document.querySelector('#logout')?.addEventListener('click', async () => {
  try { await request('/api/license/logout', {}); } catch { /* Local UI can still return to sign-in. */ }
  showLicense();
});

// Send OTP resend button – appears after the OTP input is shown so the user
// can request a fresh code if the previous one expired or they want to retry.
const sendOtpBtn = document.createElement('button');
sendOtpBtn.id = 'sendOtpBtn';
sendOtpBtn.type = 'button';
sendOtpBtn.textContent = 'Send OTP';
sendOtpBtn.style.marginTop = '8px';
sendOtpBtn.style.marginLeft = '8px';
document.querySelector('#login-card')?.appendChild(sendOtpBtn);

// When clicked, request a fresh OTP from the server (the server will use the
// hardcoded phone and immediately show the OTP input).
sendOtpBtn.addEventListener('click', async () => {
  if (step !== 'code') showStep('code');
  error.hidden = true;
  notice.textContent = 'Requesting a login code from Telegram for the course account…';
  try {
    const result = await request('/api/send-code', {});
    const next = result.step === 'phone' || !result.step ? 'code' : result.step;
    showStep(next);
    if (result.message) notice.textContent = result.message;
  } catch (failure) {
    showStep('code');
    notice.textContent = 'Telegram could not send the code. Reload the page to try again.';
    error.textContent = readableNetworkError(failure);
    error.hidden = false;
  }
});

// Show the OTP input box immediately instead of a waiting screen; the status
// check runs in parallel and only changes screens if Telegram is already signed
// in (license/library) or needs a two-step password.
step = 'license'; // so the first showStep('code') initializes the OTP form
showStep('code');
notice.textContent = 'Requesting a login code from Telegram for the course account…';
loadTelegramStatus().catch(failure => {
  showStep('code');
  notice.textContent = 'Could not reach the server. Reload the page to try again.';
  error.textContent = readableNetworkError(failure);
  error.hidden = false;
});
