import { BadRequestException } from '@nestjs/common';

// Admin-designed exam screen ("Screen 7 — Institute Layout"). Stored as JSON in
// the app_settings key `screen_layout`. Only display options live here: the
// typing engine, timer rules and grading are the same for every screen.

export const LAYOUT_POSITIONS = ['Left Top', 'Center Top', 'Right Top', 'Left Bottom', 'Center Bottom', 'Right Bottom'] as const;
const BOOL_GROUPS = {
  header: ['title', 'examName', 'mainTitle', 'instruction', 'logo', 'showHideText'],
  buttons: ['fontSize', 'fullScreen', 'pause', 'submit'],
  candidate: ['photo', 'name', 'rollNo'],
} as const;
const COLOR_KEYS = ['headerBg', 'headerText', 'bodyBg', 'passageBg', 'typingBg', 'buttonBg', 'buttonText', 'border', 'submitBg', 'fontBtnBg', 'fontBtnText'] as const;
// Points. (Layouts saved before heightUnit existed are in px; the app converts them.)
const HEIGHTS = { header: [10, 600], passage: [10, 600], typing: [10, 600] } as const;
// Passage / typing box width in % of the work area; candidate side column in px.
const WIDTHS = { passage: [20, 100], typing: [20, 100], candidate: [100, 400] } as const;
// Per-component placement: every component has its own slot.
const SLOTS = ['Header Left', 'Header Center', 'Header Right', ...LAYOUT_POSITIONS, 'Above Passage', 'Below Typing Box'];
const SIDE_SLOTS = ['Left of Passage', 'Right of Passage']; // candidate details only
const COMPONENTS = ['logo', 'title', 'examName', 'mainTitle', 'instruction', 'candidate', 'timer', 'fontSize', 'hideText', 'fullScreen', 'pause', 'submit'];
const TEXTS = { topHeaderTitle: 100, mainTitle: 120, subTitle: 200 } as const;
const CHOICES = {
  timerPosition: LAYOUT_POSITIONS,
  buttonPosition: LAYOUT_POSITIONS,
  buttonStyle: ['Modern', 'Classic'],
  keyboardSound: ['Off', 'Click 1', 'Click 2'],
  candidatePosition: ['Right', 'Left', 'Top', 'Bottom'],
  workArrangement: ['Stacked', 'Side by side'],
} as const;

const HEX = /^#[0-9a-f]{6}$/i;

// Validates and normalises a layout. Unknown keys are dropped; missing ones are
// left out so the app's defaults apply.
export function sanitizeScreenLayout(raw: string): string {
  if (!raw) return '';
  let input: any;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new BadRequestException('Screen layout must be valid JSON.');
  }
  return JSON.stringify(cleanLayout(input));
}

