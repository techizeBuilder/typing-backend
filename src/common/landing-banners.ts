import { BadRequestException } from '@nestjs/common';

// Slides of the banner at the top of the public home page, stored as JSON in the
// `landing_banners` setting. An empty list means the app's built-in slides.
export const MAX_BANNERS = 8;
const UPLOADED = /^\/uploads\/settings\/banner-[\w-]+\.(jpe?g|png|webp)$/i;
const WEB = /^https?:\/\/\S+$/i;

export function cleanLandingBanners(raw: string): string {
  if (!raw) return '';
  let list: any;
  try { list = JSON.parse(raw); } catch { throw new BadRequestException('Banners must be a JSON list.'); }
  if (!Array.isArray(list)) throw new BadRequestException('Banners must be a JSON list.');
  if (list.length > MAX_BANNERS) throw new BadRequestException(`At most ${MAX_BANNERS} banners are allowed.`);
  const clean = list.map((b, i) => {
    const text = (key: string, max: number) => {
      const v = String(b?.[key] ?? '').trim();
      if (v.length > max) throw new BadRequestException(`Banner ${i + 1}: ${key} must be at most ${max} characters.`);
      return v;
    };
    const image = text('image', 500);
    if (!UPLOADED.test(image) && !WEB.test(image)) throw new BadRequestException(`Banner ${i + 1} needs an image.`);
    const link = text('link', 300);
    if (link && !WEB.test(link) && !/^\/(?!\/)\S*$/.test(link)) {
      throw new BadRequestException(`Banner ${i + 1}: the link must start with http://, https:// or /.`);
    }
    return { image, title: text('title', 80), subtitle: text('subtitle', 80), description: text('description', 200), link, active: b?.active !== false };
  });
  return clean.length ? JSON.stringify(clean) : '';
}

/** File names of the uploaded images the saved list still uses. */
export function bannerFiles(value: string): Set<string> {
  const list: { image: string }[] = value ? JSON.parse(value) : [];
  return new Set(list.filter((b) => UPLOADED.test(b.image)).map((b) => b.image.split('/').pop() as string));
}
