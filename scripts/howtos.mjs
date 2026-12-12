/**
 * The FBRX how-tos (docs/howto/*.md): step-by-step guides with screenshots, one task each. Each starts with a little
 * front matter:
 *
 *   ---
 *   title: Chat with Fabrix from your phone
 *   summary: One sentence for the list.
 *   product: FBRX Server            (FBRX Endpoint, FBRX Server, FBRX Command, FBRX Digger, FBRX View)
 *   for: everyone                   (everyone | administrators)
 *   edition: essentials             (essentials | basic | ultra | blackhole: FBRX Endpoint's Library shows it from there)
 *   ---
 *
 * then a # title, ## sections, numbered steps, > notes and screenshots on lines of their own (![What it shows](img/x.png),
 * the files in docs/howto/img). scripts/build-knowledge.mjs makes FBRX Endpoint's Library data and Fabrix's knowledge
 * from them; the website builds a page for each.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOWTO_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'howto');
export const HOWTO_IMG = join(HOWTO_DIR, 'img');
const EDITIONS = ['essentials', 'basic', 'ultra', 'blackhole'];
const PRODUCTS = ['FBRX Endpoint', 'FBRX Server', 'FBRX Command', 'FBRX Digger', 'FBRX View'];
const IMAGE = /^!\[([^\]]*)\]\(img\/([\w.-]+\.(?:png|jpe?g|webp|svg))\)$/;

/** One how-to's text in blocks: sections, Markdown (paragraphs and lists), notes and screenshots. */
function blocks(body, file) {
  const out = [];
  for (const chunk of body.split(/\n\s*\n/)) {
    const t = chunk.trim();
    if (!t || /^# /.test(t)) continue;
    const h = /^##\s+(.+)$/.exec(t);
    const img = IMAGE.exec(t);
    if (h) out.push({ k: 'h', text: h[1].trim() });
    else if (img) {
      if (!existsSync(join(HOWTO_IMG, img[2]))) throw new Error(`${file}: img/${img[2]} is not in docs/howto/img`);
      out.push({ k: 'img', src: img[2], alt: img[1] });
    } else if (t.split('\n').every((l) => l.startsWith('>'))) out.push({ k: 'note', text: t.replace(/^>\s?/gm, '') });
    else if (/!\[/.test(t)) throw new Error(`${file}: a screenshot goes on a line of its own, as ![What it shows](img/name.png)`);
    else out.push({ k: 'md', text: t });
  }
  return out;
}

/** Every how-to, in a steady order: by product, then for everyone before administrators, then by title. */
export function readHowtos() {
  if (!existsSync(HOWTO_DIR)) return [];
  const list = readdirSync(HOWTO_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => {
      const text = readFileSync(join(HOWTO_DIR, f), 'utf8').replace(/\r\n/g, '\n');
      const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
      if (!m) throw new Error(`docs/howto/${f}: it starts with front matter (--- title, summary, product, for, edition ---)`);
      const meta = Object.fromEntries(
        m[1]
          .split('\n')
          .map((l) => /^(\w+):\s*(.*)$/.exec(l))
          .filter(Boolean)
          .map((x) => [x[1], x[2].trim()]),
      );
      const id = f.replace(/\.md$/, '');
      for (const k of ['title', 'summary', 'product', 'for', 'edition']) if (!meta[k]) throw new Error(`docs/howto/${f}: front matter needs ${k}`);
      if (!EDITIONS.includes(meta.edition)) throw new Error(`docs/howto/${f}: edition is one of ${EDITIONS.join(', ')}`);
      if (!PRODUCTS.includes(meta.product)) throw new Error(`docs/howto/${f}: product is one of ${PRODUCTS.join(', ')}`);
      if (meta.for !== 'everyone' && meta.for !== 'administrators') throw new Error(`docs/howto/${f}: for is everyone or administrators`);
      return { id, title: meta.title, summary: meta.summary, product: meta.product, audience: meta.for, edition: meta.edition, body: m[2], blocks: blocks(m[2], `docs/howto/${f}`) };
    });
  const rank = (h) => [PRODUCTS.indexOf(h.product), h.audience === 'everyone' ? 0 : 1, h.title];
  return list.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || String(x[2]).localeCompare(String(y[2]));
  });
}
