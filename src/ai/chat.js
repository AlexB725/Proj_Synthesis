// Сборка сообщений для чата: проверка истории, изображений и документов.
// Изображения отправляются модели как data URL, документы — извлечённым текстом.

import { createHash } from 'node:crypto';
import path from 'node:path';
import { extractDocumentText } from '../docs/extract.js';

export const CHAT_SYSTEM_PROMPT = `Ты — ИИ-помощник по математике внутри приложения с архивом задач.
Помогай понимать условия, объясняй решения по шагам, проверяй рассуждения и предлагай похожие задачи.
Отвечай по-русски, если пользователь не попросил другой язык. Если приложены изображения или документы,
опирайся на них; при ссылке на документ указывай страницу, если она известна. Не выдумывай условия,
ответы и источники. Если данных не хватает, задай уточняющий вопрос.
Пиши обычным текстом с абзацами; формулы записывай понятно (x^2, sqrt(x), ∫).`;

export const MAX_CHAT_MESSAGES = 40;
export const MAX_MESSAGE_CHARS = 20_000;
export const MAX_TOTAL_TEXT_CHARS = 200_000;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 30 * 1024 * 1024;
export const MAX_IMAGES = 8;
export const MAX_DOCUMENTS = 4;
export const MAX_DOCUMENT_CHARS = 60_000;

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const DOCUMENT_CACHE_LIMIT = 20;
const documentCache = new Map();

