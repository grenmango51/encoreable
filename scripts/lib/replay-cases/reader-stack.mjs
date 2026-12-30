import assert from 'node:assert/strict';
import { readBy } from '../inference/reader-stack.mjs';

export default () => {
  const prior = Error.prepareStackTrace;
  const limit = Error.stackTraceLimit;
  const holder = {
    get value() { return watch(); },
    method(nested) { return nested ? nested() : this.value; },
  };
  function watch() { return readBy(watch, holder.method, 2); }
  // The same names also appear in bundled simulator callbacks.
  const nested = function method() { return holder.value; };
  const deep = n => n ? deep(n - 1) : holder.method();
  assert.equal(holder.method(), true);
  assert.equal(holder.method(nested), false);
  assert.equal(nested(), false);
  assert.equal(deep(150), false);
  assert.equal(Error.stackTraceLimit, limit);
  assert.equal(Error.prepareStackTrace, prior);
};
