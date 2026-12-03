import { describe, expect, it } from 'vitest';
import { RDP_KEYS, keysym } from '../src/renderer/view-keys';

describe('FBRX View types what was copied, key by key', () => {
  it('sends screen sharing (VNC) the X keysym of each character', () => {
    expect([...'Ab1 ~'].map(keysym)).toEqual([0x41, 0x62, 0x31, 0x20, 0x7e]);
    // Enter and Tab as keys; Latin-1 as itself; anything else from its Unicode code point.
    expect(keysym('\n')).toBe(0xff0d);
    expect(keysym('\t')).toBe(0xff09);
    expect(keysym('é')).toBe(0xe9);
    expect(keysym('€')).toBe(0x010020ac);
    expect(keysym('😀')).toBe(0x0101f600);
  });

  it('presses Enter and Tab on remote desktop (RDP) as keys', () => {
    expect(RDP_KEYS).toEqual({ '\n': 0x1c, '\t': 0x0f });
  });
});
