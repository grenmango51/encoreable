import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'showdown', 'custom-formats.js');

/** Copy the Reg M-D format into a Showdown config directory the dex actually loads. */
export function installShowdownConfig(extra = []) {
	const pkg = path.dirname(require.resolve('pokemon-showdown/package.json'));
	const text = fs.readFileSync(SRC, 'utf8');
	// The built simulator loads config from dist/config, next to dist/sim.
	const targets = [path.join(pkg, 'dist', 'config', 'custom-formats.js'), ...extra];
	for (const dest of targets) {
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		if (fs.existsSync(dest) && fs.readFileSync(dest, 'utf8') === text) continue;
		fs.writeFileSync(dest, text);
	}
}

// Before any later import loads the dex. A second call from provision adds the runtime copy.
installShowdownConfig();
