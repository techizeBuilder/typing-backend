import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Result } from '../entities/result.entity';
import { User } from '../entities/user.entity';
import { zonedDate, zonedDayEnd, zonedDayStart, zonedNow } from '../common/zoned-time';
import { SettingsService } from '../settings/settings.service';
import { computeResultMetrics } from './result-metrics';

export interface ResultFilters {
  search?: string;
  from?: string;
  to?: string;
  course?: string;
  testType?: string;
  examName?: string;
  kind?: 'typing' | 'steno';
  chapterId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One live test may be taken this many times per student, whichever exam it is opened
// from. Keep in step with MAX_LIVE_ATTEMPTS in the frontend (features/exams/examData.js).
export const MAX_LIVE_ATTEMPTS = 3;

@Injectable()
export class ResultsService implements OnModuleInit {
  private readonly logger = new Logger(ResultsService.name);

  constructor(
    @InjectRepository(Result)
    private resultsRepository: Repository<Result>,
    @InjectRepository(User)
    private usersRepository: Repository<User>,
    private readonly settingsService: SettingsService,
  ) {}

  async onModuleInit() {
    // Ensure the test_type column exists (added so we can show Live test
    // results separately on the student "My Results" page).
    try {
      await this.resultsRepository.query(
        `ALTER TABLE results ADD COLUMN IF NOT EXISTS test_type VARCHAR`,
      );
      // Backfill existing rows by inheriting the chapter's test_type when possible.
      await this.resultsRepository.query(
        `UPDATE results r
         SET test_type = c.test_type
         FROM chapters c
         WHERE r.chapter_id = c.id AND r.test_type IS NULL`,
      );
    } catch (err) {
      this.logger.warn(`Could not ensure results.test_type column: ${err?.message || err}`);
    }

    // Indexes for the hot lookup paths: per-student history, per-chapter ranks,
    // and the date-ordered admin list / leaderboard date filters.
    try {
      await this.resultsRepository.query(
        `CREATE INDEX IF NOT EXISTS idx_results_student_id ON results (student_id)`,
      );
      await this.resultsRepository.query(
        `CREATE INDEX IF NOT EXISTS idx_results_chapter_id ON results (chapter_id)`,
      );
      await this.resultsRepository.query(
        `CREATE INDEX IF NOT EXISTS idx_results_date_taken ON results (date_taken DESC)`,
      );
    } catch (err) {
      this.logger.warn(`Could not ensure results indexes: ${err?.message || err}`);
    }
  }

  // Accept either a UUID (student_id) OR the human-readable login id (user_id).
  // If the parameter doesn't look like a UUID, look up the user by user_id first
  // and use their UUID for the result query. This keeps the endpoint resilient
  // to clients that still send the old (non-UUID) identifier from cached sessions.
  async findByUser(idOrLoginId: string): Promise<Result[]> {
    let uuid = idOrLoginId;
    if (!UUID_RE.test(idOrLoginId)) {
      const user = await this.usersRepository.findOne({ where: { user_id: idOrLoginId } });
      if (!user) return [];
      uuid = user.id;
    }
    return this.resultsRepository.find({
      where: { student_id: uuid },
      // 'chapter' is loaded so the result screen can show the full uploaded passage
      // (content_text) as the "Original Passage", not just the trimmed reference_words.
      relations: ['exam', 'chapter'],
      order: { date_taken: 'DESC' },
    });
  }

  // lean=true returns only the tiny per-row fields the admin DASHBOARD aggregates
  // (counts + stored nwpm by date). No relations, no raw grading data. The full
  // (non-lean) variant is kept for backward compatibility but is very heavy —
  // page through findPage() instead.
  findAll(lean = false): Promise<Result[]> {
    if (lean) {
      return this.resultsRepository
        .createQueryBuilder('result')
        .select(['result.id', 'result.nwpm', 'result.mode', 'result.test_type', 'result.date_taken'])
        .orderBy('result.date_taken', 'DESC')
        .getMany();
    }
    return this.resultsRepository.find({
      relations: ['exam', 'user', 'chapter'],
      order: { date_taken: 'DESC' },
    });
  }

