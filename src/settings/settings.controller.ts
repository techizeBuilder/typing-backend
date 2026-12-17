import { Controller, Get, Post, Put, Body, Param, Res, Request, UseGuards, UseInterceptors, UploadedFile, BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join, basename } from 'path';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { SettingsService } from './settings.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard, hasModule } from '../auth/roles.guard';
import { Roles, RequirePermission } from '../auth/roles.decorator';
import { UserRole } from '../entities/user.entity';
import { SETTING_KEYS } from '../entities/app_setting.entity';
import { sanitizeScreenLayout, sanitizeScreenLayouts } from '../common/screen-layout';
import { bannerFiles, cleanLandingBanners } from '../common/landing-banners';

// Settings are Admin-only, except the payment and Refer & Earn settings on the
// Subscription & Plan page, which Sub-Admins with that module may change.
const PLAN_SETTING_KEYS: string[] = [
  SETTING_KEYS.PLANS_CONTACT_PHONE, SETTING_KEYS.PLANS_CONTACT_WHATSAPP, SETTING_KEYS.PLANS_PAYMENT_NOTE,
  SETTING_KEYS.REFERRAL_ENABLED, SETTING_KEYS.REFERRAL_COMMISSION_PCT, SETTING_KEYS.REFERRAL_PREMIUM_COMMISSION_PCT,
  SETTING_KEYS.REFERRAL_DISCOUNT_PCT, SETTING_KEYS.REFERRAL_MIN_PAYOUT,
];

const DESKTOP_DIR = join(process.cwd(), 'uploads', 'desktop');
const CHUNK_DIR = join(tmpdir(), 'typing-chunks');
const SETTINGS_DIR = join(process.cwd(), 'uploads', 'settings');

@Controller('settings')
export class SettingsController {
  constructor(private readonly service: SettingsService) {}

  // Public read so student-facing screens (e.g. the leaderboard and the landing
  // page download buttons) can read configuration like the rank-update time and
  // the current desktop/mobile app download URLs.
  @Get()
  getAll() {
    return this.service.getAll();
  }

