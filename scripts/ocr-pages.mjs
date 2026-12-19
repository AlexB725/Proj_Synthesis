// Распознаёт страницы PDF и сохраняет текст с разделителями.
// Удобно, чтобы посмотреть оглавление и границы глав перед полным прогоном.
//
//   node scripts/ocr-pages.mjs <файл.pdf> --pages 1-16 [--out output/ocr.txt]

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT } from '../src/config.js';
import { ocrPdfRange, parsePageRange } from '../src/ocr/deepseek.js';

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const [key, inline] = arg.slice(2).split('=');
    if (inline !== undefined) flags[key] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags[key] = argv[++i];
    else flags[key] = true;
  }
  return { positional, flags };
}

const { positional, flags } = parseArgs(process.argv.slice(2));
const filePath = positional[0];
if (!filePath || !fs.existsSync(filePath)) {
  console.error('Укажите PDF: node scripts/ocr-pages.mjs <файл.pdf> --pages 1-16');
  process.exit(1);
}

const config = loadConfig();
if (!config.apiKey) {
  console.error('Нет ключа: впишите AI_API_KEY в .env');
  process.exit(1);
}

const range = parsePageRange(flags.pages) ?? { from: 1, to: null };

const result = await ocrPdfRange({
  filePath,
  from: range.from,
  to: range.to,
  batchSize: flags.batch ? Number(flags.batch) : 20,
  cacheDir: path.join(ROOT, 'output', 'ocr-cache'),
  apiKey: config.apiKey,
  baseUrl: config.baseUrl,
  log: (message) => console.error(message),
});

const text = result.pages
  .map((page) => `\n===== стр. ${page.page} =====\n${page.text}`)
  .join('\n');

const out = path.resolve(ROOT, flags.out ?? `output/ocr-${range.from}-${result.to}.txt`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, text);

console.error(`\nГотово: ${result.pages.length} стр., ${text.length} символов`);
console.error(`Файл: ${out}`);
