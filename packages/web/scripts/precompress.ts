import { join } from "node:path";

const assets = join(process.argv[2] ?? join(import.meta.dir, "../dist"), "assets");
let count = 0;
let sourceBytes = 0;
let gzipBytes = 0;
for await (const name of new Bun.Glob("*.{js,css}").scan(assets)) {
  const path = join(assets, name);
  const file = Bun.file(path);
  if (file.size < 16 * 1024) continue;
  const bytes = await file.bytes();
  const gzip = Bun.gzipSync(bytes, { library: "libdeflate", level: 9 });
  if (gzip.length >= bytes.length) continue;
  await Bun.write(`${path}.gz`, gzip);
  count++;
  sourceBytes += bytes.length;
  gzipBytes += gzip.length;
}
console.log(`Compressed ${count} dashboard assets from ${sourceBytes} to ${gzipBytes} bytes.`);
