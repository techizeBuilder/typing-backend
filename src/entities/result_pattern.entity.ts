import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn } from 'typeorm';

export enum SpeedCountType {
  WORDS = 'Words',
  STROKES = 'Strokes',
}

export enum QualifyType {
  GWPM = 'GWPM',
  NWPM = 'NWPM',
  NET = 'NET',
  GROSS = 'GROSS',
  RIGHT = 'RIGHT',
}

export enum PenaltyType {
  WORD = 'Word',
  STROKE = 'Stroke',
}

@Entity('result_patterns')
export class ResultPattern {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  name: string; // "Result Name" in screenshot

  // ── Pattern information and result/rank timing. None of these change how a
  // result is calculated; they only label the pattern and decide when students
  // may see their result and rank. Columns added by SchemaSyncService.
  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ default: true })
  applicable_typing: boolean;

  @Column({ default: true })
  applicable_steno: boolean;

  // Pre-selected when a new exam is created (at most one pattern).
  @Column({ default: false })
  is_default: boolean;

  // 'immediate' | 'scheduled' — scheduled = shown from `*_result_time` (HH:MM, India time)
  // on the day of the attempt; attempts made after that time wait for the next day's.
  @Column({ type: 'varchar', length: 12, default: 'immediate' })
  live_result_mode: string;

  @Column({ type: 'varchar', length: 5, default: '21:00' })
  live_result_time: string;

  @Column({ type: 'varchar', length: 12, default: 'immediate' })
  preload_result_mode: string;

  @Column({ type: 'varchar', length: 5, default: '21:00' })
  preload_result_time: string;

  // 'immediate' | 'after_session' — after_session = live test rank appears once the
  // test's day (its live session) is over.
  @Column({ type: 'varchar', length: 16, default: 'immediate' })
  live_rank_mode: string;

  @Column({ default: SpeedCountType.WORDS })
  speed_count: SpeedCountType;

  @Column({ default: false })
  half_mistake_enabled: boolean;

  @Column({ default: PenaltyType.WORD })
  penalty_type: PenaltyType;

  @Column({ type: 'float', default: 1 })
  penalty_value: number;

  @Column({ default: false })
  count_right_words_only: boolean;

  @Column({ default: QualifyType.NWPM })
  qualify_on: QualifyType;

  @Column({ type: 'float', default: 35 })
  required_speed: number;

  @Column({ type: 'float', default: 95 })
  required_accuracy: number;

  // When enabled, mistakes up to (ignorable_mistakes_percent)% of the total words
  // typed are ignored (no penalty). Every mistake BEYOND that allowance deducts
  // (ignorable_penalty_words_per_mistake) words from the net-speed calculation.
  @Column({ default: false })
  ignorable_mistakes_enabled: boolean;

  // Ignorable allowance as a percentage (0–100) of the total words typed.
  @Column({ type: 'float', default: 0 })
  ignorable_mistakes_percent: number;

  // Words deducted from net speed for each mistake beyond the ignorable allowance.
  @Column({ type: 'float', default: 10 })
  ignorable_penalty_words_per_mistake: number;

  @Column({ default: true })
  show_half_mistakes: boolean;

  @Column({ default: true })
  show_full_mistakes: boolean;

  @Column({ default: true })
  show_total_strokes: boolean;

  @Column({ default: true })
  show_total_words: boolean;

  @Column({ default: true })
  show_total_errors: boolean;

  @Column({ default: true })
  show_correct_words: boolean;

  @Column({ default: true })
  show_gross_speed: boolean;

  @Column({ default: true })
  show_net_speed: boolean;

  @Column({ default: true })
  show_accuracy: boolean;

  @Column({ default: true })
  show_penalty_words: boolean;

  @Column({ default: true })
  show_ignorable_mistakes: boolean;

  @Column({ default: true })
  count_omissions_as_errors: boolean;

  // Steno: words typed in swapped order count as no / half / full mistake
  @Column({ type: 'varchar', length: 10, default: 'none' })
  transposition_mistake: string;

  // ── Penalty & Calculation Settings. Null = not set on this (older) pattern: the
  // scoring formula then behaves exactly as it did before these existed.
  @Column({ type: 'varchar', length: 8, default: 'WPM' })
  speed_unit: string; // WPM | KDPH (unit of required_speed)

  @Column({ type: 'float', default: 5 })
  strokes_per_word: number;

  // typed_words | total_words | typed_strokes | total_strokes | speed (net ÷ gross)
  @Column({ type: 'varchar', length: 16, default: 'speed' })
  accuracy_on: string;

  @Column({ type: 'boolean', nullable: true })
  words_penalty_enabled: boolean | null;

  @Column({ type: 'float', nullable: true })
  words_penalty: number | null;

  @Column({ type: 'boolean', nullable: true })
  strokes_penalty_enabled: boolean | null;

  @Column({ type: 'float', nullable: true })
  strokes_penalty: number | null;

  @Column({ type: 'boolean', nullable: true })
  speed_penalty_enabled: boolean | null;

  @Column({ type: 'float', nullable: true })
  speed_penalty: number | null;

  @Column({ type: 'float', nullable: true })
  full_mistake_weight: number | null;

  @Column({ type: 'float', nullable: true })
  half_mistake_weight: number | null;

  @Column({ type: 'float', nullable: true })
  extra_word_weight: number | null;

  @Column({ type: 'float', nullable: true })
  missing_word_weight: number | null;

  @Column({ type: 'float', nullable: true })
  extra_space_weight: number | null;

  @Column({ type: 'float', nullable: true })
  punctuation_weight: number | null;

  @Column({ type: 'float', default: 1 })
  mistakes_multiply: number;

  @Column({ default: false })
  marks_right_words_enabled: boolean;

  @Column({ type: 'float', default: 0 })
  marks_per_right_word: number;

  @Column({ default: false })
  marks_net_wpm_enabled: boolean;

  // [{ from, to, marks }] in net WPM
  @Column({ type: 'jsonb', nullable: true })
  marks_ranges: { from: number; to: number; marks: number }[] | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
