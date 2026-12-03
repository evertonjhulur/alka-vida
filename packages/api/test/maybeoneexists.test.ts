/**
 * "SELECT 1 ..." existence checks are a yes however many rows match
 * (3 Dec 2026: a monthly invoice raised from five round stops would not open:
 * "expected at most 1 row, got 5"). Other single-row reads stay strict.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPgliteDb } from '../src/db/index.ts';

test('an existence check with several matches is a yes; a real single read still refuses', async () => {
  const db = await createPgliteDb();
  assert.ok(await db.maybeOne(`SELECT 1 FROM generate_series(1, 5) g WHERE g > $1`, [0]));
  assert.equal(await db.maybeOne(`SELECT 1 FROM generate_series(1, 5) g WHERE g > $1`, [9]), null);
  await assert.rejects(db.maybeOne(`SELECT g FROM generate_series(1, 5) g`), /at most 1 row/);
  await db.close();
});
