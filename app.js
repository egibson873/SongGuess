'use strict';

/* ===================== Spotify SDK hook (must exist before the SDK script loads) ===================== */
let resolveSdkReady;
const sdkReady = new Promise((r) => (resolveSdkReady = r));
window.onSpotifyWebPlaybackSDKReady = () => resolveSdkReady();

/* ===================== Constants ===================== */
const CLIENT_ID = window.SONGGUESS_CONFIG?.clientId;
// The page's own folder, e.g. http://127.0.0.1:8888/ locally or https://you.github.io/SongGuess/ on GitHub Pages.
const REDIRECT_URI = location.origin + location.pathname.replace(/[^/]*$/, '');
const API = 'https://api.spotify.com/v1';
const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'playlist-read-private',
  'playlist-read-collaborative',
];

const DURATIONS = [0.25, 0.5, 0.75, 1, 2, 3, 4, 5, 10]; // seconds
const POINTS = [100, 80, 65, 50, 40, 30, 25, 20, 10]; // points for each duration
const SCORE_FACTORS = { both: 1, title: 0.5, artist: 0.5, miss: 0 };
const REPOSITION_PENALTY = 0.25; // each "New position" before the reveal removes 25% of the round's worth
const SCORE_LABELS ={ both: 'Got both', title: 'Song only', artist: 'Artist only', miss: 'Missed' };

// Spotify rejects "localhost" redirect URIs; always use the loopback IP.
if (location.hostname === 'localhost') {
  location.replace(location.href.replace('//localhost', '//127.0.0.1'));
}

/* ===================== Small helpers ===================== */
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtDur = (s) => `${s}s`;

const store = {
  get(k) {
    try { return JSON.parse(localStorage.getItem('sg_' + k)); } catch { return null; }
  },
  set(k, v) { localStorage.setItem('sg_' + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem('sg_' + k); },
};

function setStatus(msg, isError = false) {
  const el = $('status');
  el.textContent = msg || '';
  el.classList.toggle('error', isError);
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ===================== Auth (Authorization Code + PKCE, no client secret) ===================== */
function randomString(len) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

async function sha256Base64Url(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function login() {
  const verifier = randomString(64);
  const state = randomString(16);
  store.set('verifier', verifier);
  store.set('state', state);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    scope: SCOPES.join(' '),
    redirect_uri: REDIRECT_URI,
    code_challenge_method: 'S256',
    code_challenge: await sha256Base64Url(verifier),
    state,
  });
  location.assign(`https://accounts.spotify.com/authorize?${params}`);
}

function logout() {
  store.del('token');
  if (player) player.disconnect();
  location.replace(REDIRECT_URI);
}

async function tokenRequest(body) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.error || `Token request failed (${res.status})`);
  const prev = store.get('token') || {};
  const token = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || prev.refresh_token,
    expires_at: Date.now() + data.expires_in * 1000,
  };
  store.set('token', token);
  return token;
}

/** Handles the ?code=... redirect from Spotify. Returns true if we were mid-login. */
async function handleAuthRedirect() {
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return false;
  history.replaceState(null, '', REDIRECT_URI);

  if (params.get('error')) throw new Error(`Spotify login was cancelled or failed: ${params.get('error')}`);
  if (params.get('state') !== store.get('state')) throw new Error('Login state mismatch. Please try again.');

  await tokenRequest({
    grant_type: 'authorization_code',
    code: params.get('code'),
    redirect_uri: REDIRECT_URI,
    code_verifier: store.get('verifier'),
  });
  store.del('verifier');
  store.del('state');
  return true;
}

let refreshing = null;
async function getToken(forceRefresh = false) {
  const token = store.get('token');
  if (!token) return null;
  if (!forceRefresh && token.expires_at - 60_000 > Date.now()) return token.access_token;
  if (!token.refresh_token) return null;
  refreshing ??= tokenRequest({ grant_type: 'refresh_token', refresh_token: token.refresh_token })
    .finally(() => (refreshing = null));
  try {
    return (await refreshing).access_token;
  } catch {
    store.del('token');
    return null;
  }
}

/* ===================== Web API ===================== */
async function api(path, options = {}, retried = false) {
  const token = await getToken();
  if (!token) throw Object.assign(new Error('Not logged in'), { status: 401 });
  const url = path.startsWith('http') ? path : API + path;
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });

  if (res.status === 401 && !retried) {
    await getToken(true);
    return api(path, options, true);
  }
  if (res.status === 429 && !retried) {
    const wait = Number(res.headers.get('Retry-After') || 1);
    await sleep(Math.min(wait, 10) * 1000);
    return api(path, options, true);
  }

  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const msg = data?.error?.message || `Spotify API error ${res.status}`;
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return data;
}

