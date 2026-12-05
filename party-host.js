'use strict';
// Party mode, host side. Phones connect straight to this browser tab with PeerJS (WebRTC);
// the public PeerJS server is only used so the phones can find this tab by its room code.
// Uses globals from app.js: game, POINTS, DURATIONS, repositionMultiplier, fmtDur, $, store, setStatus, render.

(function () {
  const ROOM_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // no I/L/O to avoid mix-ups
  const PEER_PREFIX = 'songguess-v1-';
  const VERDICT_FACTOR = { correct: 1, close: 0.5, wrong: 0 };
  const VERDICT_ICON = { correct: '✅', close: '❓', wrong: '❌' };
  const NEXT_VERDICT = { correct: 'close', close: 'wrong', wrong: 'correct' };
  const PART_SHARE = 0.5; // song and artist are each worth half the clip's points

  const party = {
    on: false,
    room: null,
    peer: null,
    online: false,
    conns: new Map(), // playerId -> DataConnection
    players: {}, // playerId -> { id, name, total }
    guesses: {}, // playerId -> { title?: Lock, artist?: Lock } for the current song
    roundId: 0,
    roundNo: 0,
    retryTimer: null,
    qrFor: null,
  };
  // Lock = { text, idx, mult, auto, verdict }

  /* ---------- persistence ---------- */
  function save() {
    const players = {};
    for (const [id, p] of Object.entries(party.players)) players[id] = { id, name: p.name, total: p.total };
    store.set('party', { on: party.on, room: party.room, players, roundNo: party.roundNo });
  }

  function load() {
    const s = store.get('party');
    if (!s) return;
    party.room = s.room || null;
    party.players = s.players || {};
    party.roundNo = s.roundNo || 0;
    party.on = !!s.on;
  }

  /* ---------- scoring ---------- */
  function partPoints(lock) {
    if (!lock) return 0;
    return POINTS[lock.idx] * lock.mult * PART_SHARE * VERDICT_FACTOR[lock.verdict];
  }

  function roundPoints(playerId) {
    const g = party.guesses[playerId];
    return g ? Math.round(partPoints(g.title) + partPoints(g.artist)) : 0;
  }

  function phase() {
    if (!game.round) return game.busy && game.tracks.length ? 'loading' : 'lobby';
    return game.round.revealed ? 'revealed' : 'guessing';
  }

  /** Points one answer is worth right now if locked in (before right/wrong is applied). */
  function lockWorthNow() {
    const r = game.round;
    if (!r || r.maxIdx < 0) return 0;
    return Math.round(POINTS[r.maxIdx] * repositionMultiplier(r) * PART_SHARE);
  }

  function liveTotal(id) {
    return (party.players[id]?.total || 0) + (phase() === 'revealed' ? roundPoints(id) : 0);
  }

  function leaderboard() {
    return Object.values(party.players)
      .map((p) => ({
        id: p.id,
        name: p.name,
        total: liveTotal(p.id),
        connected: party.conns.has(p.id),
        title: !!party.guesses[p.id]?.title,
        artist: !!party.guesses[p.id]?.artist,
      }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  }

  /* ---------- round lifecycle (called from app.js) ---------- */
  function onRoundEnding() {
    if (!party.on) return;
    if (game.round?.revealed) {
      for (const id of Object.keys(party.guesses)) {
        if (party.players[id]) party.players[id].total += roundPoints(id);
      }
    }
    party.guesses = {};
    save();
  }

  function onRoundReady() {
    if (!party.on) return;
    party.roundId++;
    party.roundNo++;
    party.guesses = {};
    save();
  }

  /* ---------- messages to phones ---------- */
  function lockView(lock, revealed) {
    if (!lock) return null;
    const v = { text: lock.text, seconds: DURATIONS[lock.idx] };
    if (revealed) Object.assign(v, { verdict: lock.verdict, points: Math.round(partPoints(lock)) });
    return v;
  }

  function stateFor(id) {
    const ph = phase();
    const r = game.round;
    const revealed = ph === 'revealed';
    const g = party.guesses[id] || {};
    const board = leaderboard();
    return {
      t: 'state',
      room: party.room,
      phase: ph,
      roundId: party.roundId,
      roundNo: party.roundNo,
      canLock: ph === 'guessing' && r.maxIdx >= 0,
      clipSeconds: r && r.maxIdx >= 0 ? DURATIONS[r.maxIdx] : null,
      worthNow: lockWorthNow(),
      penaltyPct: r ? Math.round((1 - repositionMultiplier(r)) * 100) : 0,
      you: {
        name: party.players[id]?.name,
        total: liveTotal(id),
        rank: board.findIndex((p) => p.id === id) + 1,
        roundPoints: revealed ? roundPoints(id) : null,
        title: lockView(g.title, revealed),
        artist: lockView(g.artist, revealed),
      },
      answer: revealed ? { name: r.track.name, artists: r.track.artists, image: r.track.image } : null,
      leaderboard: board.map((p) => ({ name: p.name, total: p.total, connected: p.connected, title: p.title, artist: p.artist, me: p.id === id })),
      players: board.length,
    };
  }

  function send(id) {
    const conn = party.conns.get(id);
    if (conn?.open) {
      try { conn.send(stateFor(id)); } catch (e) { console.warn('[Party] send failed', e); }
    }
  }

  function broadcast() {
    if (!party.on) return;
    for (const id of party.conns.keys()) send(id);
    render();
  }

  function onMessage(conn, msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.t === 'hello') {
      const id = String(msg.playerId || '').slice(0, 64);
      const name = String(msg.name || '').trim().slice(0, 20) || 'Player';
      if (!id) return;
      const old = party.conns.get(id);
      if (old && old !== conn) old.close();
      party.conns.set(id, conn);
      conn.playerId = id;
      party.players[id] = { id, name, total: party.players[id]?.total || 0 };
      save();
      broadcast();
      return;
    }

    const id = conn.playerId;
    if (!id || !party.players[id]) return;

    if (msg.t === 'lock') {
      const field = msg.field === 'artist' ? 'artist' : msg.field === 'title' ? 'title' : null;
      const text = String(msg.text || '').trim().slice(0, 100);
      const r = game.round;
      const g = (party.guesses[id] ||= {});
      if (!field || !text || msg.roundId !== party.roundId || phase() !== 'guessing' || r.maxIdx < 0 || g[field]) {
        send(id); // resync the phone
        return;
      }
      const check = field === 'title'
        ? SongMatch.checkTitle(text, r.track.name)
        : SongMatch.checkArtist(text, r.track.artistList || r.track.artists);
      g[field] = { text, idx: r.maxIdx, mult: repositionMultiplier(r), auto: check.verdict, verdict: check.verdict };
      broadcast();
    }
  }

  /* ---------- networking ---------- */
  function newRoomCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(4));
    return Array.from(bytes, (b) => ROOM_CHARS[b % ROOM_CHARS.length]).join('');
  }

  function setOnline(online, text) {
    party.online = online;
    const el = $('net-status');
    el.textContent = text;
    el.classList.toggle('online', online);
  }

  function startPeer(attempt = 0) {
    clearTimeout(party.retryTimer);
    if (!party.on) return;
    if (typeof Peer === 'undefined') {
      setOnline(false, 'Could not load the connection library. Check your internet connection and reload.');
      return;
    }
    if (party.peer && !party.peer.destroyed) party.peer.destroy();
    setOnline(false, 'Opening room…');

    const peer = new Peer(PEER_PREFIX + party.room, { debug: 1 });
    party.peer = peer;

    peer.on('open', () => setOnline(true, '● Room open: phones can join'));
    peer.on('connection', (conn) => {
      conn.on('data', (msg) => onMessage(conn, msg));
      conn.on('close', () => {
        if (conn.playerId && party.conns.get(conn.playerId) === conn) party.conns.delete(conn.playerId);
        broadcast();
      });
      conn.on('error', (e) => console.warn('[Party] connection error', e));
    });
    peer.on('disconnected', () => {
      if (peer !== party.peer || peer.destroyed) return;
      setOnline(false, 'Lost the connection server, reconnecting…');
      party.retryTimer = setTimeout(() => !peer.destroyed && peer.reconnect(), 2000);
    });
    peer.on('error', (err) => {
      if (peer !== party.peer) return;
      console.warn('[Party] peer error', err.type, err);
      if (err.type === 'unavailable-id') {
        // After a page reload the server can hold the old room briefly. Wait, then retry; give up after ~30s.
        if (attempt < 10) {
          setOnline(false, 'Re-opening room…');
          party.retryTimer = setTimeout(() => startPeer(attempt + 1), 3000);
        } else {
          party.room = newRoomCode();
          save();
          startPeer(0);
        }
      } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
        setOnline(false, 'Connection server unreachable, retrying…');
        party.retryTimer = setTimeout(() => startPeer(attempt), 5000);
      }
    });
  }

  function stopPeer() {
    clearTimeout(party.retryTimer);
    for (const conn of party.conns.values()) conn.close();
    party.conns.clear();
    if (party.peer && !party.peer.destroyed) party.peer.destroy();
    party.peer = null;
  }

  /* ---------- host UI ---------- */
  function joinUrl() {
    const base = window.SONGGUESS_CONFIG?.publicUrl || location.origin + location.pathname.replace(/[^/]*$/, '');
    return `${base.replace(/\/?$/, '/')}play.html?room=${party.room}`;
  }

  function renderQr(url) {
    if (party.qrFor === url) return;
    const box = $('room-qr');
    box.innerHTML = '';
    if (typeof qrcode === 'undefined') {
      box.textContent = '(QR code unavailable)';
      return;
    }
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
    party.qrFor = url;
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function guessCell(id, field, revealed) {
    const td = el('td');
    const lock = party.guesses[id]?.[field];
    if (!lock) {
      td.append(el('span', 'pending', revealed ? '—' : '…'));
      return td;
    }
    if (!revealed) {
      td.append(el('span', 'locked', `🔒 ${fmtDur(DURATIONS[lock.idx])}`));
      return td;
    }
    const wrap = el('div', 'guess');
    const btn = el('button', `verdict ${lock.verdict}`, VERDICT_ICON[lock.verdict]);
    btn.title = 'Click to change: ✅ correct → ❓ close (half points) → ❌ wrong';
    btn.addEventListener('click', () => {
      lock.verdict = NEXT_VERDICT[lock.verdict];
      broadcast();
    });
    wrap.append(btn, el('span', 'guess-text', lock.text));
    const meta = `${fmtDur(DURATIONS[lock.idx])} · +${Math.round(partPoints(lock))}` + (lock.verdict !== lock.auto ? ' · changed by host' : '');
    wrap.append(el('span', 'guess-meta', meta));
    td.append(wrap);
    return td;
  }

  function render() {
    const on = party.on;
    $('solo-mode-btn').classList.toggle('active', !on);
    $('party-mode-btn').classList.toggle('active', on);
    document.querySelector('.scoreboard').hidden = on;
    document.querySelector('.scoring').hidden = on;
    $('party-side').hidden = !on;
    $('party-guesses').hidden = !on;
    if (!on) return;

    // Room
    const url = joinUrl();
    $('room-code').textContent = party.room;
    $('join-link').textContent = url.replace(/^https?:\/\//, '');
    $('join-link').href = url;
    renderQr(url);
    const local = /^(127\.|localhost)/.test(new URL(url).hostname);
    $('join-warning').hidden = !local;
    $('join-warning').textContent = local ? 'Phones cannot open 127.0.0.1 links. Set publicUrl in config.js to your GitHub Pages address.' : '';

    // Leaderboard
    const lb = $('leaderboard');
    lb.innerHTML = '';
    for (const p of leaderboard()) {
      const li = el('li', p.connected ? '' : 'offline');
      const name = el('span', 'lb-name', p.name);
      if (!p.connected) name.title = 'Disconnected';
      li.append(name, el('span', 'lb-total', String(p.total)));
      if (!p.connected) {
        const rm = el('button', 'lb-remove', '×');
        rm.title = `Remove ${p.name}`;
        rm.addEventListener('click', () => {
          if (!confirm(`Remove ${p.name} from the game?`)) return;
          delete party.players[p.id];
          delete party.guesses[p.id];
          save();
          broadcast();
        });
        li.append(rm);
      }
      lb.append(li);
    }

    // This round's guesses
    const ph = phase();
    const revealed = ph === 'revealed';
    const body = $('pg-body');
    body.innerHTML = '';
    const players = leaderboard();
    for (const p of players) {
      const tr = el('tr', p.connected ? '' : 'offline');
      tr.append(el('td', 'pg-name', p.name), guessCell(p.id, 'title', revealed), guessCell(p.id, 'artist', revealed));
      tr.append(el('td', 'pg-pts', revealed ? `+${roundPoints(p.id)}` : ''));
      body.append(tr);
    }
    if (!players.length) {
      const tr = el('tr');
      const td = el('td', 'pending', 'No players yet. Have everyone scan the QR code.');
      td.colSpan = 4;
      tr.append(td);
      body.append(tr);
    }

    const both = players.filter((p) => p.title && p.artist).length;
    $('pg-summary').textContent = players.length
      ? (revealed ? `Round ${party.roundNo} results` : `${both} of ${players.length} locked in both`)
      : '';
    $('pg-hint').textContent = revealed
      ? 'Click a ✅ ❓ ❌ to change a verdict. ❓ means close and earns half points. Points are banked when you start the next song.'
      : ph === 'guessing'
        ? (game.round.maxIdx < 0 ? 'Players can lock in once the first clip has played.' : `Locking in now: up to ${lockWorthNow()} pts each for song and artist.`)
        : '';
  }

  /* ---------- mode switching ---------- */
  function enable() {
    if (party.on && party.peer) return;
    party.on = true;
    if (!party.room) party.room = newRoomCode();
    if (game.round && !game.round.revealed) party.roundId++; // a fresh lock-in window for the current song
    save();
    startPeer();
    renderAll();
  }

  function disable() {
    if (!party.on) return;
    if (!confirm('Switch back to Solo? Phones will be disconnected (party scores are kept).')) return;
    party.on = false;
    stopPeer();
    save();
    renderAll();
  }

  function resetScores() {
    if (!confirm('Reset every player\'s score to 0?')) return;
    for (const p of Object.values(party.players)) p.total = 0;
    party.guesses = {};
    party.roundNo = game.round ? 1 : 0;
    save();
    broadcast();
  }

  function newRoom() {
    if (!confirm('Make a new room code? Everyone will need to scan the new QR code, and the player list is cleared.')) return;
    stopPeer();
    party.room = newRoomCode();
    party.players = {};
    party.guesses = {};
    party.roundNo = 0;
    party.qrFor = null;
    save();
    startPeer();
    renderAll();
  }

  function renderAll() {
    window.render ? window.render() : render();
  }

  /* ---------- boot ---------- */
  load();
  window.Party = {
    get on() { return party.on; },
    broadcast,
    render,
    onRoundEnding,
    onRoundReady,
  };

  $('solo-mode-btn').addEventListener('click', disable);
  $('party-mode-btn').addEventListener('click', enable);
  $('party-reset-btn').addEventListener('click', resetScores);
  $('party-newroom-btn').addEventListener('click', newRoom);

  if (party.on) {
    party.on = false; // enable() turns it on and opens the room
    enable();
  }
})();
