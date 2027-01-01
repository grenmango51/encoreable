import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');
const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

// Held to its own log a battle prints that log, and its own spreads put every hit and every order right. Each of these
// has one thing in it that the reading once took for something else.
const BATTLES = [
  { why: 'An Encore gives the one it reaches another action to sort', formatid: 'gen9championsdoublesou', full: true, choices: [['move 1, move 1', 'move 1, move 1'], ['move 2 1, move 1', 'move 2, move 1']],
    teams: [[{ species: 'Whimsicott', ability: 'Infiltrator', evs: { spe: 32 }, moves: ['Cotton Guard', 'Encore'] }, { species: 'Slowbro', ability: 'Oblivious', evs: { hp: 32 }, moves: ['Calm Mind'] }],
      [{ species: 'Tyranitar', ability: 'Unnerve', evs: { hp: 32 }, moves: ['Protect', 'Dragon Dance'] }, { species: 'Metagross', ability: 'Clear Body', evs: { spe: 32 }, moves: ['Iron Defense'] }]] },
  { why: 'Frisk names an item, which then is no line of that item', formatid: 'gen9doublesou', choices: [['move 1, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Landorus', ability: 'Sand Force', moves: ['Calm Mind'] }, { species: 'Furret', ability: 'Frisk', evs: { hp: 252 }, moves: ['Coil'] }],
      [{ species: 'Camerupt', ability: 'Solid Rock', item: 'Life Orb', moves: ['Curse'] }, { species: 'Vigoroth', ability: 'Vital Spirit', item: 'Choice Scarf', evs: { spe: 252 }, moves: ['Bulk Up'] }]] },
  { why: 'Trace names whom it copies, whose own ability comes later', formatid: 'gen9doublesou', choices: [['move 1, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Wo-Chien', ability: 'Tablets of Ruin', evs: { hp: 252 }, moves: ['Protect'] }, { species: 'Volcanion', ability: 'Water Absorb', moves: ['Protect'] }],
      [{ species: 'Gardevoir', ability: 'Trace', item: 'Choice Scarf', evs: { spe: 252 }, moves: ['Calm Mind'] }, { species: 'Regidrago', ability: 'Dragon\'s Maw', moves: ['Protect'] }]] },
  { why: 'The second to bring the same weather shows nothing, and only comes after the first', formatid: 'gen9doublesou', choices: [['move 1, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Ninetales-Alola', ability: 'Snow Warning', evs: { spe: 252 }, moves: ['Calm Mind'] }, { species: 'Basculin', ability: 'Reckless', moves: ['Agility'] }],
      [{ species: 'Ninetales-Alola', ability: 'Snow Warning', evs: { spe: 4 }, moves: ['Calm Mind'] }, { species: 'Chi-Yu', ability: 'Beads of Ruin', evs: { spe: 252 }, moves: ['Nasty Plot'] }]] },
  { why: 'Two as fast as one another that come in together are put in order by a draw', formatid: 'gen9doublesou', seeds: ['1,2,3,4', '1,2,3,5'], choices: [['move 1, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Rillaboom', ability: 'Grassy Surge', evs: { spe: 4 }, moves: ['Swords Dance'] }, { species: 'Carbink', ability: 'Sturdy', moves: ['Calm Mind'] }],
      [{ species: 'Rillaboom', ability: 'Grassy Surge', evs: { spe: 4 }, moves: ['Swords Dance'] }, { species: 'Carbink', ability: 'Sturdy', moves: ['Calm Mind'] }]] },
  { why: 'What a Life Orb costs comes after the hit that a berry weakened', formatid: 'gen9ou', choices: [['move 1', 'move 1']],
    teams: [[{ species: 'Kingambit', ability: 'Defiant', item: 'Chople Berry', evs: { hp: 252, def: 252 }, moves: ['Swords Dance'] }],
      [{ species: 'Breloom', ability: 'Technician', item: 'Life Orb', evs: { spe: 252 }, moves: ['Brick Break'] }]] },
  { why: 'A Speed Swap gives each the Speed of the other', formatid: 'gen9nationaldex', choices: [['move 1', 'move 1'], ['move 2', 'move 1']],
    teams: [[{ species: 'Alakazam', ability: 'Inner Focus', evs: { spe: 252 }, moves: ['Speed Swap', 'Calm Mind'] }], [{ species: 'Corviknight', ability: 'Pressure', evs: { spe: 4 }, moves: ['Bulk Up'] }]] },
  { why: 'A weak hit is cut to fewer numbers than its share says', formatid: 'gen9ou', channel: 1, seeds: ['1,2,3,11', '1,2,3,12'], choices: [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1']],
    teams: [[{ species: 'Arcanine-Hisui', ability: 'Rock Head', evs: { hp: 252, spd: 252 }, moves: ['Howl'] }],
      [{ species: 'Salamence', ability: 'Intimidate', item: 'Life Orb', evs: { spa: 160 }, moves: ['Mud-Slap'] }]] },
  { why: 'False Swipe leaves the last HP without a word of it', formatid: 'gen9ou', choices: Array(4).fill(['move 1', 'move 1']),
    teams: [[{ species: 'Haxorus', ability: 'Mold Breaker', evs: { atk: 252, spe: 252 }, moves: ['False Swipe'] }],
      [{ species: 'Barraskewda', ability: 'Propeller Tail', evs: { hp: 4 }, moves: ['Agility'] }]] },
  { why: 'A chance can have a fraction', formatid: 'gen3ou', seeds: ['1,2,3,5', '1,2,3,7'], choices: Array(3).fill(['move 1', 'move 1']),
    teams: [[{ species: 'Mawile', ability: 'Intimidate', evs: { hp: 252 }, moves: ['Mud-Slap'] }], [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Rock Slide'] }]] },
  { why: 'Where the two stats tie, a draw says which one a move goes by', formatid: 'gen9ou', seeds: ['1,2,3,4', '1,2,3,5', '1,2,3,6', '1,2,3,7'], choices: [['move 1', 'move 1']],
    teams: [[{ species: 'Slowbro-Galar', ability: 'Regenerator', moves: ['Shell Side Arm'] }], [{ species: 'Mew', ability: 'Synchronize', moves: ['Agility'] }]] },
  { why: 'Frisk names two berries, each of which waits for its own time', formatid: 'gen9doublesou', choices: [['move 1, move 1', 'switch 3, move 1']],
    teams: [[{ species: 'Snorlax', ability: 'Thick Fat', item: 'Chesto Berry', moves: ['Curse'] }, { species: 'Sneasler', ability: 'Poison Touch', item: 'Pecha Berry', evs: { spe: 252 }, moves: ['Swords Dance'] }],
      [{ species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'] }, { species: 'Vigoroth', ability: 'Vital Spirit', moves: ['Bulk Up'] }, { species: 'Furret', ability: 'Frisk', moves: ['Coil'] }]] },
  { why: 'Leftovers show nothing at full HP, whatever else their holder shows', formatid: 'gen9doublesou', choices: [['move 1, move 1 1', 'move 1, move 1']],
    teams: [[{ species: 'Politoed', ability: 'Damp', item: 'Leftovers', evs: { spe: 252 }, moves: ['Perish Song'] }, { species: 'Garchomp', ability: 'Rough Skin', evs: { spe: 252 }, moves: ['Dragon Claw'] }],
      [{ species: 'Corviknight', ability: 'Pressure', item: 'Leftovers', moves: ['Bulk Up'] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'] }]] },
  { why: 'A Pursuit for one that stays says nothing before the turn', formatid: 'gen3ou', choices: [['move 1', 'move 1']],
    teams: [[{ species: 'Tyranitar', ability: 'Sand Stream', evs: { spe: 252 }, moves: ['Pursuit'] }], [{ species: 'Breloom', ability: 'Effect Spore', moves: ['Focus Punch'] }]] },
  { why: 'The last a Liquid Ooze takes can have been more than was left', formatid: 'gen9nationaldex', choices: [['move 1', 'move 1'], ...Array(6).fill(['move 1', 'move 2'])],
    teams: [[{ species: 'Tentacruel', ability: 'Liquid Ooze', evs: { hp: 252 }, moves: ['Swords Dance'] }], [{ species: 'Bulbasaur', ability: 'Overgrow', moves: ['Leech Seed', 'Growth'] }]] },
  { why: 'So can the recoil off a Substitute', formatid: 'gen9ou', choices: [['move 2', 'move 2'], ...Array(4).fill(['move 1', 'move 2'])],
    teams: [[{ species: 'Staraptor', ability: 'Reckless', item: 'Life Orb', evs: { atk: 252 }, moves: ['Brave Bird', 'Agility'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', nature: 'Bold', evs: { hp: 252, def: 252, spe: 4 }, moves: ['Charm', 'Substitute'] }]] },
  { why: 'One that was brought back begins again from nothing', formatid: 'gen9ou', choices: [['move 1', 'move 1'], ['', 'switch 2'], ['move 2', 'move 1'], ['', 'switch 2'], ['move 3', 'switch 2'], ['move 3', 'move 1']],
    teams: [[{ species: 'Breloom', ability: 'Effect Spore', evs: { atk: 252, spe: 252 }, moves: ['Close Combat', 'Swords Dance', 'Mud-Slap'] }],
      [{ species: 'Tyranitar', ability: 'Unnerve', moves: ['Dragon Dance'] }, { species: 'Rabsca', ability: 'Synchronize', moves: ['Revival Blessing'] }]] },
  { why: 'Two with the same ability say nothing of their Speeds where one hit takes both', formatid: 'gen9doublesou', choices: [['move 1, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Volcanion', ability: 'Water Absorb', evs: { spe: 252 }, moves: ['Heat Wave'] }, { species: 'Blissey', ability: 'Healer', moves: ['Calm Mind'] }],
      [{ species: 'Bellibolt', ability: 'Damp', moves: ['Charge'] }, { species: 'Kingdra', ability: 'Damp', evs: { spe: 252 }, moves: ['Dragon Dance'] }]] },
  { why: 'What a recoil costs goes by the HP that a Focus Sash had a hit take', formatid: 'gen9championsou', channel: 1, seeds: ['1,2,3,5'], full: true, choices: [['move 1', 'move 1'], ['move 2', 'move 2']],
    teams: [[{ species: 'Swampert', ability: 'Torrent', evs: { hp: 32, atk: 32 }, moves: ['Wave Crash', 'Counter'] }, { species: 'Ditto', ability: 'Imposter', evs: { hp: 32 }, moves: ['Transform'] }], [{ species: 'Mamoswine', ability: 'Oblivious', item: 'Focus Sash', evs: { atk: 32 }, moves: ['Stealth Rock', 'Earthquake'] }, { species: 'Ditto', ability: 'Imposter', evs: { hp: 32 }, moves: ['Transform'] }]] },
  { why: 'One that just came in has nothing to answer with before its entrance is done', formatid: 'gen9doublesou', choices: [['move 1 2, move 1', 'move 1, move 1'], ['switch 3, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Dipplin', ability: 'Supersweet Syrup', evs: { spe: 252 }, moves: ['Syrup Bomb'] }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Calm Mind'] }, { species: 'Gardevoir', ability: 'Trace', evs: { spe: 252 }, moves: ['Calm Mind'] }],
      [{ species: 'Kingambit', ability: 'Defiant', moves: ['Iron Defense'] }, { species: 'Amoonguss', ability: 'Effect Spore', moves: ['Growth'] }]] },
  { why: 'An ability that answers the weather of another says nothing of its own place among the entrances', formatid: 'gen9doublesou', choices: [['move 1, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Raging Bolt', ability: 'Protosynthesis', evs: { spa: 252 }, moves: ['Calm Mind'] }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Calm Mind'] }],
      [{ species: 'Ninetales', ability: 'Drought', moves: ['Calm Mind'] }, { species: 'Flamigo', ability: 'Costar', evs: { spe: 252 }, moves: ['Bulk Up'] }]] },
  { why: 'A Bide that comes to nothing shows only its end', formatid: 'gen3ou', choices: Array(4).fill(['move 1', 'move 1']),
    teams: [[{ species: 'Rhydon', ability: 'Rock Head', evs: { hp: 4 }, moves: ['Swords Dance'] }], [{ species: 'Swampert', ability: 'Torrent', evs: { spe: 252 }, moves: ['Bide'] }]] },
  { why: 'A copy has the Speed that the one it copied had been given', formatid: 'gen9championsdoublesou', full: true, choices: [['move 1, move 1', 'move 1, move 1 1'], ['move 1, move 1', 'move 1, switch 3'], ['move 1, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Snorlax', ability: 'Thick Fat', evs: { hp: 32 }, moves: ['Amnesia'] }, { species: 'Umbreon', ability: 'Inner Focus', evs: { spe: 32 }, moves: ['Calm Mind'] }],
      [{ species: 'Milotic', ability: 'Marvel Scale', evs: { hp: 32 }, moves: ['Safeguard'] }, { species: 'Alakazam', ability: 'Inner Focus', evs: { spe: 32 }, moves: ['Speed Swap'] }, { species: 'Ditto', ability: 'Imposter', evs: { hp: 32 }, moves: ['Transform'] }]] },
  { why: 'A power that goes by the Speed of a copy goes by that of the one it copied', formatid: 'gen9ou', choices: [['move 1', 'switch 2'], ['move 1', 'move 1']],
    teams: [[{ species: 'Bronzong', ability: 'Levitate', evs: { spe: 120 }, moves: ['Gyro Ball'] }], [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }, { species: 'Ditto', ability: 'Imposter', evs: { hp: 252, spe: 252 }, moves: ['Transform'] }]] },
  { why: 'The two sides of a move are compared on the one it was used on, though another draws it in', formatid: 'gen9doublesou', choices: [['move 1 1, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Slowbro-Galar', ability: 'Regenerator', moves: ['Shell Side Arm'] }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Calm Mind'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }, { species: 'Ogerpon', ability: 'Defiant', evs: { hp: 252, def: 252 }, moves: ['Follow Me'] }]] },
  { why: 'A Healing Wish nobody needed yet waits, whatever else meets the one that comes in', formatid: 'gen9ou', choices: [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 3'], ['switch 2', ''], ['switch 3', 'move 3'], ['switch 3', 'move 3']],
    teams: [[{ species: 'Gardevoir', ability: 'Trace', evs: { hp: 252 }, moves: ['Calm Mind', 'Healing Wish'] }, { species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'] }, { species: 'Tyranitar', ability: 'Unnerve', moves: ['Dragon Dance'] }],
      [{ species: 'Glimmora', ability: 'Corrosion', evs: { spe: 252 }, moves: ['Stealth Rock', 'Toxic Spikes', 'Rock Polish'] }]] },
  { why: 'The power of a Hidden Power can leave no IV that does as much as a lower one and its EVs', formatid: 'gen3ou', choices: [['move 1', 'move 1']],
    teams: [[{ species: 'Blaziken', ability: 'Blaze', evs: { spe: 8 }, ivs: { hp: 31, atk: 29, def: 31, spa: 31, spd: 31, spe: 12 }, moves: ['Hidden Power Ice'] }], [{ species: 'Ludicolo', ability: 'Swift Swim', evs: { spe: 8 }, moves: ['Rain Dance'] }]] },
  { why: 'One name can end in another', formatid: 'gen9ou', choices: [['move 1', 'move 2'], ['move 1', 'move 1'], ['move 1', 'move 3'], ['switch 2', 'move 4']],
    teams: [[{ species: 'Gardevoir', ability: 'Trace', evs: { hp: 252 }, moves: ['Calm Mind'] }, { species: 'Muk', ability: 'Poison Touch', moves: ['Curse'] }],
      [{ species: 'Glimmora', ability: 'Corrosion', evs: { spe: 252 }, moves: ['Stealth Rock', 'Toxic Spikes', 'Spikes', 'Rock Polish'] }]] },
  { why: 'Of two that both have Frisk each names what the other holds', formatid: 'gen9ou', choices: [['move 1', 'move 1']],
    teams: [[{ species: 'Furret', ability: 'Frisk', item: 'Leftovers', moves: ['Coil'] }], [{ species: 'Noivern', ability: 'Frisk', item: 'Sharp Beak', evs: { spe: 252 }, moves: ['Air Slash'] }]] },
  { why: 'A burn that somebody cured has shown nothing of when its own turn is', formatid: 'gen9doublesou', seeds: ['1,2,3,4', '1,2,3,5'], choices: Array(6).fill(['move 1, move 1', 'move 1, move 1']),
    teams: [[{ species: 'Mew', ability: 'Synchronize', item: 'Flame Orb', evs: { spe: 252 }, moves: ['Calm Mind'] }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Calm Mind'] }],
      [{ species: 'Snorlax', ability: 'Thick Fat', item: 'Flame Orb', evs: { hp: 252 }, moves: ['Curse'] }, { species: 'Blissey', ability: 'Healer', moves: ['Calm Mind'] }]] },
  { why: 'A recoil goes by all that a move dealt, also where its second strike finished the other', formatid: 'gen9championsdoublesou', full: true, seeds: ['1,2,3,4', '4,3,2,1'], choices: [['move 1 1 mega, move 1', 'move 1, move 1']],
    teams: [[{ species: 'Kangaskhan', ability: 'Scrappy', item: 'Kangaskhanite', nature: 'Adamant', evs: { atk: 32 }, moves: ['Double-Edge'] }, { species: 'Umbreon', ability: 'Inner Focus', evs: { hp: 32 }, moves: ['Calm Mind'] }],
      [{ species: 'Salamence', ability: 'Intimidate', evs: { spa: 32 }, moves: ['Dragon Dance'] }, { species: 'Milotic', ability: 'Marvel Scale', evs: { hp: 32 }, moves: ['Recover'] }]] },
  { why: 'A hazard passes some by, whoever came in first', formatid: 'gen9doublesou', choices: [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2, move 2'], ['switch 3, switch 4', ''], ['move 1, move 1', 'move 2, move 2']],
    teams: [[{ species: 'Electrode', ability: 'Static', evs: { atk: 252 }, moves: ['Rain Dance', 'Explosion'] }, { species: 'Sunkern', level: 1, ability: 'Chlorophyll', moves: ['Growth'] }, { species: 'Pelipper', ability: 'Drizzle', moves: ['Roost'] }, { species: 'Amoonguss', ability: 'Effect Spore', moves: ['Growth'] }],
      [{ species: 'Glimmora', ability: 'Corrosion', evs: { spe: 252 }, moves: ['Toxic Spikes', 'Spiky Shield'] }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Calm Mind', 'Protect'] }]] },
  { why: 'One that is held in the air says nothing when its turn comes', formatid: 'gen9championsnationaldex', full: true, choices: [['move 1', 'move 2'], ['switch 2', 'move 1'], ['move 1', 'move 1']],
    teams: [[{ species: 'Umbreon', ability: 'Inner Focus', evs: { hp: 32 }, moves: ['Calm Mind'] }, { species: 'Aerodactyl', ability: 'Pressure', nature: 'Jolly', evs: { spe: 32 }, moves: ['Fly'] }],
      [{ species: 'Tapu Koko', ability: 'Electric Surge', evs: { atk: 32 }, moves: ['Sky Drop', 'Wild Charge'] }]] },
];

export default async ({ played, bench, heldTo, refused }) => {
  for (const { why, formatid, teams: shown, full, choices, channel = 0, seeds = ['1,2,3,4'] } of BATTLES) for (const seed of seeds) {
    const teams = shown.map(team => (full ? [...team, ...bench].slice(0, 6) : team)), all = teams.map(team => `team ${team.map((_, i) => i + 1).join('')}`);
    const game = played(formatid, teams, Dex.formats.getRuleTable(Dex.formats.get(formatid)).has('teampreview') ? all : [], choices, channel, seed);
    const read = await heldTo(game, game.sets), still = text => text.filter(line => !line.startsWith('|t:|'));
    assert.deepEqual(still(read.shows), still(game.observed), why);
    assert.deepEqual(still(extractChannelMessages(read.log.join('\n'), [-1])[-1]), still(read.held), why);
    assert.deepEqual(refused(read, game.sets), [], why);
    assert(read.hits.length + read.paces.length, why);
  }
};
