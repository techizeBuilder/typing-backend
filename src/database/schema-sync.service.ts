import { Injectable, OnApplicationBootstrap, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

/**
 * Lightweight self-healing schema sync.
 *
 * The app runs TypeORM with synchronize:false, so newly-added entity columns are
 * NOT created automatically — and because find() selects every mapped column, a
 * missing column breaks ALL queries for that table (list/create/update). This
 * service adds any such columns idempotently on startup so a deploy never leaves
 * the database out of sync. Each statement uses "ADD COLUMN IF NOT EXISTS", so it
 * is a no-op once the column exists.
 */
@Injectable()
export class SchemaSyncService implements OnApplicationBootstrap {
  private readonly logger = new Logger('SchemaSync');

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async onApplicationBootstrap(): Promise<void> {
    const statements = [
      // Hindi-Steno font configuration (chapters)
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "language_type" varchar`,
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "hindi_font_type" varchar`,
      // Admin-selected default Steno dictation speed (WPM)
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "steno_speed" integer`,
      // Total word count for a dictation/passage (auto-calculated, editable)
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "word_count" integer`,
      // Formatted passage (HTML) for Formatting Tests
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "content_html" text`,
      // Per-result mode (e.g. "Steno English") so the student "My Results" page
      // can separate Typing vs Steno reports. Backfilled from the chapter's
      // font_group for legacy rows that pre-date this column.
      `ALTER TABLE "results" ADD COLUMN IF NOT EXISTS "mode" varchar`,
      `UPDATE results r SET mode = c.font_group
         FROM chapters c
         WHERE r.chapter_id = c.id AND (r.mode IS NULL OR r.mode = '')`,
      // Per-student test limits (users)
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "live_tests_limit" integer`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "preload_tests_limit" integer`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "steno_tests_limit" integer`,
      // Staff / sub-admin columns (users). These were added to the entity for
      // staff management; ensure they exist on older databases.
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "designation" varchar`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "permissions" text`,
      // Staff (sub-admin) records legitimately have no student-only fields, so
      // these columns MUST be nullable. On older databases some were created
      // NOT NULL, which makes "create staff" fail with a not-null violation.
      // Dropping NOT NULL is idempotent and safe (it only loosens the column).
      `ALTER TABLE "users" ALTER COLUMN "category" DROP NOT NULL`,
      `ALTER TABLE "users" ALTER COLUMN "fathers_name" DROP NOT NULL`,
      `ALTER TABLE "users" ALTER COLUMN "city" DROP NOT NULL`,
      `ALTER TABLE "users" ALTER COLUMN "state" DROP NOT NULL`,
      `ALTER TABLE "users" ALTER COLUMN "roll_no" DROP NOT NULL`,
      // Exam extras: region filter, official rules PDF, test difficulty
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "region" varchar(40)`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "rules_pdf_url" varchar`,
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "difficulty" varchar(20)`,
      // Support tickets (student help requests) and their conversation
      `CREATE TABLE IF NOT EXISTS "support_tickets" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "ticket_no" SERIAL,
        "student_id" uuid NOT NULL,
        "subject" varchar(200) NOT NULL,
        "category" varchar(60) NOT NULL DEFAULT 'Other',
        "priority" varchar(20) NOT NULL DEFAULT 'Medium',
        "status" varchar(20) NOT NULL DEFAULT 'Open',
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_support_tickets_student" ON "support_tickets" ("student_id")`,
      `CREATE TABLE IF NOT EXISTS "support_replies" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "ticket_id" uuid NOT NULL REFERENCES "support_tickets"("id") ON DELETE CASCADE,
        "author_id" uuid NOT NULL,
        "author_type" varchar(20) NOT NULL,
        "author_name" varchar(200),
        "message" text NOT NULL,
        "attachments" text,
        "created_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_support_replies_ticket" ON "support_replies" ("ticket_id")`,
      // Student reviews (one per student; approved ones show on the landing page)
      `CREATE TABLE IF NOT EXISTS "reviews" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "student_id" uuid NOT NULL UNIQUE,
        "rating" integer NOT NULL,
        "exam" varchar(150) NOT NULL,
        "designation" varchar(150),
        "message" text NOT NULL,
        "photo_url" varchar,
        "status" varchar(20) NOT NULL DEFAULT 'Pending',
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_reviews_status" ON "reviews" ("status")`,
      // Reviews staff add themselves (e.g. Google reviews) have a name, not a student
      `ALTER TABLE "reviews" ALTER COLUMN "student_id" DROP NOT NULL`,
      `ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "author_name" varchar(80)`,
      // Student favourites and folders ("My Dictations")
      `CREATE TABLE IF NOT EXISTS "student_favourites" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "student_id" uuid NOT NULL,
        "chapter_id" uuid NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        UNIQUE ("student_id", "chapter_id")
      )`,
      `CREATE TABLE IF NOT EXISTS "student_folders" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "student_id" uuid NOT NULL,
        "name" varchar(60) NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_student_folders_student" ON "student_folders" ("student_id")`,
      // Admin settings for the built-in font groups (active flag, description, preview)
      `CREATE TABLE IF NOT EXISTS "font_group_settings" (
        "font_group" varchar(40) PRIMARY KEY,
        "is_active" boolean NOT NULL DEFAULT true,
        "description" varchar(300),
        "preview_text" varchar(200),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      // PDF magazines (KC / Progressive); files stored privately, streamed with access checks
      `CREATE TABLE IF NOT EXISTS "magazines" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "collection" varchar(20) NOT NULL,
        "folder" varchar(80),
        "title" varchar(150) NOT NULL,
        "subtitle" varchar(200),
        "file_path" varchar NOT NULL,
        "size_bytes" integer NOT NULL DEFAULT 0,
        "pages" integer,
        "is_premium" boolean NOT NULL DEFAULT false,
        "sort_order" integer NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_magazines_collection" ON "magazines" ("collection")`,
      // Steno / Typing folder, language + Hindi font, Live (one date) / Pre Load validity
      `ALTER TABLE "magazines" ADD COLUMN IF NOT EXISTS "section" varchar(10) NOT NULL DEFAULT 'steno'`,
      `ALTER TABLE "magazines" ADD COLUMN IF NOT EXISTS "language" varchar(10)`,
      `ALTER TABLE "magazines" ADD COLUMN IF NOT EXISTS "hindi_font" varchar(30)`,
      `ALTER TABLE "magazines" ADD COLUMN IF NOT EXISTS "validity" varchar(10) NOT NULL DEFAULT 'preload'`,
      `ALTER TABLE "magazines" ADD COLUMN IF NOT EXISTS "valid_on" varchar(10)`,
      // Plans & pricing (manual activation) and student plan requests / subscriptions
      `CREATE TABLE IF NOT EXISTS "plans" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "name" varchar(60) NOT NULL,
        "category" varchar(80) NOT NULL DEFAULT 'all',
        "tagline" varchar(150),
        "price" integer NOT NULL,
        "original_price" integer,
        "duration_days" integer NOT NULL,
        "features" jsonb NOT NULL DEFAULT '[]',
        "popular" boolean NOT NULL DEFAULT false,
        "is_active" boolean NOT NULL DEFAULT true,
        "sort_order" integer NOT NULL DEFAULT 0,
        "preload_tests_limit" integer,
        "steno_tests_limit" integer,
        "live_tests_limit" integer,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      `CREATE TABLE IF NOT EXISTS "plan_subscriptions" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "student_id" uuid NOT NULL,
        "plan_id" uuid NOT NULL,
        "plan_name" varchar(60) NOT NULL,
        "plan_price" integer NOT NULL,
        "duration_days" integer NOT NULL,
        "status" varchar(20) NOT NULL DEFAULT 'Requested',
        "student_note" varchar(300),
        "admin_note" varchar(300),
        "amount_paid" integer,
        "payment_ref" varchar(100),
        "starts_on" date,
        "ends_on" date,
        "activated_at" TIMESTAMP,
        "activated_by" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_plan_subscriptions_student" ON "plan_subscriptions" ("student_id")`,
      `CREATE INDEX IF NOT EXISTS "idx_plan_subscriptions_status" ON "plan_subscriptions" ("status")`,
      // Management fields (8.18)
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email" varchar(120)`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "address" text`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "pin_code" varchar(10)`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "guardian_phone" varchar(15)`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "remarks" text`,
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "description" text`,
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "is_active" boolean NOT NULL DEFAULT true`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "display_title" varchar(150)`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "conducted_by" varchar(150)`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "mistake_policy" varchar(200)`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "exam_level" varchar(150)`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "card_tags" varchar(300)`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "is_pro_level" boolean NOT NULL DEFAULT false`,
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "volume" varchar(60)`,
      // Steno audio source: uploaded file or AI text-to-speech
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "audio_source" varchar(10) NOT NULL DEFAULT 'file'`,
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "tts_voice" varchar(20)`,
      `ALTER TABLE "chapters" ADD COLUMN IF NOT EXISTS "tts_key" varchar(64)`,
      // Exam form: criteria and limits per language, result components, test format, instructions
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "language_rules" jsonb`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "result_components" jsonb`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "test_format" varchar(12) NOT NULL DEFAULT 'formatting'`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "instructions_text" text`,
      // Result patterns: Penalty & Calculation Settings
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "speed_unit" VARCHAR(8) NOT NULL DEFAULT 'WPM'`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "strokes_per_word" FLOAT NOT NULL DEFAULT 5`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "accuracy_on" VARCHAR(16) NOT NULL DEFAULT 'speed'`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "words_penalty_enabled" BOOLEAN`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "words_penalty" FLOAT`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "strokes_penalty_enabled" BOOLEAN`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "strokes_penalty" FLOAT`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "speed_penalty_enabled" BOOLEAN`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "speed_penalty" FLOAT`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "full_mistake_weight" FLOAT`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "half_mistake_weight" FLOAT`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "extra_word_weight" FLOAT`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "missing_word_weight" FLOAT`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "extra_space_weight" FLOAT`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "punctuation_weight" FLOAT`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "mistakes_multiply" FLOAT NOT NULL DEFAULT 1`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "marks_right_words_enabled" BOOLEAN NOT NULL DEFAULT false`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "marks_per_right_word" FLOAT NOT NULL DEFAULT 0`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "marks_net_wpm_enabled" BOOLEAN NOT NULL DEFAULT false`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "marks_ranges" JSONB`,
      `ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "is_active" boolean NOT NULL DEFAULT true`,
      `ALTER TABLE "flash_banners" ADD COLUMN IF NOT EXISTS "title" varchar(80)`,
      `ALTER TABLE "flash_banners" ADD COLUMN IF NOT EXISTS "link_url" varchar(300)`,
      `ALTER TABLE "flash_banners" ADD COLUMN IF NOT EXISTS "color" varchar(7)`,
      `ALTER TABLE "flash_banners" ADD COLUMN IF NOT EXISTS "start_date" date`,
      `ALTER TABLE "flash_banners" ADD COLUMN IF NOT EXISTS "end_date" date`,
      // Refer & Earn
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "referral_code" varchar(16)`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "referred_by" uuid`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "referred_at" TIMESTAMP`,
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_users_referral_code" ON "users" ("referral_code") WHERE "referral_code" IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS "idx_users_referred_by" ON "users" ("referred_by")`,
      `ALTER TABLE "plan_subscriptions" ADD COLUMN IF NOT EXISTS "student_ref" varchar(40)`,
      `ALTER TABLE "plan_subscriptions" ADD COLUMN IF NOT EXISTS "student_amount" integer`,
      `ALTER TABLE "plan_subscriptions" ADD COLUMN IF NOT EXISTS "referrer_id" uuid`,
      `ALTER TABLE "plan_subscriptions" ADD COLUMN IF NOT EXISTS "discount_pct" integer NOT NULL DEFAULT 0`,
      `ALTER TABLE "plan_subscriptions" ADD COLUMN IF NOT EXISTS "discount_amount" integer NOT NULL DEFAULT 0`,
      `CREATE TABLE IF NOT EXISTS "referral_commissions" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "referrer_id" uuid NOT NULL,
        "referred_id" uuid NOT NULL,
        "subscription_id" uuid NOT NULL UNIQUE,
        "plan_name" varchar(60) NOT NULL,
        "base_amount" integer NOT NULL,
        "rate" integer NOT NULL,
        "amount" integer NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_referral_commissions_referrer" ON "referral_commissions" ("referrer_id")`,
      `CREATE TABLE IF NOT EXISTS "referral_payouts" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "referrer_id" uuid NOT NULL,
        "amount" integer NOT NULL,
        "upi_id" varchar(100) NOT NULL,
        "status" varchar(20) NOT NULL DEFAULT 'Requested',
        "payment_ref" varchar(100),
        "admin_note" varchar(300),
        "processed_at" TIMESTAMP,
        "processed_by" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now()
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_referral_payouts_referrer" ON "referral_payouts" ("referrer_id")`,
      // AI Deep Analysis (one AI-written analysis per student + result numbers)
      `CREATE TABLE IF NOT EXISTS "ai_analyses" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "student_id" uuid NOT NULL,
        "input_hash" varchar(64) NOT NULL,
        "content" jsonb NOT NULL,
        "model" varchar(60) NOT NULL,
        "input_tokens" integer NOT NULL DEFAULT 0,
        "output_tokens" integer NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        UNIQUE ("student_id", "input_hash")
      )`,
      `CREATE INDEX IF NOT EXISTS "idx_ai_analyses_created" ON "ai_analyses" ("student_id", "created_at")`,
      // Result pattern information + result/rank timing (no effect on scoring)
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "description" text`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "applicable_typing" boolean NOT NULL DEFAULT true`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "applicable_steno" boolean NOT NULL DEFAULT true`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "is_default" boolean NOT NULL DEFAULT false`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "live_result_mode" varchar(12) NOT NULL DEFAULT 'immediate'`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "live_result_time" varchar(5) NOT NULL DEFAULT '21:00'`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "preload_result_mode" varchar(12) NOT NULL DEFAULT 'immediate'`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "preload_result_time" varchar(5) NOT NULL DEFAULT '21:00'`,
      `ALTER TABLE "result_patterns" ADD COLUMN IF NOT EXISTS "live_rank_mode" varchar(16) NOT NULL DEFAULT 'immediate'`,
      // Student login control: time zone for the fixed login window, single/multiple device
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "login_timezone" varchar(40)`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "login_type" varchar(10) NOT NULL DEFAULT 'Multiple'`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "device_id" varchar(64)`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "session_version" integer NOT NULL DEFAULT 0`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "device_info" varchar(150)`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "device_bound_at" TIMESTAMP`,
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "device_last_seen" TIMESTAMP`,
      // Plans may belong to several categories ("typing,english_steno")
      `ALTER TABLE "plans" ALTER COLUMN "category" TYPE varchar(80)`,
      `CREATE TABLE IF NOT EXISTS "student_folder_items" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "folder_id" uuid NOT NULL,
        "chapter_id" uuid NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        UNIQUE ("folder_id", "chapter_id")
      )`,
    ];

    for (const sql of statements) {
      try {
        await this.dataSource.query(sql);
      } catch (err) {
        this.logger.warn(`Schema sync statement failed (continuing): ${sql} — ${err?.message}`);
      }
    }
    this.logger.log('Schema sync complete — chapter font + user limit columns ensured.');
  }
}
