// A QR code from a short text (bytes, error correction M, versions 1 to 6: up to 106 characters).
const DATA = [0, 16, 28, 44, 64, 86, 108]; const ECC = [0, 10, 16, 26, 18, 24, 16]; const BLOCKS = [0, 1, 1, 1, 2, 2, 4];
const EXP = []; const LOG = []; for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = x & 128 ? (x << 1) ^ 285 : x << 1; }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function remainder(data, n) {
  let g = [1]; for (let i = 0; i < n; i++) { const next = [...g, 0]; for (let j = 0; j < g.length; j++) next[j + 1] ^= mul(g[j], EXP[i]); g = next; }
  const r = [...data, ...Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = r[i]; if (f) for (let j = 0; j < g.length; j++) r[i + j] ^= mul(g[j], f); }
  return r.slice(data.length);
}
const MASKS = [(y, x) => (y + x) % 2, (y) => y % 2, (y, x) => x % 3, (y, x) => (y + x) % 3, (y, x) => ((y >> 1) + Math.floor(x / 3)) % 2, (y, x) => ((y * x) % 2) + ((y * x) % 3), (y, x) => (((y * x) % 2) + ((y * x) % 3)) % 2, (y, x) => (((y + x) % 2) + ((y * x) % 3)) % 2];

/** @returns {boolean[][]} rows of dark squares, without the white margin (leave 4 around) */
export function qrCode(text) {
  const bytes = [...new TextEncoder().encode(text)]; const v = DATA.findIndex((n, i) => i && bytes.length + 2 <= n);
  if (v < 1) throw new Error('text too long');
  const bits = []; const put = (n, len) => { for (let i = len - 1; i >= 0; i--) bits.push((n >> i) & 1); };
  put(4, 4); put(bytes.length, 8); bytes.forEach((b) => put(b, 8)); put(0, Math.min(4, DATA[v] * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const words = []; for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let p = 0; words.length < DATA[v]; p++) words.push(p % 2 ? 17 : 236);
  const per = DATA[v] / BLOCKS[v]; const blocks = Array.from({ length: BLOCKS[v] }, (_, i) => words.slice(i * per, (i + 1) * per)); const ecc = blocks.map((b) => remainder(b, ECC[v]));
  const out = []; for (let i = 0; i < per; i++) blocks.forEach((b) => out.push(b[i])); for (let i = 0; i < ECC[v]; i++) ecc.forEach((b) => out.push(b[i]));
  const n = 17 + v * 4; const m = Array.from({ length: n }, () => Array(n).fill(null));
  const square = (cy, cx, r, dark) => { for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (m[cy + y]?.[cx + x] !== undefined) m[cy + y][cx + x] = dark(Math.max(Math.abs(y), Math.abs(x))); };
  for (const [y, x] of [[3, 3], [3, n - 4], [n - 4, 3]]) square(y, x, 4, (d) => d !== 2 && d !== 4);
  if (v > 1) square(n - 7, n - 7, 2, (d) => d !== 1);
  for (let i = 8; i < n - 8; i++) { m[6][i] = i % 2 === 0; m[i][6] = i % 2 === 0; }
  const format = (mat, mask) => { // level M = 00
    let r = mask << 10; for (let i = 14; i >= 10; i--) if (r & (1 << i)) r ^= 0x537 << (i - 10);
    const f = ((mask << 10) | r) ^ 0x5412; const bit = (i) => ((f >> i) & 1) === 1;
    for (let i = 0; i < 8; i++) { mat[i < 6 ? i : i + 1][8] = bit(i); mat[8][n - 1 - i] = bit(i); }
    for (let i = 8; i < 15; i++) { mat[8][i === 8 ? 7 : 14 - i] = bit(i); mat[n - 15 + i][8] = bit(i); }
    mat[n - 8][8] = true;
  };
  format(m, 0); const free = m.map((row) => row.map((c) => c === null));
  let k = 0; for (let x = n - 1, up = true; x > 0; x -= 2, up = !up) { if (x === 6) x--; for (let i = 0; i < n; i++) { const y = up ? n - 1 - i : i; for (const c of [x, x - 1]) if (free[y][c]) { m[y][c] = k < out.length * 8 && ((out[k >> 3] >> (7 - (k & 7))) & 1) === 1; k++; } } }
  let best = null; let least = Infinity;
  MASKS.forEach((mask, id) => {
    const t = m.map((row, y) => row.map((c, x) => (free[y][x] && mask(y, x) === 0 ? !c : c))); format(t, id);
    let s = 0; let dark = 0; const line = (at) => { let run = 0; let h = ''; for (let i = 0; i < n; i++) { run = i && at(i) === at(i - 1) ? run + 1 : 1; if (run === 5) s += 3; else if (run > 5) s++; h += at(i) ? 1 : 0; } s += 40 * ((h.match(/(?=10111010000|00001011101)/g) ?? []).length); };
    for (let y = 0; y < n; y++) { line((i) => t[y][i]); line((i) => t[i][y]); for (let x = 0; x < n; x++) { dark += t[y][x] ? 1 : 0; if (y && x && t[y][x] === t[y - 1][x] && t[y][x] === t[y][x - 1] && t[y][x] === t[y - 1][x - 1]) s += 3; } }
    s += 10 * Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5);
    if (s < least) { least = s; best = t; }
  });
  return best;
}
