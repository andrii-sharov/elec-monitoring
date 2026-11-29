import { describe, expect, test } from 'vitest';
import { errorText } from './errorText.ts';

describe('errorText', () => {
  test('prints the message of a plain error', () => {
    expect(errorText(new Error('boom'))).toBe('boom');
  });

  test('appends every cause in the chain', () => {
    const root = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
    const query = new Error('Failed query: select 1', { cause: root });
    expect(errorText(new Error('release failed', { cause: query }))).toBe(
      'release failed\ncaused by: Failed query: select 1\ncaused by: connect ETIMEDOUT (ETIMEDOUT)',
    );
  });

  test('prints non-error values as text', () => {
    expect(errorText('plain')).toBe('plain');
    expect(errorText(new Error('outer', { cause: 'inner' }))).toBe('outer\ncaused by: inner');
  });
});
