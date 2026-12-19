// Извлечение текста из документов, которые прикладывают к чату.
// Поддерживаются PDF, DOCX и текстовые форматы; сканы без текста отклоняются
// с понятным сообщением.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractPdf } from '../pdf/extract.js';
import { readDocxText } from './docx.js';

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.log', '.xml', '.yaml', '.yml', '.tex',
]);

const MAX_PDF_TEXT_CHARS = 250_000;

export const SUPPORTED_DOCUMENTS = 'PDF, DOCX, TXT, MD, CSV, TSV, JSON, XML, YAML, TEX';

function decodeText(buffer) {
  let decoder;
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    decoder = new TextDecoder('utf-16le');
  } else if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    decoder = new TextDecoder('utf-16be');
  } else {
    decoder = new TextDecoder('utf-8');
  }

  let text = decoder.decode(buffer);
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  if (text.includes('\u0000')) {
    throw new Error('файл выглядит как двоичный, а не текстовый');
  }
  if (!text.trim()) throw new Error('документ пустой');
  return text;
}

async function extractPdfText(buffer) {
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('файл не является PDF');
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-chat-pdf-'));
  const filePath = path.join(dir, 'document.pdf');
  fs.writeFileSync(filePath, buffer);

  try {
    const { blocks, totalPages } = await extractPdf(filePath);
    const usable = blocks.filter((block) => typeof block.text === 'string' && block.text.trim());
    if (usable.length === 0) {
      throw new Error(
        `PDF не содержит текстового слоя (возможно, это скан на ${totalPages} стр.). `
        + 'Пришлите изображение страницы или PDF с распознанным текстом.',
      );
    }

    let text = '';
    let page = null;
    for (const block of usable) {
      if (block.page !== page) {
        text += `${text ? '\n\n' : ''}[Страница ${block.page}]\n`;
        page = block.page;
      }
      text += block.kind === 'heading' ? `\n${block.text}\n` : `${block.text}\n`;

      if (text.length >= MAX_PDF_TEXT_CHARS) {
        text = `${text.slice(0, MAX_PDF_TEXT_CHARS).trimEnd()}\n\n[… текст PDF сокращён]`;
        break;
      }
    }

    return text.trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Возвращает { text, format }. Ошибки — обычные Error с понятным текстом.
export async function extractDocumentText(buffer, filename) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('файл пустой');
  }

  const ext = path.extname(String(filename ?? '')).toLowerCase();

  if (ext === '.pdf') {
    return { text: await extractPdfText(buffer), format: 'pdf' };
  }

  if (ext === '.docx') {
    if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new Error('файл не является DOCX');
    }
    const text = readDocxText(buffer);
    return {
      text: text.length > MAX_PDF_TEXT_CHARS
        ? `${text.slice(0, MAX_PDF_TEXT_CHARS).trimEnd()}\n\n[… текст DOCX сокращён]`
        : text,
      format: 'docx',
    };
  }

  if (TEXT_EXTENSIONS.has(ext)) {
    const text = decodeText(buffer);
    return {
      text: text.length > MAX_PDF_TEXT_CHARS
        ? `${text.slice(0, MAX_PDF_TEXT_CHARS).trimEnd()}\n\n[… текст документа сокращён]`
        : text,
      format: ext.slice(1),
    };
  }

  throw new Error(
    `формат «${ext || 'без расширения'}» не поддерживается. `
    + `Поддерживаются: ${SUPPORTED_DOCUMENTS}.`,
  );
}
