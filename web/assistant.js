// Вкладка «ИИ помощник»: чат с моделью, изображения и документы.

(() => {
  const panel = document.getElementById('panel-assistant');
  if (!panel) return;

  const messagesEl = document.getElementById('assistant-messages');
  const emptyEl = document.getElementById('assistant-empty');
  const input = document.getElementById('assistant-input');
  const sendButton = document.getElementById('assistant-send');
  const attachButton = document.getElementById('assistant-attach');
  const fileInput = document.getElementById('assistant-file');
  const pendingEl = document.getElementById('assistant-pending');
  const statusEl = document.getElementById('assistant-status');
  const modelEl = document.getElementById('assistant-model');
  const newButton = document.getElementById('assistant-new');
  const bottomDock = document.getElementById('bottom-dock');

  const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';

  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
  const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 30 * 1024 * 1024;
  const MAX_FILES = 6;
  const MAX_MESSAGE_CHARS = 20_000;
  const MAX_PAYLOAD_MESSAGES = 39;
  const MAX_PAYLOAD_TEXT_CHARS = 200_000;

  const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
  const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
  const DOCUMENT_EXTENSIONS = new Set([
    '.pdf', '.docx', '.txt', '.md', '.markdown', '.csv', '.tsv',
    '.json', '.log', '.xml', '.yaml', '.yml', '.tex',
  ]);

  const state = {
    messages: [],
    pending: [],
    busy: false,
    requestId: 0,
    abort: null,
    statusChecked: false,
  };

  let attachmentSeq = 0;
  let dragDepth = 0;

  function nextAttachmentId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    attachmentSeq += 1;
    return `attachment-${attachmentSeq}`;
  }

  function extensionOf(name) {
    const value = String(name ?? '');
    const index = value.lastIndexOf('.');
    return index >= 0 ? value.slice(index).toLowerCase() : '';
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} Б`;
    if (bytes < 1024 * 1024) {
      const kb = bytes / 1024;
      return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} КБ`;
    }
    return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
  }

  function setStatus(message, kind = '') {
    statusEl.textContent = message;
    statusEl.className = 'assistant__status';
    if (kind) statusEl.classList.add(`is-${kind}`);
    statusEl.title = message;
  }

  function setModel(name, mode = '') {
    if (!name) {
      modelEl.hidden = true;
      modelEl.textContent = '';
      return;
    }
    modelEl.hidden = false;
    modelEl.textContent = mode === 'mock' ? 'mock-режим' : name;
    modelEl.title = mode === 'mock'
      ? 'Mock-режим: настоящие ответы ИИ отключены'
      : `Модель: ${name}`;
  }

  function updateSendState() {
    if (!isHttp) {
      sendButton.disabled = true;
      return;
    }
    sendButton.disabled = state.busy
      || (input.value.trim() === '' && state.pending.length === 0);
  }

  function setBusy(busy) {
    state.busy = busy;
    attachButton.disabled = busy || !isHttp;
    sendButton.textContent = busy ? 'Ждём ответ…' : 'Отправить';
    updateSendState();
  }

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  }

  function scrollToBottom() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function fileKind(file) {
    const mime = String(file.type ?? '').toLowerCase();
    const ext = extensionOf(file.name);
    if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) return 'image';
    return 'document';
  }

  function validateFile(file) {
    const kind = fileKind(file);
    const mime = String(file.type ?? '').toLowerCase();
    const ext = extensionOf(file.name);

    if (file.size === 0) throw new Error('файл пустой');

    if (kind === 'image') {
      if (!IMAGE_MIME.has(mime) && !IMAGE_EXTENSIONS.has(ext)) {
        throw new Error('поддерживаются изображения PNG, JPEG, WebP и GIF');
      }
      if (file.size > MAX_IMAGE_BYTES) {
        throw new Error(`изображение больше ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} МБ`);
      }
    } else {
      if (!DOCUMENT_EXTENSIONS.has(ext)) {
        throw new Error('поддерживаются PDF, DOCX, TXT, MD, CSV, JSON и другие текстовые файлы');
      }
      if (file.size > MAX_DOCUMENT_BYTES) {
        throw new Error(`документ больше ${Math.round(MAX_DOCUMENT_BYTES / 1024 / 1024)} МБ`);
      }
    }

    return kind;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('не удалось прочитать файл'));
      reader.readAsDataURL(file);
    });
  }

  function defaultMime(file, kind) {
    const mime = String(file.type ?? '').toLowerCase();
    if (mime) return mime;

    const ext = extensionOf(file.name);
    if (ext === '.png') return 'image/png';
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.gif') return 'image/gif';
    if (ext === '.pdf') return 'application/pdf';
    return kind === 'image' ? 'image/*' : 'application/octet-stream';
  }

  async function addFiles(fileList) {
    const files = Array.from(fileList ?? []);
    if (files.length === 0) return;

    const errors = [];
    let total = state.pending.reduce((sum, item) => sum + item.size, 0);

    for (const file of files) {
      if (state.pending.length >= MAX_FILES) {
        errors.push(`Можно прикрепить не более ${MAX_FILES} файлов.`);
        break;
      }

      try {
        const kind = validateFile(file);
        if (total + file.size > MAX_TOTAL_BYTES) {
          throw new Error(`общий размер вложений больше ${Math.round(MAX_TOTAL_BYTES / 1024 / 1024)} МБ`);
        }

        const dataUrl = await readFileAsDataUrl(file);
        const comma = dataUrl.indexOf(',');
        if (comma < 0) throw new Error('не удалось прочитать файл');

        total += file.size;
        state.pending.push({
          id: nextAttachmentId(),
          name: file.name,
          mime: defaultMime(file, kind),
          kind,
          size: file.size,
          data: dataUrl.slice(comma + 1),
          dataUrl: kind === 'image' ? dataUrl : '',
        });
      } catch (error) {
        errors.push(`«${file.name}»: ${error.message}`);
      }
    }

    renderPending();
    updateSendState();

    if (errors.length > 0) {
      setStatus(errors.join(' '), 'error');
    } else {
      setStatus('');
    }
  }

  function makeFileIcon(name) {
    const ext = extensionOf(name).replace('.', '').toUpperCase();
    const label = ext ? ext.slice(0, 4) : 'FILE';
    const icon = document.createElement('span');
    icon.className = 'attachment-icon';
    icon.textContent = label;
    return icon;
  }

  function renderPending() {
    pendingEl.replaceChildren();
    pendingEl.hidden = state.pending.length === 0;

    for (const item of state.pending) {
      const chip = document.createElement('div');
      chip.className = `attachment-chip attachment-chip--${item.kind}`;

      if (item.kind === 'image' && item.dataUrl) {
        const image = document.createElement('img');
        image.className = 'attachment-chip__thumb';
        image.src = item.dataUrl;
        image.alt = '';
        chip.appendChild(image);
      } else {
        chip.appendChild(makeFileIcon(item.name));
      }

      const text = document.createElement('span');
      text.className = 'attachment-chip__text';

      const name = document.createElement('span');
      name.className = 'attachment-chip__name';
      name.textContent = item.name;

      const meta = document.createElement('span');
      meta.className = 'attachment-chip__meta';
      meta.textContent = formatBytes(item.size);

      text.append(name, meta);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'attachment-chip__remove';
      remove.setAttribute('aria-label', `Убрать «${item.name}»`);
      remove.title = 'Убрать';
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        state.pending = state.pending.filter((entry) => entry.id !== item.id);
        renderPending();
        updateSendState();
        input.focus();
      });

      chip.append(text, remove);
      pendingEl.appendChild(chip);
    }
  }

  function renderMessageAttachments(attachments) {
    const list = document.createElement('div');
    list.className = 'chat-message__attachments';

    for (const attachment of attachments) {
      if (attachment.kind === 'image') {
        const figure = document.createElement('figure');
        figure.className = 'chat-attachment chat-attachment--image';

        const image = document.createElement('img');
        image.src = attachment.dataUrl || `data:${attachment.mime};base64,${attachment.data}`;
        image.alt = attachment.name;
        image.loading = 'lazy';

        const caption = document.createElement('figcaption');
        caption.textContent = attachment.name;

        figure.append(image, caption);
        list.appendChild(figure);
      } else {
        const chip = document.createElement('div');
        chip.className = 'chat-attachment chat-attachment--document';
        chip.appendChild(makeFileIcon(attachment.name));

        const text = document.createElement('span');
        text.className = 'chat-attachment__text';

        const name = document.createElement('span');
        name.className = 'chat-attachment__name';
        name.textContent = attachment.name;

        const meta = document.createElement('span');
        meta.className = 'chat-attachment__meta';
        meta.textContent = formatBytes(attachment.size ?? 0);

        text.append(name, meta);
        chip.appendChild(text);
        list.appendChild(chip);
      }
    }

    return list;
  }

  function appendMessage(message) {
    const article = document.createElement('article');
    article.className = `chat-message chat-message--${message.role}`;
    if (message.error) article.classList.add('chat-message--error');

    const bubble = document.createElement('div');
    bubble.className = 'chat-message__bubble';

    const role = document.createElement('div');
    role.className = 'chat-message__role';
    role.textContent = message.role === 'user' ? 'Вы' : (message.error ? 'Ошибка' : 'ИИ');
    bubble.appendChild(role);

    if (message.content) {
      const text = document.createElement('div');
      text.className = 'chat-message__text';
      text.textContent = message.content;
      bubble.appendChild(text);
    }

    if (message.attachments?.length) {
      bubble.appendChild(renderMessageAttachments(message.attachments));
    }

    article.appendChild(bubble);
    messagesEl.appendChild(article);
    emptyEl.hidden = true;
    scrollToBottom();
    return article;
  }

  function showTyping() {
    const article = document.createElement('article');
    article.className = 'chat-message chat-message--assistant chat-message--typing';

    const bubble = document.createElement('div');
    bubble.className = 'chat-message__bubble';

    const role = document.createElement('div');
    role.className = 'chat-message__role';
    role.textContent = 'ИИ';

    const dots = document.createElement('div');
    dots.className = 'typing-dots';
    dots.setAttribute('aria-label', 'ИИ печатает');
    for (let index = 0; index < 3; index++) {
      const dot = document.createElement('span');
      dot.className = 'typing-dots__dot';
      dots.appendChild(dot);
    }

    bubble.append(role, dots);
    article.appendChild(bubble);
    messagesEl.appendChild(article);
    scrollToBottom();
    return article;
  }

  function payloadAttachment(attachment) {
    return {
      name: attachment.name,
      mime: attachment.mime,
      kind: attachment.kind,
      data: attachment.data,
    };
  }

  function buildPayload() {
    const usable = state.messages.filter((message) => !message.error);
    const picked = [];
    let bytes = 0;
    let images = 0;
    let documents = 0;
    let chars = 0;

    for (let index = usable.length - 1; index >= 0; index--) {
      const message = usable[index];
      const attachments = message.attachments ?? [];

      let messageBytes = 0;
      let messageImages = 0;
      let messageDocuments = 0;
      for (const attachment of attachments) {
        messageBytes += Math.ceil((attachment.data.length * 3) / 4);
        if (attachment.kind === 'image') messageImages += 1;
        else messageDocuments += 1;
      }

      if (picked.length > 0) {
        if (picked.length >= MAX_PAYLOAD_MESSAGES) break;
        if (bytes + messageBytes > MAX_TOTAL_BYTES) break;
        if (images + messageImages > 8 || documents + messageDocuments > 4) break;
        if (chars + message.content.length > MAX_PAYLOAD_TEXT_CHARS) break;
      }

      picked.push(message);
      bytes += messageBytes;
      images += messageImages;
      documents += messageDocuments;
      chars += message.content.length;
    }

    picked.reverse();

    // История должна начинаться с вопроса пользователя.
    while (picked.length > 0 && picked[0].role !== 'user') picked.shift();
    while (picked.length > 0 && picked[picked.length - 1].role !== 'user') picked.pop();

    return picked.map((message) => {
      const result = { role: message.role, content: message.content };
      if (message.attachments?.length) {
        result.attachments = message.attachments.map(payloadAttachment);
      }
      return result;
    });
  }

  async function refreshApiStatus() {
    if (!isHttp) return;

    try {
      const response = await fetch('/api/ai-status', { headers: { Accept: 'application/json' } });

      if (response.status === 404) {
        setStatus('Сервер запущен со старой версией — перезапустите его (npm run web).', 'error');
        return;
      }

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || `сервер ответил HTTP ${response.status}`);
      }

      if (data.mode === 'mock') {
        setModel('mock', 'mock');
        setStatus('Mock-режим: ответы ИИ отключены. Задайте AI_API_KEY и AI_MODEL в .env и перезапустите сервер.', 'warning');
      } else {
        setModel(data.model, data.mode);
        if (!data.ok) {
          setStatus(`API-ключ не работает: ${data.error || 'неизвестная причина'}`, 'error');
        }
      }
    } catch (error) {
      setStatus(`Не удалось проверить API-ключ: ${error.message}`, 'error');
    }
  }

  async function sendMessage() {
    if (state.busy) return;

    if (!isHttp) {
      applyOfflineState();
      return;
    }

    const text = input.value.trim();
    if (!text && state.pending.length === 0) return;

    if (text.length > MAX_MESSAGE_CHARS) {
      setStatus(`Сообщение слишком длинное (максимум ${MAX_MESSAGE_CHARS} символов).`, 'error');
      return;
    }

    const message = {
      role: 'user',
      content: text,
      attachments: state.pending.slice(),
    };

    state.messages.push(message);
    state.pending = [];
    input.value = '';
    input.style.height = 'auto';
    renderPending();
    appendMessage(message);
    setStatus('');

    const requestId = ++state.requestId;
    const controller = new AbortController();
    state.abort = controller;
    setBusy(true);
    const typing = showTyping();

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ messages: buildPayload() }),
        signal: controller.signal,
      });

      let data = null;
      try {
        data = await response.json();
      } catch {
        // ответ не JSON — покажем только код
      }

      if (!response.ok) {
        throw new Error(data?.error || `сервер ответил HTTP ${response.status}`);
      }
      if (state.requestId !== requestId) return;

      const reply = String(data?.reply ?? '').trim();
      if (!reply) throw new Error('модель вернула пустой ответ');

      const assistant = { role: 'assistant', content: reply };
      state.messages.push(assistant);
      appendMessage(assistant);
      setStatus('');

      if (data.model) setModel(data.model, data.mode);
    } catch (error) {
      if (error.name === 'AbortError' || state.requestId !== requestId) return;

      const reason = String(error.message ?? error);
      const errorText = /^(Не удалось|Ошибка|API-ключ)/.test(reason)
        ? reason
        : `Не удалось получить ответ: ${reason}`;
      const assistant = { role: 'assistant', content: errorText, error: true };
      state.messages.push(assistant);
      appendMessage(assistant);
      setStatus(errorText, 'error');
    } finally {
      typing.remove();
      if (state.requestId === requestId) {
        state.abort = null;
        setBusy(false);
        updateSendState();
      }
      scrollToBottom();
    }
  }

  function resetChat() {
    state.requestId += 1;
    if (state.abort) {
      state.abort.abort();
      state.abort = null;
    }

    state.messages = [];
    state.pending = [];

    for (const element of Array.from(messagesEl.querySelectorAll('.chat-message'))) {
      element.remove();
    }
    emptyEl.hidden = false;

    input.value = '';
    input.style.height = 'auto';
    renderPending();
    setBusy(false);

    if (isHttp) {
      setStatus('');
    } else {
      applyOfflineState();
    }

    if (isHttp) input.focus();
  }

  function applyOfflineState() {
    input.disabled = true;
    attachButton.disabled = true;
    sendButton.disabled = true;
    input.placeholder = 'Чат доступен при запуске через сервер: npm run web';

    for (const button of panel.querySelectorAll('.assistant__example')) {
      button.disabled = true;
    }

    setModel('офлайн');
    setStatus('Чат доступен при запуске через сервер: npm run web', 'error');
  }

  function hasFiles(event) {
    return Array.from(event.dataTransfer?.types ?? []).includes('Files');
  }

  function onTabChange(event) {
    const active = event?.detail?.tabID === 'tab-assistant';
    if (bottomDock) bottomDock.hidden = active;
    if (!active) return;

    if (!state.statusChecked) {
      state.statusChecked = true;
      refreshApiStatus();
    }

    if (!isHttp) {
      applyOfflineState();
    } else {
      updateSendState();
      // После переключения вкладки поле готово к вводу.
      window.setTimeout(() => input.focus(), 0);
    }
  }

  document.addEventListener('app:tabchange', onTabChange);

  sendButton.addEventListener('click', sendMessage);

  input.addEventListener('input', () => {
    autoGrow();
    updateSendState();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendMessage();
    }
  });

  attachButton.addEventListener('click', () => {
    if (!isHttp) {
      applyOfflineState();
      return;
    }
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = '';
    if (files.length > 0) addFiles(files);
  });

  newButton.addEventListener('click', resetChat);

  for (const button of panel.querySelectorAll('.assistant__example')) {
    button.addEventListener('click', () => {
      if (!isHttp) return;
      input.value = button.dataset.prompt ?? button.textContent ?? '';
      autoGrow();
      updateSendState();
      input.focus();
    });
  }

  panel.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    panel.classList.add('is-dragover');
  });

  panel.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });

  panel.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) panel.classList.remove('is-dragover');
  });

  panel.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    panel.classList.remove('is-dragover');

    if (!isHttp) {
      applyOfflineState();
      return;
    }
    addFiles(event.dataTransfer.files);
  });

  if (!isHttp) {
    applyOfflineState();
  } else {
    updateSendState();
  }
})();
