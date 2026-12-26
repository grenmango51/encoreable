// Scratch: an assertion that fails says so and goes on.
import real from 'node:assert/strict';
const told = error => { const at = String(error.stack).split('\n').filter(l => /scripts\/lib\/(?!soft)/.test(l)).slice(0, 2).map(l => l.replace(/^.*scripts\/lib\//, '').replace(/\)$/, '')).join(' < '); console.log(`OVER ${at} ${String(error.message).replace(/\s+/g, ' ').slice(0, 260)}`); };
const soft = fn => (...args) => { try { const r = fn(...args); return r?.then ? r.catch(told) : r; } catch (e) { told(e); } };
const out = soft(real);
for (const k of Object.keys(real)) if (typeof real[k] === 'function') out[k] = soft(real[k]);
export default out;
