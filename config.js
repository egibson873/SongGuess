// SongGuess configuration.
// Only the Client ID is needed: login uses Spotify's PKCE flow, which never uses the client secret.
// Do NOT put your client secret in any file served to the browser.
window.SONGGUESS_CONFIG = {
  clientId: '1d7949ac31ce47bea42f9219981d7724',
  // Where phones open the player page in Party mode (phones can't reach 127.0.0.1 on your laptop).
  publicUrl: 'https://egibson873.github.io/SongGuess/',
};
