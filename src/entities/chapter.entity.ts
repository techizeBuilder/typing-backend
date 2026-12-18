import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn } from 'typeorm';

export enum FontGroup {
  ENGLISH_TYPING = 'English Typing',
  HINDI_MANGAL = 'Hindi Mangal',
  HINDI_KRUTI_DEV = 'Hindi Kruti Dev',
  REMINGTON_GAIL = 'Hindi Remington (GAIL)',
  STENO_ENGLISH = 'Steno English',
  STENO_HINDI = 'Steno Hindi',
}

@Entity('chapters')
export class Chapter {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Stored as text so chapter numbers may be alphanumeric (e.g. A-1, CH-01, Unit-5).
  @Column({ type: 'varchar' })
  chapter_no: string;

  @Column({ nullable: true })
  name: string;

  @Column({ type: 'uuid', nullable: true })
  exam_id: string;

  @ManyToOne('Exam', { eager: true, nullable: true })
  @JoinColumn({ name: 'exam_id' })
  exam: any;

  @Column({ type: 'simple-array', nullable: true })
  exam_ids: string[];

  // Populated at runtime from exam_ids (not a DB column)
  exams?: any[];

  @Column({ type: 'date' })
  test_date: Date;

  @Column({ default: 'Pre-load Test' })
  test_type: string;

  @Column({
    type: 'enum',
    enum: FontGroup,
  })
  font_group: FontGroup;

  // Typing language for the chapter — primarily used for Steno chapters so the
  // student types/views the passage in the correct script. 'English' | 'Hindi'.
  @Column({ type: 'varchar', nullable: true })
  language_type: string;

  // Hindi font standard, used when language_type === 'Hindi' (Steno Hindi):
  // 'Mangal' (Unicode) | 'KrutiDev' | 'RemingtonGail'.
  @Column({ type: 'varchar', nullable: true })
  hindi_font_type: string;

  @Column({ type: 'text' })
  content_text: string;

  // Formatted copy of the passage (bold / italic / underline / alignment / colour…)
  // for Formatting Tests. content_text stays the plain text used for word matching.
  @Column({ type: 'text', nullable: true })
  content_html: string | null;

  // Total number of words in the dictation/passage. Auto-calculated from
  // content_text in the admin form, but can be overridden manually. Shown to
  // students on the Steno dictation cards. Null for legacy chapters (the UI
  // falls back to counting content_text on the fly).
  @Column({ type: 'int', nullable: true })
  word_count: number;

  @Column({ nullable: true })
  audio_url: string; // Only populated for Steno

  // Admin-selected default dictation speed (WPM) for a Steno chapter. The student
  // sees three choices centred on this value (default-10 / default / default+10),
  // and audio playback is scaled relative to this speed. Null for non-Steno
  // chapters and legacy Steno chapters (the student side falls back to 100 WPM).
  @Column({ type: 'int', nullable: true })
  steno_speed: number;

  // Steno only: where the dictation audio comes from. 'file' = admin upload,
  // 'ai' = generated from content_text by AI text-to-speech at steno_speed.
  @Column({ type: 'varchar', length: 10, default: 'file' })
  audio_source: string;

  // AI voice used when audio_source === 'ai'.
  @Column({ type: 'varchar', length: 20, nullable: true })
  tts_voice: string | null;

  // Fingerprint (text + speed + voice) of the AI audio in audio_url, so it is only
  // regenerated when one of those changes. Server-managed.
  @Column({ type: 'varchar', length: 64, nullable: true })
  tts_key: string | null;

  // Optional difficulty shown to students: Easy | Moderate | Hard
  @Column({ type: 'varchar', length: 20, nullable: true })
  difficulty: string | null;

  // Optional description shown to students (8.18)
  @Column({ type: 'text', nullable: true })
  description: string | null;

  // Optional group heading on the student dictation list ("Volume 1")
  @Column({ type: 'varchar', length: 60, nullable: true })
  volume: string | null;

  // Inactive tests are hidden from students without deleting them or their results
  @Column({ default: true })
  is_active: boolean;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
