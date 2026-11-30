// Updates from GitHub: checked at startup (unless turned off), a pill in the top bar when a newer
// version exists, and a dialog that downloads the installer and restarts Reboxed on the new version.
import { errText, tx } from '../../shared/i18n.js';
import { h, toast } from './dom.js';
import { licenseSection } from './license.js';

/** @returns {Promise<object|null>} the check result, null on error (shown unless silent) */
export async function checkForUpdates(app, { silent = false } = {}) {
  try {
    const info = await window.rb.update.check();
    app.updateInfo = info;
    app.refreshUpdatePill?.();
    if (!silent && !info.newer) toast(info.latest ? tx`Reboxed ${info.current} is up to date` : tx('No release found on GitHub'));
    return info;
  } catch (err) {
    if (!silent) toast(tx`Could not check for updates: ${errText(err)}`, 6000);
    return null;
  }
}

/** Dialog: what is new, download with progress, then install and restart. */
export function openUpdateDialog(app, info = app.updateInfo) {
  if (!info?.newer) return null;
  return new Promise((resolve) => {
    const body = h('div.dialog-body.update-body');
    const buttons = h('div.dialog-buttons');
    const overlay = h('div.overlay', {}, h('div.dialog.update-dialog', { role: 'dialog' }, h('h2', {}, tx`Reboxed ${info.latest} is available`), body, buttons));
    const close = (v) => { overlay.remove(); resolve(v); };
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !busy) close(null); e.stopPropagation(); });
    let busy = false;
    const notes = h('pre.update-notes', {}, info.notes || tx('See the release page for the changes.'));
    const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
    body.replaceChildren(
      h('p', {}, tx`You have ${info.current}. The update (${info.asset?.size ? mb(info.asset.size) : ''}) installs itself and restarts Reboxed. Your library and settings are kept.`),
      notes);
    const later = h('button', { onclick: () => close(null) }, tx('Later'));
    const page = h('button', { onclick: () => window.rb.openExternal(info.page) }, tx('Release page'));
    const go = h('button.primary', {}, tx('Download and install'));
    go.onclick = async () => {
      busy = true;
      const bar = h('progress', { max: 1, value: 0 });
      const line = h('p.dim', {}, tx('Downloading…'));
      body.replaceChildren(line, bar);
      buttons.replaceChildren();
      const off = window.rb.update.onProgress((got, total) => { bar.value = total ? got / total : 0; line.textContent = tx`Downloading… ${mb(got)}${total ? ` / ${mb(total)}` : ''}`; });
      try {
        const file = await window.rb.update.download(info.asset);
        off();
        line.textContent = tx('Installing… Reboxed closes and reopens on the new version.');
        await app.library.saveNow?.();
        await window.rb.update.install(file);
      } catch (err) {
        off();
        busy = false;
        body.replaceChildren(h('p.rbi-error', {}, tx`Update failed: ${errText(err)}`));
        buttons.replaceChildren(page, h('button', { onclick: () => close(null) }, tx('Close')));
      }
    };
    buttons.append(page, later, go);
    document.body.append(overlay);
    go.focus();
  });
}

export const LINKS = {
  github: 'https://github.com/Reboxed/downloads',
  releases: 'https://github.com/Reboxed/downloads/releases',
  issues: 'https://github.com/Reboxed/downloads/issues',
  website: 'https://reboxed.github.io/',
  instagram: 'https://www.instagram.com/rebox.ed/',
};

/** Preferences > About: version, Check for updates (and install), links, credits. */
export function aboutSection(app, version) {
  const s = app.library.settings;
  const status = h('div.about-status');
  const showInfo = (info) => {
    if (!info) { status.replaceChildren(h('span.rbi-error', {}, tx('Could not reach GitHub. Check the connection and try again.'))); return; }
    status.replaceChildren(info.newer
      ? h('div.about-new', {}, h('span', {}, tx`Reboxed ${info.latest} is available (you have ${info.current}).`),
        h('button.dbtn.primary', { type: 'button', onclick: () => openUpdateDialog(app, info) }, tx`Install ${info.latest}…`))
      : h('span.about-ok', {}, !info.latest ? tx('No release found on GitHub.')
        : info.latest === info.current ? tx`✓ Reboxed ${info.current} is the latest version.`
          : tx`✓ Up to date (you have ${info.current}, the latest release is ${info.latest}).`));
  };
  const check = h('button.dbtn.primary.about-check', { type: 'button' }, tx('Check for updates'));
  check.onclick = async () => {
    check.disabled = true;
    status.replaceChildren(h('span.dim', {}, tx('Checking GitHub…')));
    showInfo(await checkForUpdates(app, { silent: true }));
    check.disabled = false;
  };
  if (app.updateInfo) showInfo(app.updateInfo);
  const link = (label, url) => h('button.dbtn', { type: 'button', title: url, onclick: () => window.rb.openExternal(url) }, label);
  return h('div', {},
    h('div.about-card', {},
      h('img.about-logo', { src: 'assets/logo.svg', alt: '' }),
      h('div', {},
        h('div.about-name', {}, 're', h('b', {}, 'box'), 'ed'),
        h('div.about-version', {}, `Version ${version}`),
        h('div.dim', {}, tx('DJ software for Windows.')))),
    h('h4', {}, tx('Licence')),
    licenseSection(app),
    h('h4', {}, tx('Updates')),
    h('div.form-grid', {},
      h('label', {}, tx('New version')), h('div', {}, h('div.frow', {}, check), status),
      h('label', {}, tx('Check at startup')), h('input', { type: 'checkbox', checked: s.checkUpdates !== false, onchange: (e) => app.library.setSetting('checkUpdates', e.target.checked) })),
    h('h4', {}, tx('Links')),
    h('div.about-links', {}, link(tx('Website'), LINKS.website), link('GitHub', LINKS.github), link(tx('Release notes'), LINKS.releases), link(tx('Report a bug'), LINKS.issues), link('Instagram @rebox.ed', LINKS.instagram)),
    h('h4', {}, tx('Credits')),
    h('p.dim', {}, tx('Stems: Spleeter (Deezer), HT-Demucs (Meta), ONNX Runtime.')),
    h('p.dim', {}, tx('Downloads: yt-dlp, ffmpeg, deno (fetched from their own releases).')),
    h('p.dim', {}, tx('Independent software, not affiliated with AlphaTheta / Pioneer DJ.')));
}
