import assert from 'node:assert/strict';
import { test } from 'node:test';

import { basketsOf, normalizedFile } from '../scripts/panel-baskets.mjs';

const MARKER = 'TEXT-MARKER-4711';

/** A scored finding as `ask` produces it; `at` is `[from, to]` for a line range or a string for a section. */
function item(id, level, file, at) {
  const isLine = Array.isArray(at);
  return {
    id,
    level,
    file,
    ...(isLine ? {} : { section: at }),
    text: `${MARKER} ${id}`,
    line: isLine ? { from: at[0], to: at[1] } : null,
    class: 'defect',
    finding_id: id,
  };
}

const seat = (id, items, state = 'approved') => ({ id, state, items });

test('same place and same level at two seats gives shared', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'x.js', [10, 12])]),
    seat('b', [item('b1', 'MUST', 'x.js', [11, 13])], 'revise'),
  ]);
  assert.deepStrictEqual(out, [
    { kind: 'shared', file: 'x.js', location: 'line:10-13', seats: ['a', 'b'], levels: ['MUST'], finding_ids: ['a1', 'b1'] },
  ]);
});

test('same place at one seat only gives single', () => {
  const out = basketsOf([seat('a', [item('a1', 'MUST', 'x.js', [10, 12])]), seat('b', [])]);
  assert.deepStrictEqual(out, [
    { kind: 'single', file: 'x.js', location: 'line:10-12', seats: ['a'], levels: ['MUST'], finding_ids: ['a1'] },
  ]);
});

test('same place with two levels gives level_conflict and not also shared', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'x.js', [10, 12])]),
    seat('b', [item('b1', 'SHOULD', 'x.js', [10, 12])]),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'level_conflict');
  assert.deepStrictEqual(out[0].levels, ['MUST', 'SHOULD']);
  assert.equal(out.filter((b) => b.kind === 'shared').length, 0);
});

test('two differently levelled findings of one seat in one group, alone, give single', () => {
  const out = basketsOf([seat('a', [item('a1', 'MUST', 'x.js', [10, 12]), item('a2', 'MAY', 'x.js', [12, 14])])]);
  assert.deepStrictEqual(out, [
    { kind: 'single', file: 'x.js', location: 'line:10-14', seats: ['a'], levels: ['MUST', 'MAY'], finding_ids: ['a1', 'a2'] },
  ]);
});

test('two differently levelled findings of one seat plus another seat give level_conflict', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'x.js', [10, 12]), item('a2', 'MAY', 'x.js', [12, 14])]),
    seat('b', [item('b1', 'MUST', 'x.js', [11, 11])]),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'level_conflict');
  assert.deepStrictEqual(out[0].seats, ['a', 'b']);
  assert.deepStrictEqual(out[0].finding_ids, ['a1', 'a2', 'b1']);
});

test('same file without overlap gives two single baskets', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'x.js', [1, 5])]),
    seat('b', [item('b1', 'MUST', 'x.js', [6, 9])]),
  ]);
  assert.deepStrictEqual(out.map((b) => [b.kind, b.location]), [['single', 'line:1-5'], ['single', 'line:6-9']]);
});

test('chain A overlaps B, B overlaps C, A not C gives one group from smallest start to largest end', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'x.js', [1, 5])]),
    seat('b', [item('b1', 'MUST', 'x.js', [5, 9])]),
    seat('c', [item('c1', 'MUST', 'x.js', [9, 14])]),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].location, 'line:1-14');
  assert.equal(out[0].kind, 'shared');
  assert.deepStrictEqual(out[0].seats, ['a', 'b', 'c']);
});

test('a line range and a section in the same file are two groups', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'x.md', [3, 8])]),
    seat('b', [item('b1', 'MUST', 'x.md', 'Intro')]),
  ]);
  assert.equal(out.length, 2);
  assert.deepStrictEqual(out.map((b) => [b.kind, b.location]), [['single', 'line:3-8'], ['single', 'section:Intro']]);
});

