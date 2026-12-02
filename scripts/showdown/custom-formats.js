'use strict';

// Regulation M-D (2 December 2026 to 3 March 2027). The December balance
// patch lives in the Champions mod, which is the Showdown pin. What that pin
// still marks Past or Future is unbanned here, and nowhere else: Reg M-C
// stays the recordings' format. A Mega's ability is the one the mod gives
// the forme. Mega Heatran is still Flash Fire / Flame Body there, and Mega
// Tatsugiri is still Commander / Storm Drain.

const SPECIES = [
	'Grumpig', 'Flygon', 'Zangoose', 'Seviper', 'Kecleon',
	'Regirock', 'Regice', 'Registeel', 'Latias', 'Latios',
	'Porygon-Z', 'Heatran', 'Regigigas', 'Cryogonal',
	'Cobalion', 'Terrakion', 'Virizion', 'Greninja-Bond',
	'Regieleki', 'Regidrago', 'Grafaiai', 'Flamigo',
	'Dondozo', 'Tatsugiri', 'Tatsugiri-Droopy', 'Tatsugiri-Stretchy',
];

const ITEMS = [
	'Choice Band', 'Choice Specs', 'Toxic Orb', 'Flame Orb',
	'Weakness Policy', 'Assault Vest', 'Adrenaline Orb', 'Mirror Herb',
	'Heatranite', 'Tatsugirinite', 'Latiasite', 'Latiosite',
];

// Greninja-Bond is an event forme in the main series, with IVs Champions does
// not use. Obtainable Misc is what demands that event. Champions keeps every
// IV at 31, so the event cannot be matched.
const unbans = ['!Obtainable Misc', ...SPECIES.map(name => `+${name}`), ...ITEMS.map(name => `+${name}`)];

exports.Formats = [
	{
		section: 'Champions',
	},
	{
		name: '[Gen 9 Champions] VGC 2026 Reg M-D',
		mod: 'champions',
		gameType: 'doubles',
		bestOfDefault: true,
		ruleset: ['[Gen 9 Champions] VGC 2026 Reg M-C', ...unbans],
	},
	{
		name: '[Gen 9 Champions] VGC 2026 Reg M-D (Bo3)',
		mod: 'champions',
		gameType: 'doubles',
		searchShow: false,
		ruleset: ['[Gen 9 Champions] VGC 2026 Reg M-C (Bo3)', ...unbans],
	},
];