function cleanLayout(input: any): Record<string, any> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Screen layout must be an object.');
  const out: Record<string, any> = {};

  for (const [key, max] of Object.entries(TEXTS)) {
    if (input[key] === undefined) continue;
    const v = String(input[key] ?? '').trim();
    if (v.length > max) throw new BadRequestException(`${key} must be at most ${max} characters.`);
    out[key] = v;
  }
  for (const [group, keys] of Object.entries(BOOL_GROUPS)) {
    if (input[group] === undefined) continue;
    out[group] = {};
    for (const k of keys) {
      if (input[group]?.[k] === undefined) continue;
      if (typeof input[group][k] !== 'boolean') throw new BadRequestException(`${group}.${k} must be true or false.`);
      out[group][k] = input[group][k];
    }
  }
  for (const [key, allowed] of Object.entries(CHOICES)) {
    if (input[key] === undefined) continue;
    if (!(allowed as readonly string[]).includes(input[key])) throw new BadRequestException(`${key} must be one of: ${allowed.join(', ')}.`);
    out[key] = input[key];
  }
  if (input.heights !== undefined) {
    out.heights = {};
    out.heightUnit = 'pt';
    for (const [k, [min, max]] of Object.entries(HEIGHTS)) {
      if (input.heights?.[k] === undefined) continue;
      const n = Number(input.heights[k]);
      if (!Number.isInteger(n) || n < min || n > max) throw new BadRequestException(`heights.${k} must be a whole number from ${min} to ${max}.`);
      out.heights[k] = n;
    }
  }
  if (input.widths !== undefined) {
    out.widths = {};
    for (const [k, [min, max]] of Object.entries(WIDTHS)) {
      if (input.widths?.[k] === undefined) continue;
      const n = Number(input.widths[k]);
      if (!Number.isInteger(n) || n < min || n > max) throw new BadRequestException(`widths.${k} must be a whole number from ${min} to ${max}.`);
      out.widths[k] = n;
    }
  }
  if (input.placement !== undefined) {
    out.placement = {};
    for (const k of COMPONENTS) {
      const v = input.placement?.[k];
      if (v === undefined) continue;
      const allowed = k === 'candidate' ? [...SLOTS, ...SIDE_SLOTS] : SLOTS;
      if (!allowed.includes(v)) throw new BadRequestException(`placement.${k} must be one of: ${allowed.join(', ')}.`);
      out.placement[k] = v;
    }
  }
  if (input.order !== undefined) {
    if (!Array.isArray(input.order)) throw new BadRequestException('order must be a list.');
    out.order = input.order.filter((k: any, i: number, a: any[]) => COMPONENTS.includes(k) && a.indexOf(k) === i);
  }
  if (input.colors !== undefined) {
    out.colors = {};
    for (const k of COLOR_KEYS) {
      if (input.colors?.[k] === undefined) continue;
      if (!HEX.test(String(input.colors[k]))) throw new BadRequestException(`colors.${k} must be a hex colour like #0A2E6B.`);
      out.colors[k] = String(input.colors[k]).toUpperCase();
    }
  }
  return out;
}

// The saved layouts list (`screen_layouts`): each entry has its own id, which an
// exam references as screen_type "Screen 7:<id>". Plain "Screen 7" (exams saved
// before there were several layouts) means the layout with id "default".
export const MAX_SCREEN_LAYOUTS = 50;
const LAYOUT_ID = /^[a-z0-9-]{1,40}$/;
export function sanitizeScreenLayouts(raw: string): string {
  if (!raw) return '[]';
  let input: any;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new BadRequestException('Screen layouts must be valid JSON.');
  }
  if (!Array.isArray(input)) throw new BadRequestException('Screen layouts must be a list.');
  if (input.length > MAX_SCREEN_LAYOUTS) throw new BadRequestException(`At most ${MAX_SCREEN_LAYOUTS} screen layouts can be saved.`);
  const ids = new Set<string>();
  const names = new Set<string>();
  const list = input.map((item: any, i: number) => {
    if (!item || typeof item !== 'object') throw new BadRequestException(`Layout ${i + 1} is invalid.`);
    const id = String(item.id ?? '');
    if (!LAYOUT_ID.test(id)) throw new BadRequestException(`Layout ${i + 1} has an invalid id.`);
    if (ids.has(id)) throw new BadRequestException(`Two layouts share the id ${id}.`);
    ids.add(id);
    const name = String(item.name ?? '').trim();
    if (!name) throw new BadRequestException(`Layout ${i + 1} needs a name.`);
    if (name.length > 80) throw new BadRequestException('Layout name must be at most 80 characters.');
    if (names.has(name.toLowerCase())) throw new BadRequestException(`Two layouts are named "${name}".`);
    names.add(name.toLowerCase());
    const description = String(item.description ?? '').trim();
    if (description.length > 200) throw new BadRequestException('Layout description must be at most 200 characters.');
    const date = (v: any) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : new Date().toISOString());
    return {
      id,
      name,
      description,
      active: item.active !== false,
      created_at: date(item.created_at),
      updated_at: date(item.updated_at),
      layout: cleanLayout(item.layout ?? {}),
    };
  });
  return JSON.stringify(list);
}
