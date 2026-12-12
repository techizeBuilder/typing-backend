import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'crypto';
import { existsSync, promises as fsp } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import ffmpeg from 'fluent-ffmpeg';
import OpenAI, { toFile } from 'openai';
import { ChaptersService } from './chapters.service';
import { alignWords, SpokenWord, timingsCacheKey, WordTimings } from './audio-timing.service';
import { krutiToUnicode } from './krutidev';
import {
  assemble, chunkWords, NaturalSpeech, NaturalWord, pauseGaps, pauseWeight, SAMPLE_RATE, scaleWords, sliceWords, tempoFor, wavBytes,
} from './tts-pacing';
import { Chapter, FontGroup } from '../entities/chapter.entity';

const apiKey = () => (process.env.OPENAI_API_KEY || '').trim();
const ttsModel = () => (process.env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts').trim();

export const TTS_VOICES = ['ash', 'coral', 'onyx', 'nova', 'sage', 'alloy', 'echo', 'shimmer', 'verse', 'ballad', 'fable', 'marin', 'cedar'];
export const DEFAULT_TTS_VOICE = 'ash';
const MAX_WORDS = 3000;
const VERSION = 'v1';

// Compiled to dist/src/chapters → backend root is three levels up.
const ROOT = join(__dirname, '..', '..', '..');
const TTS_DIR = join(ROOT, 'uploads', 'steno-audio', 'tts');
const CACHE_DIR = join(TTS_DIR, 'cache');

const passageWords = (text: string) => String(text || '').trim().split(/\s+/).filter(Boolean);

export const isStenoChapter = (c: Partial<Chapter>) => c.font_group === FontGroup.STENO_ENGLISH || c.font_group === FontGroup.STENO_HINDI;
const isHindi = (c: Partial<Chapter>) => c.font_group === FontGroup.STENO_HINDI || /hindi/i.test(String(c.language_type || ''));
const isLegacyHindi = (c: Partial<Chapter>) => isHindi(c) && (c.hindi_font_type === 'KrutiDev' || c.hindi_font_type === 'RemingtonGail');

/** The passage as the voice should read it: one spoken word per passage word. */
export function spokenWords(c: Partial<Chapter>): string[] {
  const words = passageWords(c.content_text || '');
  return isLegacyHindi(c) ? words.map((w) => krutiToUnicode(w) || w) : words;
}

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');

export interface AiAudioResult { audio_url: string; seconds: number; words: number; wpm: number; regenerated: boolean }

@Injectable()
export class TtsAudioService {
  private readonly logger = new Logger(TtsAudioService.name);
  private client: OpenAI | null = null;
  private readonly inFlight = new Map<string, Promise<any>>();

  constructor(private readonly chapters: ChaptersService) {}

  private getClient() {
    const key = apiKey();
    if (!key) return null;
    this.client = this.client || new OpenAI({ apiKey: key, timeout: 180_000, maxRetries: 2 });
    return this.client;
  }

  private once<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const running = this.inFlight.get(key);
    if (running) return running;
    const p = fn().finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, p);
    return p;
  }

  private naturalKey(c: Partial<Chapter>, voice: string) {
    return sha1([VERSION, ttsModel(), voice, isHindi(c) ? 'hi' : 'en', spokenWords(c).join(' ')].join('|'));
  }

  /**
   * Generate (or reuse) the AI dictation for a chapter at its default speed and
   * make it the chapter's audio. Speaks exactly steno_speed words per minute.
   */
  async generate(chapterId: string, voiceIn?: string): Promise<AiAudioResult> {
    const chapter = await this.chapters.findOne(chapterId);
    if (!chapter) throw new NotFoundException('Test not found');
    if (!isStenoChapter(chapter)) throw new BadRequestException('AI audio is only for steno dictations.');
    const words = spokenWords(chapter);
    if (!words.length) throw new BadRequestException('Add the dictation text first.');
    if (words.length > MAX_WORDS) throw new BadRequestException(`AI audio supports up to ${MAX_WORDS} words.`);
    const voice = TTS_VOICES.includes(String(voiceIn)) ? String(voiceIn)
      : TTS_VOICES.includes(String(chapter.tts_voice)) ? String(chapter.tts_voice) : DEFAULT_TTS_VOICE;
    const wpm = Number(chapter.steno_speed) || 100;
    const nKey = this.naturalKey(chapter, voice);
    const ttsKey = sha1(`${nKey}|${wpm}`);

    return this.once(`gen:${chapterId}`, async () => {
      const current = chapter.audio_url ? join(ROOT, chapter.audio_url.replace(/^\//, '')) : '';
      if (chapter.tts_key === ttsKey && chapter.audio_source === 'ai' && current && existsSync(current)) {
        const t = await this.readTimings(`${current}.timings.json`);
        return { audio_url: chapter.audio_url, seconds: t?.seconds || 0, words: words.length, wpm, regenerated: false };
      }
      const { file, seconds } = await this.render(chapter, voice, nKey, wpm, true);
      const audioUrl = `/uploads/steno-audio/tts/${chapter.id}/${file}`;
      await this.chapters.update(chapter.id, { audio_url: audioUrl, audio_source: 'ai', tts_voice: voice, tts_key: ttsKey } as any);
      await this.removeOldFiles(chapter.id, nKey.slice(0, 12));
      return { audio_url: audioUrl, seconds, words: words.length, wpm, regenerated: true };
    });
  }

  /**
   * Same dictation at another speed (for the student's speed choice). Built
   * from the cached speech, so no AI call is needed. Returns the mp3 path and
   * word timings, or null when the chapter is not AI audio / not cached.
   */
  async variant(chapter: Chapter, wpm: number): Promise<{ path: string; timings: WordTimings } | null> {
    if (chapter.audio_source !== 'ai' || !chapter.tts_key) return null;
    const voice = TTS_VOICES.includes(String(chapter.tts_voice)) ? String(chapter.tts_voice) : DEFAULT_TTS_VOICE;
    const nKey = this.naturalKey(chapter, voice);
    // Audio is stale (text or voice changed since it was generated): don't guess.
    if (sha1(`${nKey}|${Number(chapter.steno_speed) || 100}`) !== chapter.tts_key) return null;
    if (!existsSync(join(CACHE_DIR, `${nKey}.raw`))) return null;
    const dir = join(TTS_DIR, chapter.id);
    const file = `${nKey.slice(0, 12)}-${wpm}.mp3`;
    const path = join(dir, file);
    if (!existsSync(path) || !existsSync(`${path}.timings.json`)) {
      await this.once(`var:${chapter.id}:${wpm}`, () => this.render(chapter, voice, nKey, wpm, false));
    }
    const t = await this.readTimings(`${path}.timings.json`);
    if (!t) return null;
    return { path, timings: t.timings };
  }

  private async readTimings(path: string): Promise<{ timings: WordTimings; seconds: number } | null> {
    try {
      const j = JSON.parse(await fsp.readFile(path, 'utf8'));
      return j?.timings ? { timings: j.timings, seconds: Number(j.seconds) || 0 } : null;
    } catch { return null; }
  }

  private async removeOldFiles(chapterId: string, keep: string) {
    const dir = join(TTS_DIR, chapterId);
    try {
      for (const f of await fsp.readdir(dir)) if (!f.startsWith(keep)) await fsp.unlink(join(dir, f)).catch(() => {});
    } catch { /* nothing to clean */ }
  }

  /** Pace the natural speech to wpm and save it as mp3 (+ word timings). */
  private async render(chapter: Chapter, voice: string, nKey: string, wpm: number, allowAi: boolean) {
    const natural = await this.natural(chapter, voice, nKey, allowAi);
    let pcm = natural.pcm;
    let words = natural.meta.words;
    let length = natural.meta.length;
    const tempo = tempoFor(length, words.length, wpm);
    if (Math.abs(tempo - 1) > 0.01) {
      pcm = await this.stretch(pcm, tempo);
      words = scaleWords(words, length, pcm.length);
      length = pcm.length;
    }
    const built = assemble(pcm, words, length, pauseGaps(length, natural.meta.weights, wpm));

    const dir = join(TTS_DIR, chapter.id);
    await fsp.mkdir(dir, { recursive: true });
    const file = `${nKey.slice(0, 12)}-${wpm}.mp3`;
    const mp3 = join(dir, file);
    await this.encodeMp3(built.pcm, mp3);
    const stat = await fsp.stat(mp3);
    const timings: WordTimings = { starts: built.starts, ends: built.ends, quality: natural.meta.quality };
    // Same cache format the word-timings endpoint reads, so it never calls Whisper for AI audio.
    await fsp.writeFile(`${mp3}.timings.json`, JSON.stringify({ key: timingsCacheKey(chapter.content_text, stat), timings, seconds: built.seconds, wpm }));
    return { file, seconds: built.seconds };
  }

  /** Natural-pace speech for the whole passage with per-word positions (cached by text+voice). */
  private async natural(chapter: Chapter, voice: string, nKey: string, allowAi: boolean): Promise<{ pcm: Int16Array; meta: NaturalSpeech }> {
    const rawPath = join(CACHE_DIR, `${nKey}.raw`);
    const metaPath = join(CACHE_DIR, `${nKey}.json`);
    if (existsSync(rawPath) && existsSync(metaPath)) {
      const buf = await fsp.readFile(rawPath);
      const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as NaturalSpeech;
      return { pcm: new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2), meta };
    }
    if (!allowAi) throw new ServiceUnavailableException('AI audio needs to be generated again by the admin.');
    return this.once(`nat:${nKey}`, async () => {
      const client = this.getClient();
      if (!client) throw new ServiceUnavailableException('AI voice is not configured on the server (OPENAI_API_KEY).');
      const words = spokenWords(chapter);
      const hindi = isHindi(chapter);
      const chunks = chunkWords(words);
      const parts: { pcm: Int16Array; starts: number[]; ends: number[]; quality: WordTimings['quality'] }[] = new Array(chunks.length);
      let next = 0;
      const worker = async () => {
        while (next < chunks.length) {
          const idx = next++;
          const [a, b] = chunks[idx];
          parts[idx] = await this.speakChunk(client, words.slice(a, b), voice, hindi);
        }
      };
      await Promise.all([worker(), worker(), worker()]);

      const length = parts.reduce((n, p) => n + p.pcm.length, 0);
      const pcm = new Int16Array(length);
      const all: NaturalWord[] = [];
      let offset = 0;
      for (const p of parts) {
        pcm.set(p.pcm, offset);
        all.push(...sliceWords(pcm, offset, p.pcm.length, p.starts, p.ends));
        offset += p.pcm.length;
      }
      const aligned = parts.filter((p) => p.quality === 'aligned').length;
      const meta: NaturalSpeech = {
        words: all,
        length,
        weights: words.map(pauseWeight),
        quality: aligned === parts.length ? 'aligned' : 'spread',
      };
      await fsp.mkdir(CACHE_DIR, { recursive: true });
      await fsp.writeFile(rawPath, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      await fsp.writeFile(metaPath, JSON.stringify(meta));
      return { pcm, meta };
    });
  }

  /** Speak one piece of the passage and find where each of its words is. */
  private async speakChunk(client: OpenAI, words: string[], voice: string, hindi: boolean) {
    const input = words.join(' ');
    const model = ttsModel();
    let pcm: Int16Array;
    try {
      const res = await client.audio.speech.create({
        model,
        voice,
        input,
        response_format: 'pcm',
        ...(model.startsWith('tts-1') ? {} : {
          instructions: hindi
            ? 'Read this Hindi passage aloud in clear, standard Hindi, as a shorthand (stenography) dictation. Pronounce every word fully and distinctly at an even pace. Read numbers in Hindi. Do not add, skip, repeat or translate any word.'
            : 'Read this passage aloud in clear Indian English, as a shorthand (stenography) dictation. Pronounce every word fully and distinctly at an even pace. Do not add, skip or repeat any word.',
        }),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
    } catch (err) {
      this.logger.warn(`TTS failed: ${(err as Error).message}`);
      throw new ServiceUnavailableException(`AI voice could not be generated: ${(err as Error).message}`);
    }
    if (!pcm.length) throw new ServiceUnavailableException('AI voice returned no audio.');

    // Where each word is spoken: speech recognition with word times, aligned to our words.
    let spoken: SpokenWord[] = [];
    try {
      const res: any = await client.audio.transcriptions.create({
        file: await toFile(wavBytes(pcm), 'chunk.wav', { type: 'audio/wav' }),
        model: 'whisper-1',
        response_format: 'verbose_json',
        timestamp_granularities: ['word'],
        language: hindi ? 'hi' : 'en',
        prompt: input.slice(0, 800),
      });
      spoken = (res.words || []).map((w: any) => ({ word: String(w.word || ''), start: Number(w.start), end: Number(w.end) }))
        .filter((w: SpokenWord) => Number.isFinite(w.start) && Number.isFinite(w.end));
    } catch (err) {
      this.logger.warn(`Word timing of AI voice failed, spreading words evenly: ${(err as Error).message}`);
    }
    const seconds = pcm.length / SAMPLE_RATE;
    const t = spoken.length ? alignWords(words, spoken) : alignWords(words, [{ word: '', start: 0, end: seconds }]);
    return { pcm, starts: t.starts, ends: t.ends, quality: spoken.length ? t.quality : 'spread' as const };
  }

  private async withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await fsp.mkdtemp(join(tmpdir(), 'tts-'));
    try { return await fn(dir); } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }

  private runFfmpeg(cmd: ffmpeg.FfmpegCommand, out: string) {
    return new Promise<void>((resolve, reject) => { cmd.on('end', () => resolve()).on('error', reject).save(out); });
  }

  /** Change speech tempo without changing pitch. */
  private stretch(pcm: Int16Array, tempo: number): Promise<Int16Array> {
    return this.withTemp(async (dir) => {
      const inp = join(dir, 'in.raw');
      const out = join(dir, 'out.raw');
      await fsp.writeFile(inp, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      const filters: string[] = [];
      let t = tempo;
      while (t > 2) { filters.push('atempo=2'); t /= 2; }
      filters.push(`atempo=${t.toFixed(4)}`);
      await this.runFfmpeg(ffmpeg(inp).inputOptions(['-f s16le', `-ar ${SAMPLE_RATE}`, '-ac 1'])
        .audioFilters(filters).outputOptions(['-f s16le', `-ar ${SAMPLE_RATE}`, '-ac 1']), out);
      const buf = await fsp.readFile(out);
      return new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
    });
  }

  private encodeMp3(pcm: Int16Array, out: string): Promise<void> {
    return this.withTemp(async (dir) => {
      const inp = join(dir, 'in.raw');
      await fsp.writeFile(inp, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      const tmp = join(dir, 'out.mp3');
      await this.runFfmpeg(ffmpeg(inp).inputOptions(['-f s16le', `-ar ${SAMPLE_RATE}`, '-ac 1'])
        .audioCodec('libmp3lame').audioBitrate(64).format('mp3'), tmp);
      await fsp.copyFile(tmp, out);
    });
  }
}
