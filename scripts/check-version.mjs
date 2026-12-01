// Sürüm numaralarının ve (varsa) etiketin aynı olduğunu denetler.
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const versions = {
  "package.json": JSON.parse(read("package.json")).version,
  "tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
  "Cargo.toml": /^version = "(.+)"$/m.exec(read("src-tauri/Cargo.toml"))?.[1],
  "Cargo.lock": /name = "halat"\r?\nversion = "(.+)"/.exec(read("src-tauri/Cargo.lock"))?.[1],
};
const tag = process.argv[2];
if (tag) versions.tag = tag.replace(/^v/, "");
console.log(versions);
if (new Set(Object.values(versions)).size !== 1) {
  console.error("Sürüm numaraları farklı");
  process.exit(1);
}