test('backslash, slash and leading ./ name the same file and form one group', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'SHOULD', 'src\\x.js', [4, 6])]),
    seat('b', [item('b1', 'SHOULD', 'src/x.js', [5, 7])]),
    seat('c', [item('c1', 'SHOULD', './src//x.js', [6, 8])]),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].file, 'src/x.js');
  assert.equal(out[0].kind, 'shared');
  assert.deepStrictEqual(out[0].seats, ['a', 'b', 'c']);
});

test('three seats, two with the same level and one with another, give level_conflict', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'x.js', [2, 4])]),
    seat('b', [item('b1', 'MUST', 'x.js', [2, 4])]),
    seat('c', [item('c1', 'MAY', 'x.js', [2, 4])]),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'level_conflict');
  assert.deepStrictEqual(out[0].levels, ['MUST', 'MAY']);
});

test('output does not depend on the order of creation of the per-seat item arrays', () => {
  const build = (reverseCreation) => {
    const make = {
      a: () => [item('a1', 'MUST', 'x.js', [1, 3]), item('a2', 'SHOULD', 'y.js', 'S')],
      b: () => [item('b1', 'MUST', 'x.js', [2, 4]), item('b2', 'SHOULD', 'y.js', 'S')],
    };
    const created = {};
    for (const id of reverseCreation ? ['b', 'a'] : ['a', 'b']) created[id] = make[id]();
    return [seat('a', created.a), seat('b', created.b)];
  };
  assert.deepStrictEqual(basketsOf(build(false)), basketsOf(build(true)));
});

test('swapping the lineup order changes only the order of seats and finding_ids', () => {
  const a = seat('a', [item('a1', 'MUST', 'x.js', [1, 3])]);
  const b = seat('b', [item('b1', 'MUST', 'x.js', [2, 4])]);
  const forward = basketsOf([a, b]);
  const swapped = basketsOf([b, a]);
  assert.deepStrictEqual(forward[0].seats, ['a', 'b']);
  assert.deepStrictEqual(swapped[0].seats, ['b', 'a']);
  assert.deepStrictEqual(swapped[0].finding_ids, ['b1', 'a1']);
  const { seats: s1, finding_ids: f1, ...rest1 } = forward[0];
  const { seats: s2, finding_ids: f2, ...rest2 } = swapped[0];
  assert.deepStrictEqual(rest1, rest2);
  assert.deepStrictEqual([...s1].sort(), [...s2].sort());
  assert.deepStrictEqual([...f1].sort(), [...f2].sort());
});

for (const state of ['no_answer', 'error', 'usage_error']) {
  test(`findings of a seat in state ${state} are not input`, () => {
    const out = basketsOf([
      seat('a', [item('a1', 'MUST', 'x.js', [1, 3])]),
      seat('b', [item('b1', 'MUST', 'x.js', [1, 3])], state),
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0].kind, 'single');
    assert.deepStrictEqual(out[0].seats, ['a']);
    assert.deepStrictEqual(out[0].finding_ids, ['a1']);
  });
}

test('a seat in state skipped is not input either', () => {
  assert.deepStrictEqual(basketsOf([seat('a', [item('a1', 'MUST', 'x.js', [1, 3])], 'skipped')]), []);
});

