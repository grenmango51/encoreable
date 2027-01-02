// A recoil that knocked its user out took no less than it had left. Nothing else says how little that was.
export const battles = [20, 63, 130, 288].map(seed => ({ formatid: 'gen3ou', channel: 0, seed: `1,2,3,${seed}`, most: 6, teams: [
  [{ species: 'Slaking', gender: 'M', ability: 'Truant', nature: 'Adamant', moves: ['Body Slam'], evs: { hp: 252, atk: 4 } }],
  [{ species: 'Zangoose', gender: 'M', ability: 'Immunity', nature: 'Adamant', moves: ['Double-Edge'], evs: { hp: 164, atk: 252 } }],
], lead: ['move 1', 'move 1'], choices: [], guess: ([[slaking], [zangoose]]) => {
  slaking.evs = { hp: 4, atk: 252 };
  zangoose.evs = { hp: 4, atk: 252 };
} }));
