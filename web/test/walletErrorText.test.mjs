import test from 'node:test';
import assert from 'node:assert/strict';
import { walletErrorText } from '../src/lib/walletErrorText.ts';

test('a stale transaction number is explained, however the library words it', () => {
  for (const e of [
    { code: 'NONCE_EXPIRED', message: 'nonce has already been used (transaction="0x..")' },
    { code: 'UNKNOWN_ERROR', message: 'could not coalesce error (error={..})', error: { message: 'nonce too low' } },
  ]) assert.match(walletErrorText(e), /old transaction number, so nothing was sent/);
});

test('the wrapped reason is shown, and any other message stays as it is', () => {
  assert.equal(walletErrorText({ message: 'could not coalesce error (..)', info: { error: { message: 'gas price too low' } } }), 'gas price too low');
  assert.equal(walletErrorText(new Error('Order refused')), 'Order refused');
  assert.equal(walletErrorText(undefined), 'unknown error');
});
