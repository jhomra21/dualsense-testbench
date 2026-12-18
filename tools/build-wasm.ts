/**
 * Builds the freestanding C++ core to public/core/dualsense-core.wasm with the installed LLVM clang++
 * (wasm32, no libc, no exceptions, no RTTI) and writes public/core/dualsense-core.manifest.json.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { clangPath, coreSources, coreVersion, MANIFEST_FILE, ROOT, WASM_EXPORTS, WASM_FILE } from './core-config';

const MEMORY_BYTES = 24 * 1024 * 1024;
const STACK_BYTES = 64 * 1024;
const PAGE = 65536;

const COMPILE_FLAGS = [
  '--target=wasm32', '-std=c++20', '-O2', '-nostdlib', '-ffreestanding', '-fno-exceptions', '-fno-rtti',
  '-fno-threadsafe-statics', '-fno-math-errno', '-ffp-contract=off', '-fvisibility=hidden',
  '-Wall', '-Wextra', '-Wpedantic', '-Werror',
];

const LINK_FLAGS = [
  '-Wl,--no-entry', '-Wl,--gc-sections', `-Wl,--initial-memory=${MEMORY_BYTES}`, `-Wl,--max-memory=${MEMORY_BYTES}`,
  `-Wl,-z,stack-size=${STACK_BYTES}`,
];

const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

function compilerVersion(clang: string): string {
  const result = spawnSync(clang, ['--version'], { encoding: 'utf8', windowsHide: true });

  if (result.status !== 0) throw new Error(`${clang} --version failed: ${result.error?.message ?? result.stderr}`);

  return result.stdout.split(/\r?\n/)[0] ?? '';
}

interface VerifiedModule { imports: number; exports: string[] }

function verifyModule(bytes: Uint8Array): VerifiedModule {
  const module = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(module);
  const exports = WebAssembly.Module.exports(module).map((entry) => entry.name).sort();

  if (imports.length > 0) throw new Error(`The module must be standalone but imports ${imports.map((i) => `${i.module}.${i.name}`).join(', ')}.`);

  const expected = [...WASM_EXPORTS].sort();

  if (JSON.stringify(exports) !== JSON.stringify(expected)) throw new Error(`Unexpected export list.\n  built:    ${exports.join(', ')}\n  expected: ${expected.join(', ')}`);

  return { imports: imports.length, exports };
}

const clang = clangPath();
const sources = coreSources();
const version = compilerVersion(clang);

mkdirSync(dirname(WASM_FILE), { recursive: true });

const args = [...COMPILE_FLAGS, ...sources, ...LINK_FLAGS, '-o', WASM_FILE];
const build = spawnSync(clang, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });

if (build.status !== 0) throw new Error(`clang++ failed (${build.status}):\n${build.stderr || build.stdout || build.error?.message}`);

const bytes = readFileSync(WASM_FILE);
const checked = verifyModule(bytes);
const { version: coreRelease, abi } = coreVersion();

const sourceDigest = createHash('sha256');

for (const file of sources) sourceDigest.update(readFileSync(file));

const manifest = {
  name: 'dualsense-core',
  version: coreRelease,
  abiVersion: abi,
  file: 'dualsense-core.wasm',
  bytes: statSync(WASM_FILE).size,
  sha256: sha256(bytes),
  target: 'wasm32 (standalone, no imports, no libc)',
  compiler: version,
  flags: [...COMPILE_FLAGS, ...LINK_FLAGS],
  sources: sources.map((file) => relative(ROOT, file).replaceAll('\\', '/')),
  sourcesSha256: sourceDigest.digest('hex'),
  memory: { initialPages: MEMORY_BYTES / PAGE, maxPages: MEMORY_BYTES / PAGE, stackBytes: STACK_BYTES },
  exports: checked.exports,
  imports: checked.imports,
};

writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`Built ${relative(ROOT, WASM_FILE)}: ${manifest.bytes} bytes, sha256 ${manifest.sha256}`);

console.log(`Compiler: ${version}`);

console.log(`Exports: ${checked.exports.length}; imports: ${checked.imports}; manifest ${relative(ROOT, MANIFEST_FILE)}`);
