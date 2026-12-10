import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ExamsController } from './exams.controller';
import { ExamsService } from './exams.service';
import { SettingsModule } from '../settings/settings.module';
import { Exam } from '../entities/exam.entity';
import { Chapter } from '../entities/chapter.entity';
import { Result } from '../entities/result.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Exam, Chapter, Result]), SettingsModule],
  controllers: [ExamsController],
  providers: [ExamsService],
  exports: [ExamsService],
})
export class ExamsModule {}
