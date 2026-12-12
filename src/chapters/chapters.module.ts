import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MulterModule } from '@nestjs/platform-express';
import { ChaptersController } from './chapters.controller';
import { ChaptersService } from './chapters.service';
import { AudioTimingService } from './audio-timing.service';
import { TtsAudioService } from './tts-audio.service';
import { Chapter } from '../entities/chapter.entity';
import { Exam } from '../entities/exam.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([Chapter, Exam]),
    MulterModule.register({}),
  ],
  controllers: [ChaptersController],
  providers: [ChaptersService, AudioTimingService, TtsAudioService],
  exports: [ChaptersService],
})
export class ChaptersModule {}
