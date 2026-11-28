import type { ByteRange } from '../firmware/store.ts';

const SINGLE_RANGE = /^bytes=(\d{1,15})-(\d{1,15})?$/;

export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | 'unsatisfiable' | null {
  if (header === undefined) return null;
  const match = SINGLE_RANGE.exec(header);
  if (!match) return 'unsatisfiable';
  const start = Number(match[1]);
  const end = match[2] === undefined ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start >= size || start > end ? 'unsatisfiable' : { start, end };
}
