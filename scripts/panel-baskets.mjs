// The baskets of one round of `modelquorum panel`: a pure function of the findings of the
// seats. No input, no output. The baskets are a reading aid; they change no verdict and no state.

import { FINDING_LEVELS } from '../protocol/contract.mjs';

/** The states of a seat whose findings go into the baskets: the two states with a verdict. */
export const BASKET_STATES = Object.freeze(['approved', 'revise']);

/**
 * The file name of a finding for the comparison: `\` replaced by `/`, one leading `./` removed, then
 * every run of `/` drawn together into one. Compared by UTF-16 code units, without case folding.
 */
export function normalizedFile(file) {
  let text = String(file).replaceAll('\\', '/');
  if (text.startsWith('./')) text = text.slice(2);
  return text.replace(/\/{2,}/g, '/');
}

/** The location of an item: `{kind: 'line', from, to}` or `{kind: 'section', name}`. */
function locationOf(item) {
  const line = item.line;
  if (line !== null && typeof line === 'object' && Number.isSafeInteger(line.from) && Number.isSafeInteger(line.to)) return { kind: 'line', from: line.from, to: line.to };
  return { kind: 'section', name: String(item.section) };
}

/** True when two entries have the same place: the same file and overlapping line ranges, or the same section name. */
function samePlace(a, b) {
  if (a.file !== b.file || a.location.kind !== b.location.kind) return false;
  if (a.location.kind === 'line') return a.location.from <= b.location.to && b.location.from <= a.location.to;
  return a.location.name === b.location.name;
}

/** UTF-16 code unit order of two texts. */
const textOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The baskets of a round. `seats` is the list of the lineup file, in its order, each with `id`,
 * `state` and `items` (the scored findings, `findings.items` of the run: `finding_id`, `level`,
 * `file`, and `line` as `{from, to}` or `section`). Only seats with a verdict (`BASKET_STATES`) add
 * their items, also advisory seats; open points and discarded lines are not input.
 *
 * Two findings have the same place when their file names (`normalizedFile`) are equal and either both
 * have line ranges that overlap or both have the same section name; a line range and a section never
 * have the same place. A group is a connected component of that relation. Each group goes into
 * exactly one basket: `single` when all its findings come from one seat (whatever their levels),
 * `shared` when at least two seats contribute and all findings have the same level, `level_conflict`
 * when at least two seats contribute and the group holds at least two levels. The text of a finding is
 * never compared and never part of the result.
 *
 * Each basket: `kind`, `file`, `location` (`line:<n>` or `line:<from>-<to>` with the smallest start and
 * the largest end of the group, or `section:<name>`), `seats` (each seat once, in the order of the
 * lineup file), `levels` (each level once, in the order MUST, SHOULD, MAY), `finding_ids` (by seat
 * order, within a seat in the order of its items). Sorted by file name, within a file line groups by
 * numeric start before section groups by name. The order does not depend on which seat ended first.
 * @param {ReadonlyArray<{id: string, state: string, items: ReadonlyArray<object>}>} seats
 */
export function basketsOf(seats) {
  const entries = [];
  seats.forEach((seat, seatIndex) => {
    if (!BASKET_STATES.includes(seat.state)) return;
    for (const item of seat.items ?? []) entries.push({ seatIndex, seat: seat.id, level: item.level, findingId: item.finding_id, file: normalizedFile(item.file), location: locationOf(item) });
  });

  // Connected components by union and find over the relation of the same place.
  const parent = entries.map((_, index) => index);
  const find = (index) => {
    let at = index;
    while (parent[at] !== at) at = parent[at];
    return at;
  };
  for (let a = 0; a < entries.length; a += 1) {
    for (let b = a + 1; b < entries.length; b += 1) {
      if (samePlace(entries[a], entries[b])) {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
      }
    }
  }
  const groups = new Map();
  entries.forEach((entry, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(entry);
  });

  const baskets = [];
  for (const members of groups.values()) {
    // Entries are collected by seat order and item order, so the members keep that order.
    const seatIds = [];
    for (const member of members) if (!seatIds.includes(member.seat)) seatIds.push(member.seat);
    const levels = FINDING_LEVELS.filter((level) => members.some((member) => member.level === level));
    const distinctLevels = new Set(members.map((member) => member.level)).size;
    const kind = seatIds.length < 2 ? 'single' : distinctLevels === 1 ? 'shared' : 'level_conflict';
    const first = members[0];
    let location;
    let start = 0;
    if (first.location.kind === 'line') {
      start = Math.min(...members.map((member) => member.location.from));
      const end = Math.max(...members.map((member) => member.location.to));
      location = start === end ? `line:${start}` : `line:${start}-${end}`;
    } else {
      location = `section:${first.location.name}`;
    }
    baskets.push({ sort: { file: first.file, kind: first.location.kind, start, name: first.location.name ?? '' }, basket: { kind, file: first.file, location, seats: seatIds, levels, finding_ids: members.map((member) => member.findingId) } });
  }
  baskets.sort((a, b) => {
    const byFile = textOrder(a.sort.file, b.sort.file);
    if (byFile !== 0) return byFile;
    if (a.sort.kind !== b.sort.kind) return a.sort.kind === 'line' ? -1 : 1;
    if (a.sort.kind === 'line') return a.sort.start - b.sort.start;
    return textOrder(a.sort.name, b.sort.name);
  });
  return baskets.map((entry) => entry.basket);
}
