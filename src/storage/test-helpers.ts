import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function tmpDir(): string {
    return mkdtempSync(join(tmpdir(), 'mt-'));
}

export function tmpFile(name = 'test.db'): string {
    return join(tmpDir(), name);
}