test('an advisory seat counts regardless; the role is not passed', () => {
  // The seat objects carry no role: a seat with a verdict counts, whatever its role in the lineup.
  const out = basketsOf([
    seat('voter', [item('v1', 'MUST', 'x.js', [1, 3])]),
    seat('adviser', [item('d1', 'MUST', 'x.js', [1, 3])], 'revise'),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'shared');
  assert.deepStrictEqual(out[0].seats, ['voter', 'adviser']);
});

test('finding_ids go by seat order, within a seat by item order', () => {
  const out = basketsOf([
    seat('a', [item('a2', 'MUST', 'x.js', [1, 9]), item('a1', 'MUST', 'x.js', [2, 3])]),
    seat('b', [item('b9', 'MUST', 'x.js', [1, 9]), item('b3', 'MUST', 'x.js', [4, 5])]),
  ]);
  assert.equal(out.length, 1);
  assert.deepStrictEqual(out[0].finding_ids, ['a2', 'a1', 'b9', 'b3']);
});

test('baskets are sorted by file, then line groups by numeric start before section groups by name', () => {
  const out = basketsOf([
    seat('a', [
      item('a1', 'MUST', 'b.js', [10, 10]),
      item('a2', 'MUST', 'b.js', 'Zeta'),
      item('a3', 'MUST', 'b.js', [9, 9]),
      item('a4', 'MUST', 'b.js', 'Alpha'),
      item('a5', 'MUST', 'a.js', [100, 100]),
    ]),
  ]);
  assert.deepStrictEqual(out.map((b) => `${b.file}|${b.location}`), [
    'a.js|line:100',
    'b.js|line:9',
    'b.js|line:10',
    'b.js|section:Alpha',
    'b.js|section:Zeta',
  ]);
});

test('the output never contains the finding text', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'x.js', [1, 3]), item('a2', 'MAY', 'x.md', 'S')]),
    seat('b', [item('b1', 'SHOULD', 'x.js', [2, 5])]),
  ]);
  assert.ok(out.length > 0);
  assert.equal(JSON.stringify(out).includes(MARKER), false);
});

test('location is line:<n> when from equals to', () => {
  const out = basketsOf([seat('a', [item('a1', 'MUST', 'x.js', [5, 5])])]);
  assert.equal(out[0].location, 'line:5');
});

test('case is not folded: A.txt and a.txt are two groups', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'A.txt', [1, 2])]),
    seat('b', [item('b1', 'MUST', 'a.txt', [1, 2])]),
  ]);
  assert.equal(out.length, 2);
  assert.deepStrictEqual(out.map((b) => b.file), ['A.txt', 'a.txt']);
  assert.ok(out.every((b) => b.kind === 'single'));
});

test('sections with different names in the same file are two groups; the same name is one', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MUST', 'x.md', 'One'), item('a2', 'MUST', 'x.md', 'Two')]),
    seat('b', [item('b1', 'MUST', 'x.md', 'One')]),
  ]);
  assert.deepStrictEqual(out.map((b) => [b.kind, b.location]), [['shared', 'section:One'], ['single', 'section:Two']]);
});

test('levels are listed once each in the order MUST, SHOULD, MAY', () => {
  const out = basketsOf([
    seat('a', [item('a1', 'MAY', 'x.js', [1, 2]), item('a2', 'SHOULD', 'x.js', [1, 2])]),
    seat('b', [item('b1', 'MUST', 'x.js', [1, 2]), item('b2', 'MAY', 'x.js', [1, 2])]),
  ]);
  assert.deepStrictEqual(out[0].levels, ['MUST', 'SHOULD', 'MAY']);
});

test('no seat with a verdict gives no baskets', () => {
  assert.deepStrictEqual(basketsOf([]), []);
});

test('normalizedFile: backslashes become slashes', () => {
  assert.equal(normalizedFile('a\\b\\c.js'), 'a/b/c.js');
});

test('normalizedFile: one leading ./ is removed', () => {
  assert.equal(normalizedFile('./a/b.js'), 'a/b.js');
});

test('normalizedFile: .\\ at the start is removed after the backslash replacement', () => {
  assert.equal(normalizedFile('.\\a\\b.js'), 'a/b.js');
});

test('normalizedFile: runs of slashes are drawn together', () => {
  assert.equal(normalizedFile('a///b//c.js'), 'a/b/c.js');
});

test('normalizedFile: a plain name stays and case is kept', () => {
  assert.equal(normalizedFile('Readme.MD'), 'Readme.MD');
});

test('normalizedFile: only one leading ./ is removed', () => {
  assert.equal(normalizedFile('././a.js'), './a.js');
});
