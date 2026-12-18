/**
 * Configures and builds the native C++ targets (static core library and dualsense-cli) with
 * CMake + Ninja. On Windows the MSVC environment is loaded from the Visual Studio install that
 * vswhere reports, so the build does not depend on running inside a developer prompt.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { NATIVE_BUILD_DIR, ROOT } from './core-config';

const VSWHERE = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');

function visualStudioRoot(): string {
  if (!existsSync(VSWHERE)) throw new Error(`vswhere.exe not found at ${VSWHERE}. Install Visual Studio Build Tools with the C++ workload.`);
  const found = spawnSync(VSWHERE, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8', windowsHide: true });
  const root = found.stdout.trim().split(/\r?\n/)[0];

  if (found.status !== 0 || !root) throw new Error('vswhere found no Visual Studio install with the MSVC x64 toolset.');

  return root;
}

function run(command: string, args: string[], verbatim = false): void {
  const env = { ...process.env, PATH: `${join(VSWHERE, '..')};${process.env.PATH ?? ''}` };
  const result = spawnSync(command, args, { cwd: ROOT, env, stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: verbatim });

  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.error?.message}`);
}

const configure = `cmake -S . -B "${NATIVE_BUILD_DIR}" -G Ninja -DCMAKE_BUILD_TYPE=Release`;
const build = `cmake --build "${NATIVE_BUILD_DIR}"`;

if (process.platform === 'win32') {
  const vcvars = join(visualStudioRoot(), 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');

  if (!existsSync(vcvars)) throw new Error(`${vcvars} not found.`);
  run('cmd.exe', ['/d', '/s', '/c', `""${vcvars}" >nul && ${configure} -DCMAKE_CXX_COMPILER=cl && ${build}"`], true);
} else {
  run('cmake', configure.split(' ').slice(1).map((part) => part.replaceAll('"', '')));
  run('cmake', build.split(' ').slice(1).map((part) => part.replaceAll('"', '')));
}

const exe = join(NATIVE_BUILD_DIR, process.platform === 'win32' ? 'dualsense-cli.exe' : 'dualsense-cli');

if (!existsSync(exe)) throw new Error(`Build finished but ${exe} is missing.`);

console.log(`Built ${exe}`);
