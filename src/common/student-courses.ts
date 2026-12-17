import type { Exam } from '../entities/exam.entity';

// Which font groups (test modes) each student Course / Type opens.
const COURSE_FONT_GROUPS: Record<string, string[]> = {
  'Typing English': ['English Typing'],
  'Typing Hindi': ['Hindi Mangal', 'Hindi Kruti Dev', 'Hindi Remington (GAIL)'],
  'Steno English': ['Steno English'],
  'Steno Hindi': ['Steno Hindi'],
};

/**
 * The exams a student with these courses may see. A mixed exam is trimmed to the
 * student's own font groups, so it is not listed under a course they do not have.
 * An exam with no font group is for everyone. A student with no course on record
 * (self sign-up) is not restricted.
 */
export function examsForCourses(exams: Exam[], category: string | null | undefined): Exam[] {
  const allowed = new Set<string>(String(category || '').split(',').flatMap((c) => COURSE_FONT_GROUPS[c.trim()] || []));
  if (allowed.size === 0) return exams;
  return exams.flatMap((exam) => {
    const groups: string[] = exam.font_groups?.length ? exam.font_groups : (exam.font_group ? [exam.font_group] : []);
    if (groups.length === 0) return [exam];
    const own = groups.filter((g) => allowed.has(g));
    return own.length ? [{ ...exam, font_groups: own, font_group: own[0] as Exam['font_group'] }] : [];
  });
}
