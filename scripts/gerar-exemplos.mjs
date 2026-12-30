/**
 * Gera os PDFs de exemplo em public/exemplos (todos FICTÍCIOS). Se o qpdf estiver instalado,
 * também refaz o protegido.pdf (o recibo com a senha "garimpo").
 *
 *   npm run exemplos
 */
import { writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { EXEMPLOS } from './exemplos.mjs';

const dir = fileURLToPath(new URL('../public/exemplos/', import.meta.url));
await mkdir(dir, { recursive: true });
for (const [name, make] of Object.entries(EXEMPLOS)) {
  await writeFile(path.join(dir, name), await make());
  console.log(`  ${name}`);
}
try {
  const tmp = path.join(dir, 'recibo-servico.pdf');
  execFileSync('qpdf', ['--encrypt', 'garimpo', 'dono-garimpo', '256', '--', tmp, path.join(dir, 'protegido.pdf')]);
  console.log('  protegido.pdf (o recibo com a senha "garimpo")');
} catch {
  console.log('  (qpdf não encontrado: protegido.pdf não foi refeito)');
}
