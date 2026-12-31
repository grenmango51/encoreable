// A portable copy, independent of both IndexedDB keys and live worker handles.
import { replayFormatId, replayFormat } from '../../scripts/lib/formats.mjs';

export function checkLog(log) {
  const text = Array.isArray(log) ? log.join('\n') : log;
  if (typeof text !== 'string' || !/^>start /m.test(text) ||
      text.split(/\r?\n/).some(line => line && !/^>(?:start|player|p[12]|rng|reseed|forcewin|forcelose|forcetie|tiebreak|chat|chat-inputlogonly)(?: |$)/.test(line))) {
    throw new Error('Invalid battle log.');
  }
}

export function exportAnalysis(game, players) {
  const { id, revision, ...copy } = game;
  const text = JSON.stringify({ encoreableAnalysis: 1, players, game: copy });
  readAnalysis(JSON.parse(text));
  return text;
}

export function readAnalysis(data) {
  const invalid = () => { throw new Error('Invalid or incompatible Encoreable analysis.'); };
  const g = data.game;
  if (data.encoreableAnalysis !== 1 || !Array.isArray(g?.lines) || !Array.isArray(g.bases) ||
      !Number.isSafeInteger(g.serial) || !Number.isInteger(g.latest) || !g.bases[g.latest] ||
      !g.lines.some(l => l.id === g.active) || (g.replay && !replayFormat(replayFormatId(g.replay)))) invalid();
  const bases = g.bases.map(b => {
    checkLog(b.origin);
    const { origin, source, inference, teamEvidence, evidence, last, finished, engine, originalTeams, placeholders } = b;
    return { origin, source, inference, teamEvidence, evidence, last, finished, engine, originalTeams, placeholders };
  });
  const ids = new Set();
  for (const line of [...g.lines, ...(g.deleted ? [g.deleted] : [])]) {
    if (!Number.isSafeInteger(line.id) || line.id < 1 || line.id > g.serial || ids.has(line.id) ||
        typeof line.name !== 'string' || !Array.isArray(line.undo) || !Array.isArray(line.redo) ||
        (line.parent != null && (!Number.isInteger(line.parent) || line.parent >= line.id))) invalid();
    ids.add(line.id);
    for (const state of [line.state, ...line.undo, ...line.redo]) {
      if (!Number.isInteger(state?.generation) || !bases[state.generation] ||
          !Number.isInteger(state.turn) || !Number.isInteger(state.last) || state.turn < 1 ||
          state.last < state.turn || state.last > 10000) invalid();
      if (state.position) checkLog(state.position);
      if (state.log) checkLog(state.log);
    }
  }
  return { ...g, bases, revision: 0 };
}
