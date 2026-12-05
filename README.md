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

**Clip starts at** lets you choose where the clip plays from:
- **⏮ Beginning** plays from the start of the song.
- **🎲 Random spot** plays from a random point. Each song gets one random spot, which stays the same until you press **↻ New random spot**.

Before the reveal, every extra spot you actually play costs 25% of the round's points (two spots = 75%, three = 56%, and so on). Switching back to a spot you already heard is free, and so is anything after the reveal.

After the reveal you can still replay the clip, or press **Play full song from clip** to hear the rest of the song from the clip's start point.

In **Settings** you can turn on "random start point" to hear clips from anywhere in the song instead of only the intro.

Keyboard shortcuts: `Space` play, `R` reveal, `F` full song, `B` beginning, `D` random spot, `P` new random spot, `N` new song, `1`–`4` score.
