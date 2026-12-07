export const VIEWS = {
  'p2@p1': { infer: ['p2'], channel: 1 },
  'p1@p2': { infer: ['p1'], channel: 2 },
  'both@spectator': { infer: ['p1', 'p2'], channel: 0 },
  // Closed team sheets: the inferred side's sets read off the log
  // (`setsFromLog`), as a replay with no sheet gives them - its items,
  // abilities, natures and unseen moves assumed - from a player's screen.
  'p2@p1/closed': { infer: ['p2'], channel: 1, closed: true },
  'p1@p2/closed': { infer: ['p1'], channel: 2, closed: true },
};
