// SPDX-License-Identifier: Apache-2.0
/**
 * LaTeX -> Unicode rendering.
 *
 * The symbol table was missing 82 entries that upstream carries (le, ge, ne,
 * wedge, vee, top, bot, hook arrows, big operators, ...). Every one of them made
 * renderLatex() return undefined, so the caller fell back to the raw markdown
 * block - "\le"/"\ge" in particular are ubiquitous in real-world formulas.
 */

import { describe, it, expect } from 'vitest';
import { renderLatex } from './Latex.js';

describe('renderLatex - basics', () => {
  it('returns an empty string for empty input', () => {
    expect(renderLatex('')).toBe('');
  });

  it('passes plain text through', () => {
    expect(renderLatex('2 + 2 = 4')).toBe('2 + 2 = 4');
  });

  it('maps greek letters', () => {
    expect(renderLatex('\\alpha')).toBe('α');
    expect(renderLatex('\\Omega')).toBe('Ω');
  });

  it('collapses whitespace runs', () => {
    expect(renderLatex('a    b')).toBe('a b');
  });

  it('spaces out relations', () => {
    expect(renderLatex('a=b')).toBe('a = b');
  });
});

describe('renderLatex - scripts', () => {
  it('renders simple sub/superscripts as Unicode', () => {
    expect(renderLatex('x^2')).toBe('x²');
    expect(renderLatex('x_i')).toBe('xᵢ');
  });

  it('parenthesises multi-character scripts it cannot map', () => {
    // The Unicode script tables only cover digits and a few letters; anything
    // else falls back to a readable ^(...) / _(...) form.
    expect(renderLatex('x^{ab}')).toBe('x^(ab)');
    expect(renderLatex('x_{ab}')).toBe('x_(ab)');
    expect(renderLatex('x^{12}')).toBe('x¹²');
    expect(renderLatex('x_{12}')).toBe('x₁₂');
  });

  it('handles both scripts on one base', () => {
    const out = renderLatex('x_i^2');
    expect(out).toContain('ᵢ');
    expect(out).toContain('²');
  });
});

describe('renderLatex - the previously missing aliases', () => {
  // Each of these used to make renderLatex() return undefined.
  const cases: Array<[string, string]> = [
    ['a \\le b', '≤'],
    ['a \\ge b', '≥'],
    ['a \\ne b', '≠'],
    ['a \\leqslant b', '≤'],
    ['a \\geqslant b', '≥'],
    ['a \\wedge b', '∧'],
    ['a \\vee b', '∨'],
    ['\\top', '⊤'],
    ['\\bot', '⊥'],
    ['a \\leadsto b', '⇝'],
    ['\\aleph', 'ℵ'],
    ['\\wp', '℘'],
    ['a \\sqcup b', '⊔'],
    ['a \\uplus b', '⊎'],
    ['\\varnothing', '∅'],
    ['\\hookrightarrow', '↪'],
    ['\\Longrightarrow', '⇒'],
    ['\\Longleftarrow', '⇐'],
    ['a \\ltimes b', '⋉'],
    ['a \\rtimes b', '⋊'],
    ['\\nwarrow', '↖'],
    ['\\searrow', '↘'],
    ['\\therefore', '∴'],
    ['\\because', '∵'],
    ['\\complement', '∁'],
    ['\\Im', 'ℑ'],
    ['\\Re', 'ℜ'],
    ['\\Vert', '‖'],
    ['\\lVert', '‖'],
    ['\\doteq', '≐'],
    ['\\bowtie', '⋈'],
    ['\\amalg', '⨿'],
    ['\\gimel', 'ℷ'],
  ];

  for (const [source, expected] of cases) {
    it(`renders ${source}`, () => {
      const out = renderLatex(source);
      expect(out, source).not.toBeUndefined();
      expect(out).toContain(expected);
    });
  }
});

