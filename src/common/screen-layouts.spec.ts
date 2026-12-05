import { BadRequestException } from '@nestjs/common';
import { sanitizeScreenLayouts, sanitizeScreenLayout } from './screen-layout';
import { isMagazineAvailable } from '../magazines/magazines.service';

describe('screen layouts list', () => {
  const entry = (over: any = {}) => ({ id: 'default', name: 'Default Layout', description: 'x', active: true, layout: { timerPosition: 'Left Top' }, ...over });

  it('keeps valid entries and normalises them', () => {
    const out = JSON.parse(sanitizeScreenLayouts(JSON.stringify([entry(), entry({ id: 'l2', name: 'Dark', active: false, layout: { candidatePosition: 'Left', junk: 1 } })])));
    expect(out).toHaveLength(2);
    expect(out[0].layout).toEqual({ timerPosition: 'Left Top' });
    expect(out[1]).toMatchObject({ id: 'l2', name: 'Dark', active: false, layout: { candidatePosition: 'Left' } });
    expect(out[1].layout.junk).toBeUndefined();
    expect(typeof out[1].created_at).toBe('string');
  });

  it('rejects bad lists', () => {
    expect(() => sanitizeScreenLayouts('{}')).toThrow(BadRequestException);
    expect(() => sanitizeScreenLayouts(JSON.stringify([entry({ name: ' ' })]))).toThrow(/needs a name/);
    expect(() => sanitizeScreenLayouts(JSON.stringify([entry(), entry({ id: 'b', name: 'default layout' })]))).toThrow(/named/);
    expect(() => sanitizeScreenLayouts(JSON.stringify([entry(), entry({ name: 'Other' })]))).toThrow(/share the id/);
    expect(() => sanitizeScreenLayouts(JSON.stringify([entry({ id: 'Bad Id!' })]))).toThrow(/invalid id/);
    expect(() => sanitizeScreenLayouts(JSON.stringify([entry({ layout: { candidatePosition: 'Middle' } })]))).toThrow(/candidatePosition/);
  });

  it('keeps per-component placement, order and box sizes', () => {
    const layout = {
      placement: { candidate: 'Header Right', submit: 'Right Top', pause: 'Left Bottom', timer: 'Header Center' },
      order: ['submit', 'junk', 'pause', 'submit'],
      widths: { passage: 60, typing: 40, candidate: 250 },
      heights: { passage: 500 },
      workArrangement: 'Side by side',
      header: { title: false },
    };
    const out = JSON.parse(sanitizeScreenLayouts(JSON.stringify([entry({ layout })])))[0].layout;
    expect(out.placement).toEqual(layout.placement);
    expect(out.order).toEqual(['submit', 'pause']);
    expect(out.widths).toEqual(layout.widths);
    expect(out.heights.passage).toBe(500);
    expect(out.workArrangement).toBe('Side by side');
    expect(out.header.title).toBe(false);
    expect(() => sanitizeScreenLayouts(JSON.stringify([entry({ layout: { placement: { submit: 'Left of Passage' } } })]))).toThrow(/placement.submit/);
    expect(() => sanitizeScreenLayouts(JSON.stringify([entry({ layout: { widths: { passage: 10 } } })]))).toThrow(/widths.passage/);
  });

  it('single layout key still validates', () => {
    expect(JSON.parse(sanitizeScreenLayout('{"candidatePosition":"Top"}'))).toEqual({ candidatePosition: 'Top' });
    expect(sanitizeScreenLayout('')).toBe('');
  });
});

describe('live magazines', () => {
  it('are available on their date only; pre load always', () => {
    expect(isMagazineAvailable({ validity: 'live', valid_on: '2026-12-02' }, '2026-12-02')).toBe(true);
    expect(isMagazineAvailable({ validity: 'live', valid_on: '2026-12-01' }, '2026-12-02')).toBe(false);
    expect(isMagazineAvailable({ validity: 'preload', valid_on: null }, '2026-12-02')).toBe(true);
  });
});
