import { describe, expect, it } from 'vitest';
import { HOWTOS } from '../src/renderer/howto-data';
import { howtosFor } from '../src/renderer/howtos';

// FBRX's how-tos in the Library: each shows from the edition its steps need.
describe('FBRX how-tos in the Library', () => {
  it('shows each how-to from its edition up, and every one in Black Hole Edition', () => {
    const ids = (tier: Parameters<typeof howtosFor>[0]) => howtosFor(tier).map((h) => h.id);
    expect(ids('blackhole')).toEqual(HOWTOS.map((h) => h.id));
    // Running an FBRX Server is Black Hole Edition's: Pro sees the everyday guides only.
    expect(ids('basic')).toContain('fabrix-on-your-phone');
    expect(ids('basic')).toContain('directory-join-computer');
    expect(ids('basic')).not.toContain('directory-one-account');
    expect(ids('basic')).not.toContain('fabrix-for-phones-setup');
    // A chat on your FBRX Server needs FBRX Mesh (Pro and up).
    expect(ids('basic')).toContain('chat-on-your-server');
    expect(ids('essentials')).not.toContain('chat-on-your-server');
    // Hermes Agent behind the chat comes with Ultra.
    expect(ids('ultra')).toContain('hermes-agent-for-the-chat');
    expect(ids('basic')).not.toContain('hermes-agent-for-the-chat');
    for (const tier of ['essentials', 'basic', 'ultra', 'blackhole'] as const) for (const h of howtosFor(tier)) expect(['essentials', 'basic', 'ultra', 'blackhole'].indexOf(h.edition)).toBeLessThanOrEqual(['essentials', 'basic', 'ultra', 'blackhole'].indexOf(tier));
  });

  it('finds how-tos by their words, and each has its steps and screenshots', () => {
    expect(howtosFor('blackhole', 'join code').map((h) => h.id)).toEqual(expect.arrayContaining(['directory-join-computer', 'directory-one-account']));
    expect(howtosFor('basic', 'join code').map((h) => h.id)).toEqual(['directory-join-computer']);
    for (const h of HOWTOS) {
      expect(h.blocks.some((b) => b.k === 'h')).toBe(true);
      expect(h.blocks.some((b) => b.k === 'img')).toBe(true);
    }
  });
});
