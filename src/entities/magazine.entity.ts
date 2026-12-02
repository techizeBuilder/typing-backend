import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn } from 'typeorm';

// Steno PDFs belong to a collection (KC / Progressive / Legal); typing PDFs all
// go to the 'typing' collection.
export const STENO_COLLECTIONS = ['kc', 'progressive', 'legal'] as const;
export const MAGAZINE_COLLECTIONS = [...STENO_COLLECTIONS, 'typing'] as const;
export const MAGAZINE_SECTIONS = ['steno', 'typing'] as const;
export const MAGAZINE_LANGUAGES = ['english', 'hindi'] as const;
export const MAGAZINE_HINDI_FONTS = ['Kruti Dev', 'Mangal', 'Remington (GAIL)'] as const;
// 'live' = valid on one date only (valid_on, India time), e.g. a live test PDF;
// 'preload' = always available.
export const MAGAZINE_VALIDITY = ['live', 'preload'] as const;

// A PDF magazine. The file lives outside the public uploads
// folder and is streamed only to signed-in users who may open it.
// Table created by SchemaSyncService.
@Entity('magazines')
export class Magazine {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 20 })
  collection: string;

  @Column({ type: 'varchar', length: 80, nullable: true })
  folder: string | null;

  @Column({ type: 'varchar', length: 150 })
  title: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  subtitle: string | null;

  @Column({ type: 'varchar' })
  file_path: string; // stored file name inside the private magazines folder

  @Column({ type: 'int', default: 0 })
  size_bytes: number;

  @Column({ type: 'int', nullable: true })
  pages: number | null;

  // Top-level folder students browse: Steno or Typing.
  @Column({ type: 'varchar', length: 10, default: 'steno' })
  section: string;

  @Column({ type: 'varchar', length: 10, nullable: true })
  language: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  hindi_font: string | null;

  @Column({ type: 'varchar', length: 10, default: 'preload' })
  validity: string;

  // YYYY-MM-DD (India time) for 'live' PDFs.
  @Column({ type: 'varchar', length: 10, nullable: true })
  valid_on: string | null;

  @Column({ type: 'boolean', default: false })
  is_premium: boolean;

  @Column({ type: 'int', default: 0 })
  sort_order: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
