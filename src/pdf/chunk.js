// Нарезка документа на фрагменты для модели.
// Фрагмент не пересекает границу заголовка (чтобы категория была однозначной),
// а предыдущий хвост текста передаётся как контекст.

function pathKey(block) {
  return (block.path ?? []).join(' > ');
}

function splitLongText(text, limit) {
  const sentences = text.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? [text];
  const parts = [];
  let buffer = '';

  for (const sentence of sentences) {
    if (buffer && buffer.length + sentence.length > limit) {
      parts.push(buffer.trim());
      buffer = '';
    }
    buffer += sentence;
    if (buffer.length >= limit) {
      parts.push(buffer.trim());
      buffer = '';
    }
  }
  if (buffer.trim()) parts.push(buffer.trim());

  return parts.flatMap((part) => {
    if (part.length <= limit * 1.5) return [part];
    const words = part.split(' ');
    const chunks = [];
    let current = '';
    for (const word of words) {
      if (current && current.length + word.length + 1 > limit) {
        chunks.push(current);
        current = '';
      }
      current += (current ? ' ' : '') + word;
    }
    if (current) chunks.push(current);
    return chunks;
  });
}

function makeChunk(index, block, context) {
  return {
    index,
    pageFrom: block.page,
    pageTo: block.page,
    text: '',
    headingPath: [...(block.path ?? [])],
    contextBefore: context,
    lastBlock: block,
  };
}

export function buildChunks(blocks, { chunkChars = 3500, contextChars = 900 } = {}) {
  const usable = blocks.filter((block) => block.kind === 'text' && block.text.trim());
  const chunks = [];
  let current = null;

  const pushCurrent = () => {
    if (current && current.text.trim()) chunks.push(current);
    current = null;
  };

  for (const block of usable) {
    if (current && pathKey(current.lastBlock) !== pathKey(block)) pushCurrent();

    const pieces = block.text.length > chunkChars * 1.2
      ? splitLongText(block.text, chunkChars)
      : [block.text];

    for (const piece of pieces) {
      if (!current) {
        const context = chunks.length ? chunks[chunks.length - 1].text.slice(-contextChars) : '';
        current = makeChunk(chunks.length, block, context);
      } else if (current.text.length + piece.length + 2 > chunkChars) {
        pushCurrent();
        const context = chunks[chunks.length - 1].text.slice(-contextChars);
        current = makeChunk(chunks.length, block, context);
      }

      current.text += (current.text ? '\n\n' : '') + piece;
      current.pageTo = block.page;
      current.lastBlock = block;
    }
  }

  pushCurrent();
  return chunks;
}
