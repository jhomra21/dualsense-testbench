import { Schema } from 'effect';
import { CoreModule } from './coreRuntime';
import type { ParseResult, RawReport } from './types';

export type ProtocolEngine = 'shared-cpp-wasm' | 'typescript-fallback';

export interface ProtocolCoreStatus {
  engine: ProtocolEngine;
  version: string;
  /** SHA-256 of the wasm bytes that were actually loaded, or null when the fallback is active. */
  sha256: string | null;
  bytes: number | null;
  /** Why the TypeScript fallback is active; null while the wasm core is running. */
  fallbackReason: string | null;
}

const manifestSchema = Schema.Struct({
  version: Schema.String,
  abiVersion: Schema.Number,
  bytes: Schema.Number,
  sha256: Schema.String,
});

const NOT_INITIALIZED: ProtocolCoreStatus = { engine: 'typescript-fallback', version: 'typescript', sha256: null, bytes: null, fallbackReason: 'The wasm core has not been initialized.' };

let active: CoreModule | null = null;
let status: ProtocolCoreStatus = NOT_INITIALIZED;

export function activeProtocolCore(): CoreModule | null {
  return active;
}

export function protocolCoreStatus(): ProtocolCoreStatus {
  return status;
}

export function protocolEngine(): ProtocolEngine {
  return status.engine;
}

function fallback(reason: string): ProtocolCoreStatus {
  active = null;
  status = { engine: 'typescript-fallback', version: 'typescript', sha256: null, bytes: null, fallbackReason: reason };

  return status;
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);

  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

type ManifestOutcome = { manifest: Schema.Schema.Type<typeof manifestSchema>; reason: null } | { manifest: null; reason: string };

async function fetchManifest(base: string): Promise<ManifestOutcome> {
  const response = await fetch(`${base}core/dualsense-core.manifest.json`);

  if (!response.ok) return { manifest: null, reason: `core/dualsense-core.manifest.json is not served (HTTP ${response.status}).` };

  return { manifest: Schema.decodeUnknownSync(manifestSchema)(await response.json()), reason: null };
}

/**
 * Loads the standalone wasm core only when its SHA-256 and size match the manifest produced by
 * tools/build-wasm.ts. Any failure leaves the TypeScript implementation active and records why.
 */
export async function initializeProtocolCore(): Promise<ProtocolCoreStatus> {
  if (active) return status;

  try {
    const base = import.meta.env.BASE_URL;
    const { manifest, reason } = await fetchManifest(base);

    if (manifest === null) return fallback(reason);

    const response = await fetch(`${base}core/dualsense-core.wasm`);

    if (!response.ok) return fallback(`core/dualsense-core.wasm is not served (HTTP ${response.status}).`);

    const bytes = await response.arrayBuffer();

    if (crypto.subtle === undefined) return fallback('SubtleCrypto is unavailable, so the wasm core cannot be verified (needs HTTPS or localhost).');

    const digest = await sha256Hex(bytes);

    if (digest !== manifest.sha256 || bytes.byteLength !== manifest.bytes) {
      return fallback(`The wasm core does not match its manifest (sha256 ${digest}, ${bytes.byteLength} bytes).`);
    }

    const module = CoreModule.instantiate(bytes);
    active = module;
    status = { engine: 'shared-cpp-wasm', version: module.version(), sha256: digest, bytes: bytes.byteLength, fallbackReason: null };

    return status;
  } catch (error) {
    return fallback(error instanceof Error ? error.message : String(error));
  }
}

export function parseWithProtocolCore(raw: RawReport): ParseResult | null {
  return active ? active.parse(raw) : null;
}