async function fetchAllPages(firstPath) {
  const items = [];
  let next = firstPath;
  while (next) {
    const page = await api(next);
    items.push(...(page.items || []));
    next = page.next;
  }
  return items;
}

async function fetchPlaylists() {
  const items = await fetchAllPages('/me/playlists?limit=50');
  return items.filter(Boolean);
}

async function fetchPlaylistTracks(playlistId) {
  // Spotify has renamed /tracks -> /items for playlists; try the new one, fall back to the old.
  let entries;
  try {
    entries = await fetchAllPages(`/playlists/${playlistId}/items?limit=50&market=from_token`);
  } catch (e) {
    if (e.status !== 404 && e.status !== 400) throw e;
    entries = await fetchAllPages(`/playlists/${playlistId}/tracks?limit=50&market=from_token`);
  }

  const seen = new Set();
  const tracks = [];
  for (const entry of entries) {
    const t = entry?.item ?? entry?.track;
    if (!t || t.type !== 'track' || t.is_local || !t.uri || t.is_playable === false) continue;
    if (seen.has(t.uri)) continue;
    seen.add(t.uri);
    tracks.push({
      uri: t.uri,
      id: t.id,
      name: t.name,
      artists: (t.artists || []).map((a) => a.name).join(', '),
      artistList: (t.artists || []).map((a) => a.name),
      album: t.album?.name || '',
      image: t.album?.images?.[0]?.url || '',
      durationMs: t.duration_ms || 0,
    });
  }
  return tracks;
}

/* ===================== Web Playback SDK ===================== */
let player = null;
let deviceId = null;
let lastState = null;
const stateWaiters = new Set();
let readyWaiters = [];

/**
 * Audio is only allowed while we are deliberately cueing (muted), playing a clip, or after
 * the answer has been revealed. Any other playback is stopped immediately by the watchdog.
 */
let audioWindow = false;
function audioAllowed() {
  return audioWindow || !!game.round?.revealed;
}

let watchdogBusy = false;
async function watchdog(state) {
  if (watchdogBusy || state.paused || audioAllowed()) return;
  watchdogBusy = true;
  console.warn('[SongGuess] Unexpected playback detected, stopping it.');
  try { await stopPlayback(); } finally { watchdogBusy = false; }
}

function onPlayerState(state) {
  lastState = state;
  if (!state) return;
  for (const w of [...stateWaiters]) {
    if (w.pred(state)) {
      stateWaiters.delete(w);
      w.resolve(state);
    }
  }
  watchdog(state);
}

/** Resolves with the next player state that matches `pred` (or rejects on timeout). */
function waitForState(pred, timeoutMs) {
  return new Promise((resolve, reject) => {
    const w = { pred, resolve };
    stateWaiters.add(w);
    setTimeout(() => {
      if (stateWaiters.delete(w)) reject(new Error('timeout'));
    }, timeoutMs);
  });
}

function matchesTrack(state, track) {
  const cur = state.track_window?.current_track;
  if (!cur) return false;
  return cur.uri === track.uri || cur.id === track.id || cur.linked_from?.uri === track.uri;
}

async function initPlayer() {
  await sdkReady;
  return new Promise((resolve, reject) => {
    player = new Spotify.Player({
      name: 'SongGuess',
      getOAuthToken: (cb) => getToken().then((t) => cb(t)),
      volume: userVolume(),
    });

    player.addListener('ready', ({ device_id }) => {
      console.log('[SongGuess] Player ready, device', device_id);
      deviceId = device_id;
      readyWaiters.forEach((r) => r());
      readyWaiters = [];
      resolve();
      render();
    });
    player.addListener('not_ready', ({ device_id }) => {
      console.warn('[SongGuess] Player went offline, device', device_id);
      if (deviceId === device_id) deviceId = null;
      render();
    });
    player.addListener('initialization_error', ({ message }) => reject(new Error(`Player failed to start: ${message}`)));
    player.addListener('authentication_error', ({ message }) => reject(new Error(`Spotify auth error: ${message}. Try logging out and back in.`)));
    player.addListener('account_error', () => reject(new Error('Spotify Premium is required for in-browser playback.')));
    player.addListener('playback_error', ({ message }) => console.warn('[SongGuess] Playback error:', message));
    player.addListener('player_state_changed', onPlayerState);

    player.connect().then((ok) => {
      if (!ok) reject(new Error('Could not connect the Spotify player.'));
    });
  });
}

