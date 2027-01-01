/**
 * Hit List voice answers — parse a spoken answer into a song/artist guess.
 *
 * The player may say the song then the artist ("bohemian rhapsody queen"),
 * just the song, or just the artist. Rather than guessing positions, the
 * transcript is fuzzy-matched against the collection's actual titles and
 * artists — the spoken form never matches the printed title exactly, so
 * scoring is coverage-based: how much of each candidate appears in the
 * transcript, in order, allowing small per-word errors.
 *
 * Pure module — no speech APIs here (see useSpeechInput in StageScreens).
 */

/** Same normalisation spirit as the server's normGuess: case, accents,
 *  punctuation, leading "the", brackets and feat. credits collapse away. */
export function normVoice(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/^the\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Levenshtein for short tokens — voice transcripts routinely mangle one
 *  word ("rapsody", "bohemian" mishears) and one edit should not kill it. */
function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const m = a.length, n = b.length;
  if (!m || !n) return Math.max(m, n);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

/** Does transcript token `t` cover candidate word `w`? Exact, prefix
 *  ("bohemian" covers the start of a mishearing), or one-ish edit. */
function wordMatch(t: string, w: string): boolean {
  if (!t || !w) return false;
  if (t === w) return true;
  if (w.length >= 5 && t.length >= 4 && (w.startsWith(t) || t.startsWith(w))) return true;
  const tol = w.length <= 4 ? 1 : w.length <= 7 ? 1 : 2;
  return editDistance(t, w) <= tol;
}

export interface VoiceCandidate {
  /** candidate words matched, as indices into the transcript token array */
  spans: number[];
  /** 0-1 — matched candidate words / total candidate words */
  coverage: number;
  /** coverage weighted by how distinctive the match is (word count) */
  score: number;
}

/** Score one candidate phrase against the transcript tokens. In-order
 *  greedy scan: each candidate word consumes the first matching transcript
 *  token after the previous match, so "rhapsody bohemian" does NOT match
 *  "bohemian rhapsody" — word order carries meaning. */
/** Filler words in titles/artists carry almost no information — nobody says
 *  "mister brightside", they say "brightside". They neither count toward
 *  coverage when matched nor penalise it when absent. */
const STOPWORDS = new Set(['mr', 'mister', 'the', 'a', 'an', 'of', 'on', 'in', 'and', 'de', 'la', 'le', 'les', 'von', 'van']);

function scoreCandidate(candWords: string[], tokens: string[]): VoiceCandidate {
  const spans: number[] = [];
  let at = 0;
  let matchedContent = 0;
  let contentWords = 0;
  for (const w of candWords) {
    const stop = STOPWORDS.has(w);
    if (!stop) contentWords++;
    let hit = -1;
    for (let i = at; i < tokens.length; i++) {
      if (spans.includes(i)) continue;
      if (wordMatch(tokens[i], w)) { hit = i; break; }
    }
    if (hit >= 0) {
      spans.push(hit); at = hit + 1;
      if (!stop) matchedContent++;
    }
  }
  const denom = Math.max(1, contentWords);
  const coverage = matchedContent / denom;
  // single-word matches of very common words are weak evidence; longer
  // phrases are inherently distinctive
  const lengthBoost = Math.min(1, Math.max(1, contentWords) / 2.5);
  return { spans, coverage, score: coverage * (0.35 + 0.65 * lengthBoost) };
}

export interface VoiceParse {
  song: string;
  artist: string;
  /** true when the song match is confident enough to trust aloud */
  confident: boolean;
  /** debugging/tuning aid: what got matched */
  matchedTitle?: string;
  matchedArtist?: string;
}

/** Parse a spoken answer against the collection. The stronger of the best
 *  title / best artist match claims its transcript tokens first, then the
 *  other kind is scored against what remains — stops "queen" the band from
 *  eating the title word of "queen of hearts". */
export function parseVoiceAnswer(
  transcript: string,
  songs: { title: string; artist: string }[],
): VoiceParse {
  const tokens = normVoice(transcript).split(' ').filter(Boolean);
  if (!tokens.length) return { song: '', artist: '', confident: false };

  const titles = [...new Set(songs.map(s => s.title).filter(Boolean))];
  const artists = [...new Set(songs.map(s => s.artist).filter(Boolean))];
  const THRESH = 0.55;

  const best = (values: string[], toks: string[]) => values.map(v => {
    const w = normVoice(v).split(' ').filter(Boolean);
    return { value: v, words: w, ...scoreCandidate(w, toks) };
  }).sort((a, b) => b.score - a.score)[0];

  const masked = (toks: string[], used: Set<number>) => toks.map((t, i) => (used.has(i) ? '' : t));

  const bt = best(titles, tokens);
  const ba = best(artists, tokens);

  const used = new Set<number>();
  let song = '', artist = '', matchedTitle: string | undefined, matchedArtist: string | undefined;
  let titleScore = 0;

  const titleFirst = (bt?.score ?? 0) >= (ba?.score ?? 0);
  const order: ('title' | 'artist')[] = titleFirst ? ['title', 'artist'] : ['artist', 'title'];
  for (const kind of order) {
    const cand = kind === 'title' ? bt : ba;
    if (!cand) continue;
    const toks = masked(tokens, used);
    const rescored = scoreCandidate(cand.words, toks);
    if (rescored.score < THRESH) continue;
    for (const i of rescored.spans) used.add(i);
    if (kind === 'title') { song = cand.value; matchedTitle = cand.value; titleScore = rescored.score; }
    else { artist = cand.value; matchedArtist = cand.value; }
  }

  return { song, artist, confident: !!song && titleScore >= 0.7, matchedTitle, matchedArtist };
}
