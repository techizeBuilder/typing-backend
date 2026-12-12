import { krutiToUnicode } from './krutidev';
import {
  assemble, chunkWords, pauseGaps, pauseWeight, quietestPoint, SAMPLE_RATE, scaleWords, sliceWords, targetSamples, tempoFor, wavBytes,
} from './tts-pacing';
import { spokenWords } from './tts-audio.service';
import { FontGroup } from '../entities/chapter.entity';

describe('krutiToUnicode', () => {
  it.each([
    ['Hkkjr', 'भारत'],
    ['fdlh', 'किसी'],
    ['dk;Z', 'कार्य'],
    ['dhfrZ', 'कीर्ति'],
    ['fo|ky;', 'विद्यालय'],
    ['vFkZO;oLFkk', 'अर्थव्यवस्था'],
    ['jk"Vªifr', 'राष्ट्रपति'],
    ['iz/kkuea=h', 'प्रधानमंत्री'],
    ['f{kfrt', 'क्षितिज'],
    ['dk;ZØe', 'कार्यक्रम'],
    ['mÙkj', 'उत्तर'],
    ['vkSj', 'और'],
    ['U;k;ky;', 'न्यायालय'],
    ['Ldwy', 'स्कूल'],
    ['iwoZ', 'पूर्व'],
    ['gSA', 'है।'],
  ])('%s → %s', (kd, uni) => expect(krutiToUnicode(kd)).toBe(uni));
});

describe('spokenWords', () => {
  it('keeps one spoken word per passage word and converts only legacy Hindi fonts', () => {
    const kd = spokenWords({ font_group: FontGroup.STENO_HINDI, hindi_font_type: 'KrutiDev', content_text: 'Hkkjr  ,d\nyksdra=h; ns\'k gSA' } as any);
    expect(kd).toEqual(['भारत', 'एक', 'लोकतंत्रीय', 'देश', 'है।']);
    const en = spokenWords({ font_group: FontGroup.STENO_ENGLISH, content_text: 'Sir, I rise.' } as any);
    expect(en).toEqual(['Sir,', 'I', 'rise.']);
    const mangal = spokenWords({ font_group: FontGroup.STENO_HINDI, hindi_font_type: 'Mangal', content_text: 'भारत एक देश है।' } as any);
    expect(mangal).toEqual(['भारत', 'एक', 'देश', 'है।']);
  });
});

describe('chunkWords', () => {
  it('covers every word in order, stays under the limit and prefers sentence ends', () => {
    const words = Array.from({ length: 400 }, (_, i) => (i % 13 === 12 ? 'end.' : i % 5 === 4 ? 'clause,' : 'word'));
    const chunks = chunkWords(words);
    expect(chunks[0][0]).toBe(0);
    expect(chunks[chunks.length - 1][1]).toBe(400);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i][0]).toBe(chunks[i - 1][1]);
    for (const [a, b] of chunks) {
      expect(words.slice(a, b).join(' ').length).toBeLessThanOrEqual(460);
      if (b < 400) expect(words[b - 1]).toMatch(/[.,]$/);
    }
  });
  it('handles a passage with no punctuation and a tiny passage', () => {
    expect(chunkWords(Array(300).fill('abcdefg')).every(([a, b]) => (b - a) * 8 <= 460)).toBe(true);
    expect(chunkWords(['one'])).toEqual([[0, 1]]);
  });
});

describe('pacing', () => {
  it('weights pauses by punctuation', () => {
    expect(pauseWeight('word')).toBe(1);
    expect(pauseWeight('word,')).toBe(2);
    expect(pauseWeight('end.')).toBe(4);
    expect(pauseWeight('है।')).toBe(4);
    expect(pauseWeight('said."')).toBe(4);
  });

  it('keeps natural tempo in the normal range and stretches only at the extremes', () => {
    const n = 100;
    const natural = targetSamples(n, 150); // speech at 150 wpm
    expect(tempoFor(natural, n, 100)).toBe(1);
    expect(tempoFor(natural, n, 160)).toBeGreaterThan(1); // target faster than speech
    expect(tempoFor(natural, n, 40)).toBeLessThan(1);
    expect(tempoFor(natural, n, 40)).toBeGreaterThanOrEqual(0.85);
  });

  it('pauses make the dictation last exactly n / wpm minutes', () => {
    const weights = [1, 2, 1, 4, 1, 1, 4];
    const speech = SAMPLE_RATE * 2;
    for (const wpm of [40, 60, 80, 100, 120]) {
      const gaps = pauseGaps(speech, weights, wpm);
      expect(gaps[gaps.length - 1]).toBe(0);
      const total = speech + gaps.reduce((a, b) => a + b, 0);
      expect(Math.abs(total / SAMPLE_RATE - (weights.length * 60) / wpm)).toBeLessThan(0.01);
      expect(gaps[3]).toBeGreaterThan(gaps[1]);
      expect(gaps[1]).toBeGreaterThan(gaps[0]);
    }
  });
});