  // Paged + filtered admin results list. The raw grading fields (user_input,
  // reference_words, word_statuses, pattern_data) stay included because the admin
  // table re-derives NWPM/GWPM/accuracy from them (frontend resultMetrics.js) —
  // but only for one page of rows at a time, and the joined relations are trimmed
  // to the handful of fields the table shows (no chapter passage, no password hash).
  // pageSize <= 0 returns ALL matching rows (used by the export buttons).
  async findPage(opts: ResultFilters & { page: number; pageSize: number }): Promise<{ rows: Result[]; total: number }> {
    const qb = this.resultsRepository.createQueryBuilder('result')
      .leftJoin('result.user', 'user')
      .addSelect(['user.id', 'user.name', 'user.user_id', 'user.category'])
      .leftJoin('result.exam', 'exam')
      .addSelect(['exam.id', 'exam.name', 'exam.test_time_minutes'])
      .leftJoin('result.chapter', 'chapter')
      .addSelect(['chapter.id', 'chapter.chapter_no', 'chapter.name', 'chapter.difficulty', 'chapter.steno_speed'])
      .orderBy('result.date_taken', 'DESC');
    this.applyFilters(qb, opts);

    const total = await qb.getCount();
    if (opts.pageSize > 0) {
      qb.skip(Math.max(0, opts.page - 1) * opts.pageSize).take(opts.pageSize);
    }
    const rows = await qb.getMany();
    if (opts.kind === 'steno') await this.attachAttemptNumbers(rows);
    return { rows, total };
  }

  // Attempt number of each result on its dictation, oldest first (steno result cards).
  private async attachAttemptNumbers(rows: Result[]) {
    const chapterIds = [...new Set(rows.map((r) => r.chapter_id).filter(Boolean))];
    if (chapterIds.length === 0) return;
    const numbers = await this.resultsRepository.query(
      `SELECT id, ROW_NUMBER() OVER (PARTITION BY student_id, chapter_id ORDER BY date_taken) AS attempt_no
       FROM results WHERE chapter_id = ANY($1::uuid[])`,
      [chapterIds],
    );
    const byId = new Map<string, number>(numbers.map((n: any) => [n.id, Number(n.attempt_no)]));
    rows.forEach((r: any) => { r.attempt_no = byId.get(r.id) ?? 1; });
  }

  // Low-scoring steno attempts can be removed; every other result is permanent.
  async deleteLowScoreSteno(id: string, user: { userId: string; staff: boolean }): Promise<void> {
    const row = await this.resultsRepository.findOne({ where: { id } });
    if (!row) throw new NotFoundException('Result not found.');
    if (!user.staff && row.student_id !== user.userId) throw new ForbiddenException('You can only delete your own results.');
    const m = computeResultMetrics(row);
    if (!m.percentBased) throw new BadRequestException('Only steno results can be deleted.');
    if (m.accuracy >= 30) throw new BadRequestException('Only attempts with accuracy below 30% can be deleted.');
    await this.resultsRepository.delete(id);
    this.logger.log(`Deleted steno result ${id} (accuracy ${m.accuracy}%)`);
  }

  // Filters shared by the admin results list and its statistics.
  private applyFilters(qb: any, opts: ResultFilters) {

    if (opts.search) {
      qb.andWhere('(user.name ILIKE :search OR user.user_id ILIKE :search)', {
        search: `%${opts.search}%`,
      });
    }
    // From / To are India calendar days, whatever time zone the server runs in.
    if (opts.from) qb.andWhere('result.date_taken >= :from', { from: zonedDayStart(opts.from) });
    if (opts.to) qb.andWhere('result.date_taken <= :to', { to: zonedDayEnd(opts.to) });
    // category holds one or more courses ("Typing English, Steno Hindi"): match any of them.
    if (opts.course) qb.andWhere("(:course = ANY(string_to_array(regexp_replace(COALESCE(user.category, ''), '\\s*,\\s*', ',', 'g'), ',')))", { course: opts.course });
    if (opts.testType) qb.andWhere('result.test_type = :testType', { testType: opts.testType });
    if (opts.examName === 'Practice') {
      qb.andWhere('result.exam_id IS NULL');
    } else if (opts.examName) {
      qb.andWhere('exam.name = :examName', { examName: opts.examName });
    }
    if (opts.kind === 'steno') qb.andWhere("COALESCE(result.mode, '') ILIKE '%steno%'");
    else if (opts.kind === 'typing') qb.andWhere("COALESCE(result.mode, '') NOT ILIKE '%steno%'");
    if (opts.chapterId) qb.andWhere('result.chapter_id = :chapterId', { chapterId: opts.chapterId });
  }

