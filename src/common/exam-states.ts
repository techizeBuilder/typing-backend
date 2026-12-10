import { BadRequestException } from '@nestjs/common';
import { EXAM_REGIONS } from './exam-extras';

// States shown as chips on the student Typing Exam page and offered as an exam's
// Region. Stored as JSON in the app_settings key `exam_states`; blank = the
// built-in list. `icon` names a built-in drawing in the app; `logo_url` (an
// uploaded image) replaces it.
export interface ExamState { name: string; icon: string; logo_url: string }

const DEFAULT_STATES: ExamState[] = EXAM_REGIONS.map((name) => ({ name, icon: name, logo_url: '' }));
const RESERVED = ['all', 'none', 'all exam', 'not set'];
const MAX_STATES = 60;

// Saved JSON → list. Anything unreadable falls back to the built-in list.
export function parseExamStates(raw: string | null | undefined): ExamState[] {
  if (!raw) return DEFAULT_STATES;
  try {
    const list = JSON.parse(raw);
    if (Array.isArray(list)) return list.filter((s) => s && typeof s.name === 'string' && s.name);
  } catch { /* fall through */ }
  return DEFAULT_STATES;
}

// Validates the list sent by the admin page. Each entry may carry `old_name`
// (what the state was called before this save) so its exams can follow a rename.
export function cleanExamStates(raw: string): { states: ExamState[]; origins: string[] } {
  let list: any;
  try { list = JSON.parse(raw); } catch { throw new BadRequestException('States must be valid JSON.'); }
  if (!Array.isArray(list)) throw new BadRequestException('States must be a list.');
  if (list.length > MAX_STATES) throw new BadRequestException(`At most ${MAX_STATES} states can be added.`);
  const seen = new Set<string>();
  const origins: string[] = [];
  const states = list.map((s) => {
    const name = typeof s?.name === 'string' ? s.name.trim().replace(/\s+/g, ' ') : '';
    if (!name) throw new BadRequestException('Every state needs a name.');
    if (name.length > 40) throw new BadRequestException(`"${name}" is too long (40 characters at most).`);
    const key = name.toLowerCase();
    if (RESERVED.includes(key)) throw new BadRequestException(`"${name}" cannot be used as a state name.`);
    if (seen.has(key)) throw new BadRequestException(`"${name}" is in the list twice.`);
    seen.add(key);
    const logo = typeof s.logo_url === 'string' ? s.logo_url : '';
    if (logo && !/^\/uploads\/settings\/[\w-]+\.(jpe?g|png|webp|gif)$/i.test(logo)) throw new BadRequestException(`The logo of "${name}" is not valid. Upload it again.`);
    const icon = (EXAM_REGIONS as readonly string[]).includes(s.icon) ? s.icon : '';
    origins.push(typeof s.old_name === 'string' && s.old_name ? s.old_name : name);
    return { name, icon, logo_url: logo };
  });
  if (new Set(origins).size !== origins.length) throw new BadRequestException('Two states were renamed from the same state.');
  return { states, origins };
}
