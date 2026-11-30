import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const desktop = join(__dirname, '..');
const read = (f: string) => readFileSync(join(desktop, f), 'utf8');
const appId = (yml: string) => /^appId:\s*(\S+)/m.exec(read(yml))?.[1];

describe('each FBRX app’s identity on Windows', () => {
  it('matches the appId its installer gives its shortcuts, so the taskbar keeps the apps apart', () => {
    const flavor = read('src/main/flavor.ts');
    const line = /export const APP_USER_MODEL_ID = (.+);/.exec(flavor)?.[1] ?? '';
    const ids = { digger: appId('electron-builder.digger.yml'), view: appId('electron-builder.view.yml'), os: appId('electron-builder.yml') };
    expect(new Set(Object.values(ids)).size).toBe(3);
    expect(line).toContain(`FLAVOR === 'digger' ? '${ids.digger}'`);
    expect(line).toContain(`FLAVOR === 'view' ? '${ids.view}'`);
    expect(line).toMatch(new RegExp(`: '${ids.os!.replace(/\./g, '\\.')}'$`));
    expect(read('src/main/index.ts')).toContain('app.setAppUserModelId(APP_USER_MODEL_ID)');
  });
});
