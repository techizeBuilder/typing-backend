import { cleanExamStates, parseExamStates } from './exam-states';

const clean = (list: any) => cleanExamStates(JSON.stringify(list));

describe('exam states', () => {
  it('uses the built-in list until one is saved', () => {
    expect(parseExamStates('').map((s) => s.name)).toContain('Delhi');
    expect(parseExamStates('not json').map((s) => s.name)).toContain('Delhi');
    expect(parseExamStates('[]')).toEqual([]);
  });
  it('normalises entries and reports where each came from', () => {
    const { states, origins } = clean([{ name: '  Madhya   Pradesh ', old_name: 'MP', icon: 'MP' }, { name: 'Goa', icon: 'x', logo_url: '/uploads/settings/state-1-2.png', junk: 1 }]);
    expect(states).toEqual([{ name: 'Madhya Pradesh', icon: 'MP', logo_url: '' }, { name: 'Goa', icon: '', logo_url: '/uploads/settings/state-1-2.png' }]);
    expect(origins).toEqual(['MP', 'Goa']);
  });
  it('rejects bad lists', () => {
    expect(() => cleanExamStates('{')).toThrow(/valid JSON/);
    expect(() => clean({})).toThrow(/list/);
    expect(() => clean([{ name: ' ' }])).toThrow(/needs a name/);
    expect(() => clean([{ name: 'x'.repeat(41) }])).toThrow(/too long/);
    expect(() => clean([{ name: 'Goa' }, { name: 'goa' }])).toThrow(/twice/);
    expect(() => clean([{ name: 'All' }])).toThrow(/cannot be used/);
    expect(() => clean([{ name: 'A', old_name: 'MP' }, { name: 'B', old_name: 'MP' }])).toThrow(/same state/);
    for (const logo_url of ['javascript:alert(1)', 'https://x.com/a.png', '/uploads/settings/../a.png', '/uploads/settings/a.svg']) expect(() => clean([{ name: 'Goa', logo_url }])).toThrow(/logo/);
  });
});
