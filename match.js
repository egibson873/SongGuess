// Fuzzy matching of typed guesses against the real song title / artist.
// Works in the browser (window.SongMatch) and in Node (module.exports) for testing.
(function (root) {
  'use strict';

  const NUMBER_WORDS = {
    zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8',
    nine: '9', ten: '10', eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15',
    sixteen: '16', seventeen: '17', eighteen: '18', nineteen: '19', twenty: '20', hundred: '100',
  };

  // Words inside (...) / [...] or after " - " that are Spotify packaging, not part of the real title.
  const EXTRA_WORDS = /\b(feat|ft|featuring|with|remaster(ed)?|live|version|edit|mix|remix|mono|stereo|acoustic|demo|from|bonus|deluxe|explicit|clean|instrumental|radio|single|anniversary|session|recorded|soundtrack|original|extended|bbc|unplugged)\b/i;

  /** Lowercase, strip accents/punctuation, unify "&"/"n"/"and", numbers, and leading "the". */
  function normalize(text) {
    let s = String(text || '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[‘’ʼ'`´]/g, '') // apostrophes vanish: don't -> dont
      .replace(/[&+]/g, ' and ')
      .replace(/\$/g, 's') // Ke$ha, A$AP
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    const tokens = s.split(' ').filter(Boolean).map((t) => (t === 'n' ? 'and' : NUMBER_WORDS[t] || t));
    if (tokens.length > 1 && tokens[0] === 'the') tokens.shift();
    return tokens.join(' ');
  }

  /** Very small "sounds like" key: handles c/k/s, ph/f, doubled letters, y/i, silent-ish h. */
  function soundKey(normalized) {
    return normalized
      .replace(/ /g, '')
      .replace(/ph/g, 'f')
      .replace(/ck/g, 'k')
      .replace(/c(?=[eiy])/g, 's')
      .replace(/c/g, 'k')
      .replace(/q/g, 'k')
      .replace(/x/g, 'ks')
      .replace(/z/g, 's')
      .replace(/y/g, 'i')
      .replace(/([^aeiou])h/g, '$1')
      .replace(/ee|ea|ie/g, 'i')
      .replace(/oo|ou/g, 'u')
      .replace(/(.)\1+/g, '$1');
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  /** How many typos we forgive for an answer of this length. */
  function allowedEdits(len) {
    if (len <= 3) return 0;
    if (len <= 6) return 1;
    if (len <= 12) return 2;
    if (len <= 20) return 3;
    return 4;
  }

  const ratio = (a, b) => (Math.max(a.length, b.length) ? 1 - levenshtein(a, b) / Math.max(a.length, b.length) : 1);

  /** Title variants a player might reasonably mean. */
  function titleCandidates(title) {
    const raw = String(title || '');
    const variants = new Set();
    // Drop " - Remastered 2011" style suffixes.
    const noSuffix = raw.replace(/\s+-\s+.*$/, (m) => (EXTRA_WORDS.test(m) ? '' : m));
    // Drop packaging brackets like "(feat. X)" but keep real ones like "(I Can't Get No)".
    const noPackaging = noSuffix.replace(/[([][^)\]]*[)\]]/g, (m) => (EXTRA_WORDS.test(m) ? ' ' : m));
    variants.add(noPackaging);
    variants.add(noPackaging.replace(/[([][^)\]]*[)\]]/g, ' ')); // without any brackets
    variants.add(noPackaging.replace(/[()[\]]/g, ' ')); // brackets' words kept inline
    variants.add(noSuffix.replace(/\s+-\s+.*$/, '')); // without any " - ..." part
    return [...variants].map(normalize).filter(Boolean);
  }

  function artistCandidates(artists) {
    const list = Array.isArray(artists) ? artists : String(artists || '').split(/\s*,\s*/);
    const variants = new Set(list.map(normalize));
    variants.add(normalize(list.join(' ')));
    return [...variants].filter(Boolean);
  }

  /**
   * Compare a guess against one normalized answer.
   * Returns { verdict: 'correct' | 'close' | 'wrong', score }.
   */
  function compareOne(guessNorm, answerNorm) {
    if (!guessNorm || !answerNorm) return { verdict: 'wrong', score: 0 };
    if (guessNorm === answerNorm) return { verdict: 'correct', score: 1 };

    const gC = guessNorm.replace(/ /g, '');
    const aC = answerNorm.replace(/ /g, '');
    if (gC === aC) return { verdict: 'correct', score: 1 };

    const gTokens = guessNorm.split(' ');
    const aTokens = answerNorm.split(' ');
    const sortedG = [...gTokens].sort().join('');
    const sortedA = [...aTokens].sort().join('');

    const gS = soundKey(guessNorm);
    const aS = soundKey(answerNorm);
    const editsOk = allowedEdits(aC.length);
    const rawDist = Math.min(levenshtein(gC, aC), levenshtein(sortedG, sortedA)); // word order doesn't matter
    const soundDist = levenshtein(gS, aS); // sound keys are shorter, so allow one fewer edit
    // Typos rarely hit the first letter: "killer" is not "Thriller".
    const sameStart = gC[0] === aC[0] || gS[0] === aS[0];
    const score = Math.max(ratio(gC, aC), ratio(gS, aS), ratio(sortedG, sortedA));
    if (sameStart && (rawDist <= editsOk || soundDist <= Math.max(0, editsOk - 1))) {
      return { verdict: 'correct', score: Math.max(score, 0.9) };
    }

    // Every word the player typed (fuzzily) appears in the answer, covering a good part of it
    // ("bohemian" for "bohemian rhapsody"), or most of the answer's words appear in the guess.
    const tokenIn = (t, pool) => pool.some((p) => p === t || (t.length > 3 && levenshtein(t, p) <= allowedEdits(p.length)));
    const guessInAnswer = gTokens.filter((t) => tokenIn(t, aTokens));
    const answerInGuess = aTokens.filter((t) => tokenIn(t, gTokens));
    const coveredChars = guessInAnswer.join('').length / aC.length;
    if (guessInAnswer.length === gTokens.length && coveredChars >= 0.4) return { verdict: 'close', score: Math.max(score, 0.7) };
    if (answerInGuess.length / aTokens.length >= 0.6 && answerInGuess.length >= 1 && aTokens.length >= 2) {
      // Got most of the words plus extras ("bohemian rhapsody queen") -> fine if the extras are few.
      return answerInGuess.length === aTokens.length && gTokens.length <= aTokens.length + 2
        ? { verdict: 'correct', score: Math.max(score, 0.9) }
        : { verdict: 'close', score: Math.max(score, 0.7) };
    }
    if (score >= 0.75 && aC.length > 3) return { verdict: 'close', score };
    return { verdict: 'wrong', score };
  }

  const RANK = { correct: 2, close: 1, wrong: 0 };
  function best(guess, candidates) {
    const g = normalize(guess);
    let top = { verdict: 'wrong', score: 0 };
    for (const c of candidates) {
      const r = compareOne(g, c);
      if (RANK[r.verdict] > RANK[top.verdict] || (r.verdict === top.verdict && r.score > top.score)) top = r;
    }
    return top;
  }

  const SongMatch = {
    normalize,
    checkTitle: (guess, title) => best(guess, titleCandidates(title)),
    checkArtist: (guess, artists) => best(guess, artistCandidates(artists)),
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SongMatch;
  else root.SongMatch = SongMatch;
})(typeof window !== 'undefined' ? window : globalThis);