describe('renderLatex - structures', () => {
  it('renders a fraction inline', () => {
    expect(renderLatex('\\frac{1}{2}')).toBe('1/2');
  });

  it('stacks a fraction in display mode', () => {
    const out = renderLatex('\\frac{a+b}{c}', { display: true })!;
    expect(out.split('\n')).toHaveLength(3);
    expect(out).toContain('───');
  });

  it('renders roots', () => {
    expect(renderLatex('\\sqrt{2}')).toBe('√2');
    expect(renderLatex('\\sqrt[3]{8}')).toBe('∛8');
    expect(renderLatex('\\sqrt[4]{16}')).toBe('∜16');
  });

  it('renders a matrix with delimiters', () => {
    const out = renderLatex('\\begin{pmatrix}1 & 2 \\\\ 3 & 4\\end{pmatrix}')!;
    expect(out).toContain('⎛');
    expect(out).toContain('⎝');
    expect(out).toContain('3');
  });

  it('renders cases', () => {
    const out = renderLatex('\\begin{cases}1 & x > 0 \\\\ 0 & x \\le 0\\end{cases}')!;
    expect(out).toContain('⎧');
    expect(out).toContain('⎩');
    expect(out).toContain('0');
  });

  it('renders blackboard bold', () => {
    expect(renderLatex('\\mathbb{R}')).toBe('ℝ');
  });

  it('renders named operators', () => {
    expect(renderLatex('\\sin x')).toBe('sin x');
  });

  it('renders negation', () => {
    expect(renderLatex('\\not\\in')).toBe('∉');
  });
});

describe('renderLatex - escaped literals', () => {
  it('returns the escaped character for printable commands', () => {
    expect(renderLatex('\\$')).toBe('$');
    expect(renderLatex('\\%')).toBe('%');
    expect(renderLatex('\\#')).toBe('#');
    expect(renderLatex('\\&')).toBe('&');
    expect(renderLatex('\\_')).toBe('_');
  });

  it('renders braces via \\{ and \\}', () => {
    expect(renderLatex('\\{ x \\}')).toBe('{ x }');
  });

  it('renders \\| as a double vertical bar', () => {
    expect(renderLatex('\\| x')).toBe('‖ x');
  });

  it('treats a double backslash as a line break', () => {
    expect(renderLatex('a\\\\b')).toBe('a\nb');
  });

  it('turns a backslash followed by a newline into a space', () => {
    expect(renderLatex('x\\\ny')).toBe('x y');
  });
});

describe('renderLatex - spacing, font switches and ignored commands', () => {
  it('replaces punctuation spacing commands with a single space', () => {
    for (const command of [',', ':', ';', '!']) {
      expect(renderLatex(`a\\${command}b`)).toBe('a b');
    }
  });

  it('replaces named spacing commands with a single space', () => {
    for (const command of ['quad', 'qquad', 'enspace', 'thinspace']) {
      expect(renderLatex(`a\\${command} b`)).toBe('a b');
    }
  });

  it('drops font switches, keeping the content they wrap', () => {
    expect(renderLatex('\\bf{x}y')).toBe('xy');
    expect(renderLatex('\\it{x}')).toBe('x');
    expect(renderLatex('\\rm{x}')).toBe('x');
    expect(renderLatex('\\sf{x}')).toBe('x');
    expect(renderLatex('\\sl{x}')).toBe('x');
    expect(renderLatex('\\tt{x}')).toBe('x');
    expect(renderLatex('\\cal{x}')).toBe('x');
  });

  it('drops ignored style commands entirely', () => {
    expect(renderLatex('\\displaystyle x')).toBe('x');
    expect(renderLatex('\\limits x')).toBe('x');
    expect(renderLatex('\\nolimits x')).toBe('x');
    expect(renderLatex('\\textstyle x')).toBe('x');
    expect(renderLatex('\\scriptstyle x')).toBe('x');
  });

  it('keeps \\; and \\quad distinguishable from ordinary text', () => {
    // SPACING members map to exactly one space, never to the literal command.
    expect(renderLatex('a\\quad b')).toBe('a b');
  });
});

