import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn } from 'typeorm';

export enum UserRole {
  SUPERADMIN = 'SuperAdmin',
  ADMIN = 'Admin',
  SUBADMIN = 'Sub-Admin',
  STUDENT = 'Student',
}

export enum UserStatus {
  PENDING = 'Pending',
  ACTIVE = 'Active',
  INACTIVE = 'Inactive',
}

export enum UserCategory {
  TYPING_ENG = 'Typing English',
  TYPING_HIN = 'Typing Hindi',
  STENO_ENG = 'Steno English',
  STENO_HIN = 'Steno Hindi',
}

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({
    type: 'enum',
    enum: UserRole,
    default: UserRole.STUDENT,
  })
  role: UserRole;

  @Column()
  name: string;

  @Column({ nullable: true })
  fathers_name: string;

  @Column({ unique: true })
  phone: string;

  @Column({ unique: true })
  user_id: string;

  @Column({ nullable: true })
  city: string;

  @Column({ nullable: true })
  state: string;

  @Column()
  password_hash: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  category: string;

  @Column({ nullable: true })
  designation: string;

  @Column({ type: 'simple-array', nullable: true })
  permissions: string[];

  @Column({
    type: 'enum',
    enum: UserStatus,
    default: UserStatus.PENDING,
  })
  status: UserStatus;

  @Column({ type: 'date', nullable: true })
  validity_start: Date;

  @Column({ type: 'date', nullable: true })
  validity_end: Date;

  @Column({ nullable: true })
  allowed_login_time_start: string;

  @Column({ nullable: true })
  allowed_login_time_end: string;

  // Time zone the fixed login window is checked in (null = India time).
  @Column({ type: 'varchar', length: 40, nullable: true })
  login_timezone: string | null;

  // 'Multiple' (default) or 'Single'. A Single-device student is locked to the
  // device they are logged in on until they log out, stop using it for a while
  // (auth/device-lock.ts) or an admin resets it.
  @Column({ type: 'varchar', length: 10, default: 'Multiple' })
  login_type: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  device_id: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  device_info: string | null;

  @Column({ type: 'timestamp', nullable: true })
  device_bound_at: Date | null;

  // Last request from the registered device; once it is idle long enough
  // (auth/device-lock.ts) another device may log in and take over.
  @Column({ type: 'timestamp', nullable: true })
  device_last_seen: Date | null;

  // Raised by "Log out from all devices": login tokens carrying an older number stop working.
  @Column({ type: 'int', default: 0 })
  session_version: number;

  @Column({ nullable: true })
  profile_image: string;

  @Column({ type: 'date', nullable: true })
  last_fees_submitted_date: Date;

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
  fees_amount: number;

  @Column({ nullable: true })
  roll_no: string;

  @Column({ type: 'int', nullable: true })
  live_tests_limit: number;

  // Number of Pre-load (offline practice) typing tests unlocked per student.
  // null → frontend default of 10. Admin can raise/lower per student.
  @Column({ type: 'int', nullable: true })
  preload_tests_limit: number;

  // Number of Steno tests unlocked per student. null → frontend default of 10.
  @Column({ type: 'int', nullable: true })
  steno_tests_limit: number;

  // Refer & Earn: the student's own code, and who referred them (set at sign-up
  // or when they first use a code). Columns added by SchemaSyncService.
  @Column({ type: 'varchar', length: 16, nullable: true })
  referral_code: string | null;

  @Column({ type: 'uuid', nullable: true })
  referred_by: string | null;

  @Column({ type: 'timestamp', nullable: true })
  referred_at: Date | null;

  // Extra student details (8.18, all optional)
  @Column({ type: 'varchar', length: 120, nullable: true })
  email: string | null;

  @Column({ type: 'text', nullable: true })
  address: string | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  pin_code: string | null;

  @Column({ type: 'varchar', length: 15, nullable: true })
  guardian_phone: string | null;

  // Admin-only note about the student
  @Column({ type: 'text', nullable: true })
  remarks: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