  // Public: download the desktop installer an admin uploaded (Settings → Application
  // Download Links). A stable backend route, so the landing-page link never changes
  // when a new version is uploaded. An older external http(s) URL saved before
  // uploads existed is still honoured with a redirect. 404 until one is set.
  @Get('desktop-app/download')
  async downloadDesktopApp(@Res() res: Response) {
    const url = await this.service.get(SETTING_KEYS.DESKTOP_APP_URL);
    if (!url) throw new NotFoundException('No desktop application has been uploaded yet.');
    if (/^https?:\/\//i.test(url)) return res.redirect(302, url);
    const file = join(DESKTOP_DIR, basename(url));
    if (!fs.existsSync(file)) throw new NotFoundException('The desktop installer file is missing on the server.');
    const version = await this.service.get(SETTING_KEYS.DESKTOP_APP_VERSION);
    return res.download(file, `Typing-Exam-Setup${version ? `-${version}` : ''}.exe`);
  }

  // Admin uploads the Windows installer (.exe). Replaces the previous upload and
  // records its version (typed, else read from the file name) and today's date;
  // the app's "Update available" check compares against this version.
  @Post('desktop-app/upload')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @UseInterceptors(FileInterceptor('installer', {
    storage: diskStorage({
      destination: (req, file, cb) => { fs.mkdirSync(DESKTOP_DIR, { recursive: true }); cb(null, DESKTOP_DIR); },
      filename: (req, file, cb) => cb(null, `typing-exam-setup-${Date.now()}.exe`),
    }),
    limits: { fileSize: 500 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const ok = /\.exe$/i.test(file.originalname);
      cb(ok ? null : new BadRequestException('Upload the Windows installer (.exe file).'), ok);
    },
  }))
  async uploadDesktopApp(@UploadedFile() file: Express.Multer.File, @Body('version') typedVersion?: string) {
    if (!file) throw new BadRequestException('No installer file was uploaded.');
    const version = String(typedVersion || '').trim() || (/\d+\.\d+\.\d+/.exec(file.originalname)?.[0] ?? '');
    if (!/^\d+(\.\d+){1,3}$/.test(version)) {
      fs.unlink(file.path, () => undefined);
      throw new BadRequestException('Enter the app version (like 1.4.0) — it could not be read from the file name.');
    }
    const previous = await this.service.get(SETTING_KEYS.DESKTOP_APP_URL);
    const date = new Date().toISOString().slice(0, 10);
    await this.service.set(SETTING_KEYS.DESKTOP_APP_URL, `/uploads/desktop/${file.filename}`);
    await this.service.set(SETTING_KEYS.DESKTOP_APP_VERSION, version);
    await this.service.set(SETTING_KEYS.DESKTOP_APP_RELEASE_DATE, date);
    if (previous && previous.startsWith('/uploads/desktop/')) fs.unlink(join(DESKTOP_DIR, basename(previous)), () => undefined);
    return { url: `/uploads/desktop/${file.filename}`, version, release_date: date, size: file.size };
  }

  // Chunked installer upload: the browser sends the .exe in small parts (retrying
  // each one), which avoids proxy/connection limits on one huge request. The last
  // part assembles the file and hands it to uploadDesktopApp.
  @Post('desktop-app/upload-chunk')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @UseInterceptors(FileInterceptor('chunk', {
    storage: diskStorage({
      destination: (req, file, cb) => { fs.mkdirSync(CHUNK_DIR, { recursive: true }); cb(null, CHUNK_DIR); },
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
  }))
  async uploadDesktopChunk(@UploadedFile() chunk: Express.Multer.File, @Body() body: any) {
    const id = String(body.uploadId || '');
    const index = Number(body.index);
    const total = Number(body.total);
    const name = String(body.name || '');
    if (!chunk || !/^[a-z0-9]{8,40}$/.test(id) || !/\.exe$/i.test(name)
      || !Number.isInteger(index) || !Number.isInteger(total) || index < 0 || index >= total || total > 600) {
      if (chunk) fs.unlinkSync(chunk.path);
      throw new BadRequestException('Invalid upload. Upload the Windows installer (.exe file).');
    }
    const part = (i: number) => join(CHUNK_DIR, `${id}.${i}`);
    fs.renameSync(chunk.path, part(index));
    if (index < total - 1) return { received: index };

    for (let i = 0; i < total; i++) {
      if (!fs.existsSync(part(i))) throw new BadRequestException('Some parts are missing. Please upload again.');
    }
    fs.mkdirSync(DESKTOP_DIR, { recursive: true });
    const filename = `typing-exam-setup-${Date.now()}.exe`;
    const out = join(DESKTOP_DIR, filename);
    for (let i = 0; i < total; i++) {
      fs.appendFileSync(out, fs.readFileSync(part(i)));
      fs.unlinkSync(part(i));
    }
    return this.uploadDesktopApp(
      { filename, path: out, originalname: name, size: fs.statSync(out).size } as Express.Multer.File,
      body.version,
    );
  }

  // Public: 302-redirect to the admin-configured external mobile download URL.
  @Get('mobile-app/download')
  async downloadMobileApp(@Res() res: Response) {
    const url = await this.service.get(SETTING_KEYS.MOBILE_APP_URL);
    if (!url) throw new NotFoundException('No mobile application download link has been configured yet.');
    return res.redirect(302, url);
  }

  // Institute logo upload for branding the downloaded PDF/passage documents. Returns the
  // relative URL; the admin panel then saves it via PUT /settings/institute_logo_url so the
  // key/value store stays the single source of truth (same two-step flow as exam images).
  @Post('institute-logo')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @UseInterceptors(FileInterceptor('logo', {
    storage: diskStorage({
      destination: (req, file, cb) => {
        const path = './uploads/settings';
        if (!fs.existsSync(path)) fs.mkdirSync(path, { recursive: true });
        cb(null, path);
      },
      filename: (req, file, cb) => {
        const randomName = Array(32).fill(null).map(() => (Math.round(Math.random() * 16)).toString(16)).join('');
        cb(null, `${randomName}${extname(file.originalname)}`);
      },
    }),
  }))
  uploadInstituteLogo(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('No logo file was uploaded.');
    return { url: `/uploads/settings/${file.filename}` };
  }

  // Logo of a state (Exam Management › States & Logos). Returns the URL; the page
  // then saves it in the list via PUT /settings/exam_states.
  @Post('state-logo')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN, UserRole.SUBADMIN)
  @RequirePermission('exams')
  @UseInterceptors(FileInterceptor('logo', {
    storage: diskStorage({
      destination: (req, file, cb) => {
        const path = './uploads/settings';
        if (!fs.existsSync(path)) fs.mkdirSync(path, { recursive: true });
        cb(null, path);
      },
      filename: (req, file, cb) => cb(null, `state-${Date.now()}-${Math.round(Math.random() * 1e9)}${extname(file.originalname).toLowerCase()}`),
    }),
    // Images only (an uploaded .html/.svg would be served from /uploads).
    limits: { fileSize: 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const ok = /^image\/(jpeg|png|webp|gif)$/.test(file.mimetype) && /\.(jpe?g|png|webp|gif)$/i.test(file.originalname);
      cb(ok ? null : new BadRequestException('Logo must be a JPG, PNG, WEBP or GIF image.'), ok);
    },
  }))
  uploadStateLogo(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('No logo file was uploaded.');
    return { url: `/uploads/settings/${file.filename}` };
  }

  // Picture of the UPI QR code students pay to. Returns the URL; the page then
  // saves it via PUT /settings/payment_qr_url. Full admins only, like that
  // setting: it decides where the money goes.
  @Post('payment-qr')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @UseInterceptors(FileInterceptor('image', {
    storage: diskStorage({
      destination: (req, file, cb) => { fs.mkdirSync(SETTINGS_DIR, { recursive: true }); cb(null, SETTINGS_DIR); },
      filename: (req, file, cb) => cb(null, `payment-qr-${Date.now()}-${Math.round(Math.random() * 1e9)}${extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: 2 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const ok = /^image\/(jpeg|png|webp)$/.test(file.mimetype) && /\.(jpe?g|png|webp)$/i.test(file.originalname);
      cb(ok ? null : new BadRequestException('The QR code must be a JPG, PNG or WEBP image.'), ok);
    },
  }))
  uploadPaymentQr(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('No QR code image was uploaded.');
    return { url: `/uploads/settings/${file.filename}` };
  }

  // Image of a home page banner. Returns the URL; the Home Banners page then
  // saves it in the list via PUT /settings/landing_banners.
  @Post('banner-image')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @UseInterceptors(FileInterceptor('image', {
    storage: diskStorage({
      destination: (req, file, cb) => { fs.mkdirSync(SETTINGS_DIR, { recursive: true }); cb(null, SETTINGS_DIR); },
      filename: (req, file, cb) => cb(null, `banner-${Date.now()}-${Math.round(Math.random() * 1e9)}${extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: 2 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const ok = /^image\/(jpeg|png|webp)$/.test(file.mimetype) && /\.(jpe?g|png|webp)$/i.test(file.originalname);
      cb(ok ? null : new BadRequestException('Banner must be a JPG, PNG or WEBP image.'), ok);
    },
  }))
  uploadBannerImage(@UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('No banner image was uploaded.');
    return { url: `/uploads/settings/${file.filename}` };
  }

  // Saves the slides, then deletes uploaded images no slide uses any more.
  private async saveBanners(raw: string) {
    const value = cleanLandingBanners(raw);
    const before = bannerFiles(await this.service.get(SETTING_KEYS.LANDING_BANNERS));
    const saved = await this.service.set(SETTING_KEYS.LANDING_BANNERS, value);
    const kept = bannerFiles(value);
    for (const name of before) if (!kept.has(name)) fs.unlink(join(SETTINGS_DIR, name), () => undefined);
    return saved;
  }

  @Get(':key')
  async getOne(@Param('key') key: string) {
    return { key, value: await this.service.get(key) };
  }

  @Put(':key')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN, UserRole.SUBADMIN)
  async update(@Request() req, @Param('key') key: string, @Body('value') value: string) {
    const subAdminMay = (PLAN_SETTING_KEYS.includes(key) && hasModule(req.user, 'plans'))
      || (key === SETTING_KEYS.EXAM_STATES && hasModule(req.user, 'exams'));
    if (req.user.role === UserRole.SUBADMIN && !subAdminMay) {
      throw new ForbiddenException('Only an Admin can change this setting.');
    }
    if (typeof value !== 'string') {
      throw new BadRequestException('value (string) is required');
    }
    const trimmed = value.trim();
    // Validate the rank-update time is a 24h HH:MM string.
    if (key === SETTING_KEYS.LIVE_RANK_UPDATE_TIME && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(trimmed)) {
      throw new BadRequestException('Time must be in 24-hour HH:MM format (e.g. 21:00)');
    }
    // App download links must be absolute http(s) URLs when provided (empty clears them).
    if ((key === SETTING_KEYS.DESKTOP_APP_URL || key === SETTING_KEYS.MOBILE_APP_URL) && trimmed) {
      if (!/^https?:\/\/.+/i.test(trimmed)) {
        throw new BadRequestException('Download URL must start with http:// or https://');
      }
    }
    // Plan contact numbers: digits with optional + / spaces / dashes.
    if ((key === SETTING_KEYS.PLANS_CONTACT_PHONE || key === SETTING_KEYS.PLANS_CONTACT_WHATSAPP) && trimmed && !/^\+?[\d\s-]{7,20}$/.test(trimmed)) {
      throw new BadRequestException('Enter a valid phone number (digits, optional +).');
    }
    if (key === SETTING_KEYS.PLANS_PAYMENT_NOTE && trimmed.length > 500) {
      throw new BadRequestException('Payment instructions must be at most 500 characters.');
    }
    // Refer & Earn settings.
    if (key === SETTING_KEYS.REFERRAL_ENABLED && !['true', 'false'].includes(trimmed)) {
      throw new BadRequestException('referral_enabled must be true or false.');
    }
    const pctKeys: string[] = [SETTING_KEYS.REFERRAL_COMMISSION_PCT, SETTING_KEYS.REFERRAL_PREMIUM_COMMISSION_PCT, SETTING_KEYS.REFERRAL_DISCOUNT_PCT];
    if (pctKeys.includes(key) && !(/^\d{1,2}$/.test(trimmed) && Number(trimmed) <= 50)) {
      throw new BadRequestException('Percentages must be whole numbers from 0 to 50.');
    }
    if (key === SETTING_KEYS.REFERRAL_MIN_PAYOUT && !(/^\d{1,6}$/.test(trimmed) && Number(trimmed) >= 1)) {
      throw new BadRequestException('Minimum payout must be a whole number of rupees (at least 1).');
    }
    // AI Deep Analysis settings.
    if (key === SETTING_KEYS.AI_ANALYSIS_ENABLED && !['true', 'false'].includes(trimmed)) {
      throw new BadRequestException('ai_analysis_enabled must be true or false.');
    }
    if (key === SETTING_KEYS.AI_DAILY_LIMIT && !(/^\d{1,3}$/.test(trimmed) && Number(trimmed) >= 1 && Number(trimmed) <= 100)) {
      throw new BadRequestException('Daily AI analyses per student must be a whole number from 1 to 100.');
    }
    // Backup schedule settings.
    if (key === SETTING_KEYS.BACKUP_SCHEDULE_ENABLED && !['true', 'false'].includes(trimmed)) {
      throw new BadRequestException('backup_schedule_enabled must be true or false.');
    }
    if (key === SETTING_KEYS.BACKUP_TIME && !/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) {
      throw new BadRequestException('Backup time must be in 24-hour HH:MM format (e.g. 02:00).');
    }
    if (key === SETTING_KEYS.BACKUP_KEEP && !(/^\d{1,3}$/.test(trimmed) && Number(trimmed) >= 1 && Number(trimmed) <= 90)) {
      throw new BadRequestException('Backups to keep must be a whole number from 1 to 90.');
    }
    // Social channel links: absolute http(s) URLs when provided (empty hides the card).
    if ((key === SETTING_KEYS.TELEGRAM_URL || key === SETTING_KEYS.YOUTUBE_URL) && trimmed && !/^https?:\/\/\S+$/i.test(trimmed)) {
      throw new BadRequestException('Channel link must start with http:// or https://');
    }
    // Policy pages (plain text) and Contact Us details.
    const pageKeys: string[] = [SETTING_KEYS.PAGE_TERMS, SETTING_KEYS.PAGE_PRIVACY, SETTING_KEYS.PAGE_REFUND];
    if (pageKeys.includes(key) && trimmed.length > 20000) {
      throw new BadRequestException('Page text must be at most 20,000 characters.');
    }
    if (key === SETTING_KEYS.CONTACT_PHONE && trimmed && !/^\+?[\d\s-]{7,20}$/.test(trimmed)) {
      throw new BadRequestException('Enter a valid phone number (digits, optional +).');
    }
    if (key === SETTING_KEYS.CONTACT_EMAIL && trimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      throw new BadRequestException('Enter a valid email address.');
    }
    if (key === SETTING_KEYS.CONTACT_ADDRESS && trimmed.length > 500) {
      throw new BadRequestException('Address must be at most 500 characters.');
    }
    if (key === SETTING_KEYS.CONTACT_HOURS && trimmed.length > 200) {
      throw new BadRequestException('Office hours must be at most 200 characters.');
    }
    // Screen layout is structured JSON: validate and normalise it.
    if (key === SETTING_KEYS.SCREEN_LAYOUT) {
      return this.service.set(key, sanitizeScreenLayout(trimmed));
    }
    if (key === SETTING_KEYS.SCREEN_LAYOUTS) {
      return this.service.set(key, sanitizeScreenLayouts(trimmed));
    }
    if (key === SETTING_KEYS.PAYMENT_QR_URL && trimmed && !/^\/uploads\/settings\/payment-qr-[\w-]+\.(jpe?g|png|webp)$/i.test(trimmed)) {
      throw new BadRequestException('Upload the QR code picture.');
    }
    if (key === SETTING_KEYS.LANDING_BANNERS) {
      return this.saveBanners(trimmed);
    }
    // States for the exam region chips: validated, and exams follow renames.
    if (key === SETTING_KEYS.EXAM_STATES) {
      return this.service.saveExamStates(trimmed);
    }
    return this.service.set(key, trimmed);
  }
}