function badRequest(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function displayName(rawName, fallback) {
  const base = String(rawName ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/[\u0000-\u001f<>:"|?*]/g, '_')
    .trim();

  const name = base || fallback;
  if (name.length <= 120) return name;
  const ext = path.extname(name);
  return `${name.slice(0, 120 - ext.length)}${ext}`;
}

function decodeAttachment(attachment, name) {
  const raw = String(attachment?.data ?? '')
    .replace(/^data:[^,]*,/, '')
    .replace(/\s+/g, '');

  if (!raw) throw badRequest(`вложение «${name}» пустое`);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 === 1) {
    throw badRequest(`вложение «${name}» содержит некорректные данные`);
  }

  const buffer = Buffer.from(raw, 'base64');
  if (buffer.length === 0) throw badRequest(`вложение «${name}» пустое`);
  return buffer;
}

function detectImageMime(buffer) {
  if (buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.length >= 6) {
    const magic = buffer.toString('latin1', 0, 6);
    if (magic === 'GIF87a' || magic === 'GIF89a') return 'image/gif';
  }
  if (buffer.length >= 12
    && buffer.toString('latin1', 0, 4) === 'RIFF'
    && buffer.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function cacheGet(key) {
  const value = documentCache.get(key);
  if (!value) return null;
  documentCache.delete(key);
  documentCache.set(key, value);
  return value;
}

function cacheSet(key, value) {
  documentCache.set(key, value);
  while (documentCache.size > DOCUMENT_CACHE_LIMIT) {
    documentCache.delete(documentCache.keys().next().value);
  }
}

async function documentText(buffer, name, maxChars) {
  const key = `${createHash('sha256').update(buffer).digest('hex')}:${maxChars}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const extracted = await extractDocumentText(buffer, name);
  let text = extracted.text;
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars).trimEnd()}\n\n[… текст сокращён до ${maxChars} символов]`;
  }

  const result = { text, format: extracted.format };
  cacheSet(key, result);
  return result;
}

export async function buildChatMessages(rawMessages, { maxDocumentChars = MAX_DOCUMENT_CHARS } = {}) {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    throw badRequest('Нет сообщений для отправки.');
  }
  if (rawMessages.length > MAX_CHAT_MESSAGES) {
    throw badRequest(`Слишком длинная история чата: максимум ${MAX_CHAT_MESSAGES} сообщений. Начните новый чат.`);
  }

  const messages = [{ role: 'system', content: CHAT_SYSTEM_PROMPT }];
  let totalText = 0;
  let totalBytes = 0;
  let imageCount = 0;
  let documentCount = 0;

  for (const [index, raw] of rawMessages.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw badRequest(`Сообщение №${index + 1} имеет неверный формат.`);
    }

    const role = raw.role;
    if (role !== 'user' && role !== 'assistant') {
      throw badRequest(`Сообщение №${index + 1}: недопустимая роль «${String(role)}».`);
    }

    const content = typeof raw.content === 'string' ? raw.content : '';
    if (content.length > MAX_MESSAGE_CHARS) {
      throw badRequest(`Сообщение №${index + 1} слишком длинное (максимум ${MAX_MESSAGE_CHARS} символов).`);
    }

    const attachments = raw.attachments == null ? [] : raw.attachments;
    if (!Array.isArray(attachments)) {
      throw badRequest(`Сообщение №${index + 1}: вложения должны быть массивом.`);
    }
    if (role === 'assistant' && attachments.length > 0) {
      throw badRequest('Вложения можно прикреплять только к сообщениям пользователя.');
    }

    const images = [];
    const documents = [];

    for (const attachment of attachments) {
      if (!attachment || typeof attachment !== 'object') {
        throw badRequest('Вложение имеет неверный формат.');
      }

      const name = displayName(attachment.name, `вложение-${index + 1}`);
      const mime = String(attachment.mime ?? '').toLowerCase().split(';')[0].trim();
      const ext = path.extname(name).toLowerCase();
      const looksLikeImage = attachment.kind === 'image'
        || mime.startsWith('image/')
        || IMAGE_EXTENSIONS.has(ext);

      const buffer = decodeAttachment(attachment, name);
      totalBytes += buffer.length;
      if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
        throw badRequest(
          `Слишком большой общий размер вложений (максимум ${Math.round(MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024)} МБ).`,
          413,
        );
      }

      if (looksLikeImage) {
        if (buffer.length > MAX_IMAGE_BYTES) {
          throw badRequest(
            `Изображение «${name}» слишком большое (максимум ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} МБ).`,
            413,
          );
        }
        if (imageCount >= MAX_IMAGES) {
          throw badRequest(`Слишком много изображений: максимум ${MAX_IMAGES} на один запрос.`);
        }

        const detected = detectImageMime(buffer);
        if (!detected) {
          throw badRequest(`вложение «${name}» не является изображением PNG, JPEG, WebP или GIF`);
        }

        imageCount += 1;
        images.push(`data:${detected};base64,${buffer.toString('base64')}`);
      } else {
        if (buffer.length > MAX_DOCUMENT_BYTES) {
          throw badRequest(
            `Документ «${name}» слишком большой (максимум ${Math.round(MAX_DOCUMENT_BYTES / 1024 / 1024)} МБ).`,
            413,
          );
        }
        if (documentCount >= MAX_DOCUMENTS) {
          throw badRequest(`Слишком много документов: максимум ${MAX_DOCUMENTS} на один запрос.`);
        }

        let extracted;
        try {
          extracted = await documentText(buffer, name, maxDocumentChars);
        } catch (error) {
          throw badRequest(`Не удалось прочитать документ «${name}»: ${error.message}`);
        }

        documentCount += 1;
        documents.push({ name, ...extracted });
      }
    }

    let text = content.trim();
    if (documents.length > 0) {
      const fragments = documents.map((document) => (
        `--- Документ «${document.name}» ---\n${document.text}`
      ));
      text = [text, ...fragments].filter(Boolean).join('\n\n');
    }

    totalText += text.length;
    if (totalText > MAX_TOTAL_TEXT_CHARS) {
      throw badRequest(
        `Слишком много текста в запросе (максимум ${MAX_TOTAL_TEXT_CHARS} символов). `
        + 'Начните новый чат или приложите документ меньшего размера.',
      );
    }

    if (images.length > 0) {
      const parts = [{
        type: 'text',
        text: text || 'Проанализируй прикреплённое изображение.',
      }];
      for (const url of images) {
        parts.push({ type: 'image_url', image_url: { url } });
      }
      messages.push({ role, content: parts });
    } else {
      if (!text) {
        throw badRequest(role === 'user' ? 'Сообщение пустое.' : 'Ответ ассистента пустой.');
      }
      messages.push({ role, content: text });
    }
  }

  if (messages[messages.length - 1].role !== 'user') {
    throw badRequest('Последнее сообщение должно быть от пользователя.');
  }

  return {
    messages,
    stats: { images: imageCount, documents: documentCount, bytes: totalBytes },
  };
}