describe('renderLatex - delimiters', () => {
  it('drops \\left and \\right', () => {
    expect(renderLatex('\\left( x \\right)')).toBe('( x )');
  });

  it('skips the invisible delimiter after a dot', () => {
    expect(renderLatex('\\left. x \\right|')).toBe('x |');
  });

  it('drops \\middle', () => {
    expect(renderLatex('\\left( a \\middle| b \\right)')).toBe('( a | b )');
  });
});

describe('renderLatex - negation', () => {
  it('maps a negated relation to its single symbol', () => {
    expect(renderLatex('\\not\\le')).toBe('≰');
    expect(renderLatex('\\not\\leq')).toBe('≰');
    expect(renderLatex('\\not<')).toBe('≮');
  });

  it('skips whitespace between \\not and its argument', () => {
    expect(renderLatex('\\not \\in')).toBe('∉');
  });

  it('strikes through an argument with no dedicated negated symbol', () => {
    expect(renderLatex('\\not\\alpha')).toBe('α̸');
  });

  it('combines the negated symbol with the rest of the argument', () => {
    expect(renderLatex('\\not<=x')).toBe('≮ = x');
  });

  it('rejects \\not with no argument', () => {
    expect(renderLatex('\\not')).toBeUndefined();
    expect(renderLatex('\\not{}')).toBeUndefined();
  });
});

describe('renderLatex - operators around content', () => {
  it('renders binomials with the Vietnamese "chọn"', () => {
    expect(renderLatex('\\binom{3}{2}')).toBe('(3 chọn 2)');
    expect(renderLatex('\\dbinom{3}{2}')).toBe('(3 chọn 2)');
    expect(renderLatex('\\tbinom{3}{2}')).toBe('(3 chọn 2)');
  });

  it('renders overset/stackrel as a superscript on the value', () => {
    expect(renderLatex('\\overset{a}{b}')).toBe('b^a');
    expect(renderLatex('\\stackrel{a}{b}')).toBe('b^a');
  });

  it('renders underset as a subscript on the value', () => {
    expect(renderLatex('\\underset{a}{b}')).toBe('bₐ');
  });

  it('keeps blackboard letters outside the table unchanged', () => {
    expect(renderLatex('\\mathbb{RQ}')).toBe('ℝℚ');
    expect(renderLatex('\\mathbb{a}')).toBe('a');
  });
});

describe('renderLatex - plain wrappers', () => {
  it('keeps the raw content of text-like wrappers', () => {
    expect(renderLatex('\\text{hello world}')).toBe('hello world');
    expect(renderLatex('\\texttt{ x }')).toBe('x');
  });

  it('trims the content of math wrappers', () => {
    expect(renderLatex('\\mathrm{ x }')).toBe('x');
    expect(renderLatex('\\mathbf{ a }')).toBe('a');
  });

  it('keeps applyable parentheses after operatorname', () => {
    expect(renderLatex('\\operatorname{foo}(x)')).toBe('foo(x)');
  });
});

describe('renderLatex - roots', () => {
  it('treats the default and explicit square root the same', () => {
    expect(renderLatex('\\sqrt{2}')).toBe('√2');
    expect(renderLatex('\\sqrt[2]{2}')).toBe('√2');
  });

  it('renders cube and fourth roots with their own glyph', () => {
    expect(renderLatex('\\sqrt[3]{8}')).toBe('∛8');
    expect(renderLatex('\\sqrt[4]{16}')).toBe('∜16');
  });

  it('falls back to a superscript index for other degrees', () => {
    expect(renderLatex('\\sqrt[5]{32}')).toBe('⁵√32');
    expect(renderLatex('\\sqrt[{3}]{8}')).toBe('^({3})√8');
  });

  it('accepts whitespace before the argument and the optional degree', () => {
    expect(renderLatex('\\sqrt  {2}')).toBe('√2');
    expect(renderLatex('\\sqrt  [3]{8}')).toBe('∛8');
  });

  it('parenthesises non-simple radicands', () => {
    expect(renderLatex('\\sqrt{a+b}')).toBe('√(a+b)');
  });

  it('rejects a missing radicand or an unterminated optional degree', () => {
    expect(renderLatex('\\sqrt')).toBeUndefined();
    expect(renderLatex('\\sqrt[3{2}')).toBeUndefined();
  });
});