  // Statistics for the admin results page over ALL results matching the filters.
  // Scores are re-derived with computeResultMetrics (the same formula as the results
  // table and the result screen); qualification uses the result's own stored pattern.
  async stats(opts: ResultFilters) {
    const qb = this.resultsRepository.createQueryBuilder('result')
      .select(['result.id', 'result.user_input', 'result.reference_words', 'result.word_statuses', 'result.total_strokes', 'result.time_elapsed',
        'result.mode', 'result.pattern_data', 'result.gwpm', 'result.nwpm', 'result.accuracy', 'result.full_errors', 'result.half_errors',
        'result.date_taken', 'result.test_type'])
      .leftJoin('result.user', 'user')
      .leftJoin('result.exam', 'exam')
      .leftJoin('result.chapter', 'chapter')
      .addSelect(['chapter.id', 'chapter.difficulty'])
      .orderBy('result.id', 'ASC');
    this.applyFilters(qb, opts);

    const acc = { total: 0, qualified: 0, gwpm: 0, nwpm: 0, accuracy: 0, typing: 0, steno: 0, live: 0, preload: 0 };
    const buckets = [0, 0, 0, 0]; // net WPM: 60+, 40-59, 25-39, below 25
    const difficulty: Record<string, { count: number; nwpm: number }> = {};
    const daily: Record<string, { count: number; gwpm: number; nwpm: number; accuracy: number; qualified: number }> = {};
    const BATCH = 500;
    for (let offset = 0; ; offset += BATCH) {
      const rows = await qb.skip(offset).take(BATCH).getMany();
      for (const r of rows) {
        const m = computeResultMetrics(r);
        // Same rule as the result page (utils/scoring.js, driven by the stored pattern).
        const qualified = m.qualified;
        acc.total += 1; acc.gwpm += m.gwpm; acc.nwpm += m.nwpm; acc.accuracy += m.accuracy;
        if (qualified) acc.qualified += 1;
        if ((r.mode || '').toLowerCase().includes('steno')) acc.steno += 1; else acc.typing += 1;
        if (r.test_type === 'Live Test') acc.live += 1; else acc.preload += 1;
        buckets[m.nwpm >= 60 ? 0 : m.nwpm >= 40 ? 1 : m.nwpm >= 25 ? 2 : 3] += 1;
        const level = (r as any).chapter?.difficulty || 'Not set';
        const d = (difficulty[level] = difficulty[level] || { count: 0, nwpm: 0 });
        d.count += 1; d.nwpm += m.nwpm;
        const day = zonedDate(r.date_taken);
        const x = (daily[day] = daily[day] || { count: 0, gwpm: 0, nwpm: 0, accuracy: 0, qualified: 0 });
        x.count += 1; x.gwpm += m.gwpm; x.nwpm += m.nwpm; x.accuracy += m.accuracy; if (qualified) x.qualified += 1;
      }
      if (rows.length < BATCH) break;
    }
    const avg = (sum: number, n: number) => (n ? Math.round((sum / n) * 100) / 100 : 0);
    return {
      total: acc.total,
      qualified: acc.qualified,
      not_qualified: acc.total - acc.qualified,
      avg_gwpm: avg(acc.gwpm, acc.total),
      avg_nwpm: avg(acc.nwpm, acc.total),
      avg_accuracy: avg(acc.accuracy, acc.total),
      typing: acc.typing, steno: acc.steno, live: acc.live, preload: acc.preload,
      buckets: [
        { label: '60+ WPM', count: buckets[0] }, { label: '40-59 WPM', count: buckets[1] },
        { label: '25-39 WPM', count: buckets[2] }, { label: 'Below 25 WPM', count: buckets[3] },
      ],
      difficulty: ['Easy', 'Moderate', 'Hard', 'Not set'].filter((l) => difficulty[l]).map((l) => ({ level: l, count: difficulty[l].count, avg_nwpm: avg(difficulty[l].nwpm, difficulty[l].count) })),
      daily: Object.keys(daily).sort().map((day) => ({
        date: day, count: daily[day].count, qualified: daily[day].qualified,
        avg_gwpm: avg(daily[day].gwpm, daily[day].count), avg_nwpm: avg(daily[day].nwpm, daily[day].count), avg_accuracy: avg(daily[day].accuracy, daily[day].count),
      })),
    };
  }

