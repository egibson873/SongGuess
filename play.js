'use strict';
// Party mode, phone side. Connects to the host's browser tab by room code and sends locked-in guesses.

const PEER_PREFIX = 'songguess-v1-';
const ROOM_RE = /^[A-Z]{4}$/;
const VERDICT_ICON = { correct: '✅', close: '❓', wrong: '❌' };
const VERDICT_TEXT = { correct: 'Correct', close: 'Close (half points)', wrong: 'Wrong' };
const FIELDS = ['title', 'artist'];

const $ = (id) => document.getElementById(id);
const ls = {
  get(k) { try { return JSON.parse(localStorage.getItem('sgp_' + k)); } catch { return null; } },
  set(k, v) { localStorage.setItem('sgp_' + k, JSON.stringify(v)); },
};

function makeId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const me = {
  id: ls.get('id') || makeId(),
  name: ls.get('name') || '',
  room: '',
};
ls.set('id', me.id);

let peer = null;
let conn = null;
let wantConnected = false;
let joinedOnce = false;
let reconnectTimer = null;
let state = null;
let seenRoundId = null;
const pending = { title: false, artist: false };

/* ---------- connection ---------- */
function setConn(kind) {
  const el = $('conn');
  el.hidden = false;
  el.className = `conn ${kind}`;
  el.textContent = { online: '● Connected', connecting: 'Connecting…', reconnecting: 'Reconnecting…', offline: 'Offline' }[kind];
}

function scheduleReconnect() {
  if (!wantConnected) return;
  clearTimeout(reconnectTimer);
  setConn('reconnecting');
  reconnectTimer = setTimeout(connect, 3000);
}

function connect() {
  clearTimeout(reconnectTimer);
  if (!wantConnected) return;
  if (typeof Peer === 'undefined') {
    $('join-error').textContent = 'Could not load the connection library. Check your internet connection and reload.';
    return;
  }
  setConn(joinedOnce ? 'reconnecting' : 'connecting');

  if (peer && !peer.destroyed && !peer.disconnected && peer.open) {
    openConnection();
    return;
  }
  if (peer && !peer.destroyed) peer.destroy();
  peer = new Peer({ debug: 1 });
  peer.on('open', openConnection);
  peer.on('disconnected', () => scheduleReconnect());
  peer.on('error', (err) => {
    console.warn('[Player] peer error', err.type, err);
    if (err.type === 'peer-unavailable' && !joinedOnce) {
      wantConnected = false;
      showJoin(`Can't find room ${me.room}. Check the code, and that the host has Party mode turned on.`);
      return;
    }
    scheduleReconnect();
  });
}

function openConnection() {
  if (conn) try { conn.close(); } catch {}
  const c = peer.connect(PEER_PREFIX + me.room, { reliable: true });
  conn = c;
  c.on('open', () => {
    if (conn !== c) return;
    joinedOnce = true;
    setConn('online');
    c.send({ t: 'hello', playerId: me.id, name: me.name });
    showPlay();
  });
  c.on('data', onState);
  c.on('close', () => {
    if (conn === c) scheduleReconnect();
  });
  c.on('error', (e) => console.warn('[Player] connection error', e));
  setTimeout(() => {
    if (conn === c && !c.open) scheduleReconnect();
  }, 10_000);
}

function disconnect() {
  wantConnected = false;
  clearTimeout(reconnectTimer);
  if (conn) try { conn.close(); } catch {}
  if (peer && !peer.destroyed) peer.destroy();
  conn = null;
  peer = null;
}

document.addEventListener('visibilitychange', () => {
  // Phones drop connections while asleep; reconnect as soon as the page is visible again.
  if (document.visibilityState === 'visible' && wantConnected && !conn?.open) connect();
});

/* ---------- join / leave ---------- */
function showJoin(error = '') {
  $('join-view').hidden = false;
  $('play-view').hidden = true;
  $('join-error').textContent = error;
  $('conn').hidden = true;
}

function showPlay() {
  $('join-view').hidden = true;
  $('play-view').hidden = false;
}

function join() {
  const room = $('room-input').value.trim().toUpperCase();
  const name = $('name-input').value.trim().slice(0, 20);
  if (!ROOM_RE.test(room)) return showJoin('Enter the 4-letter room code shown on the host screen.');
  if (!name) return showJoin('Enter your name.');
  me.room = room;
  me.name = name;
  ls.set('name', name);
  ls.set('room', room);
  history.replaceState(null, '', `?room=${room}`);
  $('join-error').textContent = '';
  joinedOnce = false;
  wantConnected = true;
  connect();
}

function leave() {
  if (!confirm('Leave the game? You can rejoin with the same name and keep your score.')) return;
  disconnect();
  state = null;
  ls.set('room', null);
  showJoin();
}

/* ---------- game ---------- */
function onState(msg) {
  if (!msg || msg.t !== 'state') return;
  state = msg;
  pending.title = pending.artist = false;
  if (msg.roundId !== seenRoundId) {
    seenRoundId = msg.roundId;
    $('title-input').value = '';
    $('artist-input').value = '';
  }
  render();
}

