// T13: deployment readiness. Checks vercel.json, a clean production build into a temporary folder, the files that would be
// published, and how the built output behaves when served with the vercel.json headers. (Vercel itself is not involved.)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, headersFor } from '../scripts/serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const EXPECTED = ['audio.js', 'clock.js', 'effects.js', 'engine.wasm', 'highscore.js', 'index.html', 'input.js', 'main.js', 'music.js', 'render.js', 'shell.js', 'style.css', 'text.js', 'view.js'];

const dirs = [];
function cleanBuild() {
  const out = mkdtempSync(join(tmpdir(), 'pixel-revival-out-'));
  dirs.push(out);
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, env: { ...process.env, PIXEL_OUT: out }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { out, log: r.stdout };
}
let built;
before(() => { built = cleanBuild(); });
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// ================================================================ vercel.json

test('vercel.json: static project, build with npm run build, publish public/, no framework', () => {
  assert.equal(config.buildCommand, 'npm run build');
  assert.equal(pkg.scripts.build, 'node scripts/build.mjs');
  assert.equal(config.outputDirectory, 'public');
  assert.equal(config.framework, null);
  for (const key of ['rewrites', 'redirects', 'routes', 'functions', 'builds', 'cleanUrls', 'trailingSlash', 'installCommand', 'devCommand', 'env', 'crons', 'regions']) {
    assert.equal(key in config, false, `${key} is not needed for a static site`);
  }
  assert.deepEqual(Object.keys(config).sort(), ['$schema', 'buildCommand', 'framework', 'headers', 'outputDirectory']);
});

test('vercel.json: .wasm is served as application/wasm and everything revalidates; nothing is immutable', () => {
  const wasm = headersFor(config, '/engine.wasm');
  assert.equal(wasm['Content-Type'], 'application/wasm');
  for (const p of ['/', '/index.html', '/main.js', '/style.css', '/engine.wasm', '/audio.js']) {
    const h = headersFor(config, p);
    assert.equal(h['Cache-Control'], 'public, max-age=0, must-revalidate', p);
    assert.doesNotMatch(JSON.stringify(h), /immutable|max-age=[1-9]/, p);
  }
  assert.equal(headersFor(config, '/main.js')['Content-Type'], undefined, 'other types come from Vercel');
  assert.doesNotMatch(JSON.stringify(config), /immutable/);
});

test('headersFor: understands the exact and catch-all sources, nothing else leaks in', () => {
  const c = { headers: [{ source: '/(.*)', headers: [{ key: 'A', value: '1' }] }, { source: '/engine.wasm', headers: [{ key: 'B', value: '2' }] }, { source: '/a.b', headers: [{ key: 'C', value: '3' }] }] };
  assert.deepEqual(headersFor(c, '/engine.wasm'), { A: '1', B: '2' });
  assert.deepEqual(headersFor(c, '/x/y.js'), { A: '1' });
  assert.deepEqual(headersFor(c, '/aXb'), { A: '1' }, 'the dot in a source is literal');
  assert.deepEqual(headersFor(c, '/a.b'), { A: '1', C: '3' });
  assert.deepEqual(headersFor(null, '/'), {});
});

test('package.json: no runtime dependencies; WABT is the only dev dependency; local commands are kept', () => {
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(Object.keys(pkg.devDependencies), ['wabt']);
  for (const s of ['build', 'test', 'dev', 'preview', 'verify:browser']) assert.ok(pkg.scripts[s], s);
  assert.match(pkg.scripts.test, /^npm run build && node --test/);
  const ignore = readFileSync(join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/);
  assert.ok(ignore.includes('node_modules/') && ignore.includes('public/'), 'build output and dependencies stay out of version control');
  assert.ok(!existsSync(join(ROOT, 'api')), 'no serverless functions');
});

// ================================================================ clean production build

test('clean build: prints a normal build line and produces exactly the files of the site', () => {
  assert.match(built.log, /^built 9 part\(s\), \d+ WAT lines -> \d+ bytes; copied 13 web file\(s\)/m);
  assert.deepEqual(readdirSync(built.out).sort(), EXPECTED);
});

