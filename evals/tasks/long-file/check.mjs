import test from 'node:test';
import assert from 'node:assert/strict';
import { load, now, orig, changed } from './helpers.mjs';
test('goodbye', async () => {
  const { goodbye, closeSession, message7 } = await load('messages.js');
  assert.equal(goodbye({ title: 'Keamanan Siber' }), 'Terima kasih telah mengikuti "Keamanan Siber". Sampai jumpa.');
  assert.equal(goodbye({}), 'Terima kasih. Sampai jumpa.');
  const said = [];
  closeSession({ title: 'A' }, (s) => said.push(s));
  assert.deepEqual(said, ['Sesi selesai.', 'Terima kasih telah mengikuti "A". Sampai jumpa.']);
  assert.match(message7('x'), /^Topik 7/);
  assert.ok(Math.abs(now('messages.js').length - orig('messages.js').length) < 500);
  assert.deepEqual(changed(), ['messages.js']);
});
