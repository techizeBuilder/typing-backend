/**
 * Kruti Dev 010 (also used for Remington GAIL passages) → Unicode Devanagari.
 *
 * Kruti Dev stores Hindi as ASCII/Latin-1 glyph codes, so the text must be turned
 * into real Devanagari before a voice can read it. Used for AI dictation audio
 * only: the stored passage (and grading) stays in Kruti Dev.
 *
 * Approach: longest-match tokenising over the glyph table, then the two
 * reorderings Kruti Dev needs — the ि matra is typed before its consonant and the
 * reph (Z = र्) after its syllable.
 */

const REPH = '';

// [Kruti Dev glyph(s), Unicode]. Order does not matter: matching is longest-first.
const TABLE: [string, string][] = [
  // Independent vowels
  ['v‚', 'ऑ'], ['vks', 'ओ'], ['vkS', 'औ'], ['vk', 'आ'], ['v', 'अ'],
  ['bZ', 'ई'], ['b±', 'ईं'], ['Ã', 'ई'], ['b', 'इ'], ['m', 'उ'], ['Å', 'ऊ'],
  [',s', 'ऐ'], [',', 'ए'], ['_', 'ऋ'],
  // Consonant clusters / special glyphs
  ['{k', 'क्ष'], ['{', 'क्ष्'], ['=kk', 'त्रा'], ['=', 'त्र'], ['K', 'ज्ञ'], ['J', 'श्र'],
  ['Ø', 'क्र'], ['Ùk', 'त्त'], ['Ù', 'त्त्'], ['Dr', 'क्त'], ['–', 'दृ'], ['—', 'कृ'], ['Ñ', 'कृ'],
  ['é', 'न्न'], ['™', 'न्न्'], ['ê', 'ट्ट'], ['ë', 'ट्ठ'], ['ì', 'ड्ड'], ['ï', 'ड्ढ'],
  ['í', 'द्द'], ['Ì', 'द्द'], [')', 'द्ध'], ['|', 'द्य'], ['}', 'द्व'], ['æ', 'द्र'],
  ['ç', 'प्र'], ['Á', 'प्र'], ['Ý', 'फ्र'], ['xz', 'ग्र'], ['#', 'रु'], [':', 'रू'],
  ['à', 'ह्न'], ['á', 'ह्य'], ['â', 'हृ'], ['ã', 'ह्म'], ['ºz', 'ह्र'], ['º', 'ह्'],
  ['Vª', 'ट्र'], ['Mª', 'ड्र'], ['<ª', 'ढ्र'], ['Nª', 'छ्र'], ['ª', '्र'],
  ['Nî', 'छ्य'], ['Vî', 'ट्य'], ['Bî', 'ठ्य'], ['Mî', 'ड्य'], ['<î', 'ढ्य'], ['î', '्य'], ['Ó', '्य'],
  ['Ük', 'श'], ['Ü', 'श्'],
  // Nukta forms
  ['d+', 'क़'], ['[k+', 'ख़'], ['[+', 'ख़्'], ['x+', 'ग़'], ['T+', 'ज़्'], ['t+', 'ज़'],
  ['M+', 'ड़'], ['<+', 'ढ़'], ['Q+', 'फ़'], ['¶+', 'फ़्'], [';+', 'य़'], ['j+', 'ऱ'], ['u+', 'ऩ'],
  // Consonants (full and half)
  ['d', 'क'], ['D', 'क्'], ['[k', 'ख'], ['[', 'ख्'], ['x', 'ग'], ['Xk', 'ग'], ['X', 'ग्'],
  ['?k', 'घ'], ['?', 'घ्'], ['Ä', 'घ्'], ['³', 'ङ'],
  ['p', 'च'], ['Pk', 'च'], ['P', 'च्'], ['N', 'छ'], ['t', 'ज'], ['Tk', 'ज'], ['T', 'ज्'],
  ['>', 'झ'], ['÷', 'झ्'], ['¥', 'ञ'],
  ['V', 'ट'], ['B', 'ठ'], ['M', 'ड'], ['<', 'ढ'], ['.k', 'ण'], ['.', 'ण्'],
  ['r', 'त'], ['Rk', 'त'], ['R', 'त्'], ['Fk', 'थ'], ['F', 'थ्'], ['n', 'द'],
  ['/k', 'ध'], ['èk', 'ध'], ['/', 'ध्'], ['Ë', 'ध्'], ['è', 'ध्'],
  ['u', 'न'], ['Uk', 'न'], ['U', 'न्'],
  ['i', 'प'], ['Ik', 'प'], ['I', 'प्'], ['Q', 'फ'], ['¶', 'फ्'],
  ['c', 'ब'], ['Ck', 'ब'], ['C', 'ब्'], ['Hk', 'भ'], ['H', 'भ्'], ['e', 'म'], ['Ek', 'म'], ['E', 'म्'],
  [';', 'य'], ['¸', 'य्'], ['j', 'र'], ['y', 'ल'], ['Yk', 'ल'], ['Y', 'ल्'], ['G', 'ळ'],
  ['o', 'व'], ['Ok', 'व'], ['O', 'व्'],
  ["'k", 'श'], ["'", 'श्'], ['"k', 'ष'], ['"', 'ष्'], ['l', 'स'], ['Lk', 'स'], ['L', 'स्'], ['g', 'ह'],
  // Matras and signs
  ['‚', 'ॉ'], ['ks', 'ो'], ['kS', 'ौ'], ['k', 'ा'], ['h', 'ी'], ['È', 'ीं'], ['q', 'ु'], ['w', 'ू'],
  ['`', 'ृ'], ['s', 'े'], ['S', 'ै'], ['a', 'ं'], ['¡', 'ँ'], ['%', 'ः'], ['W', 'ॅ'],
  ['~j', '्र'], ['z', '्र'], ['~', '्'], ['+', '़'], ['f', 'ि'],
  ['Z', REPH], ['±', REPH + 'ं'],
  // Digits and punctuation
  ['å', '०'], ['ƒ', '१'], ['„', '२'], ['…', '३'], ['†', '४'], ['‡', '५'], ['ˆ', '६'], ['‰', '७'], ['Š', '८'], ['‹', '९'],
  ['A', '।'], ['-', '.'], ['&', '-'], [']', ','], ['@', '/'], ['(', ';'], ['¼', '('], ['½', ')'],
  ['¿', '{'], ['À', '}'], ['¾', '='], ['^', '‘'], ['*', '’'], ['Þ', '“'], ['ß', '”'], ['•', 'ऽ'], ['·', 'ऽ'],
];

