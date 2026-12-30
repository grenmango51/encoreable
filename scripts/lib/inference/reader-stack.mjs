import { override } from '../reconstruct.mjs';

// A bundle puts the simulator and the reader in the same file. Ask V8
// for the stack above each function object, without relying on names
// or source paths. An extra callback between them increases the gap.
// Both stacks must be present and neither may have hit the frame cap.
export function readBy(watch, method, gap) {
  if (typeof Error.captureStackTrace !== 'function' || typeof method !== 'function') return false;
  const limit = 128;
  let resetLimit, resetFormat;
  try {
    resetLimit = override(Error, 'stackTraceLimit', limit);
    resetFormat = override(Error, 'prepareStackTrace', (_, frames) => frames.length);
    const aboveWatch = {}, aboveMethod = {};
    Error.captureStackTrace(aboveWatch, watch);
    Error.captureStackTrace(aboveMethod, method);
    const a = aboveWatch.stack, b = aboveMethod.stack;
    return Number.isInteger(a) && Number.isInteger(b) && b > 0 && a < limit && a === b + gap;
  } catch {
    return false;
  } finally {
    resetFormat?.();
    resetLimit?.();
  }
}