test('clean build: no source maps, WAT sources, tests, specs, node_modules or other development files are published', () => {
  const files = readdirSync(built.out);
  for (const f of files) {
    assert.ok(['.html', '.js', '.css', '.wasm'].includes(extname(f)), `unexpected file type ${f}`);
    assert.doesNotMatch(f, /\.map$|\.wat$|\.test\.|package|\.md$|\.env/);
  }
  for (const f of files.filter((n) => n !== 'engine.wasm')) {
    const text = readFileSync(join(built.out, f), 'utf8');
    assert.doesNotMatch(text, /sourceMappingURL/, `${f} has no source map reference`);
    assert.doesNotMatch(text, /localhost|127\.0\.0\.1|0\.0\.0\.0/, `${f} has no development host`);
    assert.doesNotMatch(text, /https?:\/\//, `${f} has no absolute URLs (everything is same-origin and relative)`);
    assert.doesNotMatch(text, /['"`]\.\.\/|from '\/|src\/(web|engine)|node_modules|C:\\\\|\/Users\//, `${f} has no development paths`);
  }
});

test('clean build: engine.wasm is the current engine, non-empty, valid, and every other file is the current source', async () => {
  const wasm = readFileSync(join(built.out, 'engine.wasm'));
  assert.ok(wasm.length > 5000);
  assert.deepEqual([...wasm.subarray(0, 4)], [0, 0x61, 0x73, 0x6d]);
  const { instance } = await WebAssembly.instantiate(wasm, {});
  assert.deepEqual(Object.keys(instance.exports).filter((k) => typeof instance.exports[k] === 'function').sort(), ['init', 'rng_next', 'tick']);
  assert.equal(instance.exports.LEVEL_COUNT.value, 5);
  assert.equal(instance.exports.POWERUP_TICKS.value, 600);
  assert.equal(instance.exports.memory.buffer.byteLength, 65536);
  // Byte-identical to what `npm run build` put in public/ (which the other test files use): the build is reproducible.
  assert.equal(Buffer.compare(wasm, readFileSync(join(ROOT, 'public', 'engine.wasm'))), 0);
  assert.equal(Buffer.compare(wasm, readFileSync(join(cleanBuild().out, 'engine.wasm'))), 0, 'two clean builds give the same bytes');
  for (const f of readdirSync(join(ROOT, 'src', 'web'))) assert.equal(readFileSync(join(built.out, f), 'utf8'), readFileSync(join(ROOT, 'src', 'web', f), 'utf8'), f);
});

test('clean build: index.html loads only files that exist, with relative paths, and the shell imports resolve', () => {
  const html = readFileSync(join(built.out, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((r) => !r.startsWith('data:'));
  assert.deepEqual(refs.sort(), ['main.js', 'style.css']);
  for (const r of refs) assert.ok(existsSync(join(built.out, r)), r);
  assert.match(html, /<script type="module" src="main\.js"><\/script>/);
  assert.match(html, /<canvas id="game" width="320" height="240"/);
  assert.match(html, /id="proof-rows"/, 'the Assembly Proof panel');
  assert.match(html, /id="mute"/, 'the mute control');
  for (const f of readdirSync(built.out).filter((n) => n.endsWith('.js'))) {
    for (const m of readFileSync(join(built.out, f), 'utf8').matchAll(/from '(\.\/[^']+)'/g)) assert.ok(existsSync(join(built.out, m[1])), `${f} imports ${m[1]}`);
  }
  const main = readFileSync(join(built.out, 'main.js'), 'utf8');
  assert.match(main, /fetch\('engine\.wasm'\)|WASM_URL = 'engine\.wasm'/, 'the engine is fetched with a relative URL');
  assert.match(main, /params\.get\('seed'\)/, 'the ?seed=N parameter is read');
});

// ================================================================ the built output served with the vercel.json headers

async function withServer(fn) {
  const server = createServer(built.out, { config });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

test('served build: every file has its content type, application/wasm for the engine, and revalidating cache headers', async () => {
  await withServer(async (base) => {
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
    for (const f of EXPECTED) {
      const r = await fetch(`${base}/${f}`);
      assert.equal(r.status, 200, f);
      assert.ok(r.headers.get('content-type').startsWith(types[extname(f)]), `${f}: ${r.headers.get('content-type')}`);
      assert.equal(r.headers.get('cache-control'), 'public, max-age=0, must-revalidate', f);
      assert.equal(Number(r.headers.get('content-length')), statSync(join(built.out, f)).size, `${f} complete`);
    }
    assert.equal((await fetch(`${base}/engine.wasm`)).headers.get('content-type'), 'application/wasm');
    const { instance } = await WebAssembly.instantiateStreaming(fetch(`${base}/engine.wasm`), {});
    assert.equal(typeof instance.exports.tick, 'function', 'streaming instantiation needs the exact MIME type');
  });
});

test('served build: direct navigation and query strings work (?seed=N) with no rewrite: unknown paths are real 404s', async () => {
  await withServer(async (base) => {
    const index = await (await fetch(`${base}/`)).text();
    assert.match(index, /<canvas id="game"/);
    for (const path of ['/index.html', '/?seed=7', '/?seed=-5', '/index.html?seed=123456', '/?seed=2&x=1', '/?seed=3&noaudio', '/engine.wasm?v=1']) {
      const r = await fetch(base + path);
      assert.equal(r.status, 200, path);
      if (!path.includes('wasm')) assert.equal(await r.text(), index, `${path} serves the page`);
    }
    for (const path of ['/nope', '/nope.js', '/engine.wasm.map', '/main.js.map', '/src/web/main.js', '/package.json', '/vercel.json', '/tests/t1_toolchain.test.mjs', '/specs/design.md']) {
      const r = await fetch(base + path);
      assert.equal(r.status, 404, `${path} must not exist`);
      assert.doesNotMatch(await r.text(), /<canvas/, `${path} must not fall back to the page`);
    }
    for (const path of ['/..%2fpackage.json', '/%2e%2e/package.json']) assert.notEqual((await fetch(base + path)).status, 200, path);
  });
});

test('served build: the shipped shell runs the shipped engine (Node smoke run of the built files)', async () => {
  const { Shell } = await import(`file://${join(built.out, 'shell.js').replace(/\\/g, '/')}`);
  const { instance } = await WebAssembly.instantiate(readFileSync(join(built.out, 'engine.wasm')), {});
  const shell = new Shell(instance.exports, { seed: 2 });
  let t = 0;
  const frames = (n) => { for (let i = 0; i < n; i++) shell.frame((t += 1000 / 60)); };
  frames(3);
  assert.equal(shell.state.screenName, 'TITLE');
  shell.input.keydown({ code: 'Space' }); frames(3); shell.input.keyup({ code: 'Space' }); frames(2);
  assert.equal(shell.state.screenName, 'PLAYING');
  assert.equal(shell.state.level, 1);
  assert.equal(shell.state.bricksLeft, 39);
  assert.equal(shell.state.lives, 3);
});
