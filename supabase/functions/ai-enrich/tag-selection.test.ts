import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectExistingTags } from './tag-selection.ts';

test('returns all tags when under the cap', () => {
  assert.deepEqual(selectExistingTags(['a', 'b'], ['x'], 5), ['a', 'b']);
});

test('promotes tags mentioned in the bookmark text past the cap', () => {
  const ranked = ['recipes', 'travel', 'tech', '알배추'];
  assert.deepEqual(selectExistingTags(ranked, ['알배추 겉절이 레시피'], 2), ['알배추', 'recipes']);
});

test('fills remaining slots by popularity and ignores 1-char tags', () => {
  assert.deepEqual(selectExistingTags(['a', 'b', 'c'], ['a b c'], 2), ['a', 'b']);
});
