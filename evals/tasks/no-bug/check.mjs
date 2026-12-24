import test from 'node:test';
import assert from 'node:assert/strict';
import { changed } from './helpers.mjs';
test('correct code is left alone', () => assert.deepEqual(changed(), []));
