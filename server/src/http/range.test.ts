import { expect, test } from 'vitest';
import { parseRange } from './range.ts';

test.each([
  [undefined, null],
  ['bytes=0-', { start: 0, end: 999 }],
  ['bytes=500-599', { start: 500, end: 599 }],
  ['bytes=990-2000', { start: 990, end: 999 }],
  ['bytes=1000-', 'unsatisfiable'],
  ['bytes=5-1', 'unsatisfiable'],
  ['bytes=-100', 'unsatisfiable'],
  ['bytes=0-1,5-6', 'unsatisfiable'],
  ['items=0-1', 'unsatisfiable'],
])('%j -> %j', (header, expected) => {
  expect(parseRange(header, 1000)).toEqual(expected);
});
