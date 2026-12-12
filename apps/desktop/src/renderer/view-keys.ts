/**
 * FBRX View's Type it: what it sends for each character of the text, so a screen that takes no paste (a sign-in screen)
 * gets it as keys.
 */

/** RDP scancodes for the keys Type it presses itself (everything else goes as the character, in Unicode). */
export const RDP_KEYS: Readonly<Record<string, number>> = { '\n': 0x1c, '\t': 0x0f };

/** The X keysym for a character, as VNC sends keys: Enter and Tab, Latin-1 as itself, the rest from Unicode. */
export function keysym(ch: string): number {
  if (ch === '\n') return 0xff0d;
  if (ch === '\t') return 0xff09;
  const cp = ch.codePointAt(0)!;
  return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) ? cp : 0x01000000 + cp;
}
