/**
 * Pure helpers for AI dictation audio: splitting a passage for text-to-speech,
 * finding where one word ends and the next begins, and re-pacing natural speech
 * to an exact dictation speed (words per minute) by adding pauses between words.
 * No I/O here so it can be unit-tested.
 */

export const SAMPLE_RATE = 24000; // OpenAI TTS 'pcm' = 24 kHz, 16-bit signed LE, mono

/** One passage word inside the natural (un-paced) speech, in samples. */
export interface NaturalWord {
  /** First sample of this word's slice (slices are back to back). */
  cut: number;
  /** Where the word is actually spoken inside the audio. */
  start: number;
  end: number;
}

export interface NaturalSpeech {
  words: NaturalWord[];
  /** Total samples; the last word's slice ends here. */
  length: number;
  /** Relative pause weight after each word (punctuation → longer pause). */
  weights: number[];
  quality: 'aligned' | 'spread';
}

const SENTENCE_END = /[.?!।॥|]["'’”)\]]*$/;
const CLAUSE_END = /[,;:\-–—]["'’”)\]]*$/;

/** Pause weight after a word: every gap 1, clause end 2, sentence end 4. */
export const pauseWeight = (word: string) => (SENTENCE_END.test(word) ? 4 : CLAUSE_END.test(word) ? 2 : 1);

/**
 * Split words into text-to-speech requests of at most maxChars, preferring to
 * end a request at a sentence end (or failing that a clause end).
 * Returns [startIndex, endIndexExclusive] pairs covering every word in order.
 */
export function chunkWords(words: string[], softChars = 280, maxChars = 450): [number, number][] {
  const chunks: [number, number][] = [];
  let start = 0;
  let chars = 0;
  let lastClause = -1;
  for (let i = 0; i < words.length; i++) {
    chars += words[i].length + 1;
    if (CLAUSE_END.test(words[i])) lastClause = i;
    const last = i === words.length - 1;
    if (last) break;
    if (chars >= softChars && SENTENCE_END.test(words[i])) {
      chunks.push([start, i + 1]); start = i + 1; chars = 0; lastClause = -1;
    } else if (chars >= maxChars) {
      const cut = lastClause >= start ? lastClause : i;
      chunks.push([start, cut + 1]);
      start = cut + 1;
      chars = words.slice(start, i + 1).reduce((n, w) => n + w.length + 1, 0);
      lastClause = -1;
    }
  }
  if (start < words.length) chunks.push([start, words.length]);
  return chunks;
}

/** Index of the quietest 10 ms in samples [lo, hi) — the best place to cut between words. */
export function quietestPoint(pcm: Int16Array, lo: number, hi: number): number {
  lo = Math.max(0, Math.floor(lo));
  hi = Math.min(pcm.length, Math.ceil(hi));
  const win = Math.round(SAMPLE_RATE * 0.01);
  if (hi - lo <= win) return Math.round((lo + hi) / 2);
  const step = Math.max(1, Math.round(win / 4));
  let best = lo + Math.round(win / 2);
  let bestEnergy = Infinity;
  for (let a = lo; a + win <= hi; a += step) {
    let e = 0;
    for (let k = a; k < a + win; k++) e += pcm[k] * pcm[k];
    if (e < bestEnergy) { bestEnergy = e; best = a + Math.round(win / 2); }
  }
  return best;
}

/**
 * Turn word times (seconds, from speech recognition) of one TTS request into
 * back-to-back word slices, cutting each gap at its quietest point.
 * `offset` = where this request's audio starts in the whole passage audio.
 */
export function sliceWords(pcm: Int16Array, offset: number, length: number, starts: number[], ends: number[]): NaturalWord[] {
  const n = starts.length;
  // Recognised times are clamped to the audio (recognisers can overshoot the end).
  const inAudio = (t: number) => Math.min(length, Math.max(0, Math.round(t * SAMPLE_RATE)));
  const s = starts.map(inAudio);
  const e = ends.map(inAudio);
  const pad = Math.round(SAMPLE_RATE * 0.08);
  const out: NaturalWord[] = [];
  let prevCut = 0;
  for (let i = 0; i < n; i++) {
    let cut = 0;
    if (i > 0) {
      const lo = Math.max(e[i - 1] - pad, s[i - 1] + Math.round(0.6 * (e[i - 1] - s[i - 1])));
      const hi = Math.min(s[i] + pad, s[i] + Math.round(0.4 * Math.max(0, e[i] - s[i])));
      cut = lo < hi
        ? quietestPoint(pcm, offset + lo, offset + hi) - offset
        : Math.round((e[i - 1] + s[i]) / 2);
    }
    cut = Math.min(length - (n - i), Math.max(cut, i > 0 ? prevCut + 1 : 0));
    out.push({ cut, start: 0, end: 0 });
    prevCut = cut;
  }
  for (let i = 0; i < n; i++) {
    const sliceEnd = i + 1 < n ? out[i + 1].cut : length;
    const start = Math.min(sliceEnd, Math.max(out[i].cut, s[i]));
    const end = Math.min(sliceEnd, Math.max(start, e[i]));
    out[i] = { cut: out[i].cut + offset, start: start + offset, end: end + offset };
  }
  return out;
}

/** Samples the whole dictation should last: n words at wpm. */
export const targetSamples = (n: number, wpm: number) => (n * 60 * SAMPLE_RATE) / wpm;

/**
 * Tempo for the speech itself to reach `wpm`: kept natural (1) where possible;
 * only when natural speech is too slow for the target (or far too fast, which
 * would leave very long silences) is it mildly time-stretched.
 */
export function tempoFor(samples: number, n: number, wpm: number): number {
  const target = targetSamples(n, wpm);
  if (samples > 0.85 * target) return Math.min(2.5, samples / (0.85 * target));
  if (samples < 0.4 * target) return Math.max(0.85, samples / (0.4 * target));
  return 1;
}

/** Silence (samples) after each word so `samples` of speech lasts exactly n / wpm minutes. */
export function pauseGaps(samples: number, weights: number[], wpm: number): number[] {
  const n = weights.length;
  const silence = Math.max(0, targetSamples(n, wpm) - samples);
  const w = weights.map((x, i) => (i === n - 1 ? 0 : x)); // no pause after the last word
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  return w.map((x) => Math.round((silence * x) / sum));
}

/**
 * Build the paced dictation: each word slice followed by its pause.
 * `pcm` is the speech after tempo; `words` must already be scaled to it.
 * Returns the audio plus where every word starts/ends in it (seconds). A word's
 * times are its whole slice (cut to cut), so playing starts[a]..ends[b] plays
 * exactly words a..b — never a clipped first sound or part of the next word.
 */
export function assemble(pcm: Int16Array, words: NaturalWord[], length: number, gaps: number[]) {
  const total = length + gaps.reduce((a, b) => a + b, 0);
  const out = new Int16Array(total);
  const starts: number[] = [];
  const ends: number[] = [];
  let pos = 0;
  for (let i = 0; i < words.length; i++) {
    const a = words[i].cut;
    const b = i + 1 < words.length ? words[i + 1].cut : length;
    out.set(pcm.subarray(a, b), pos);
    starts.push(round2(pos / SAMPLE_RATE));
    ends.push(round2((pos + b - a) / SAMPLE_RATE));
    pos += b - a + gaps[i];
  }
  return { pcm: out, starts, ends, seconds: total / SAMPLE_RATE };
}

/** Scale word sample positions after the speech was time-stretched to newLength. */
export function scaleWords(words: NaturalWord[], oldLength: number, newLength: number): NaturalWord[] {
  const f = newLength / oldLength;
  let prev = -1;
  return words.map((w) => {
    const cut = Math.max(prev + 1, Math.min(newLength - 1, Math.round(w.cut * f)));
    prev = cut;
    return { cut, start: Math.max(cut, Math.round(w.start * f)), end: Math.max(cut, Math.round(w.end * f)) };
  });
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** 16-bit mono PCM → WAV file bytes (for speech recognition upload). */
export function wavBytes(pcm: Int16Array): Buffer {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24); h.writeUInt32LE(SAMPLE_RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
