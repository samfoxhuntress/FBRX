/**
 * The installers a release offers (release.json, the versions FBRX installs are offered), as links to the FBRX
 * repository's releases. Shared by the FBRX website and the Fox Huntress Labs home, so both offer the same downloads.
 */
export function downloadLinks(release, repoUrl) {
  const V = release.version;
  const asset = (tag, name) => `${repoUrl}/releases/download/${tag}/${name}`;
  const os = {
    windows: asset(`v${V}`, `FBRX-OS-Setup-${V}.exe`),
    macArm: asset(`v${V}`, `FBRX-OS-${V}-arm64.dmg`),
    macIntel: asset(`v${V}`, `FBRX-OS-${V}-x64.dmg`),
    appImage: asset(`v${V}`, `FBRX-OS-${V}-x86_64.AppImage`),
    deb: asset(`v${V}`, `FBRX-OS-${V}-amd64.deb`),
  };
  /** An app released on its own (FBRX Digger, FBRX View): the same five installers under its own tag. */
  const app = (entry, prefix, file) => {
    if (!entry) return null;
    const v = entry.version;
    const tag = `${prefix}-v${v}`;
    return { version: v, page: entry.page, windows: asset(tag, `${file}-Setup-${v}.exe`), macArm: asset(tag, `${file}-${v}-arm64.dmg`), macIntel: asset(tag, `${file}-${v}-x64.dmg`), appImage: asset(tag, `${file}-${v}-x86_64.AppImage`), deb: asset(tag, `${file}-${v}-amd64.deb`) };
  };
  const server = release.server ? { version: release.server.version, iso: release.server.bundle.replace(/[^/]+$/, `fbrx-server-${release.server.version}-amd64.iso`), bundle: release.server.bundle, page: release.server.page } : null;
  return { version: V, os, digger: app(release.digger, 'digger', 'FBRX-Digger'), view: app(release.view, 'view', 'FBRX-View'), server };
}
