/**
 * Builds the Fox Huntress Labs home (foxhuntresslabs.com) into dist/: one page about the lab, with FBRX's lineup, its
 * downloads (from release.json, the same ones the FBRX website and the app offer) and links into the FBRX website. It
 * shares the FBRX website's stylesheet, so the two look like one family. Static: host it anywhere.
 *
 *   npm run build -w @fbrx/labs-website
 *
 * Optional:
 *   LABS_SITE_URL       this site's own address (default https://foxhuntresslabs.com): canonical link and the sitemap
 *   FBRX_SITE_URL       the FBRX website (default https://fbrx.foxhuntresslabs.com): where FBRX's pages are
 *   LABS_EMAIL          an address people can write to; without it, the contact section points at FBRX's support page
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_REPO } from '@fbrx/shared';
import { downloadLinks } from '../website/downloads.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'dist');
const env = (name) => (process.env[name] ?? '').trim();
const siteUrl = (env('LABS_SITE_URL') || 'https://foxhuntresslabs.com').replace(/\/+$/, '');
const fbrx = (env('FBRX_SITE_URL') || 'https://fbrx.foxhuntresslabs.com').replace(/\/+$/, '');
const email = env('LABS_EMAIL');
const at = (page) => `${fbrx}/${page}`;

const release = JSON.parse(readFileSync(join(root, 'release.json'), 'utf8'));
const { version: V, os } = downloadLinks(release, `https://github.com/${RELEASE_REPO}`);
const BETA = `FBRX ${V.split('.').slice(0, 2).join('.')} ${release.stage ?? 'Beta'}`;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const labs = JSON.parse(readFileSync(join(root, 'packages', 'ui', 'src', 'fhl-wordmark.json'), 'utf8'));
/** The Fox Huntress Labs wordmark, drawn in the text color so it suits light and dark (its mask, fhl-wordmark.png, is set in labs.css). */
const wordmark = (cls) => `<span class="labs-mark ${cls}" role="img" aria-label="Fox Huntress Labs"></span>`;
const logo = readFileSync(join(root, 'docs', 'assets', 'fbrx-logo-dark.svg'), 'utf8')
  .replace(/#ffffff/gi, 'currentColor')
  .replace(/width="96" height="96"/, 'width="30" height="30" aria-hidden="true"')
  .replace(/<title>FBRX<\/title>/, '');

function page({ file, title, description, body }) {
  const canonical = `${siteUrl}/${file === 'index.html' ? '' : file}`;
  writeFileSync(
    join(out, file),
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'none'">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="website">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:url" content="${esc(canonical)}">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="styles.css">
<link rel="stylesheet" href="labs.css">
</head>
<body>
<header class="top">
  <a class="brand labs-brand" href="index.html">${wordmark('labs-top')}</a>
  <nav>
    <a href="index.html#fbrx">FBRX</a>
    <a href="index.html#contact">Contact</a>
    <a class="btn primary small" href="index.html#get-fbrx">Get FBRX</a>
  </nav>
</header>
<main>
${body}
</main>
<footer>
  <div class="labs-foot">
    ${wordmark('labs-bottom')}
    <nav>
      <a href="${esc(fbrx)}">FBRX</a>
      <a href="${esc(at('support.html'))}">Support</a>
      <a href="${esc(at('terms.html'))}">Terms</a>
      <a href="${esc(at('privacy.html'))}">Privacy</a>
    </nav>
    <p class="muted small">© ${new Date().getFullYear()} Fox Huntress Labs</p>
  </div>
</footer>
</body>
</html>
`,
  );
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// ------------------------------------------------------------------------------------------------ Home
page({
  file: 'index.html',
  title: 'Fox Huntress Labs',
  description: 'Fox Huntress Labs makes FBRX: your own AI, on your own computers and servers. Download FBRX, free to start.',
  body: `<section class="hero">
  <div class="wrap">
    <span class="eyebrow">Fox Huntress Labs</span>
    <h1>Software that works for you, <span class="glow">on machines you own.</span></h1>
    <p class="lead">We make FBRX: a private AI that runs on your own computers and servers and does real work with you. More from the lab is on the way.</p>
    <div class="ctas">
      <a class="btn primary" href="#get-fbrx">Download FBRX, free</a>
      <a class="btn" href="${esc(fbrx)}">Visit the FBRX website</a>
    </div>
  </div>
</section>
<section class="wrap" id="fbrx">
  <div class="labs-product">
    <span class="labs-logo">${logo}</span>
    <div>
      <h2>FBRX</h2>
      <p class="lead">Your own AI, on your computer. It looks after your network, your storage and your security with you, keeps your chats on your computer, and asks before it uses the internet or changes anything.</p>
    </div>
  </div>
  <div class="lineup">
    <a class="card" href="${esc(at('endpoint.html'))}"><h3>FBRX Endpoint</h3><p>FBRX OS on the computer you have: your AI and its tools, free to start.</p></a>
    <a class="card" href="${esc(at('digger.html'))}"><h3>FBRX Digger</h3><p>Every network tool FBRX has, as a small free app of its own.</p></a>
    <a class="card" href="${esc(at('server.html'))}"><h3>FBRX Server</h3><p>Your own server: virtual machines, backups that prove they work, a big AI.</p></a>
    <a class="card" href="${esc(at('command.html'))}"><h3>FBRX Command</h3><p>Your organization’s computers, people and licenses in one place.</p></a>
  </div>
  <p class="labs-links"><a href="${esc(at('pricing.html'))}">Pricing</a><a href="${esc(at('howtos.html'))}">How-tos</a><a href="${esc(at('support.html'))}">Support</a><a href="${esc(at('self-host.html'))}">Self-host FBRX</a></p>
</section>
<section class="wrap" id="get-fbrx">
  <span class="eyebrow">${esc(BETA)} · version ${esc(V)}</span>
  <h2>Get FBRX</h2>
  <p class="muted">Free to start. It sets up its own AI the first time it opens, and updates itself.</p>
  <div class="downloads">
    <article class="card">
      <h3>Windows</h3>
      <p class="muted">Windows 10 and 11, on Intel, AMD and Arm.</p>
      <a class="btn primary" href="${esc(os.windows)}">Download for Windows</a>
    </article>
    <article class="card">
      <h3>Mac</h3>
      <p class="muted">Apple silicon (M1 and later) or Intel.</p>
      <a class="btn primary" href="${esc(os.macArm)}">Apple silicon</a>
      <a class="btn" href="${esc(os.macIntel)}">Intel Mac</a>
    </article>
    <article class="card">
      <h3>Linux</h3>
      <p class="muted">64-bit PCs. The .deb is for Debian and Ubuntu.</p>
      <a class="btn primary" href="${esc(os.appImage)}">AppImage</a>
      <a class="btn" href="${esc(os.deb)}">.deb</a>
    </article>
  </div>
  <p class="muted small">FBRX Digger, FBRX View, FBRX Server and help with opening FBRX the first time are on the FBRX website’s <a href="${esc(at('download.html'))}">download page</a>.</p>
</section>
<section class="wrap" id="lab">
  <div class="card labs-next">
    <h3>More from the lab</h3>
    <p class="muted">New projects will show up here as they are ready.</p>
  </div>
</section>
<section class="wrap" id="contact">
  <h2>Contact</h2>
  <p class="muted">${email ? `Write to <a href="mailto:${esc(email)}">${esc(email)}</a>. For help with FBRX, see <a href="${esc(at('support.html'))}">FBRX support</a>.` : `For help with FBRX, see <a href="${esc(at('support.html'))}">FBRX support</a>.`}</p>
</section>`,
});

page({
  file: '404.html',
  title: 'Not here | Fox Huntress Labs',
  description: 'This page is not on the Fox Huntress Labs site.',
  body: `<section class="hero">
  <div class="wrap">
    <h1>Not here</h1>
    <p class="lead">This page is not on the Fox Huntress Labs site.</p>
    <div class="ctas"><a class="btn primary" href="/">Fox Huntress Labs</a><a class="btn" href="${esc(fbrx)}">The FBRX website</a></div>
  </div>
</section>`,
});

copyFileSync(join(root, 'apps', 'website', 'src', 'styles.css'), join(out, 'styles.css'));
writeFileSync(join(out, 'fhl-wordmark.png'), Buffer.from(labs.mask.replace(/^data:image\/png;base64,/, ''), 'base64'));
writeFileSync(join(out, 'labs.css'), `${readFileSync(join(here, 'src', 'labs.css'), 'utf8')}.labs-mark {\n  aspect-ratio: ${labs.width} / ${labs.height};\n  -webkit-mask-image: url(fhl-wordmark.png);\n  mask-image: url(fhl-wordmark.png);\n}\n`);
copyFileSync(join(here, 'src', 'favicon.svg'), join(out, 'favicon.svg'));
writeFileSync(
  join(out, '_headers'),
  `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Strict-Transport-Security: max-age=31536000
`,
);
writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${siteUrl}/sitemap.xml\n`);
writeFileSync(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${esc(`${siteUrl}/`)}</loc></url>\n</urlset>\n`);
console.log(`Built the Fox Huntress Labs home (FBRX ${V}, FBRX's pages on ${fbrx}) in ${out}`);
