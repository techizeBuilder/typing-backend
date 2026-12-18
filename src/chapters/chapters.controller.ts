import { CHAPTER_DIFFICULTIES, normalizeChoice } from '../common/exam-extras';
import {
  Controller, Get, Post, Put, Delete,
  Body, Query, Param, Req, Res, UseGuards,
  UploadedFile, UseInterceptors, BadRequestException, NotFoundException, StreamableFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { basename, extname, join } from 'path';
import { createReadStream, existsSync, statSync, unlinkSync } from 'fs';
import ffmpeg from 'fluent-ffmpeg';
import { path as ffmpegPath } from '@ffmpeg-installer/ffmpeg';
import type { Request, Response } from 'express';
import { ChaptersService } from './chapters.service';
import { AudioTimingService } from './audio-timing.service';
import { TtsAudioService, TTS_VOICES } from './tts-audio.service';
import { Chapter, FontGroup } from '../entities/chapter.entity';
import { JwtAuthGuard, MediaAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles, RequirePermission } from '../auth/roles.decorator';
import { UserRole } from '../entities/user.entity';
import { cleanChapterInfo } from '../common/management-fields';

// Browsers' <audio> element only decodes mp3/wav/ogg/webm. Recorders often export
// raw MPEG-1, WMA, or AAC audio that uploads fine but fails to play back with
// "format not supported". @ffmpeg-installer bundles a static ffmpeg binary per
// platform (fetched on `npm install`), so this works on the live server too
// without installing ffmpeg system-wide.
ffmpeg.setFfmpegPath(ffmpegPath);

// Nest compiles src/ → dist/src/, so controller lives at dist/src/chapters/
// Go up THREE levels to reach backend root, then into uploads/steno-audio/
const STENO_AUDIO_DIR = join(__dirname, '..', '..', '..', 'uploads', 'steno-audio');

// audio_source / tts_voice come from the admin form; tts_key is server-managed.
function cleanAudioFields(d: any) {
  if (!d) return;
  delete d.tts_key;
  if (d.audio_source !== undefined) {
    if (d.audio_source !== 'file' && d.audio_source !== 'ai') throw new BadRequestException('Audio source must be file or ai.');
  }
  if (d.tts_voice !== undefined && d.tts_voice !== null && d.tts_voice !== '') {
    if (!TTS_VOICES.includes(String(d.tts_voice))) throw new BadRequestException('Unknown AI voice.');
  } else if (d.tts_voice === '') d.tts_voice = null;
}

/** ?wpm= for AI dictations: a whole number 20-300 in steps of 5 (bounds the cached files). */
function parseWpm(v?: string): number | null {
  if (v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 20 || n > 300 || n % 5 !== 0) throw new BadRequestException('wpm must be 20-300 in steps of 5.');
  return n;
}

/**
 * Stream an audio file honouring HTTP Range requests. Browsers need 206 partial
 * responses to seek in audio they have not downloaded yet (e.g. jumping to the
 * start of a chosen word range); without them playback restarts from 0.
 */
function audioFile(path: string, mime: string, req: Request, res: Response): StreamableFile {
  const size = statSync(path).size;
  res.set({ 'Content-Type': mime, 'Accept-Ranges': 'bytes' });
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (m && (m[1] || m[2]) && size > 0) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.status(416).set({ 'Content-Range': `bytes */${size}` });
      return new StreamableFile(Buffer.alloc(0));
    }
    start = Math.max(0, start); end = Math.max(start, end);
    res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${size}` });
    return new StreamableFile(createReadStream(path, { start, end }), { length: end - start + 1 });
  }
  return new StreamableFile(createReadStream(path), { length: size });
}

const audioStorage = diskStorage({
  destination: (_req, _file, cb) => {
    // Create directory if it doesn't exist (safety net)
    const fs = require('fs');
    fs.mkdirSync(STENO_AUDIO_DIR, { recursive: true });
    cb(null, STENO_AUDIO_DIR);
  },
  filename: (_req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, `steno-${unique}${extname(file.originalname)}`);
  },
});

@Controller('chapters')
export class ChaptersController {
  constructor(
    private readonly chaptersService: ChaptersService,
    private readonly audioTiming: AudioTimingService,
    private readonly ttsAudio: TtsAudioService,
  ) {}

  /**
   * When each passage word is spoken in the audio (OpenAI Whisper, cached).
   * AI dictations: exact times from generation; ?wpm= gives them for that speed.
   */
  @Get(':id/word-timings')
  @UseGuards(JwtAuthGuard)
  async wordTimings(@Param('id') id: string, @Query('wpm') wpmQ?: string) {
    const wpm = parseWpm(wpmQ);
    if (wpm) {
      const chapter = await this.chaptersService.findOne(id);
      if (!chapter) throw new NotFoundException('Test not found');
      const v = await this.ttsAudio.variant(chapter, wpm);
      if (v) return v.timings;
    }
    return this.audioTiming.timingsFor(id);
  }

  /** Generate the AI text-to-speech dictation (admin). Reused if text, speed and voice are unchanged. */
  @Post(':id/ai-audio')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN, UserRole.SUBADMIN)
  @RequirePermission('chapters')
  generateAiAudio(@Param('id') id: string, @Body() body: { voice?: string }) {
    if (body?.voice && !TTS_VOICES.includes(String(body.voice))) throw new BadRequestException('Unknown AI voice.');
    return this.ttsAudio.generate(id, body?.voice);
  }

  // Passages are institute content: signed-in users only.
  @Get()
  @UseGuards(JwtAuthGuard)
  findAll(
    @Query('fontGroup') fontGroup: FontGroup,
    @Query('testType') testType: string,
    @Query('examId') examId: string,
    @Query('summary') summary?: string,
  ): Promise<Chapter[]> {
    return this.chaptersService.findFiltered(
      fontGroup, testType, examId,
      summary === '1' || summary === 'true',
    );
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN, UserRole.SUBADMIN)
  @RequirePermission('chapters')
  async create(@Body() chapterData: Partial<Chapter>): Promise<Partial<Chapter>> {
    cleanChapterInfo(chapterData);
    cleanAudioFields(chapterData);
    normalizeChoice(chapterData, 'difficulty', CHAPTER_DIFFICULTIES);
    const saved = await this.chaptersService.create(chapterData);
    // Don't echo the full passage back. Some production proxies/WAFs scan response
    // bodies and block large non-ASCII payloads (e.g. Hindi Mangal text) with a 403
    // AFTER the row is already saved — the admin then sees a bogus error. The
    // frontend only needs the id + metadata of the created chapter.
    const { content_text, content_html, ...slim } = saved;
    return slim;
  }

  @Put(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN, UserRole.SUBADMIN)
  @RequirePermission('chapters')
  update(@Param('id') id: string, @Body() chapterData: Partial<Chapter>): Promise<any> {
    cleanChapterInfo(chapterData);
    cleanAudioFields(chapterData);
    normalizeChoice(chapterData, 'difficulty', CHAPTER_DIFFICULTIES);
    return this.chaptersService.update(id, chapterData);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN, UserRole.SUBADMIN)
  @RequirePermission('chapters')
  remove(@Param('id') id: string): Promise<any> {
    return this.chaptersService.remove(id);
  }

  /** Stream steno audio file for a chapter — works through any proxy */
  @Get(':id/audio')
  @UseGuards(MediaAuthGuard)
  async streamAudio(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Query('wpm') wpmQ?: string,
  ): Promise<StreamableFile> {
    const chapter = await this.chaptersService.findOne(id);
    if (!chapter?.audio_url) throw new NotFoundException('No audio for this chapter');

    // AI dictation at another speed: built from the cached speech (no AI call).
    const wpm = parseWpm(wpmQ);
    const variant = wpm ? await this.ttsAudio.variant(chapter, wpm) : null;
    if (variant) {
      return audioFile(variant.path, 'audio/mpeg', req, res);
    }

    // audio_url is stored as  /uploads/steno-audio/filename.mp3
    // __dirname (compiled) = .../backend/dist/src/chapters → go up 3 to backend root
    const relativePath = chapter.audio_url.replace(/^\//, '');
    const audioPath = join(__dirname, '..', '..', '..', relativePath);

    if (!existsSync(audioPath)) {
      throw new NotFoundException(`Audio file not found on server: ${relativePath}`);
    }

    const ext = audioPath.split('.').pop()?.toLowerCase();
    const mime = ext === 'wav' ? 'audio/wav' : ext === 'ogg' ? 'audio/ogg' : 'audio/mpeg';
    return audioFile(audioPath, mime, req, res);
  }

  /** Upload / replace steno audio for a chapter */
  @Post(':id/audio')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN, UserRole.SUBADMIN)
  @RequirePermission('chapters')
  @UseInterceptors(FileInterceptor('audio', { storage: audioStorage }))
  async uploadAudio(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('No audio file uploaded');

    // Normalize every upload to mp3 so playback never depends on what format
    // the admin's recorder happened to export (mpeg, wma, m4a, ...).
    if (extname(file.path).toLowerCase() !== '.mp3') {
      const mp3Path = file.path.slice(0, -extname(file.path).length) + '.mp3';
      try {
        await new Promise<void>((resolve, reject) => {
          ffmpeg(file.path)
            .audioCodec('libmp3lame')
            .format('mp3')
            .on('end', () => resolve())
            .on('error', reject)
            .save(mp3Path);
        });
      } catch (err) {
        throw new BadRequestException(
          `Could not read this audio file (unrecognized/corrupt format): ${(err as Error).message}`,
        );
      }
      unlinkSync(file.path);
      file.filename = basename(mp3Path);
    }

    const audioUrl = `/uploads/steno-audio/${file.filename}`;
    await this.chaptersService.update(id, { audio_url: audioUrl, audio_source: 'file', tts_key: null } as any);
    return { audio_url: audioUrl };
  }
}