const MAP = new Map(TABLE);
const MAX_KEY = Math.max(...TABLE.map(([k]) => k.length));

const CONSONANT = /[क-हक़-य़ऩऱऴ]/;
const NUKTA = '़';
const HALANT = '्';
const I_MATRA = 'ि';
// Matras / signs that follow a consonant (the reph goes before all of them).
const AFTER_SIGN = /[ा-ौँ-ःॅॉ]/;

function tokenize(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length;) {
    let hit = '';
    for (let len = Math.min(MAX_KEY, text.length - i); len > 0; len--) {
      const key = text.substr(i, len);
      if (MAP.has(key)) { hit = key; break; }
    }
    if (hit) { out.push(...Array.from(MAP.get(hit)!)); i += hit.length; }
    else { out.push(text[i]); i++; }
  }
  return out;
}

// Length of the consonant cluster (C [nukta] ् )* C [nukta] starting at i, or 0.
function clusterAt(chars: string[], i: number): number {
  let j = i;
  for (;;) {
    if (!CONSONANT.test(chars[j] || '')) return j > i ? j - i : 0;
    j++;
    if (chars[j] === NUKTA) j++;
    if (chars[j] === HALANT && CONSONANT.test(chars[j + 1] || '')) { j++; continue; }
    return j - i;
  }
}

export function krutiToUnicode(text: string): string {
  const chars = tokenize(String(text || ''));

  // ि is typed before its consonant cluster: move it after.
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== I_MATRA) continue;
    const len = clusterAt(chars, i + 1);
    if (!len) continue;
    chars.splice(i, 1);
    chars.splice(i + len, 0, I_MATRA);
    i += len;
  }

  // Reph (र्) is typed after its syllable: move it before the consonant cluster.
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== REPH) continue;
    let j = i - 1;
    while (j >= 0 && AFTER_SIGN.test(chars[j])) j--;
    if (chars[j] === NUKTA) j--;
    if (j < 0 || !CONSONANT.test(chars[j])) { chars[i] = 'र्'; continue; }
    // Walk back over preceding half consonants (C ्) of the same cluster.
    while (j >= 2 && chars[j - 1] === HALANT && CONSONANT.test(chars[j - 2])) j -= 2;
    chars.splice(i, 1);
    chars.splice(j, 0, 'र', HALANT);
    i++;
  }
  return chars.join('');
}
