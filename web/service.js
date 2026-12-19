// Маленькая панель «Сервис» справа сверху: путь к файлу .env с API-ключом
// и очистка базы данных задач. Панель открывается поверх страницы.

(() => {
  const toggle = document.getElementById('service-toggle');
  const panel = document.getElementById('service-panel');
  if (!toggle || !panel) return;

  const closeButton = document.getElementById('service-close');
  const envPathEl = document.getElementById('service-env-path');
  const envStatusEl = document.getElementById('service-env-status');
  const copyButton = document.getElementById('service-copy');
  const revealButton = document.getElementById('service-reveal');
  const countEl = document.getElementById('service-problem-count');
  const dbPathEl = document.getElementById('service-db-path');
  const clearButton = document.getElementById('service-clear');
  const confirmEl = document.getElementById('service-confirm');
  const confirmButton = document.getElementById('service-clear-confirm');
  const cancelButton = document.getElementById('service-clear-cancel');
  const clearStatusEl = document.getElementById('service-clear-status');

  const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';
  const state = {
    open: false,
    settings: null,
    loading: false,
    clearing: false,
    revealing: false,
  };

  function setStatus(element, text, kind = '') {
    element.textContent = text;
    element.classList.toggle('is-ok', kind === 'ok');
    element.classList.toggle('is-warning', kind === 'warning');
    element.classList.toggle('is-error', kind === 'error');
  }

  function setEnabled(enabled) {
    copyButton.disabled = !enabled;
    revealButton.disabled = !enabled;
    clearButton.disabled = !enabled;
  }

  function renderSettings(data) {
    state.settings = data;

    envPathEl.textContent = data.envPath || '.env';
    envPathEl.title = data.envPath || '';
    countEl.textContent = String(Number(data.problemCount) || 0);
    dbPathEl.textContent = data.dbPath || '';
    dbPathEl.title = data.dbPath || '';

    if (!data.envExists) {
      setStatus(envStatusEl, 'Файл .env не найден — создайте его в папке проекта.', 'warning');
    } else if (data.apiKeySet) {
      const model = data.model ? ` · модель ${data.model}` : '';
      setStatus(envStatusEl, `Ключ задан${model}`, 'ok');
    } else {
      setStatus(envStatusEl, 'Ключ не задан — добавьте AI_API_KEY и AI_MODEL.', 'warning');
    }

    setEnabled(true);
  }

  function renderOffline() {
    envPathEl.textContent = '.env в папке проекта';
    envPathEl.title = '';
    setStatus(envStatusEl, 'Доступно при запуске через сервер: npm run web', 'warning');
    countEl.textContent = String(window.archiveState?.problemCount?.() ?? 0);
    dbPathEl.textContent = '';
    setEnabled(false);
  }

  async function loadSettings() {
    if (!isHttp) {
      renderOffline();
      return;
    }

    state.loading = true;
    setEnabled(false);
    setStatus(envStatusEl, 'Загружаем настройки…');

    try {
      const response = await fetch('/api/settings', { headers: { Accept: 'application/json' } });
      let data = null;
      try {
        data = await response.json();
      } catch {
        // ответ не JSON — покажем код состояния
      }

      if (!response.ok || !data?.ok) {
        if (response.status === 404) {
          throw new Error('Сервер запущен со старой версией — перезапустите его (npm run web).');
        }
        throw new Error(data?.error || `сервер ответил HTTP ${response.status}`);
      }

      renderSettings(data);
    } catch (error) {
      setStatus(envStatusEl, `Не удалось получить настройки: ${error.message}`, 'error');
      setEnabled(false);
    } finally {
      state.loading = false;
    }
  }

  function setOpen(next) {
    state.open = next;
    panel.hidden = !next;
    toggle.setAttribute('aria-expanded', String(next));
    toggle.classList.toggle('is-open', next);

    if (next) {
      loadSettings();
      closeButton.focus({ preventScroll: true });
    } else {
      toggle.focus({ preventScroll: true });
    }
  }

  function hideConfirm() {
    confirmEl.hidden = true;
    clearButton.hidden = false;
    confirmButton.disabled = false;
    cancelButton.disabled = false;
  }

  async function copyPath() {
    const value = state.settings?.envPath;
    if (!value) return;

    let copied = false;

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch {
      // браузер может запретить доступ к буферу — пробуем запасной способ
    }

    if (!copied) {
      try {
        const area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        copied = document.execCommand('copy');
        area.remove();
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setStatus(envStatusEl, 'Путь скопирован.', 'ok');
      return;
    }

    // Если буфер недоступен, выделяем путь: останется нажать Ctrl+C.
    const range = document.createRange();
    range.selectNodeContents(envPathEl);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    setStatus(
      envStatusEl,
      'Не удалось скопировать автоматически — путь выделен, нажмите Ctrl+C.',
      'warning',
    );
  }

  async function revealEnv() {
    if (state.revealing || !isHttp) return;

    state.revealing = true;
    revealButton.disabled = true;

    try {
      const response = await fetch('/api/reveal-env', {
        method: 'POST',
        headers: { Accept: 'application/json' },
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        // ответ не JSON — покажем код состояния
      }

      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || `сервер ответил HTTP ${response.status}`);
      }

      setStatus(
        envStatusEl,
        data.envExists ? 'Файл .env выделен в проводнике.' : 'Открыта папка проекта — создайте в ней файл .env.',
        'ok',
      );
    } catch (error) {
      setStatus(envStatusEl, `Не удалось открыть папку: ${error.message}`, 'error');
    } finally {
      state.revealing = false;
      revealButton.disabled = false;
    }
  }

  async function clearDatabase() {
    if (state.clearing || !isHttp) return;

    state.clearing = true;
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    setStatus(clearStatusEl, 'Очищаем базу…');

    try {
      const response = await fetch('/api/clear', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ confirm: 'clear' }),
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        // ответ не JSON — покажем код состояния
      }

      if (!response.ok || !data?.ok) {
        if (response.status === 404) {
          throw new Error('сервер запущен со старой версией — перезапустите его (npm run web)');
        }
        throw new Error(data?.error || `сервер ответил HTTP ${response.status}`);
      }

      const tasks = Number(data.removed?.problems) || 0;
      const documents = Number(data.removed?.documents) || 0;
      const images = Number(data.imagesRemoved) || 0;

      countEl.textContent = '0';
      hideConfirm();
      setStatus(
        clearStatusEl,
        `База очищена: задач — ${tasks}, документов — ${documents}, изображений — ${images}.`,
        'ok',
      );

      // Перечитываем архив, чтобы таблица, фильтры и счётчик обновились.
      window.archiveState?.reload?.();
      loadSettings();
    } catch (error) {
      confirmButton.disabled = false;
      cancelButton.disabled = false;
      setStatus(clearStatusEl, `Не удалось очистить базу: ${error.message}`, 'error');
    } finally {
      state.clearing = false;
    }
  }

  toggle.addEventListener('click', () => setOpen(!state.open));
  closeButton.addEventListener('click', () => setOpen(false));

  copyButton.addEventListener('click', copyPath);
  revealButton.addEventListener('click', revealEnv);

  clearButton.addEventListener('click', () => {
    setStatus(clearStatusEl, '');
    clearButton.hidden = true;
    confirmEl.hidden = false;
    confirmButton.focus({ preventScroll: true });
  });
  cancelButton.addEventListener('click', hideConfirm);
  confirmButton.addEventListener('click', clearDatabase);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.open) {
      setOpen(false);
    }
  });

  // Клик мимо панели закрывает её, но не мешает работе с остальной страницей.
  document.addEventListener('pointerdown', (event) => {
    if (!state.open) return;
    if (panel.contains(event.target) || toggle.contains(event.target)) return;
    setOpen(false);
  });
})();
