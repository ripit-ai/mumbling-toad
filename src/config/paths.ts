/** Where a person's own settings are kept, per platform. */
import os from 'node:os';
import { posix, win32 } from 'node:path';
import { APP_DIR, type DefaultDbPathOptions } from '../storage/paths.js';

const CONFIG_FILE = 'config.json';

export function personalConfigPath(opts: DefaultDbPathOptions = {}): string {
    const env = opts.env ?? process.env;
    const platform = opts.platform ?? process.platform;
    const home = opts.home ?? os.homedir();

    if (platform === 'win32') return win32.join(env['APPDATA'] || win32.join(home, 'AppData', 'Roaming'), APP_DIR, CONFIG_FILE);
    if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', APP_DIR, CONFIG_FILE);
    return posix.join(env['XDG_CONFIG_HOME'] || posix.join(home, '.config'), APP_DIR, CONFIG_FILE);
}