/** Drops and re-creates the in-browser Spotify device (fixes "Device not found"). */
async function reconnectPlayer() {
  console.warn('[SongGuess] Reconnecting player…');
  setStatus('Reconnecting to Spotify…');
  deviceId = null;
  player.disconnect();
  await sleep(500);
  const ready = new Promise((resolve, reject) => {
    readyWaiters.push(resolve);
    setTimeout(() => reject(new Error('The Spotify player did not reconnect. Please reload the page.')), 10_000);
  });
  await player.connect();
  await ready;
}

async function transferToBrowser() {
  await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [deviceId], play: false }) })
    .catch((e) => console.warn('[SongGuess] Transfer failed:', e.message));
  await sleep(1000);
}

async function startOnDevice(uri, positionMs) {
  const body = JSON.stringify({ uris: [uri], position_ms: positionMs });
  if (!deviceId) await reconnectPlayer();
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await api(`/me/player/play?device_id=${deviceId}`, { method: 'PUT', body });
      return;
    } catch (e) {
      if (e.status !== 404) throw e;
      console.warn(`[SongGuess] Device not found (attempt ${attempt}).`);
      if (attempt >= 2) await reconnectPlayer();
      await transferToBrowser();
    }
  }
  throw new Error('Spotify could not find the in-browser player. Please reload the page.');
}

/** Pauses via the SDK, and falls back to the Web API if the SDK did not take effect. */
async function stopPlayback() {
  try { await player.pause(); } catch {}
  await sleep(300);
  if (!lastState || !lastState.paused) {
    const q = deviceId ? `?device_id=${deviceId}` : '';
    await api(`/me/player/pause${q}`, { method: 'PUT' }).catch(() => {});
  }
}

function userVolume() {
  return Number($('volume').value) / 100;
}

/** Loads a track into the player, paused and cued at startMs, without the user hearing it. */
async function cueTrack(track, startMs) {
  await player.setVolume(0);
  audioWindow = true;
  try {
    const playing = waitForState((s) => !s.paused && matchesTrack(s, track), 8000);
    playing.catch(() => {}); // avoid an unhandled rejection if startOnDevice throws first
    await startOnDevice(track.uri, startMs);
    await playing.catch(() => {
      if (!lastState || lastState.paused) throw new Error('Spotify did not start the track. Try New song again.');
    });
    audioWindow = false;
    await stopPlayback();
    await player.seek(startMs);
  } catch (e) {
    audioWindow = false;
    await stopPlayback(); // never leave a song playing after a failed cue
    throw e;
  } finally {
    audioWindow = false;
    await player.setVolume(userVolume());
  }
}

/* ===================== Game state ===================== */
const game = {
  playlist: null,
  tracks: [],
  deck: [],
  round: null, // { track, startMs, maxIdx, plays, revealed, scored }
  busy: false,
  score: 0,
  rounds: 0,
  streak: 0,
  bestStreak: 0,
  history: [],
};

function leadInSeconds() {
  return Math.round(Number($('leadin-slider').value) * 10) / 10;
}

function sliderIdx() {
  return Number($('duration-slider').value);
}

function nextTrackFromDeck() {
  if (game.deck.length === 0) {
    game.deck = shuffle(game.tracks);
    if (game.rounds > 0) setStatus('You have heard every song in this playlist. Reshuffling.');
  }
  return game.deck.pop();
}

async function newRound() {
  if (game.busy || !game.tracks.length) return;
  game.busy = true;
  window.Party?.onRoundEnding(); // bank party points for the song that just finished
  game.round = null; // also closes the "revealed" audio window for the previous song
  render();
  partyNotify();
  await stopPlayback();

  const track = nextTrackFromDeck();
  // Each song gets one random spot that stays put until "New random spot" is pressed.
  const randomMs = randomStartMs(track);
  const mode = $('random-start').checked ? 'random' : 'start';
  const startMs = mode === 'random' ? randomMs : 0;

  setStatus('Cueing up a mystery song…');
  try {
    await cueTrack(track, startMs);
    game.round = {
      track, startMs, randomMs, mode, heard: [], maxIdx: -1, plays: 0,
      revealed: false, scored: false, fullPlay: false, clipPlaying: false,
    };
    window.Party?.onRoundReady();
    setStatus('Ready! Pick a clip length and press Play.');
  } catch (e) {
    console.error('[SongGuess] Cue failed:', e);
    setStatus(e.message, true);
  } finally {
    game.busy = false;
    render();
    partyNotify();
  }
}

