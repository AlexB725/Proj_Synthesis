import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { ROOT } from '../src/config.js';
import { buildChatMessages } from '../src/ai/chat.js';
import { extractDocumentText } from '../src/docs/extract.js';
import { docxXmlToText } from '../src/docs/docx.js';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk'
  + '+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuffer = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);

    parts.push(local, nameBuffer, compressed);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBuffer.length, 28);
    header.writeUInt32LE(offset, 42);

    central.push(header, nameBuffer);
    offset += local.length + nameBuffer.length + compressed.length;
  }

  const centralBuffer = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...parts, centralBuffer, eocd]);
}

function makeDocx(text) {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>${text}</w:t></w:r></w:p>
</w:body></w:document>`;
  return makeZip([{ name: 'word/document.xml', data: Buffer.from(xml, 'utf8') }]);
}

test('текстовый документ добавляется в сообщение', async () => {
  const data = Buffer.from('Теорема Пифагора: a² + b² = c².', 'utf8');
  const result = await buildChatMessages([{
    role: 'user',
    content: 'Что здесь написано?',
    attachments: [{
      name: 'notes.txt',
      mime: 'text/plain',
      kind: 'document',
      data: data.toString('base64'),
    }],
  }]);

  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[0].role, 'system');
  assert.match(result.messages[1].content, /Теорема Пифагора/);
  assert.equal(result.stats.documents, 1);
});

test('изображение отправляется как data URL', async () => {
  const result = await buildChatMessages([{
    role: 'user',
    content: 'Что на картинке?',
    attachments: [{
      name: 'figure.png',
      mime: 'image/png',
      kind: 'image',
      data: PNG_1X1,
    }],
  }]);

  const content = result.messages[1].content;
  assert.ok(Array.isArray(content));
  assert.equal(content[0].type, 'text');
  assert.equal(content[1].type, 'image_url');
  assert.match(content[1].image_url.url, /^data:image\/png;base64,/);
  assert.equal(result.stats.images, 1);
});

test('поддельное изображение отклоняется', async () => {
  await assert.rejects(
    buildChatMessages([{
      role: 'user',
      content: 'Проверь',
      attachments: [{
        name: 'fake.png',
        mime: 'image/png',
        kind: 'image',
        data: Buffer.from('not a png').toString('base64'),
      }],
    }]),
    /не является изображением/,
  );
});

test('PDF извлекается в текст со страницами', async (t) => {
  const sample = path.join(ROOT, 'samples', 'sample-textbook.pdf');
  if (!fs.existsSync(sample)) {
    t.skip('нет samples/sample-textbook.pdf');
    return;
  }

  const buffer = fs.readFileSync(sample);
  const extracted = await extractDocumentText(buffer, 'textbook.pdf');
  assert.match(extracted.text, /\[Страница 1\]/);
  assert.match(extracted.text, /Алгебра/);

  const result = await buildChatMessages([{
    role: 'user',
    content: 'Кратко перескажи документ.',
    attachments: [{
      name: 'textbook.pdf',
      mime: 'application/pdf',
      kind: 'document',
      data: buffer.toString('base64'),
    }],
  }]);

  assert.match(result.messages[1].content, /Документ «textbook.pdf»/);
  assert.equal(result.stats.documents, 1);
});

test('DOCX читается без внешних зависимостей', async () => {
  const docx = makeDocx('Квадратное уравнение: ax² + bx + c = 0.');
  const extracted = await extractDocumentText(docx, 'lesson.docx');

  assert.equal(extracted.format, 'docx');
  assert.match(extracted.text, /Квадратное уравнение/);

  const xml = '<w:p><w:r><w:t>Первая строка</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>Вторая &amp; строка</w:t></w:r></w:p>';
  assert.equal(docxXmlToText(xml), 'Первая строка\nВторая & строка');
});

test('неподдерживаемый формат и пустое сообщение отклоняются', async () => {
  await assert.rejects(
    buildChatMessages([{
      role: 'user',
      content: '',
      attachments: [{
        name: 'archive.exe',
        mime: 'application/octet-stream',
        kind: 'document',
        data: Buffer.from('MZ').toString('base64'),
      }],
    }]),
    /не поддерживается/,
  );

  await assert.rejects(
    buildChatMessages([{ role: 'user', content: '' }]),
    /Сообщение пустое/,
  );
});

test('история должна заканчиваться сообщением пользователя', async () => {
  await assert.rejects(
    buildChatMessages([
      { role: 'user', content: 'Привет' },
      { role: 'assistant', content: 'Здравствуйте' },
    ]),
    /должно быть от пользователя/,
  );
});