describe('renderLatex - environments', () => {
  it('strips the column spec of an array environment', () => {
    expect(renderLatex('\\begin{array}{cc}1 & 2\\\\ 3 & 4\\end{array}')).toBe('1 │ 2\n3 │ 4');
  });

  it('renders a single-row matrix without delimiters', () => {
    expect(renderLatex('\\begin{matrix}1 & 2\\end{matrix}')).toBe('1 │ 2');
  });

  it('renders an empty matrix as an empty string', () => {
    expect(renderLatex('\\begin{matrix}\\end{matrix}')).toBe('');
  });

  it('pads matrix columns to a common width', () => {
    expect(renderLatex('\\begin{matrix}aaaa & b\\\\ c & dd\\end{matrix}')).toBe('aaaa │ b \nc    │ dd');
  });

  it('drops empty matrix rows', () => {
    expect(renderLatex('\\begin{matrix}1 & 2\\\\\\\\ 3 & 4\\end{matrix}')).toBe('1 │ 2\n3 │ 4');
  });

  it('uses the delimiters of each matrix family', () => {
    expect(renderLatex('\\begin{vmatrix}1 & 2\\\\ 3 & 4\\end{vmatrix}')).toBe('│ 1 │ 2 │\n│ 3 │ 4 │');
    expect(renderLatex('\\begin{Vmatrix}1 & 2\\\\ 3 & 4\\end{Vmatrix}')).toBe('║ 1 │ 2 ║\n║ 3 │ 4 ║');
    expect(renderLatex('\\begin{Bmatrix}1 & 2\\\\ 3 & 4\\end{Bmatrix}')).toBe('⎧ 1 │ 2 ⎫\n⎩ 3 │ 4 ⎭');
  });

  it('renders smallmatrix like matrix', () => {
    expect(renderLatex('\\begin{smallmatrix}1 & 2\\end{smallmatrix}')).toBe('1 │ 2');
  });

  it('renders cases with the Vietnamese connector', () => {
    expect(renderLatex('\\begin{cases}1 & x > 0\\end{cases}')).toBe('⎧ 1 nếu x > 0');
    expect(renderLatex('\\begin{cases*}1 & x>0\\\\ 0 & x\\le 0\\end{cases*}')).toContain('⎧');
  });

  it('keeps English condition words without the Vietnamese connector', () => {
    expect(renderLatex('\\begin{cases}1 & otherwise\\end{cases}')).toBe('⎧ 1 otherwise');
  });

  it('ignores a trailing comma in the value column', () => {
    expect(renderLatex('\\begin{cases}1, & x > 0\\end{cases}')).toBe('⎧ 1 nếu x > 0');
  });

  it('renders an empty cases environment as an empty string', () => {
    expect(renderLatex('\\begin{cases}\\end{cases}')).toBe('');
  });

  it('parses row separators that carry a row spacing option', () => {
    expect(renderLatex('\\begin{matrix}1\\\\[6pt]2\\end{matrix}')).toBe('1\n2');
  });

  it('rejects an environment without its \\end marker', () => {
    expect(renderLatex('\\begin{matrix}1 & 2\\\\')).toBeUndefined();
  });

  it('rejects a bare \\end', () => {
    expect(renderLatex('\\end{matrix}')).toBeUndefined();
  });
});