// Synthetic "speech": words are 1 kHz tone bursts separated by short silences.
function fakeSpeech(spans: [number, number][], seconds: number) {
  const pcm = new Int16Array(Math.round(seconds * SAMPLE_RATE));
  for (const [a, b] of spans) {
    for (let i = Math.round(a * SAMPLE_RATE); i < Math.round(b * SAMPLE_RATE); i++) pcm[i] = Math.round(8000 * Math.sin((2 * Math.PI * 1000 * i) / SAMPLE_RATE));
  }
  return pcm;
}

describe('word slicing and assembly', () => {
  const spans: [number, number][] = [[0.1, 0.4], [0.5, 0.9], [0.95, 1.3], [1.5, 1.8]];
  const pcm = fakeSpeech(spans, 2);

  it('finds the silent point between words', () => {
    const p = quietestPoint(pcm, 0.35 * SAMPLE_RATE, 0.55 * SAMPLE_RATE) / SAMPLE_RATE;
    expect(p).toBeGreaterThan(0.4);
    expect(p).toBeLessThan(0.5);
  });

  it('cuts between words even when recognised times are a little off', () => {
    // Recognition says each word ends 50 ms late / starts 50 ms early.
    const words = sliceWords(pcm, 0, pcm.length, spans.map(([a]) => a - 0.05), spans.map(([, b]) => b + 0.05));
    for (let i = 1; i < words.length; i++) {
      const cut = words[i].cut / SAMPLE_RATE;
      expect(cut).toBeGreaterThanOrEqual(spans[i - 1][1] - 0.001);
      expect(cut).toBeLessThanOrEqual(spans[i][0] + 0.001);
    }
    expect(words[0].cut).toBe(0);
  });

  it('assembles words with pauses and reports exact word times, never cutting a word', () => {
    const words = sliceWords(pcm, 0, pcm.length, spans.map(([a]) => a), spans.map(([, b]) => b));
    const gaps = pauseGaps(pcm.length, [1, 1, 4, 1], 60); // 4 words at 60 wpm = 4 s
    const out = assemble(pcm, words, pcm.length, gaps);
    expect(out.seconds).toBeCloseTo(4, 1);
    const rms = (a: number, b: number) => {
      let e = 0; const from = Math.round(a * SAMPLE_RATE); const to = Math.round(b * SAMPLE_RATE);
      for (let k = from; k < to; k++) e += out.pcm[k] * out.pcm[k];
      return Math.sqrt(e / Math.max(1, to - from));
    };
    for (let i = 0; i < spans.length; i++) {
      // The word's slice holds the whole tone burst (8000 amplitude sine → RMS ≈ 5657 while sounding).
      const src = spans[i];
      const slice = out.ends[i] - out.starts[i];
      expect(rms(out.starts[i], out.ends[i]) * Math.sqrt(slice)).toBeGreaterThan(0.95 * 5657 * Math.sqrt(src[1] - src[0]));
      if (i) {
        expect(out.starts[i]).toBeGreaterThan(out.ends[i - 1]);
        expect(rms(out.ends[i - 1] + 0.015, out.starts[i] - 0.015)).toBeLessThan(50); // silence between
      }
    }
    // No speech sample lost or added.
    const voiced = (p: Int16Array) => p.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0);
    expect(voiced(out.pcm)).toBe(voiced(pcm));
  });

  it('scales word positions after a tempo change and keeps them ordered', () => {
    const words = sliceWords(pcm, 0, pcm.length, spans.map(([a]) => a), spans.map(([, b]) => b));
    const scaled = scaleWords(words, pcm.length, pcm.length / 2);
    scaled.forEach((w, i) => {
      expect(w.cut).toBe(Math.round(words[i].cut / 2));
      if (i) expect(w.cut).toBeGreaterThan(scaled[i - 1].cut);
    });
  });

  it('writes a valid WAV header', () => {
    const wav = wavBytes(new Int16Array(100));
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(SAMPLE_RATE);
    expect(wav.length).toBe(44 + 200);
  });
});
