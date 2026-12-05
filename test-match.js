// Run with: node test-match.js
const M = require('./match.js');

const cases = [
  // [kind, real answer, guess, expected verdict]
  ['title', 'Bohemian Rhapsody - Remastered 2011', 'bohemian rapsody', 'correct'],
  ['title', "Don't Stop Believin' - 2022 Remaster", 'dont stop believing', 'correct'],
  ['title', '...Baby One More Time', 'baby one more time', 'correct'],
  ['title', 'Bohemian Rhapsody', 'bohemian', 'close'],
  ['title', 'Hotel California - 2013 Remaster', 'California Dreamin', 'wrong'],
  ['title', "(I Can't Get No) Satisfaction", 'i cant get no satisfaction', 'correct'],
  ['title', "(I Can't Get No) Satisfaction - Mono Version", 'satisfaction', 'correct'],
  ['title', 'Stayin\' Alive - From "Saturday Night Fever" Soundtrack', 'staying alive', 'correct'],
  ['title', 'Uptown Funk (feat. Bruno Mars)', 'uptown funk', 'correct'],
  ['title', 'Yesterday', 'yesteday', 'correct'],
  ['title', 'Yesterday', 'today', 'wrong'],
  ['title', 'Two Princes', '2 princes', 'correct'],
  ["title", "Livin' on a Prayer", 'living on a prayer', 'correct'],
  ['title', 'Thriller', 'killer', 'wrong'],
  ['title', 'Africa', 'america', 'wrong'],
  ['title', 'Hey Jude', 'hey you', 'wrong'],
  ['title', 'Anything', '', 'wrong'],
  ['artist', "Guns N' Roses", 'guns and roses', 'correct'],
  ['artist', 'The Beatles', 'beatles', 'correct'],
  ['artist', 'Beyoncé', 'beyonse', 'correct'],
  ['artist', 'AC/DC', 'acdc', 'correct'],
  ['artist', ['Mark Ronson', 'Bruno Mars'], 'bruno mars', 'correct'],
  ['artist', 'U2', 'u2', 'correct'],
  ['artist', 'Michael Jackson', 'micheal jackson', 'correct'],
  ['artist', 'Michael Jackson', 'jackson', 'close'],
  ['artist', 'Michael Jackson', 'janet jackson', 'wrong'],
  ['artist', 'Red Hot Chili Peppers', 'red hot chilli peppers', 'correct'],
  ['artist', 'The Notorious B.I.G.', 'notorious big', 'correct'],
  ['artist', 'Coldplay', 'cold play', 'correct'],
  ['artist', 'Prince', 'princess', 'close'],
];

let failed = 0;
for (const [kind, answer, guess, expected] of cases) {
  const r = kind === 'title' ? M.checkTitle(guess, answer) : M.checkArtist(guess, answer);
  const ok = r.verdict === expected;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${kind.padEnd(6)} ${JSON.stringify(answer)} <- "${guess}" => ${r.verdict}${ok ? '' : ` (expected ${expected})`}`);
}
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exitCode = failed ? 1 : 0;