  // Full single-result detail (including the chapter's complete passage text)
  // for the admin "View" action — fetched on demand instead of shipping it for
  // every row in the list.
  findOneFull(id: string): Promise<Result | null> {
    return this.resultsRepository.findOne({
      where: { id },
      relations: ['exam', 'user', 'chapter'],
    });
  }

  async create(resultData: Partial<Result>): Promise<Result> {
    // If the client supplied a non-UUID student_id (e.g. the login user_id from
    // an outdated session), translate it to the real UUID before insert so the
    // row doesn't fail the uuid column constraint.
    if (resultData.student_id && !UUID_RE.test(resultData.student_id)) {
      const user = await this.usersRepository.findOne({ where: { user_id: resultData.student_id } });
      if (user) resultData.student_id = user.id;
    }

    // Sanitize numeric fields so a bad/edge-case calculation client-side
    // (e.g. accuracy of -1900% when mistakes >> words) doesn't trigger a
    // "numeric field overflow" on the accuracy decimal(5,2) column.
    const clampInt = (n: any, min: number, max: number, fallback: number) => {
      const v = Number(n);
      if (!Number.isFinite(v)) return fallback;
      return Math.max(min, Math.min(max, Math.round(v)));
    };
    if (resultData.accuracy !== undefined && resultData.accuracy !== null) {
      const v = Number(resultData.accuracy);
      resultData.accuracy = Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0;
    }
    if (resultData.gwpm !== undefined) resultData.gwpm = clampInt(resultData.gwpm, 0, 100000, 0);
    if (resultData.nwpm !== undefined) resultData.nwpm = clampInt(resultData.nwpm, 0, 100000, 0);
    if (resultData.total_errors !== undefined) resultData.total_errors = clampInt(resultData.total_errors, 0, 1000000, 0);
    if (resultData.full_errors !== undefined) resultData.full_errors = clampInt(resultData.full_errors, 0, 1000000, 0);
    if (resultData.half_errors !== undefined) resultData.half_errors = clampInt(resultData.half_errors, 0, 1000000, 0);
    if (resultData.total_strokes !== undefined) resultData.total_strokes = clampInt(resultData.total_strokes, 0, 10000000, 0);
    if (resultData.time_elapsed !== undefined) resultData.time_elapsed = clampInt(resultData.time_elapsed, 0, 86400, 0);

    const result = this.resultsRepository.create(resultData);
    if (!result.chapter_id) return this.resultsRepository.save(result);

    // The stored test decides whether it is live, not the test_type sent by the client.
    const [chapter] = await this.resultsRepository.manager.query('SELECT test_type FROM chapters WHERE id = $1', [result.chapter_id]);
    if (chapter?.test_type !== 'Live Test') return this.resultsRepository.save(result);

    return this.resultsRepository.manager.transaction(async (m) => {
      // Same student + test: one save at a time, so two tabs cannot both take the last attempt.
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`live-attempt:${result.student_id}:${result.chapter_id}`]);
      const used = await m.count(Result, { where: { student_id: result.student_id, chapter_id: result.chapter_id } });
      if (used >= MAX_LIVE_ATTEMPTS) throw new BadRequestException(`You have already taken this live test ${MAX_LIVE_ATTEMPTS} times. This attempt was not saved.`);
      return m.save(result);
    });
  }

  // Rank of a specific student inside a chapter's leaderboard, ranked by
  // best NWPM (tie-broken by accuracy desc, then earliest date).
  async getChapterRank(chapterId: string, studentId: string, opts: { staff?: boolean } = {}): Promise<{ rank: number | null; total: number; best: Result | null; pending_until?: string }> {
    if (!chapterId || !studentId) return { rank: null, total: 0, best: null };
    let uuid = studentId;
    if (!UUID_RE.test(studentId)) {
      const user = await this.usersRepository.findOne({ where: { user_id: studentId } });
      if (!user) return { rank: null, total: 0, best: null };
      uuid = user.id;
    }
    const rows = await this.resultsRepository.find({
      where: { chapter_id: chapterId },
      relations: ['exam'],
      order: { date_taken: 'ASC' },
    });
    if (rows.length === 0) return { rank: null, total: 0, best: null };
    // Pattern "Show Rank: After Live Test Session End": students see no rank until
    // the test's day is over (India time). Staff always see it.
    if (!opts.staff && rows[0].exam?.result_pattern?.live_rank_mode === 'after_session') {
      const [chapter] = await this.resultsRepository.manager.query(`SELECT to_char(test_date, 'YYYY-MM-DD') AS d FROM chapters WHERE id = $1`, [chapterId]);
      if (chapter?.d && zonedNow().date <= chapter.d) return { rank: null, total: 0, best: null, pending_until: chapter.d };
    }
    // Steno dictations rank on the percentage (then net speed), typing on net speed.
    const percentOf = (r: Result) => {
      const m = computeResultMetrics(r);
      return m.percentBased ? m.accuracy : 0;
    };
    // Reduce to one best row per student
    const bestByStudent = new Map<string, Result>();
    for (const r of rows) {
      const cur = bestByStudent.get(r.student_id);
      if (!cur) { bestByStudent.set(r.student_id, r); continue; }
      const better =
        percentOf(r) > percentOf(cur) ||
        (percentOf(r) === percentOf(cur) && (Number(r.nwpm) > Number(cur.nwpm) ||
        (Number(r.nwpm) === Number(cur.nwpm) && Number(r.accuracy) > Number(cur.accuracy))));
      if (better) bestByStudent.set(r.student_id, r);
    }
    const ranked = Array.from(bestByStudent.values()).sort((a, b) => {
      if (percentOf(b) !== percentOf(a)) return percentOf(b) - percentOf(a);
      if (Number(b.nwpm) !== Number(a.nwpm)) return Number(b.nwpm) - Number(a.nwpm);
      if (Number(b.accuracy) !== Number(a.accuracy)) return Number(b.accuracy) - Number(a.accuracy);
      return new Date(a.date_taken).getTime() - new Date(b.date_taken).getTime();
    });
    const idx = ranked.findIndex(r => r.student_id === uuid);
    const best = idx >= 0 ? ranked[idx] : null;
    return {
      rank: idx >= 0 ? idx + 1 : null,
      total: ranked.length,
      best,
    };
  }

  // Deletes result rows older than `retentionDays`, keeping the most recent
  // window of data. Used by the admin dashboard's "Clear Results" button.
  async clearOldResults(retentionDays = 10): Promise<number> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - retentionDays);
    const result = await this.resultsRepository
      .createQueryBuilder()
      .delete()
      .from(Result)
      .where('date_taken < :cutoff', { cutoff })
      .execute();
    const deleted = result.affected || 0;
    this.logger.log(`Cleared ${deleted} result(s) older than ${retentionDays} day(s) (cutoff=${cutoff.toISOString()})`);
    return deleted;
  }

  // Admin leaderboard: each student's best attempt in the filtered set, ranked by the
  // re-derived net speed (computeResultMetrics, as on the result screen), then accuracy,
  // then earliest attempt — the same order the old in-browser ranking used. Only the
  // top `limit` rows plus summary figures are returned (no raw typing data).
  async adminLeaderboard(opts: {
    from?: string; to?: string; testType?: 'Live Test' | 'Pre-load Test'; kind?: 'typing' | 'steno';
    examName?: string; course?: string; search?: string; limit?: number;
  }) {
    const qb = this.resultsRepository.createQueryBuilder('result')
      .select(['result.id', 'result.user_input', 'result.reference_words', 'result.word_statuses', 'result.total_strokes', 'result.time_elapsed',
        'result.mode', 'result.pattern_data', 'result.gwpm', 'result.nwpm', 'result.accuracy', 'result.full_errors', 'result.half_errors',
        'result.date_taken', 'result.student_id'])
      .innerJoin('result.user', 'user').addSelect(['user.id', 'user.name', 'user.user_id', 'user.category', 'user.roll_no'])
      .innerJoin('result.chapter', 'chapter').addSelect(['chapter.id', 'chapter.chapter_no', 'chapter.name', 'chapter.test_type'])
      .leftJoin('result.exam', 'exam').addSelect(['exam.id', 'exam.name'])
      .orderBy('result.id', 'ASC');
    // Never show results dated after today.
    const endOfToday = zonedDayEnd(zonedDate(new Date()));
    if (opts.from) qb.andWhere('result.date_taken >= :lbStart', { lbStart: zonedDayStart(opts.from) });
    let end = endOfToday;
    if (opts.to) { end = zonedDayEnd(opts.to); if (end > endOfToday) end = endOfToday; }
    qb.andWhere('result.date_taken <= :lbEnd', { lbEnd: end });
    if (opts.testType === 'Live Test') qb.andWhere("chapter.test_type = 'Live Test'");
    else if (opts.testType === 'Pre-load Test') qb.andWhere("chapter.test_type <> 'Live Test'");
    if (opts.kind === 'steno') qb.andWhere("COALESCE(result.mode, '') ILIKE '%steno%'");
    else if (opts.kind === 'typing') qb.andWhere("COALESCE(result.mode, '') NOT ILIKE '%steno%'");
    if (opts.examName === 'Self Practice') qb.andWhere('result.exam_id IS NULL');
    else if (opts.examName) qb.andWhere('exam.name = :lbExam', { lbExam: opts.examName });
    if (opts.course) qb.andWhere("(:lbCourse = ANY(string_to_array(regexp_replace(COALESCE(user.category, ''), '\\s*,\\s*', ',', 'g'), ',')))", { lbCourse: opts.course });
    if (opts.search) qb.andWhere('(user.name ILIKE :lbSearch OR user.user_id ILIKE :lbSearch OR user.roll_no ILIKE :lbSearch)', { lbSearch: `%${opts.search}%` });

    const best = new Map<string, any>();
    // The Steno tab ranks on the percentage first; typing and mixed lists on net speed.
    const byPercent = opts.kind === 'steno';
    const better = (a: any, b: any) => (byPercent && a.accuracy !== b.accuracy ? a.accuracy > b.accuracy : a.nwpm !== b.nwpm ? a.nwpm > b.nwpm : a.accuracy !== b.accuracy ? a.accuracy > b.accuracy : new Date(a.date_taken) < new Date(b.date_taken));
    const examNames = new Set<string>();
    const BATCH = 500;
    for (let offset = 0; ; offset += BATCH) {
      const rows = await qb.skip(offset).take(BATCH).getMany();
      for (const r of rows as any[]) {
        const m = computeResultMetrics(r);
        const row = {
          student_id: r.student_id, name: r.user?.name || '—', user_id: r.user?.user_id || '', roll_no: r.user?.roll_no || '', category: r.user?.category || '',
          exam_name: r.exam?.name || 'Self Practice', chapter_no: r.chapter?.chapter_no || '', chapter_name: r.chapter?.name || '',
          test_type: r.chapter?.test_type === 'Live Test' ? 'Live' : 'Preload', mode: r.mode || '', date_taken: r.date_taken,
          gwpm: m.gwpm, nwpm: m.nwpm, accuracy: m.accuracy,
        };
        examNames.add(row.exam_name);
        const cur = best.get(row.student_id);
        if (!cur || better(row, cur)) best.set(row.student_id, row);
      }
      if (rows.length < BATCH) break;
    }
    const ranked = [...best.values()].sort((a, b) => (byPercent ? b.accuracy - a.accuracy : 0) || (b.nwpm - a.nwpm) || (b.accuracy - a.accuracy) || (new Date(a.date_taken).getTime() - new Date(b.date_taken).getTime()));
    const n = ranked.length;
    const byCourse: Record<string, number> = {};
    ranked.forEach((r) => (r.category ? r.category.split(',').map((c: string) => c.trim()).filter(Boolean) : ['Not set']).forEach((c: string) => { byCourse[c] = (byCourse[c] || 0) + 1; }));
    const limit = Math.min(500, Math.max(1, opts.limit || 100));
    return {
      participants: n,
      top: ranked.slice(0, limit).map((r, i) => ({ rank: i + 1, ...r })),
      topper: ranked[0] ? { name: ranked[0].name, nwpm: ranked[0].nwpm, gwpm: ranked[0].gwpm } : null,
      highest_nwpm: n ? ranked[0].nwpm : 0,
      highest_gwpm: n ? Math.max(...ranked.map((r) => r.gwpm)) : 0,
      highest_gwpm_by: n ? ranked.reduce((a, b) => (b.gwpm > a.gwpm ? b : a)).name : '',
      avg_accuracy: n ? Math.round((ranked.reduce((t, r) => t + r.accuracy, 0) / n) * 100) / 100 : 0,
      typing: ranked.filter((r) => !r.mode.toLowerCase().includes('steno')).length,
      steno: ranked.filter((r) => r.mode.toLowerCase().includes('steno')).length,
      by_course: Object.entries(byCourse).sort((a, b) => b[1] - a[1]).map(([course, count]) => ({ course, count })),
      exams: [...examNames].sort(),
    };
  }

  async getLeaderboard(period?: string, from?: string, to?: string): Promise<any[]> {
    // Return all Live Test results with exam name; frontend handles dedup + filter + top-N
    // and the participant count. period === 'today' restricts to results recorded today
    // (used by the admin "Top Performer of the Day" leaderboard); from/to restrict to an
    // admin-selected date range.
    const qb = this.resultsRepository.createQueryBuilder('result')
      .select('users.name', 'username')
      .addSelect('users.user_id', 'user_id')
      .addSelect('result.nwpm', 'max_nwpm')
      .addSelect('result.gwpm', 'max_gwpm')
      .addSelect('result.accuracy', 'max_accuracy')
      .addSelect('exams.name', 'exam_name')
      .addSelect('result.date_taken', 'date_taken')
      // Raw grading inputs so the frontend can re-derive the CANONICAL nwpm/gwpm/
      // accuracy via computeResultMetrics() — the same recompute ResultScreen and
      // the admin results table already apply, because the engine-stored columns
      // above (max_nwpm/max_gwpm/max_accuracy) can drift from the true value for
      // typing results (see resultMetrics.js). Ranking on the raw stored columns
      // is what let a 0/0/100% row outrank real attempts.
      .addSelect('result.gwpm', 'gwpm')
      .addSelect('result.nwpm', 'nwpm')
      .addSelect('result.accuracy', 'accuracy')
      .addSelect('result.full_errors', 'full_errors')
      .addSelect('result.half_errors', 'half_errors')
      .addSelect('result.total_strokes', 'total_strokes')
      .addSelect('result.time_elapsed', 'time_elapsed')
      .addSelect('result.mode', 'mode')
      .addSelect('result.pattern_data', 'pattern_data')
      .addSelect('result.user_input', 'user_input')
      .addSelect('result.reference_words', 'reference_words')
      .addSelect('result.word_statuses', 'word_statuses')
      .innerJoin('users', 'users', 'users.id = result.student_id')
      .innerJoin('chapters', 'chapters', 'chapters.id = result.chapter_id')
      .leftJoin('exams', 'exams', 'exams.id = result.exam_id')
      .where('chapters.test_type = :testType', { testType: 'Live Test' });

    if (from || to) {
      // Admin date-range filter. `from`/`to` are YYYY-MM-DD; include the whole `to` day.
      // The leaderboard only shows data up to the current date, so a `to` in the
      // future is capped at the end of today.
      const endOfToday = zonedDayEnd(zonedDate(new Date()));
      if (from) qb.andWhere('result.date_taken >= :start', { start: zonedDayStart(from) });
      let end = endOfToday;
      if (to) {
        end = zonedDayEnd(to);
        if (end > endOfToday) end = endOfToday;
      }
      qb.andWhere('result.date_taken <= :end', { end });
    } else if (period === 'today') {
      // Admin "Top Performer of the Day" — live, un-gated view of today's results.
      const today = zonedDate(new Date());
      qb.andWhere('result.date_taken >= :start AND result.date_taken <= :end', { start: zonedDayStart(today), end: zonedDayEnd(today) });
    } else {
      // Student-facing leaderboard: rankings are PUBLISHED in daily batches at the
      // admin-configured rank-update time (default 9:00 PM). Results recorded after
      // the most recent update time stay pending until the next one passes, so the
      // ranking "updates automatically" each day at the configured time.
      //
      // Each publish covers ONLY that single calendar day's results — from midnight
      // of the published day up to the publish moment. Without the lower bound, every
      // prior day's results would bleed into the current day's ranking and inflate the
      // participant count, so we constrain to [startOfPublishedDay, cutoff].
      const cutoff = await this.settingsService.getLiveRankPublishedCutoff();
      const dayStart = zonedDayStart(zonedDate(cutoff));
      qb.andWhere('result.date_taken >= :dayStart AND result.date_taken <= :cutoff', { dayStart, cutoff });
    }

    // Deterministic ranking: NWPM desc, tie-broken by accuracy desc, then
    // earliest attempt first. Without these tie-breakers, rows with equal
    // (often 0) NWPM come back in whatever arbitrary order Postgres happens
    // to return them in, which is most visible once the frontend filters
    // down to a single exam and only a handful of tied rows remain.
    return qb
      .orderBy('result.nwpm', 'DESC')
      .addOrderBy('result.accuracy', 'DESC')
      .addOrderBy('result.date_taken', 'ASC')
      .getRawMany();
  }
}
