#!/usr/bin/env node
/**
 * Build the marketplace package (.catpkg.zip) and refresh index.json.
 *
 * - Packs only the top-level entries the Catalyst marketplace accepts:
 *   plugin.json, README.md, LICENSE, backend/**, frontend/**, assets/**.
 * - Writes dist/plugins/<name>-<version>.catpkg.zip and pins its sha256 in
 *   index.json (the marketplace index the Catalyst panel consumes as a custom
 *   source: Admin -> Plugins -> Marketplace -> add source URL).
 * - Zero npm dependencies: a small ZIP writer/reader on top of node:zlib.
 *
 * Usage: node scripts/build-package.mjs   (or: npm run package)
 * Run `npm run build` first so frontend/frontend.mjs is up to date.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// ── Marketplace location (change these two constants if you fork the repo) ──
const REPO = 'kafder100/rust-admin';
const BRANCH = 'main';

const HOMEPAGE = `https://github.com/${REPO}`;
const DOWNLOAD_BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/dist/plugins`;
const TAGS = ['rust', 'rcon', 'webrcon', 'oxide', 'umod', 'admin', 'server-management'];

const ROOT = path.resolve(import.meta.dirname, '..');
const ALLOWED_TOP_LEVEL = new Set(['plugin.json', 'README.md', 'LICENSE', 'backend', 'frontend', 'assets']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db']);

const abs = (...parts) => path.join(ROOT, ...parts);
const toPosix = (p) => p.split(path.sep).join('/');

// ── Collect files ───────────────────────────────────────────────────────────

function walk(relDir, out) {
  const dirAbs = abs(relDir);
  for (const name of readdirSync(dirAbs).sort()) {
    if (SKIP_FILES.has(name)) continue;
    const rel = path.posix.join(relDir, name);
    const st = statSync(abs(rel));
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue;
      walk(rel, out);
    } else if (st.isFile()) {
      out.push(rel);
    }
  }
}

function collectFiles() {
  const files = [];
  for (const top of readdirSync(ROOT).sort()) {
    if (!ALLOWED_TOP_LEVEL.has(top) || SKIP_DIRS.has(top)) continue;
    const st = statSync(abs(top));
    if (st.isFile()) files.push(top);
    else if (st.isDirectory()) walk(top, files);
  }
  // plugin.json must be the first entry, the rest sorted for reproducible builds.
  files.sort((a, b) => (a === 'plugin.json' ? -1 : b === 'plugin.json' ? 1 : a.localeCompare(b)));
  return files;
}

// ── Minimal ZIP writer (deflate, UTF-8 names, forward slashes) ──────────────

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    const crc = crc32(raw);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const { time, date } = dosDateTime(entry.mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 file names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    localParts.push(local, nameBytes, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 30, 4); // made by: UNIX, v3.0
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + body.length;
  }

  const centralSize = centralParts.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/** Read every entry back out of a ZIP buffer (used to self-verify the package). */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP: end-of-central-directory not found');
  const count = buf.readUInt16LE(eocd + 10);
  let ptr = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) throw new Error('ZIP: bad central directory header');
    const method = buf.readUInt16LE(ptr + 10);
    const crc = buf.readUInt32LE(ptr + 16);
    const csize = buf.readUInt32LE(ptr + 20);
    const usize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`ZIP: bad local header for ${name}`);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const body = buf.subarray(start, start + csize);
    const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
    if (data.length !== usize) throw new Error(`ZIP: size mismatch for ${name}`);
    if (crc32(data) !== crc) throw new Error(`ZIP: CRC mismatch for ${name}`);
    entries.set(name, data);
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// ── Main ────────────────────────────────────────────────────────────────────

function fail(message) {
  console.error(`build-package: ${message}`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(abs('plugin.json'), 'utf8'));
const name = String(manifest.name || '');
const version = String(manifest.version || '');
if (!/^[a-z0-9][a-z0-9-_]*$/.test(name)) fail(`invalid plugin name in plugin.json: ${name}`);
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`invalid version in plugin.json: ${version}`);
for (const field of ['displayName', 'description', 'author', 'catalystVersion']) {
  if (!manifest[field]) fail(`plugin.json: missing field '${field}'`);
}
for (const [kind, entry] of [['backend', manifest.backend?.entry], ['frontend', manifest.frontend?.entry]]) {
  if (entry && !existsSync(abs(entry))) fail(`${kind}.entry not found: ${entry}`);
}
if (!existsSync(abs('frontend', 'frontend.mjs'))) {
  fail('frontend/frontend.mjs is missing — run `npm run build` first');
}

const files = collectFiles();
const entries = files.map((rel) => {
  const a = abs(rel);
  return { name: toPosix(path.relative(ROOT, a)), data: readFileSync(a), mtime: statSync(a).mtime };
});

// Contract checks: only the allowed top-level names may appear in the package.
for (const e of entries) {
  const top = e.name.split('/')[0];
  if (!ALLOWED_TOP_LEVEL.has(top)) fail(`entry outside the catpkg allowlist: ${e.name}`);
  if (e.name.split('/').some((seg) => seg === '..' || seg === '' || seg === 'dist' || seg === 'node_modules')) {
    fail(`unsafe entry path: ${e.name}`);
  }
}

const zip = buildZip(entries);

// Self-verify: read the archive back and compare every file byte-for-byte.
const back = readZip(zip);
if (back.size !== entries.length) fail(`self-check failed: ${back.size} entries read back, expected ${entries.length}`);
for (const e of entries) {
  const got = back.get(e.name);
  if (!got || !got.equals(e.data)) fail(`self-check failed for ${e.name}`);
}

const fileName = `${name}-${version}.catpkg.zip`;
const distDir = abs('dist', 'plugins');
mkdirSync(distDir, { recursive: true });
const zipPath = path.join(distDir, fileName);
writeFileSync(zipPath, zip);
const sha256 = createHash('sha256').update(zip).digest('hex');

// Refresh index.json. Keeps updatedAt stable when nothing changed so CI does
// not create empty commits.
const indexPath = abs('index.json');
let index = null;
try {
  index = JSON.parse(readFileSync(indexPath, 'utf8'));
} catch {
  index = null;
}
const entry = {
  name,
  displayName: 'Rust Admin',
  description: manifest.description,
  author: manifest.author,
  version,
  downloadUrl: `${DOWNLOAD_BASE}/${fileName}`,
  homepage: HOMEPAGE,
  tags: TAGS,
  sha256,
};
const prevEntry = Array.isArray(index?.plugins) ? index.plugins.find((p) => p && p.name === name) : null;
const unchanged =
  prevEntry &&
  prevEntry.version === entry.version &&
  prevEntry.sha256 === entry.sha256 &&
  prevEntry.downloadUrl === entry.downloadUrl &&
  prevEntry.displayName === entry.displayName &&
  prevEntry.description === entry.description &&
  prevEntry.author === entry.author &&
  prevEntry.homepage === entry.homepage &&
  JSON.stringify(prevEntry.tags ?? []) === JSON.stringify(entry.tags);

if (!unchanged) {
  const next = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    plugins: [entry],
  };
  writeFileSync(indexPath, `${JSON.stringify(next, null, 2)}\n`);
}

console.log(`packed ${entries.length} files -> dist/plugins/${fileName} (${zip.length} bytes)`);
console.log(`sha256 ${sha256}`);
console.log(unchanged ? 'index.json unchanged' : `index.json updated -> ${entry.downloadUrl}`);
