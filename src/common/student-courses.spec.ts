import { examsForCourses } from './student-courses';

const exams: any[] = [
  { id: 'en', font_groups: ['English Typing'] },
  { id: 'mixed', font_groups: ['Hindi Mangal', 'English Typing'] },
  { id: 'steno', font_groups: null, font_group: 'Steno Hindi' },
  { id: 'any', font_groups: null, font_group: null },
];
const ids = (category: string | null) => examsForCourses(exams, category).map((e) => e.id);

describe('examsForCourses', () => {
  it('lists only the exams of the student courses', () => {
    expect(ids('Typing English')).toEqual(['en', 'mixed', 'any']);
    expect(ids('Steno Hindi')).toEqual(['steno', 'any']);
    expect(ids('Typing Hindi, Steno Hindi')).toEqual(['mixed', 'steno', 'any']);
  });
  it('trims a mixed exam to the student font groups', () => {
    expect(examsForCourses(exams, 'Typing English')[1]).toMatchObject({ font_groups: ['English Typing'], font_group: 'English Typing' });
  });
  it('does not restrict a student with no course', () => {
    expect(ids(null)).toHaveLength(4);
    expect(ids('')).toHaveLength(4);
  });
});
