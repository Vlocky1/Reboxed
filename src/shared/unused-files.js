// The audio files of the music folders that no track of the collection uses. Pure, tested.

const split = (p) => {
  const s = String(p).replace(/\//g, '\\');
  const root = /^\\\\[^\\]+\\[^\\]+/.exec(s)?.[0] ?? /^[A-Za-z]:/.exec(s)?.[0] ?? '';
  return { root, parts: s.slice(root.length).split('\\').filter(Boolean) };
};
const join = (root, parts) => (parts.length ? `${root}\\${parts.join('\\')}` : `${root}\\`);
const key = (p) => String(p).replace(/\//g, '\\').toLowerCase();
/** Is a path this folder, or inside it? */
export const inside = (p, dir) => { const d = key(dir).replace(/\\+$/, ''); return key(p) === d || key(p).startsWith(`${d}\\`); };

/** A whole drive or a whole user folder is not a music folder: it is looked at without its subfolders. */
const tooWide = (parts) => parts.length < (/^users$/i.test(parts[0] ?? '') ? 3 : 1);

/**
 * The folders where the music of the collection is, as few as possible.
 * @param {string[]} paths files of the collection
 * @returns {{dir: string, deep: boolean}[]} deep: with its subfolders
 */
export function musicFolders(paths) {
  const drives = new Map();
  for (const p of paths) {
    const { root, parts } = split(p);
    if (!root || !parts.length) continue;
    const k = root.toLowerCase();
    if (!drives.has(k)) drives.set(k, { root, dirs: new Map() });
    const dir = parts.slice(0, -1);
    drives.get(k).dirs.set(dir.join('\\').toLowerCase(), dir);
  }
  const out = [];
  const walk = (root, dirs, depth) => {
    let n = depth;
    while (dirs.every((d) => d.length > n && d[n].toLowerCase() === dirs[0][n].toLowerCase())) n++;
    const common = dirs[0].slice(0, n);
    if (!tooWide(common)) { out.push({ dir: join(root, common), deep: true }); return; }
    if (dirs.some((d) => d.length === n)) out.push({ dir: join(root, common), deep: false });
    const next = new Map();
    for (const d of dirs) if (d.length > n) { const k = d[n].toLowerCase(); next.set(k, [...(next.get(k) ?? []), d]); }
    for (const group of next.values()) walk(root, group, n + 1);
  };
  for (const { root, dirs } of drives.values()) walk(root, [...dirs.values()], 0);
  return out;
}

/**
 * @param {{path: string, size: number}[]} files found in the folders
 * @param {{used: string[], skip?: string[]}} o used: files of the collection and the sampler; skip: folders left alone (stems, database)
 */
export function unusedFiles(files, { used, skip = [] }) {
  const taken = new Set(used.filter(Boolean).map(key));
  const seen = new Set();
  return files.filter((f) => {
    const k = key(f.path);
    if (taken.has(k) || seen.has(k) || skip.some((d) => d && inside(f.path, d))) return false;
    seen.add(k);
    return true;
  }).sort((a, b) => a.path.localeCompare(b.path));
}
