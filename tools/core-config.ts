import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dir, '..');
export const CORE_DIR = join(ROOT, 'core');
export const WASM_FILE = join(ROOT, 'public', 'core', 'dualsense-core.wasm');
export const MANIFEST_FILE = join(ROOT, 'public', 'core', 'dualsense-core.manifest.json');
export const NATIVE_BUILD_DIR = join(ROOT, 'build', 'ninja');

export const WASM_EXPORTS = [
  'ds_abi_version', 'ds_core_version', 'ds_input_buffer', 'ds_input_capacity', 'ds_result_length',
  'ds_parse_json_buffer', 'ds_session_reset', 'ds_session_push', 'ds_session_set_buttons_start',
  'ds_session_clear_outputs', 'ds_session_record_output', 'ds_session_report_count', 'ds_diagnostics_json', 'ds_output_options',
  'ds_output_length', 'ds_build_output', 'ds_audio_buffer', 'ds_audio_capacity', 'ds_audio_analyze_json',
  'ds_probe', 'memory',
] as const;

const WINDOWS_LLVM = 'C:\\Program Files\\LLVM\\bin\\clang++.exe';

export function coreSources(): string[] {
  return readdirSync(CORE_DIR).filter((name) => name.endsWith('.cpp')).sort().map((name) => join(CORE_DIR, name));
}

/** The wasm build uses the installed LLVM clang++ directly; no Emscripten is involved. */
export function clangPath(): string {
  const override = process.env.CLANG_CXX;

  if (override) return override;

  if (process.platform === 'win32' && existsSync(WINDOWS_LLVM)) return WINDOWS_LLVM;

  return 'clang++';
}

export interface CoreVersion { version: string; abi: number }

export function coreVersion(): CoreVersion {
  const header = readFileSync(join(CORE_DIR, 'dualsense_core.hpp'), 'utf8');
  const version = /kVersion = "([^"]+)"/.exec(header)?.[1];
  const abi = /kAbiVersion = (\d+)/.exec(header)?.[1];

  if (!version || !abi) throw new Error('Could not read kVersion/kAbiVersion from core/dualsense_core.hpp.');

  return { version, abi: Number(abi) };
}
