// Генератор типовых задач в архиве: новая задача по мотивам выбранных
// категорий и краткое/подробное решение по запросу.

(() => {
  const trigger = document.getElementById('generate-button');
  const dialog = document.getElementById('generator-dialog');
  if (!trigger || !dialog) return;

  const closeButton = document.getElementById('generator-close');
  const basisEl = document.getElementById('generator-basis');
  const noticeEl = document.getElementById('generator-notice');
  const loadingEl = document.getElementById('generator-loading');
  const dialogBody = document.getElementById('generator-body');
  const problemEl = document.getElementById('generator-problem');
  const statementEl = document.getElementById('generator-statement');
  const solutionEl = document.getElementById('generator-solution');
  const solutionTitleEl = document.getElementById('generator-solution-title');
  const solutionTextEl = document.getElementById('generator-solution-text');
  const footerEl = document.getElementById('generator-footer');
  const shortButton = document.getElementById('generator-short');
  const detailedButton = document.getElementById('generator-detailed');
  const moreButton = document.getElementById('generator-more');

  const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';
  const LABELS = { short: 'Краткое решение', detailed: 'Подробное решение' };

  const state = {
    problem: '',
    answer: '',
    category: '',
    solutions: { short: '', detailed: '' },
    activeSolution: null,
    requestId: 0,
    solutionRequestId: 0,
    abort: null,
    solutionAbort: null,
  };

  function plural(count, one, few, many) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  function setBasis(text) {
    basisEl.textContent = text;
  }

  function setPressed(mode) {
    for (const [key, button] of [['short', shortButton], ['detailed', detailedButton]]) {
      const active = key === mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  function clearNotice() {
    noticeEl.replaceChildren();
    noticeEl.hidden = true;
    noticeEl.classList.remove('is-warning');
  }

  function showNotice(message, { warning = false, retry = null } = {}) {
    noticeEl.replaceChildren();
    noticeEl.hidden = false;
    noticeEl.classList.toggle('is-warning', warning);

    const text = document.createElement('p');
    text.textContent = message;
    noticeEl.appendChild(text);

    if (retry) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'generator__retry';
      button.textContent = 'Повторить';
      button.addEventListener('click', retry);
      noticeEl.appendChild(button);
    }
  }

  function resetView() {
    state.problem = '';
    state.answer = '';
    state.category = '';
    state.solutions = { short: '', detailed: '' };
    state.activeSolution = null;

    clearNotice();
    loadingEl.hidden = true;
    problemEl.hidden = true;
    solutionEl.hidden = true;
    solutionEl.classList.remove('is-error');
    footerEl.hidden = true;
    statementEl.textContent = '';
    solutionTitleEl.textContent = '';
    solutionTextEl.textContent = '';
    setPressed(null);
    setBasis('На основе задач архива');
  }

  function showLoading(visible) {
    loadingEl.hidden = !visible;
  }

  function errorWithPrefix(message, prefix) {
    const value = String(message ?? '');
    return /^(Не удалось|Генерация|API-ключ|Сервер)/.test(value) ? value : `${prefix}: ${value}`;
  }

  function basisText(basis) {
    const count = Number(basis?.count) || 0;
    const total = Number(basis?.total) || count;
    const label = typeof basis?.label === 'string' ? basis.label.trim() : '';
    if (count === 0) return 'На основе задач архива';

    const countPart = total > count
      ? `${count} из ${total} ${plural(total, 'задачи', 'задач', 'задач')}`
      : `${count} ${plural(count, 'задачи', 'задач', 'задач')}`;

    return `На основе ${countPart}${label ? `: ${label}` : ''}`;
  }

  function renderSolution(mode, text, { error = false } = {}) {
    state.activeSolution = error ? null : mode;
    setPressed(error ? null : mode);

    solutionEl.hidden = false;
    solutionEl.classList.toggle('is-error', error);
    solutionTitleEl.textContent = LABELS[mode];
    solutionTextEl.textContent = text;
    solutionEl.scrollIntoView({ block: 'nearest' });
  }

  async function generate() {
    if (!isHttp) {
      resetView();
      setBasis('Генерация задач');
      showNotice('Генерация доступна при запуске через сервер: npm run web.', { warning: true });
      return;
    }

    const problemCount = window.archiveState?.problemCount?.();
    if (problemCount === 0) {
      resetView();
      setBasis('Генерация задач');
      showNotice('В архиве пока нет задач. Загрузите PDF или проверьте, что сервер запущен.', { warning: true });
      return;
    }

    resetView();
    showLoading(true);
    setBasis('Подбираем задачи из архива…');

    const requestId = ++state.requestId;
    state.solutionRequestId += 1;
    if (state.abort) state.abort.abort();
    if (state.solutionAbort) {
      state.solutionAbort.abort();
      state.solutionAbort = null;
    }

    const controller = new AbortController();
    state.abort = controller;

    const filters = window.archiveState?.selectedFilters?.() ?? {};

    try {
      const response = await fetch('/api/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(filters),
        signal: controller.signal,
      });

      let data = null;
      try {
        data = await response.json();
      } catch {
        // ответ не JSON — ниже покажем код состояния
      }

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('Сервер запущен со старой версией — перезапустите его (npm run web).');
        }
        throw new Error(data?.error || `сервер ответил HTTP ${response.status}`);
      }
      if (state.requestId !== requestId) return;

      if (!data?.problem || typeof data.problem.statement !== 'string' || !data.problem.statement.trim()) {
        throw new Error('сервер вернул пустую задачу');
      }

      state.problem = data.problem.statement.trim();
      state.answer = typeof data.problem.answer === 'string' ? data.problem.answer : '';
      state.category = typeof data.basis?.label === 'string' ? data.basis.label : '';

      showLoading(false);
      setBasis(basisText(data.basis));
      statementEl.textContent = state.problem;
      problemEl.hidden = false;
      footerEl.hidden = false;
      dialogBody.scrollTop = 0;
      setPressed(null);
      statementEl.focus({ preventScroll: true });
    } catch (error) {
      if (error.name === 'AbortError' || state.requestId !== requestId) return;

      showLoading(false);
      setBasis('На основе задач архива');
      showNotice(
        errorWithPrefix(error.message, 'Не удалось сгенерировать задачу'),
        { retry: generate },
      );
    } finally {
      if (state.requestId === requestId) state.abort = null;
    }
  }

  async function showSolution(mode) {
    if (!state.problem) return;

    // Повторное нажатие на открытое решение сворачивает его.
    if (state.activeSolution === mode && !solutionEl.hidden) {
      state.activeSolution = null;
      solutionEl.hidden = true;
      setPressed(null);
      return;
    }

    if (state.solutions[mode]) {
      renderSolution(mode, state.solutions[mode]);
      return;
    }

    const requestId = ++state.solutionRequestId;
    if (state.solutionAbort) state.solutionAbort.abort();
    const controller = new AbortController();
    state.solutionAbort = controller;

    state.activeSolution = mode;
    setPressed(mode);
    solutionEl.hidden = false;
    solutionEl.classList.remove('is-error');
    solutionTitleEl.textContent = LABELS[mode];
    solutionTextEl.textContent = 'Готовим решение…';
    shortButton.disabled = true;
    detailedButton.disabled = true;
    moreButton.disabled = true;

    try {
      const response = await fetch('/api/solve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          problem: state.problem,
          answer: state.answer || undefined,
          category: state.category || undefined,
          mode,
        }),
        signal: controller.signal,
      });

      let data = null;
      try {
        data = await response.json();
      } catch {
        // ответ не JSON — ниже покажем код состояния
      }

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('Сервер запущен со старой версией — перезапустите его (npm run web).');
        }
        throw new Error(data?.error || `сервер ответил HTTP ${response.status}`);
      }
      if (state.solutionRequestId !== requestId) return;

      const solution = String(data?.solution ?? '').trim();
      if (!solution) throw new Error('сервер вернул пустое решение');

      state.solutions[mode] = solution;
      renderSolution(mode, solution);
    } catch (error) {
      if (error.name === 'AbortError' || state.solutionRequestId !== requestId) return;
      renderSolution(
        mode,
        errorWithPrefix(error.message, 'Не удалось получить решение'),
        { error: true },
      );
    } finally {
      if (state.solutionRequestId === requestId) {
        shortButton.disabled = false;
        detailedButton.disabled = false;
        moreButton.disabled = false;
        state.solutionAbort = null;
      }
    }
  }

  function openDialog() {
    if (dialog.open) return;
    resetView();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    generate();
  }

  function closeDialog() {
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  trigger.addEventListener('click', openDialog);
  closeButton.addEventListener('click', closeDialog);
  moreButton.addEventListener('click', generate);
  shortButton.addEventListener('click', () => showSolution('short'));
  detailedButton.addEventListener('click', () => showSolution('detailed'));

  // Клик по затемнению вокруг окна закрывает его (внутренние клики
  // всплывают с другим target).
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeDialog();
  });

  dialog.addEventListener('close', () => {
    state.requestId += 1;
    state.solutionRequestId += 1;
    if (state.abort) {
      state.abort.abort();
      state.abort = null;
    }
    if (state.solutionAbort) {
      state.solutionAbort.abort();
      state.solutionAbort = null;
    }
  });
})();
