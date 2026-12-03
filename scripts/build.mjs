// 1. Concatenates src/engine/*.wat (sorted by name) into one module and compiles it with WABT -> public/engine.wasm.
// 2. Copies the browser shell (src/web/*) next to it, so public/ is a complete static site.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import wabt from 'wabt';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'src', 'engine');
// PIXEL_OUT lets tests build into a temporary folder; the default (and what Vercel uses) is public/.
const outDir = process.env.PIXEL_OUT ?? join(root, 'public');
const outFile = join(outDir, 'engine.wasm');

const parts = readdirSync(srcDir).filter((f) => f.endsWith('.wat')).sort();
const body = parts.map((f) => `;; ---- ${f} ----\n${readFileSync(join(srcDir, f), 'utf8')}`).join('\n');
const source = `(module\n${body}\n)\n`;

const w = await wabt();
const mod = w.parseWat('engine.wat', source);
mod.validate();
const { buffer } = mod.toBinary({ log: false, write_debug_names: true });

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, buffer);
const webDir = join(root, 'src', 'web');
const web = readdirSync(webDir);
for (const f of web) copyFileSync(join(webDir, f), join(dirname(outFile), f));

console.log(`built ${parts.length} part(s), ${source.split('\n').length} WAT lines -> ${buffer.length} bytes; copied ${web.length} web file(s)`);
