// Copies the runtime files the extension needs from node_modules into lib/.
// AMO forbids remote code, so the WASM runtimes must ship inside the XPI.
import { copyFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const modules = join(root, "node_modules");
const srcDir = root;

const files = {
  "lib/ort": [
    "onnxruntime-web/dist/ort.wasm.min.js",
    "onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
    "onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
  ],
  "lib/piper": [
    "@diffusionstudio/piper-wasm/build/piper_phonemize.js",
    "@diffusionstudio/piper-wasm/build/piper_phonemize.wasm",
    "@diffusionstudio/piper-wasm/build/piper_phonemize.data",
  ],
  "lib/opus": [
    ["libopus-wasm/dist/index.js", "index.js"],
    ["libopus-wasm/dist/generated/libopus.generated.mjs", "generated/libopus.generated.mjs"],
    ["libopus-wasm/LICENSE", "LICENSE"],
    ["libopus-wasm/THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md"],
  ],
};

for (const [dest, sources] of Object.entries(files)) {
  for (const entry of sources) {
    const [src, rel] = Array.isArray(entry) ? entry : [entry, basename(entry)];
    const target = join(srcDir, dest, rel);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(modules, src), target);
    console.log(`${src} -> ${dest}/${rel}`);
  }
}
