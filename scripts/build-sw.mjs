// Runs after `next build`: writes the list of files to precache into out/sw.js.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const OUT_DIR = path.resolve("out");
const SW_FILE = path.join(OUT_DIR, "sw.js");
const PLACEHOLDER = /\/\*__PRECACHE_MANIFEST__\*\/ \{[^}]*\}/;
// Host config files (Cloudflare Pages doesn't serve them) and the 404 page (served with status 404).
const SKIP = new Set(["sw.js", "_headers", "_redirects", "_routes.json", "404.html"]);

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? listFiles(full) : [full];
    }),
  );
  return files.flat();
}

function toUrl(file) {
  const rel = path.relative(OUT_DIR, file).split(path.sep).join("/");
  if (rel === "index.html") return "/";
  if (rel.endsWith("/index.html")) return `/${rel.slice(0, -"index.html".length)}`;
  return `/${rel}`;
}

const files = (await listFiles(OUT_DIR))
  .filter((file) => !SKIP.has(path.relative(OUT_DIR, file)) && !file.endsWith(".map"))
  .sort();

const hash = createHash("sha256");
for (const file of files) {
  hash.update(toUrl(file));
  hash.update(await readFile(file));
}

const manifest = { version: hash.digest("hex").slice(0, 12), urls: files.map(toUrl) };
const sw = await readFile(SW_FILE, "utf8");
if (!PLACEHOLDER.test(sw)) throw new Error("Precache placeholder not found in out/sw.js");
await writeFile(SW_FILE, sw.replace(PLACEHOLDER, JSON.stringify(manifest)));

console.log(`Service worker: precaching ${manifest.urls.length} files (version ${manifest.version}).`);
