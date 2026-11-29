// Renames the XPI downloaded by `web-ext sign` to the <name>-<version>.xpi
// that `web-ext build` uses, since AMO names it after its internal add-on id.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = join(root, "web-ext-artifacts");
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));

const name = manifest.name.toLowerCase().replace(/[^a-z0-9.-]+/g, "_");
const filename = `${name}-${manifest.version}.xpi`;
const target = join(artifacts, filename);

const newest = readdirSync(artifacts)
  .filter((file) => file.endsWith(".xpi"))
  .map((file) => ({ file, mtime: statSync(join(artifacts, file)).mtimeMs }))
  .sort((a, b) => b.mtime - a.mtime)[0];

if (!newest) {
  console.error("No signed XPI found in web-ext-artifacts/.");
  process.exit(1);
}

const source = join(artifacts, newest.file);
if (source === target) {
  console.log(`Signed XPI already named ${filename}`);
} else {
  if (existsSync(target)) rmSync(target);
  renameSync(source, target);
  console.log(`${newest.file} -> ${filename}`);
}
