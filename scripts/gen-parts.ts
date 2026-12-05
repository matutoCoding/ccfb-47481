// 生成五个自研测试零件的二进制 STL 到 public/parts/ (供浏览器通过真实 STL 管线加载)。
// 运行: npm run gen-parts
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_PARTS } from '../src/core/testParts';
import { writeBinarySTL } from '../src/core/stl';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '../public/parts');
mkdirSync(outDir, { recursive: true });

for (const def of TEST_PARTS) {
  const mesh = def.build();
  const buf = writeBinarySTL(mesh, `LPBF-TEST ${def.id}`);
  const file = resolve(outDir, `${def.id}.stl`);
  writeFileSync(file, Buffer.from(buf));
  const tris = mesh.tris.length / 9;
  console.log(`✓ ${def.id.padEnd(18)} ${def.name.padEnd(10)} triangles=${String(tris).padStart(6)}  -> public/parts/${def.id}.stl (${(buf.byteLength / 1024).toFixed(1)} KB)`);
}
console.log('done.');