/** Tells connected party phones that something changed (no-op in solo mode). */
function partyNotify() {
  window.Party?.broadcast();
}

async function playClip() {
  const round = game.round;
  if (game.busy || !round) return;

  const idx = sliderIdx();
  const seconds = DURATIONS[idx];
  // Clips played after the reveal are free: they don't change what the round is worth.
  if (!round.revealed) {
    round.maxIdx = Math.max(round.maxIdx, idx);
    round.plays++;
    if (!round.heard.includes(round.startMs)) round.heard.push(round.startMs);
  }
  game.busy = true;
  round.clipPlaying = true;
  render();
  partyNotify(); // phones now see the clip length they'd lock in at

  $('card').classList.add('playing');
  try {
    if (round.fullPlay) {
      round.fullPlay = false;
      await stopPlayback();
    }
    await player.seek(round.startMs);
    audioWindow = true;
    const started = waitForState((s) => !s.paused, 1500).catch(() => {});
    await player.resume();
    await started;
    // The lead-in buffer is free extra time, to make up for silence at the start of a song.
    const total = seconds + leadInSeconds();
    animateProgress(total);
    await sleep(total * 1000);
  } catch (e) {
    setStatus(`Playback problem: ${e.message}`, true);
  } finally {
    audioWindow = false;
    await stopPlayback();
    await player.seek(round.startMs).catch(() => {});
    $('card').classList.remove('playing');
    round.clipPlaying = false;
    game.busy = false;
    render();
  }
}

/** After the reveal: play the rest of the song from the clip's start point (or pause it). */
async function toggleFullSong() {
  const round = game.round;
  if (game.busy || !round?.revealed) return;
  game.busy = true;
  try {
    if (round.fullPlay) {
      round.fullPlay = false;
      await stopPlayback();
    } else {
      round.fullPlay = true;
      await player.seek(round.startMs);
      await player.resume();
    }
  } catch (e) {
    setStatus(`Playback problem: ${e.message}`, true);
  } finally {
    game.busy = false;
    render();
  }
}

function randomStartMs(track, avoidMs = null) {
  const maxStart = Math.max(0, track.durationMs - 20_000);
  if (maxStart === 0) return 0;
  // Try to land at least 15s away from the current point so it's actually a different part.
  for (let i = 0; i < 10; i++) {
    const ms = Math.floor(Math.random() * maxStart);
    if (avoidMs == null || Math.abs(ms - avoidMs) > 15_000) return ms;
  }
  return Math.floor(Math.random() * maxStart);
}

const fmtTime = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** Points the clip at the beginning or at this song's saved random spot. */
async function moveClipTo(round, mode, newRandom = false) {
  if (round.fullPlay) {
    round.fullPlay = false;
    await stopPlayback();
  }
  if (newRandom) round.randomMs = randomStartMs(round.track, round.randomMs);
  round.mode = mode;
  round.startMs = mode === 'random' ? round.randomMs : 0;
  await player.seek(round.startMs);
}

async function changeStartPoint(mode, newRandom = false) {
  const round = game.round;
  if (game.busy || !round) return;
  if (!newRandom && round.mode === mode) return;
  game.busy = true;
  render();
  try {
    await moveClipTo(round, mode, newRandom);
    const where = mode === 'random' ? `the random spot (${fmtTime(round.startMs)})` : 'the beginning';
    const willCost = !round.revealed && !round.scored && round.heard.length > 0 && !round.heard.includes(round.startMs);
    setStatus(`Clip now starts at ${where}.`
      + (willCost ? ` Playing a new spot costs ${REPOSITION_PENALTY * 100}% of this round's points.` : ''));
  } catch (e) {
    setStatus(`Couldn't move the clip: ${e.message}`, true);
  } finally {
    game.busy = false;
    render();
  }
}

/** Every extra spot in the song you play before the reveal costs REPOSITION_PENALTY. */
function extraSpots(round) {
  return Math.max(0, (round?.heard?.length || 0) - 1);
}

