# SongGuess

A single-player, self-scored song guessing game that uses your Spotify playlists.

## One-time Spotify setup

1. Open your app at https://developer.spotify.com/dashboard and click **Settings**.
2. Under **Redirect URIs**, add exactly `http://127.0.0.1:8888/` (with the trailing slash), then save.
   Spotify does not accept `localhost`, so it has to be `127.0.0.1`.
3. Under **APIs used**, make sure both **Web API** and **Web Playback SDK** are checked.
4. While the app is in Development mode, only accounts listed under **User Management** can log in.
   Add your own Spotify account there if it isn't the developer account.

You need **Spotify Premium**, because full-track playback in the browser requires it.

The client secret is **not used**. Login uses the PKCE flow, which only needs the Client ID (in `config.js`).

## Run

```
node server.js
```

Then open http://127.0.0.1:8888/ in Chrome, Edge or Firefox.

## How to play

1. Log in and pick a playlist.
2. Set the clip length with the slider (0.25s to 10s) and press **Play song**. You can replay as often as you like.
3. Press **Reveal** to see the song and artist.
4. Score yourself. Points are based on the **longest** clip you played this round:

| Clip | 0.25s | 0.5s | 0.75s | 1s | 2s | 3s | 4s | 5s | 10s |
|------|------:|-----:|------:|---:|---:|---:|---:|---:|----:|
| Pts  | 100 | 80 | 65 | 50 | 40 | 30 | 25 | 20 | 10 |

The scoring buttons are: Got both = 100%, Song only = 50%, Artist only = 50%, Missed = 0.

**Lead-in buffer** (0 to 1 second, in 0.1s steps) adds free extra time to every clip without lowering the points. Use it when songs start with a moment of silence, or if very short clips seem to cut off before you hear anything.

**Clip starts at** lets you choose where the clip plays from:
- **⏮ Beginning** plays from the start of the song.
- **🎲 Random spot** plays from a random point. Each song gets one random spot, which stays the same until you press **↻ New random spot**.

Before the reveal, every extra spot you actually play costs 25% of the round's points (two spots = 75%, three = 56%, and so on). Switching back to a spot you already heard is free, and so is anything after the reveal.

After the reveal you can still replay the clip, or press **Play full song from clip** to hear the rest of the song from the clip's start point.

New songs start on **Random spot** by default. To start them at the beginning instead, untick the option in **Settings**.

Keyboard shortcuts: `Space` play, `R` reveal, `F` full song, `B` beginning, `D` random spot, `P` new random spot, `N` new song, `1`–`4` score.

## Party mode (everyone plays on their phone)

1. Open the game on the laptop (connected to speakers), log in, pick a playlist, and click **Party 📱** at the top right.
2. Everyone scans the QR code, or opens the link under it, and types their name. No Spotify account is needed on phones.
3. Play clips from the laptop as usual. Each phone shows how long the clip has been so far.
4. Players type the **song title** and the **artist**, and lock each one in **separately**. Each answer is worth half of the
   clip's points at the moment it's locked, so you can lock the song early and the artist later (or the other way round).
5. Press **Reveal**. Answers are checked automatically and forgive typos, missing "the", "&" vs "and", "(feat. …)",
   "- Remastered", and similar. ✅ correct earns full points, ❓ close earns half, and ❌ wrong earns nothing.
   The host can click any ✅ ❓ ❌ on the laptop to change it.
6. Press **New song**. Points are banked and the leaderboard updates on every phone.

Phones connect straight to the laptop's browser tab (PeerJS / WebRTC). A free public server only helps them find each other.
Phones on the same Wi-Fi as the laptop connect most reliably. If the laptop page is refreshed, phones reconnect by themselves
and scores are kept.

`publicUrl` in `config.js` sets the address the QR code points to. That's the GitHub Pages site, because phones can't open
`127.0.0.1`. The laptop itself can run the game either locally or from GitHub Pages.

Run `node test-match.js` to check the answer matching.
