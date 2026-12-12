import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'crypto';
import { createReadStream, existsSync, promises as fsp } from 'fs';
import { join } from 'path';
import OpenAI from 'openai';
import { ChaptersService } from './chapters.service';

// Read lazily: ConfigModule loads the env files after module files are imported.
const apiKey = () => (process.env.OPENAI_API_KEY || '').trim();

export interface WordTimings {
  /** Seconds at which each passage word starts / ends in the audio. */
  starts: number[];
  ends: number[];
  /** 'aligned' = matched against what was actually spoken; 'spread' = could not
   *  match enough words, so words are spread across the spoken part instead. */
  quality: 'aligned' | 'spread';
}

export interface SpokenWord { word: string; start: number; end: number }

const passageWords = (text: string) => String(text || '').trim().split(/\s+/).filter(Boolean);

/** Cache key of a `<audio>.timings.json` file: changes with the passage or the audio file. */
export const timingsCacheKey = (text: string, stat: { size: number; mtimeMs: number }) =>
  createHash('sha1').update(`${text}|${stat.size}|${stat.mtimeMs}`).digest('hex');
// Compare words ignoring case and punctuation (letters/digits/marks of any script).
const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '');

/**
 * Align the passage words to the words Whisper heard (longest common
 * subsequence on normalised words), then fill the gaps by interpolating between
 * the nearest matched neighbours, weighted by word length.
 */
export function alignWords(passage: string[], spoken: SpokenWord[]): WordTimings {
  const n = passage.length;
  const m = spoken.length;
  const starts = new Array<number>(n).fill(NaN);
  const ends = new Array<number>(n).fill(NaN);
  if (!n || !m) return { starts: [], ends: [], quality: 'spread' };

  const a = passage.map(norm);
  const b = spoken.map((s) => norm(s.word));
  // dp[i][j] = LCS length of a[i..] and b[j..]; Uint16 is plenty (dictations are short).
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] && a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  let matched = 0;
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] && a[i] === b[j]) { starts[i] = spoken[j].start; ends[i] = spoken[j].end; matched++; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }

  const speechStart = spoken[0].start;
  const speechEnd = spoken[m - 1].end;
  const quality: WordTimings['quality'] = matched / n >= 0.5 ? 'aligned' : 'spread';
  if (quality === 'spread') {
    // Passage text probably isn't in the same script as the speech (e.g. a legacy
    // Hindi font). Spread by word length across the time that speech was heard.
    for (let i = 0; i < n; i++) { starts[i] = NaN; ends[i] = NaN; }
  }
  fillGaps(passage, starts, ends, speechStart, speechEnd);
  return { starts: starts.map(round), ends: ends.map(round), quality };
}

const round = (v: number) => Math.round(v * 100) / 100;

function fillGaps(passage: string[], starts: number[], ends: number[], speechStart: number, speechEnd: number) {
  const n = passage.length;
  let i = 0;
  while (i < n) {
    if (!Number.isNaN(starts[i])) { i++; continue; }
    let j = i;
    while (j < n && Number.isNaN(starts[j])) j++;
    const from = i > 0 ? ends[i - 1] : speechStart;
    const to = j < n ? starts[j] : speechEnd;
    const span = Math.max(0, to - from);
    const weights = passage.slice(i, j).map((w) => Math.max(1, w.length));
    const sum = weights.reduce((x, y) => x + y, 0);
    let t = from;
    for (let k = i; k < j; k++) {
      const len = (span * weights[k - i]) / sum;
      starts[k] = t;
      ends[k] = t + len;
      t += len;
    }
    i = j;
  }
}

@Injectable()
export class AudioTimingService {
  private readonly logger = new Logger(AudioTimingService.name);
  private client: OpenAI | null = null;
  private readonly inFlight = new Map<string, Promise<WordTimings>>();

  constructor(private readonly chapters: ChaptersService) {}

  private getClient() {
    const key = apiKey();
    if (!key) return null;
    this.client = this.client || new OpenAI({ apiKey: key, timeout: 180_000, maxRetries: 1 });
    return this.client;
  }

  async timingsFor(chapterId: string): Promise<WordTimings> {
    const chapter = await this.chapters.findOne(chapterId);
    if (!chapter?.audio_url) throw new NotFoundException('No audio for this chapter');
    const audioPath = join(__dirname, '..', '..', '..', chapter.audio_url.replace(/^\//, ''));
    if (!existsSync(audioPath)) throw new NotFoundException('Audio file not found on server');

    const words = passageWords(chapter.content_text);
    const stat = await fsp.stat(audioPath);
    // Cache key changes when the passage or the audio file changes.
    const key = timingsCacheKey(chapter.content_text, stat);
    const cachePath = `${audioPath}.timings.json`;
    try {
      const cached = JSON.parse(await fsp.readFile(cachePath, 'utf8'));
      if (cached?.key === key && cached.timings) return cached.timings as WordTimings;
    } catch { /* no usable cache yet */ }

    const pending = this.inFlight.get(key) || this.generate(chapter, words, audioPath, key, cachePath)
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, pending);
    return pending;
  }

  private async generate(chapter: any, words: string[], audioPath: string, key: string, cachePath: string): Promise<WordTimings> {
    const client = this.getClient();
    if (!client) throw new ServiceUnavailableException('OpenAI is not configured (OPENAI_API_KEY).');
    const size = (await fsp.stat(audioPath)).size;
    if (size > 24 * 1024 * 1024) throw new ServiceUnavailableException('Audio is too large for word timing.');

    let spoken: SpokenWord[] = [];
    try {
      const res: any = await client.audio.transcriptions.create({
        file: createReadStream(audioPath) as any,
        model: 'whisper-1',
        response_format: 'verbose_json',
        timestamp_granularities: ['word'],
        language: /hindi/i.test(String(chapter.language_type || '')) ? 'hi' : 'en',
      });
      spoken = (res.words || []).map((w: any) => ({ word: String(w.word || ''), start: Number(w.start), end: Number(w.end) }))
        .filter((w: SpokenWord) => Number.isFinite(w.start) && Number.isFinite(w.end));
    } catch (err) {
      this.logger.warn(`Whisper timing failed for chapter ${chapter.id}: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Could not work out word timings right now.');
    }
    if (!spoken.length) throw new ServiceUnavailableException('No speech was detected in this audio.');

    const timings = alignWords(words, spoken);
    try { await fsp.writeFile(cachePath, JSON.stringify({ key, timings })); } catch { /* cache is best-effort */ }
    return timings;
  }
}
