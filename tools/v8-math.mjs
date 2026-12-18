// Reference values for tools/parity.ts, computed by V8 (the engine inside Chrome and Node), which is what runs the TypeScript
// implementation in the browser. Bun's JavaScriptCore rounds Math.cos/atan2/log10/hypot differently in the last bit.
import { readFileSync } from 'node:fs';

const OPERATIONS = [
  (x) => Math.cos(x),
  (x, y) => Math.atan2(x, y),
  (x) => Math.log10(x),
  (x, y) => Math.hypot(x, y),
  (x, _y, digits) => Number(x.toFixed(digits)),
  (x) => x,
  (x, y, z) => Math.hypot(x, y, z),
];

const probes = JSON.parse(readFileSync(0, 'utf8'));
const values = probes.map(([operation, x, y, z]) => String(OPERATIONS[operation](x, y, z)));

process.stdout.write(JSON.stringify({ v8: process.versions.v8, node: process.version, values }));