function repositionMultiplier(round) {
  return (1 - REPOSITION_PENALTY) ** extraSpots(round);
}

function animateProgress(seconds) {
  const fill = $('progress-fill');
  fill.style.transition = 'none';
  fill.style.width = '0%';
  void fill.offsetWidth; // force reflow so the transition restarts
  fill.style.transition = `width ${seconds}s linear`;
  fill.style.width = '100%';
  setTimeout(() => {
    fill.style.transition = 'none';
    fill.style.width = '0%';
  }, seconds * 1000 + 300);
}

function reveal() {
  const round = game.round;
  if (!round || round.revealed) return;
  round.revealed = true;
  render();
  partyNotify();
}

function roundWorth(round) {
  return round && round.maxIdx >= 0 ? Math.round(POINTS[round.maxIdx] * repositionMultiplier(round)) : 0;
}

function scoreRound(kind) {
  const round = game.round;
  if (!round || round.scored || round.plays === 0 || game.busy || window.Party?.on) return;
  const pts = Math.round(roundWorth(round) * SCORE_FACTORS[kind]);

  round.scored = true;
  round.revealed = true;
  game.score += pts;
  game.rounds++;
  game.streak = pts > 0 ? game.streak + 1 : 0;
  game.bestStreak = Math.max(game.bestStreak, game.streak);
  game.history.unshift({
    name: round.track.name,
    artists: round.track.artists,
    duration: DURATIONS[round.maxIdx],
    label: SCORE_LABELS[kind],
    repositions: extraSpots(round),
    pts,
  });
  saveScore();

  const total = $('score-total');
  total.classList.remove('bump');
  void total.offsetWidth;
  total.classList.add('bump');

  setStatus(pts > 0 ? `+${pts} points! Press New song for the next round.` : 'No points this time. Press New song for the next round.');
  render();
}

function resetScore() {
  if (!confirm('Reset your score and history?')) return;
  Object.assign(game, { score: 0, rounds: 0, streak: 0, bestStreak: 0, history: [] });
  saveScore();
  render();
}

function saveScore() {
  const { score, rounds, streak, bestStreak, history } = game;
  store.set('score', { score, rounds, streak, bestStreak, history: history.slice(0, 100) });
}

function loadScore() {
  const s = store.get('score');
  if (s) Object.assign(game, s);
}

/* ===================== Playlists ===================== */
async function populatePlaylists() {
  const select = $('playlist-select');
  try {
    const playlists = await fetchPlaylists();
    select.innerHTML = '';
    if (!playlists.length) {
      select.append(new Option('No playlists found on your account', ''));
      return;
    }
    for (const p of playlists) {
      const count = p.tracks?.total ?? p.items?.total;
      const label = count != null ? `${p.name} (${count})` : p.name;
      select.append(new Option(label, p.id));
    }
    const last = store.get('playlist');
    if (last && playlists.some((p) => p.id === last)) select.value = last;
    select.disabled = false;
    $('load-playlist-btn').disabled = false;
    setStatus('Choose a playlist and press "Use playlist".');
  } catch (e) {
    setStatus(`Couldn't load playlists: ${e.message}`, true);
  }
}

async function usePlaylist() {
  const select = $('playlist-select');
  const id = select.value;
  if (!id || game.busy) return;
  game.busy = true;
  render();
  setStatus('Loading songs…');
  try {
    const tracks = await fetchPlaylistTracks(id);
    if (tracks.length === 0) throw new Error('That playlist has no playable songs.');
    game.playlist = { id, name: select.selectedOptions[0].textContent };
    game.tracks = tracks;
    game.deck = shuffle(tracks);
    store.set('playlist', id);
    setStatus(`Loaded ${tracks.length} songs.`);
  } catch (e) {
    const hint = e.status === 403 ? ' (Spotify may block apps in development mode from reading playlists you do not own. Try one of your own playlists.)' : '';
    setStatus(`Couldn't load that playlist: ${e.message}${hint}`, true);
    game.busy = false;
    render();
    return;
  }
  game.busy = false;
  await newRound();
}

/* ===================== Rendering ===================== */
function buildTicks() {
  const ticks = $('ticks');
  ticks.innerHTML = '';
  DURATIONS.forEach((d) => {
    const s = document.createElement('span');
    s.textContent = d;
    ticks.append(s);
  });
}

