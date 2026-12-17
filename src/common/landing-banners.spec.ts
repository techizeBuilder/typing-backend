import { bannerFiles, cleanLandingBanners } from './landing-banners';

const image = '/uploads/settings/banner-1.jpg';
const clean = (list: any) => cleanLandingBanners(JSON.stringify(list));

describe('landing banners', () => {
  it('normalises a slide and reports its file', () => {
    const value = clean([{ image, title: ' Hello ', extra: 1 }]);
    expect(JSON.parse(value)).toEqual([{ image, title: 'Hello', subtitle: '', description: '', link: '', active: true }]);
    expect([...bannerFiles(value)]).toEqual(['banner-1.jpg']);
  });
  it('stores an empty list as blank (built-in slides)', () => {
    expect(clean([])).toBe('');
    expect(cleanLandingBanners('')).toBe('');
  });
  it('rejects unsafe or incomplete slides', () => {
    expect(() => clean([{ title: 'no image' }])).toThrow('needs an image');
    expect(() => clean([{ image: '/uploads/settings/../../.env' }])).toThrow('needs an image');
    expect(() => clean([{ image, link: 'javascript:alert(1)' }])).toThrow('link');
    expect(() => clean([{ image, link: '//evil.example' }])).toThrow('link');
    expect(() => clean(Array(9).fill({ image }))).toThrow('At most 8');
    expect(() => cleanLandingBanners('{}')).toThrow('JSON list');
  });
});