describe('renderLatex - nested rendering', () => {
  it('renders commands inside matrix cells', () => {
    expect(renderLatex('\\begin{matrix}\\frac{1}{2} & b\\end{matrix}')).toBe('1/2 │ b');
  });

  it('propagates an unsupported command from a matrix cell', () => {
    // renderNested() fails, so the whole matrix becomes unsupported.
    expect(renderLatex('\\begin{matrix}\\totallyunknown & b\\end{matrix}')).toBeUndefined();
  });

  it('renders a single-row environment inside a cases cell', () => {
    expect(renderLatex('\\begin{cases}\\begin{matrix}1\\end{matrix} & x>0\\end{cases}')).toContain('1');
  });

  it('rejects a multi-row environment inside a cases cell', () => {
    // splitRows() cuts the cases body on every "\\", including the row separator
    // of a nested matrix, so the nested \begin loses its matching \end.
    expect(renderLatex('\\begin{cases}\\begin{matrix}1\\\\2\\end{matrix} & x>0\\end{cases}')).toBeUndefined();
  });
});

describe('renderLatex - display mode layout', () => {
  it('keeps tfrac inline even in display mode', () => {
    expect(renderLatex('\\tfrac{1}{2}', { display: true })).toBe('1/2');
  });

  it('stacks dfrac in display mode', () => {
    const out = renderLatex('\\dfrac{1}{2}', { display: true })!;
    expect(out.split('\n')).toHaveLength(3);
    expect(out).toContain('─');
  });

  it('treats display: false as inline', () => {
    expect(renderLatex('\\frac{1}{2}', { display: false })).toBe('1/2');
  });

  it('lays two fractions of a line side by side', () => {
    expect(renderLatex('\\frac{1}{2}+\\frac{3}{4}', { display: true })).toBe(' 1   3 \n ─ + ─\n 2   4 ');
  });

  it('stacks a fraction inside a fraction', () => {
    expect(renderLatex('\\frac{\\frac{1}{2}}{3}', { display: true })).toBe('  1  \n  ─  \n  2  \n ───\n  3  ');
  });

  it('keeps matrix delimiters when laying out in display mode', () => {
    expect(renderLatex('\\begin{pmatrix}1 & 2\\\\ 3 & 4\\end{pmatrix}', { display: true })).toBe('⎛ 1 │ 2 ⎞\n⎝ 3 │ 4 ⎠');
  });

  it('aligns a stacked script with an inline fraction on one line', () => {
    expect(renderLatex('x_i^2 + \\frac{1}{2}', { display: true })).toBe('  2  1 \nx  + ─\n i   2 ');
  });

  it('indents a display fraction that follows inline text', () => {
    expect(renderLatex('x + \\frac{1}{2}', { display: true })).toBe('    1 \nx + ─\n    2 ');
  });

  it('renders a multi-character script above and below its base', () => {
    expect(renderLatex('\\lim_{x\\to 0} f(x)', { display: true })).toBe('lim    f(x)\n   x→ 0    ');
  });

  it('stacks limits around an operator in display mode', () => {
    const out = renderLatex('x^{ab}_{c}', { display: true })!;
    expect(out.split('\n')).toHaveLength(3);
    expect(out).toContain('ab');
    expect(out).toContain('c');
  });
});

describe('renderLatex - inline fraction and root formatting', () => {
  it('parenthesises only the side that needs it', () => {
    expect(renderLatex('\\frac{ab}{cd}')).toBe('ab/(cd)');
    expect(renderLatex('\\frac{a+b}{c+d}')).toBe('(a+b)/(c+d)');
    expect(renderLatex('\\frac{12}{a}')).toBe('12/a');
    expect(renderLatex('\\frac{a + \\frac{1}{2}}{b}')).toBe('(a + 1/2)/b');
  });

  it('accepts single-character unbraced arguments', () => {
    expect(renderLatex('\\frac a 2')).toBe('a/2');
    expect(renderLatex('\\frac{\\alpha}{2}')).toBe('α/2');
  });

  it('skips whitespace before a braced argument', () => {
    expect(renderLatex('x^ {2}')).toBe('x²');
  });
});