function render() {
  const round = game.round;
  const idx = sliderIdx();

  // Slider readout
  $('duration-label').textContent = fmtDur(DURATIONS[idx]);
  $('duration-points').textContent = POINTS[idx];
  const lead = leadInSeconds();
  $('leadin-label').textContent = lead ? `+${lead.toFixed(1)}s` : 'Off';
  [...$('ticks').children].forEach((el, i) => el.classList.toggle('active', i === idx));

  // Card
  const revealed = !!round?.revealed;
  $('card').classList.toggle('revealed', revealed);
  $('track-title').textContent = revealed ? round.track.name : 'Song hidden';
  $('track-artist').textContent = revealed ? round.track.artists : 'Artist hidden';
  const img = $('art-img');
  if (revealed && round.track.image) {
    img.src = round.track.image;
    img.alt = `${round.track.album} cover`;
    img.hidden = false;
    $('art-placeholder').hidden = true;
  } else {
    img.hidden = true;
    img.removeAttribute('src');
    $('art-placeholder').hidden = false;
  }

  let info;
  if (!game.tracks.length) info = 'Choose a playlist to begin.';
  else if (!round) info = `${game.playlist?.name ?? ''}`;
  else if (round.plays === 0) info = 'Not played yet.';
  else info = `Played ${round.plays}× · longest clip ${fmtDur(DURATIONS[round.maxIdx])} · worth ${roundWorth(round)} pts`;
  if (extraSpots(round)) info += ` · ${extraSpots(round)} extra spot${extraSpots(round) > 1 ? 's' : ''} (−${Math.round((1 - repositionMultiplier(round)) * 100)}%)`;
  if (round?.revealed && round.track.album) info += ` · ${round.track.album}`;
  $('round-info').textContent = info;

  // Controls
  const ready = !!round && !game.busy;
  const playBtn = $('play-btn');
  playBtn.disabled = !ready;
  playBtn.textContent = round?.clipPlaying ? '♪ Playing…' : `▶ Play clip (${fmtDur(DURATIONS[idx])})`;

  const fullBtn = $('full-btn');
  fullBtn.hidden = !revealed;
  fullBtn.disabled = !ready;
  fullBtn.textContent = round?.fullPlay ? '⏸ Pause full song' : '▶ Play full song from clip';

  // Start-point controls
  const mode = round?.mode ?? ($('random-start').checked ? 'random' : 'start');
  $('mode-start-btn').classList.toggle('active', mode === 'start');
  $('mode-random-btn').classList.toggle('active', mode === 'random');
  $('mode-start-btn').disabled = !ready;
  $('mode-random-btn').disabled = !ready;
  $('mode-random-btn').textContent = round ? `🎲 Random spot (${fmtTime(round.randomMs)})` : '🎲 Random spot';
  $('position-btn').disabled = !ready;
  $('spot-hint').textContent = round && !round.revealed && !round.scored
    ? `Each extra spot you play before the reveal costs ${REPOSITION_PENALTY * 100}% of the round's points.`
    : '';

  $('reveal-btn').disabled = !ready || round.revealed;
  $('next-btn').disabled = game.busy || !game.tracks.length;
  $('load-playlist-btn').disabled = game.busy || !deviceId || $('playlist-select').disabled;

  const canScore = ready && round.plays > 0 && !round.scored;
  document.querySelectorAll('.score-btn').forEach((b) => {
    b.disabled = !canScore;
    const pts = Math.round(roundWorth(round) * SCORE_FACTORS[b.dataset.score]);
    b.querySelector('small').textContent = canScore ? `+${pts}` : `${SCORE_FACTORS[b.dataset.score] * 100}%`;
  });

  // Scoreboard
  $('score-total').textContent = game.score;
  $('stat-rounds').textContent = game.rounds;
  $('stat-streak').textContent = game.streak;
  $('stat-best').textContent = game.bestStreak;

  const list = $('history');
  list.innerHTML = '';
  for (const h of game.history.slice(0, 50)) {
    const li = document.createElement('li');
    const left = document.createElement('div');
    left.className = 'h-track';
    left.textContent = `${h.name} — ${h.artists}`;
    const sub = document.createElement('div');
    sub.className = 'h-sub';
    sub.textContent = `${h.label} · ${fmtDur(h.duration)}`
      + (h.repositions ? ` · ${h.repositions} extra spot${h.repositions > 1 ? 's' : ''}` : '');
    left.append(sub);
    const pts = document.createElement('div');
    pts.className = 'h-pts ' + (h.pts > 0 ? 'pos' : 'zero');
    pts.textContent = h.pts > 0 ? `+${h.pts}` : '0';
    li.append(left, pts);
    list.append(li);
  }

  window.Party?.render();
}