function lock(field) {
  const input = $(`${field}-input`);
  const text = input.value.trim();
  if (!text) {
    input.focus();
    return;
  }
  if (!conn?.open || !state?.canLock || pending[field]) return;
  pending[field] = true;
  conn.send({ t: 'lock', field, text, roundId: state.roundId });
  render();
  // Move on to the other answer if it's still open.
  const other = field === 'title' ? 'artist' : 'title';
  if (!state.you[other] && !pending[other]) $(`${other}-input`).focus();
  else input.blur();
}

function render() {
  if (!state) return;
  const s = state;
  const you = s.you;

  $('me-name').textContent = you.name || me.name;
  $('me-total').textContent = you.total;
  $('me-rank').textContent = s.players > 1 && you.rank ? `#${you.rank} of ${s.players}` : `Room ${s.room}`;

  // Phase banner
  let title = '';
  let sub = '';
  if (s.phase === 'lobby') {
    title = 'Waiting for the host';
    sub = 'The game starts when the host picks a song.';
  } else if (s.phase === 'loading') {
    title = 'Next song coming up…';
  } else if (s.phase === 'guessing') {
    title = `Song ${s.roundNo}`;
    if (!s.canLock) sub = 'Listen for the first clip…';
    else {
      sub = `Clip so far: ${s.clipSeconds}s. Lock in now for up to ${s.worthNow} pts per answer.`;
      if (s.penaltyPct) sub += ` (−${s.penaltyPct}% for extra spots)`;
    }
  } else if (s.phase === 'revealed') {
    title = 'Answer revealed!';
  }
  $('phase-title').textContent = title;
  $('phase-sub').textContent = sub;
  $('phase-box').classList.toggle('live', s.phase === 'guessing' && s.canLock);

  // Answer entry
  $('answers').hidden = s.phase !== 'guessing';
  for (const f of FIELDS) {
    const locked = you[f];
    $(`${f}-entry`).hidden = !!locked;
    $(`${f}-locked`).hidden = !locked;
    if (locked) $(`${f}-locked`).textContent = `🔒 "${locked.text}" · locked at ${locked.seconds}s`;
    $(`${f}-input`).disabled = !s.canLock || pending[f];
    $(`${f}-lock`).disabled = !s.canLock || pending[f];
    $(`${f}-lock`).textContent = pending[f] ? 'Locking…' : '🔒 Lock';
  }

  // Reveal
  const rc = $('reveal-card');
  rc.hidden = s.phase !== 'revealed' || !s.answer;
  if (!rc.hidden) {
    $('rc-img').src = s.answer.image || '';
    $('rc-img').hidden = !s.answer.image;
    $('rc-title').textContent = s.answer.name;
    $('rc-artist').textContent = s.answer.artists;
    const list = $('rc-results');
    list.innerHTML = '';
    for (const f of FIELDS) {
      const li = document.createElement('li');
      const label = f === 'title' ? 'Song' : 'Artist';
      const g = you[f];
      li.textContent = g
        ? `${VERDICT_ICON[g.verdict]} ${label}: "${g.text}" at ${g.seconds}s · ${VERDICT_TEXT[g.verdict]} · +${g.points}`
        : `➖ ${label}: no answer`;
      list.append(li);
    }
    $('rc-points').textContent = `+${you.roundPoints || 0} this round`;
  }

  // Leaderboard
  const lb = $('phone-leaderboard');
  lb.innerHTML = '';
  for (const p of s.leaderboard) {
    const li = document.createElement('li');
    if (p.me) li.classList.add('me');
    if (!p.connected) li.classList.add('offline');
    const name = document.createElement('span');
    name.className = 'lb-name';
    name.textContent = p.name;
    const locks = document.createElement('span');
    locks.className = 'lb-locks';
    if (s.phase === 'guessing') locks.textContent = (p.title ? '🔒' : '·') + (p.artist ? '🔒' : '·');
    const total = document.createElement('span');
    total.className = 'lb-total';
    total.textContent = p.total;
    li.append(name, locks, total);
    lb.append(li);
  }
}

/* ---------- wiring ---------- */
$('join-btn').addEventListener('click', join);
$('leave-btn').addEventListener('click', leave);
for (const id of ['room-input', 'name-input']) {
  $(id).addEventListener('keydown', (e) => e.key === 'Enter' && join());
}
$('room-input').addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '');
});
for (const f of FIELDS) {
  $(`${f}-lock`).addEventListener('click', () => lock(f));
  $(`${f}-input`).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      lock(f);
    }
  });
}

// Prefill from the link (QR code) and saved details; rejoin automatically after a refresh.
const urlRoom = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
$('room-input').value = urlRoom || ls.get('room') || '';
$('name-input').value = me.name;
if (me.name && ROOM_RE.test($('room-input').value) && (!urlRoom || urlRoom === ls.get('room'))) join();
else if (urlRoom) $('name-input').focus();