describe('renderLatex - input normalisation', () => {
  it('collapses tabs and newlines into single spaces', () => {
    expect(renderLatex('a\tb')).toBe('a b');
    expect(renderLatex('a\nb')).toBe('a b');
    expect(renderLatex('a\r\nb')).toBe('a b');
    expect(renderLatex('a\rb')).toBe('a b');
  });

  it('returns an empty string for whitespace-only input', () => {
    expect(renderLatex('   ')).toBe('');
    expect(renderLatex('\t\n ')).toBe('');
  });

  it('renders empty groups as nothing', () => {
    expect(renderLatex('{}')).toBe('');
    expect(renderLatex('{{}}')).toBe('');
  });

  it('keeps ampersands and tildes as separators', () => {
    expect(renderLatex('a & b')).toBe('a b');
    expect(renderLatex('a ~ b')).toBe('a b');
  });
});

describe('renderLatex - symbol table coverage', () => {
  // A second sweep of the table, distinct from the alias regression cases.
  const cases: Array<[string, string]> = [
    ['\\colon', ':'],
    ['\\Join', '⋈'],
    ['\\wr', '≀'],
    ['\\iiint', '∭'],
    ['\\iint', '∬'],
    ['\\succeq', '≽'],
    ['\\nearrow', '↗'],
    ['\\swarrow', '↙'],
    ['\\vert', '|'],
    ['\\lvert', '|'],
    ['\\rvert', '|'],
    ['\\dashv', '⊣'],
    ['\\bigcirc', '○'],
    ['\\bigodot', '⨀'],
    ['\\daleth', 'ℸ'],
    ['\\beth', 'ℶ'],
    ['\\nvDash', '⊭'],
    ['\\nvdash', '⊬'],
    ['\\Vdash', '⊩'],
    ['\\Vvdash', '⊪'],
    ['\\sqsubseteq', '⊑'],
    ['\\sqsupseteq', '⊒'],
    ['\\twoheadrightarrow', '↠'],
    ['\\leadsto', '⇝'],
    ['\\leftrightharpoons', '⇋'],
    ['\\rightleftharpoons', '⇌'],
    ['\\leftouterjoin', '⟕'],
    ['\\rightouterjoin', '⟖'],
    ['\\fullouterjoin', '⟗'],
    ['\\ltimes', '⋉'],
    ['\\rtimes', '⋊'],
    ['\\Vvdash ', '⊪'],
  ];

  for (const [source, expected] of cases) {
    it(`renders ${source.trim()}`, () => {
      const out = renderLatex(source);
      expect(out, source).not.toBeUndefined();
      expect(out).toContain(expected);
    });
  }
});

describe('renderLatex - unsupported input returns undefined', () => {
  it('rejects an unknown command', () => {
    expect(renderLatex('\\totallyunknown')).toBeUndefined();
  });

  it('rejects an unterminated group', () => {
    expect(renderLatex('x^{')).toBeUndefined();
  });

  it('rejects a stray closing brace', () => {
    expect(renderLatex('a } b')).toBeUndefined();
  });

  it('rejects an unknown environment', () => {
    expect(renderLatex('\\begin{fluzzle}x\\end{fluzzle}')).toBeUndefined();
  });

  it('rejects a trailing backslash', () => {
    expect(renderLatex('x\\')).toBeUndefined();
  });

  it('rejects a missing fraction argument', () => {
    expect(renderLatex('\\frac{1}')).toBeUndefined();
  });

  it('rejects a font switch outside the supported set', () => {
    // "\\sc" is a real LaTeX font switch, but this port does not carry it.
    expect(renderLatex('\\sc{ x }')).toBeUndefined();
  });

  it('rejects an argument that runs past the end of the source', () => {
    expect(renderLatex('x^')).toBeUndefined();
  });

  it('rejects nested groups that are never closed', () => {
    expect(renderLatex('{a')).toBeUndefined();
  });
});