/* ===================== Wiring ===================== */
function bindEvents() {
  $('login-btn').addEventListener('click', login);
  $('logout-btn').addEventListener('click', logout);
  $('load-playlist-btn').addEventListener('click', () => {
    // activateElement unlocks audio on browsers with strict autoplay rules; must run in a click.
    player?.activateElement?.();
    usePlaylist();
  });
  $('play-btn').addEventListener('click', () => {
    player?.activateElement?.();
    playClip();
  });
  $('reveal-btn').addEventListener('click', reveal);
  $('full-btn').addEventListener('click', toggleFullSong);
  $('mode-start-btn').addEventListener('click', () => changeStartPoint('start'));
  $('mode-random-btn').addEventListener('click', () => changeStartPoint('random'));
  $('position-btn').addEventListener('click', () => changeStartPoint('random', true));
  $('next-btn').addEventListener('click', async () => {
    if (game.round && !game.round.scored && game.round.plays > 0) {
      const msg = window.Party?.on ? "Skip this song? Guesses for it won't count." : 'Skip this song without scoring it?';
      if (!(window.Party?.on && game.round.revealed) && !confirm(msg)) return;
    }
    newRound();
  });
  document.querySelectorAll('.score-btn').forEach((b) =>
    b.addEventListener('click', () => scoreRound(b.dataset.score)),
  );
  $('duration-slider').addEventListener('input', render);
  $('volume').addEventListener('input', () => {
    store.set('volume', $('volume').value);
    if (player && !game.busy) player.setVolume(userVolume());
  });
  $('random-start').addEventListener('change', () => store.set('randomStart', $('random-start').checked));
  $('leadin-slider').addEventListener('input', () => {
    store.set('leadIn', $('leadin-slider').value);
    render();
  });
  $('reset-btn').addEventListener('click', resetScore);

  document.addEventListener('keydown', (e) => {
    if ($('game-view').hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'SELECT' || tag === 'TEXTAREA' || (tag === 'INPUT' && document.activeElement.type !== 'range')) return;
    const keys = {
      ' ': () => $('play-btn').click(),
      r: () => reveal(),
      f: () => toggleFullSong(),
      b: () => changeStartPoint('start'),
      d: () => changeStartPoint('random'),
      p: () => changeStartPoint('random', true),
      n: () => $('next-btn').click(),
      1: () => scoreRound('both'),
      2: () => scoreRound('title'),
      3: () => scoreRound('artist'),
      4: () => scoreRound('miss'),
    };
    const fn = keys[e.key.toLowerCase()];
    if (fn) {
      e.preventDefault();
      fn();
    }
  });
}

function restoreSettings() {
  const leadIn = store.get('leadIn');
  if (leadIn != null) $('leadin-slider').value = leadIn;
  const vol = store.get('volume');
  if (vol != null) $('volume').value = vol;
  const randomStart = store.get('randomStart');
  $('random-start').checked = randomStart == null ? true : randomStart; // Random spot is the default
}

async function main() {
  $('redirect-uri').textContent = REDIRECT_URI;
  buildTicks();
  restoreSettings();
  loadScore();
  bindEvents();
  render();

  if (!CLIENT_ID) {
    $('login-view').hidden = false;
    setStatus('Missing clientId in config.js', true);
    return;
  }

  try {
    await handleAuthRedirect();
  } catch (e) {
    $('login-view').hidden = false;
    alert(e.message);
    return;
  }

  if (!(await getToken())) {
    $('login-view').hidden = false;
    return;
  }

  $('game-view').hidden = false;
  $('user-box').hidden = false;

  try {
    const me = await api('/me');
    $('user-name').textContent = me.display_name || me.id;
  } catch (e) {
    if (e.status === 401) return logout();
    setStatus(`Couldn't read your Spotify profile: ${e.message}`, true);
  }

  setStatus('Connecting to Spotify…');
  const playerReady = initPlayer().catch((e) => {
    setStatus(e.message, true);
    throw e;
  });
  await populatePlaylists();
  try {
    await playerReady;
    if (!$('status').classList.contains('error')) setStatus('Choose a playlist and press "Use playlist".');
  } catch {
    // initPlayer already reported the error; buttons stay disabled because deviceId is null.
  }
}

main();
