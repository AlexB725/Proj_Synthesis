// Веб-приложение: переключение вкладок и просмотр архива задач.

// ---------------------------------------------------------------------------
// Вкладки
// ---------------------------------------------------------------------------

const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));

function activate(tab, { focus = false } = {}) {
  for (const item of tabs) {
    const selected = item === tab;
    item.classList.toggle('is-active', selected);
    item.setAttribute('aria-selected', String(selected));
    item.tabIndex = selected ? 0 : -1;

    const panel = panels.find((node) => node.id === item.getAttribute('aria-controls'));
    if (panel) panel.hidden = !selected;
  }

  if (focus) tab.focus();

  document.dispatchEvent(new CustomEvent('app:tabchange', {
    detail: { tabID: tab.id },
  }));
}

tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => activate(tab));

  tab.addEventListener('keydown', (event) => {
    let next = null;

    if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
    else if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
    else if (event.key === 'Home') next = tabs[0];
    else if (event.key === 'End') next = tabs[tabs.length - 1];

    if (next) {
      event.preventDefault();
      activate(next, { focus: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Архив заданий
// ---------------------------------------------------------------------------

const resetFiltersButton = document.getElementById('reset-filters');
const problemCount = document.getElementById('problem-count');
const stateMessage = document.getElementById('state-message');
const tableWrap = document.getElementById('table-wrap');
const problemsBody = document.getElementById('problems-body');
const searchInput = document.getElementById('problem-search');
const uploadStatus = document.getElementById('upload-status');
const uploadFileInput = document.getElementById('upload-file');
const uploadButton = document.getElementById('upload-button');
const uploadOcr = document.getElementById('upload-ocr');

const archive = {
  problems: [],
  offline: false,
  imageBase: '',
  images: {},
};

let searchQuery = '';

const IMAGE_REF = /<\*([^*\n]+)\*>/g;

// ---------------------------------------------------------------------------
// Фильтры с выбором нескольких категорий
// ---------------------------------------------------------------------------

const multiSelects = [];

function closeAllPanels(except = null) {
  for (const filter of multiSelects) {
    if (filter !== except) filter.close();
  }
}

function createMultiSelect(root, { placeholder, onChange }) {
  const button = root.querySelector('.multiselect__button');
  const summary = root.querySelector('.multiselect__summary');
  const panel = root.querySelector('.multiselect__panel');
  const optionsEl = root.querySelector('.multiselect__options');
  const clearButton = root.querySelector('.multiselect__clear');

  const state = {
    root,
    button,
    summary,
    panel,
    optionsEl,
    clearButton,
    items: [],
    selected: new Set(),
  };

  function updateSummary() {
    const names = state.items
      .filter((item) => state.selected.has(item.id))
      .map((item) => item.name);

    if (names.length === 0) {
      summary.textContent = placeholder;
    } else if (names.length <= 2) {
      summary.textContent = names.join(', ');
    } else {
      summary.textContent = `${names[0]} + ещё ${names.length - 1}`;
    }
    summary.title = names.join(', ');
    summary.classList.toggle('is-placeholder', names.length === 0);
    button.disabled = state.items.length === 0;
    clearButton.disabled = state.selected.size === 0;
  }

  function renderOptions() {
    optionsEl.replaceChildren();

    if (state.items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'multiselect__empty';
      empty.textContent = 'Нет доступных категорий';
      optionsEl.appendChild(empty);
      return;
    }

    for (const item of state.items) {
      const label = document.createElement('label');
      label.className = 'multiselect__option';

      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = String(item.id);
      input.checked = state.selected.has(item.id);
      input.addEventListener('change', () => {
        if (input.checked) state.selected.add(item.id);
        else state.selected.delete(item.id);
        updateSummary();
        onChange();
      });

      const name = document.createElement('span');
      name.className = 'multiselect__option-name';
      name.textContent = item.name;

      const count = document.createElement('span');
      count.className = 'multiselect__option-count';
      count.textContent = String(item.count);

      label.append(input, name, count);
      optionsEl.appendChild(label);
    }
  }

  function open() {
    if (button.disabled) return;
    closeAllPanels(state);
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  }

  function close() {
    if (panel.hidden) return;
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  }

  button.addEventListener('click', () => {
    if (panel.hidden) open();
    else close();
  });

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.stopPropagation();
      close();
      button.focus();
    }
  });

  clearButton.addEventListener('click', () => {
    if (state.selected.size === 0) return;
    state.selected.clear();
    for (const input of optionsEl.querySelectorAll('input[type="checkbox"]')) {
      input.checked = false;
    }
    updateSummary();
    onChange();
  });

  state.setItems = (items) => {
    state.items = items;
    const available = new Set(items.map((item) => item.id));
    for (const id of [...state.selected]) {
      if (!available.has(id)) state.selected.delete(id);
    }
    renderOptions();
    updateSummary();
  };
  state.close = close;

  multiSelects.push(state);
  return state;
}

function groupItems(problems, idField, nameField) {
  const grouped = new Map();
  for (const problem of problems) {
    const id = problem[idField];
    if (id == null) continue;

    let entry = grouped.get(id);
    if (!entry) {
      entry = { id, name: problem[nameField], count: 0 };
      grouped.set(id, entry);
    }
    entry.count += 1;
  }
  return [...grouped.values()];
}

const sectionFilter = createMultiSelect(document.getElementById('filter-section'), {
  placeholder: 'Все разделы',
  onChange: () => {
    updateTopicOptions();
    updateSubtopicOptions();
    refreshArchive();
  },
});

const topicFilter = createMultiSelect(document.getElementById('filter-topic'), {
  placeholder: 'Все темы',
  onChange: () => {
    updateSubtopicOptions();
    refreshArchive();
  },
});

const subtopicFilter = createMultiSelect(document.getElementById('filter-subtopic'), {
  placeholder: 'Все подтемы',
  onChange: () => {
    refreshArchive();
  },
});

document.addEventListener('click', (event) => {
  for (const filter of multiSelects) {
    if (!filter.root.contains(event.target)) filter.close();
  }
});

function problemsBySections() {
  return archive.problems.filter((problem) => (
    sectionFilter.selected.size === 0 || sectionFilter.selected.has(problem.section_id)
  ));
}

function problemsBySectionsAndTopics() {
  return problemsBySections().filter((problem) => (
    topicFilter.selected.size === 0 || topicFilter.selected.has(problem.topic_id)
  ));
}

function updateSectionOptions() {
  sectionFilter.setItems(groupItems(archive.problems, 'section_id', 'section'));
}

function updateTopicOptions() {
  topicFilter.setItems(groupItems(problemsBySections(), 'topic_id', 'topic'));
}

function updateSubtopicOptions() {
  subtopicFilter.setItems(groupItems(problemsBySectionsAndTopics(), 'subtopic_id', 'subtopic'));
}

function updateAllFilters() {
  updateSectionOptions();
  updateTopicOptions();
  updateSubtopicOptions();
}

function hasActiveFilters() {
  return sectionFilter.selected.size > 0
    || topicFilter.selected.size > 0
    || subtopicFilter.selected.size > 0
    || searchQuery.trim() !== '';
}

function updateResetButton() {
  resetFiltersButton.hidden = !hasActiveFilters();
}

function getSearchTokens() {
  return searchQuery.trim().toLocaleLowerCase('ru').split(/\s+/).filter(Boolean);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getFilteredProblems() {
  const tokens = getSearchTokens();

  return archive.problems.filter((problem) => {
    if (sectionFilter.selected.size > 0 && !sectionFilter.selected.has(problem.section_id)) return false;
    if (topicFilter.selected.size > 0 && !topicFilter.selected.has(problem.topic_id)) return false;
    if (subtopicFilter.selected.size > 0 && !subtopicFilter.selected.has(problem.subtopic_id)) return false;

    if (tokens.length > 0) {
      // Адреса картинок <*...*> в поиске не участвуют — ищем по тексту условия.
      const text = String(problem.statement ?? '')
        .replace(/<\*[^*\n]+\*>/g, ' ')
        .toLocaleLowerCase('ru');
      if (!tokens.every((token) => text.includes(token))) return false;
    }

    return true;
  });
}

// ---------------------------------------------------------------------------
// Изображения в условии
// ---------------------------------------------------------------------------

// При открытии через сервер картинки отдаёт /api/image. При открытии файла
// (file:// или предпросмотр) берём data URL из снимка, а если его нет —
// относительный путь к папке базы.
function resolveImageUrl(ref) {
  if (archive.offline) {
    if (Object.prototype.hasOwnProperty.call(archive.images, ref)) {
      return archive.images[ref];
    }
    const base = archive.imageBase && !archive.imageBase.endsWith('/')
      ? `${archive.imageBase}/`
      : archive.imageBase;
    const encodedRef = String(ref)
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `${base}${encodedRef}`;
  }
  return `/api/image?path=${encodeURIComponent(ref)}`;
}

function createImageToggle(ref) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'image-toggle';
  button.textContent = 'Показать изображение';
  button.setAttribute('aria-expanded', 'false');

  const slot = document.createElement('div');
  slot.className = 'problem-image-slot';
  slot.hidden = true;

  button.addEventListener('click', () => {
    if (slot.hidden) {
      const image = document.createElement('img');
      image.className = 'problem-image';
      image.alt = 'Изображение к задаче';
      image.loading = 'lazy';
      image.addEventListener('error', () => {
        slot.replaceChildren();
        const error = document.createElement('span');
        error.className = 'problem-image-error';
        error.textContent = 'Не удалось загрузить изображение';
        slot.appendChild(error);
      });
      image.src = resolveImageUrl(ref);
      slot.replaceChildren(image);
      slot.hidden = false;
      button.textContent = 'Скрыть изображение';
      button.setAttribute('aria-expanded', 'true');
    } else {
      slot.hidden = true;
      slot.replaceChildren();
      button.textContent = 'Показать изображение';
      button.setAttribute('aria-expanded', 'false');
    }
  });

  return { button, slot };
}

// Добавляет текст обычными узлами, а совпадения с поисковым запросом
// выделяет через <mark> (без innerHTML, чтобы не было HTML-инъекций).
function appendTextWithHighlights(container, text) {
  if (!text) return;

  const tokens = getSearchTokens();
  if (tokens.length === 0) {
    container.appendChild(document.createTextNode(text));
    return;
  }

  const pattern = [...new Set(tokens)]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
  const regex = new RegExp(pattern, 'giu');
  let lastIndex = 0;
  let match;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      container.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const mark = document.createElement('mark');
    mark.className = 'search-highlight';
    mark.textContent = match[0];
    container.appendChild(mark);
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    container.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

// Заменяет <*адрес*> на кнопку «Показать изображение»; текст остаётся
// обычными текстовыми узлами, чтобы не было HTML-инъекций из базы.
function renderStatement(statement) {
  const wrapper = document.createElement('div');
  wrapper.className = 'statement';
  const text = String(statement ?? '');
  if (!text.trim()) {
    wrapper.classList.add('is-empty');
    wrapper.textContent = '—';
    return wrapper;
  }

  const regex = new RegExp(IMAGE_REF.source, 'g');
  let lastIndex = 0;
  let match;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      appendTextWithHighlights(wrapper, text.slice(lastIndex, match.index));
    }
    const { button, slot } = createImageToggle(match[1].trim());
    wrapper.appendChild(button);
    wrapper.appendChild(slot);
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    appendTextWithHighlights(wrapper, text.slice(lastIndex));
  }

  return wrapper;
}

// ---------------------------------------------------------------------------
// Таблица задач
// ---------------------------------------------------------------------------

function sourceText(problem) {
  const parts = [];
  if (problem.source) parts.push(problem.source);

  if (problem.page_from != null) {
    if (problem.page_to != null && problem.page_to !== problem.page_from) {
      parts.push(`стр. ${problem.page_from}–${problem.page_to}`);
    } else {
      parts.push(`стр. ${problem.page_from}`);
    }
  }
  if (problem.task_number) parts.push(`№ ${problem.task_number}`);
  return parts.length ? parts.join(' · ') : '—';
}

function makeCell(content, className = '') {
  const cell = document.createElement('td');
  if (className) cell.className = className;

  if (content instanceof Node) {
    cell.appendChild(content);
  } else {
    const value = content == null || String(content).trim() === '' ? '—' : String(content);
    cell.textContent = value;
    if (value === '—') cell.classList.add('is-empty');
  }
  return cell;
}

function createProblemRow(problem) {
  const row = document.createElement('tr');

  row.appendChild(makeCell(problem.id, 'cell-id'));
  row.appendChild(makeCell(problem.section));
  row.appendChild(makeCell(problem.topic));
  row.appendChild(makeCell(problem.subtopic));

  const statementCell = document.createElement('td');
  statementCell.className = 'cell-statement';
  statementCell.appendChild(renderStatement(problem.statement));
  row.appendChild(statementCell);

  row.appendChild(makeCell(sourceText(problem), 'cell-source'));

  return row;
}

function renderTable() {
  const total = archive.problems.length;
  const filtered = getFilteredProblems();

  problemsBody.replaceChildren();

  if (total === 0) {
    problemCount.textContent = '';
    tableWrap.hidden = true;
    stateMessage.hidden = false;
    stateMessage.textContent = 'В архиве пока нет задач.';
    return;
  }

  problemCount.textContent = filtered.length === total
    ? `Задач: ${total}`
    : `Показано ${filtered.length} из ${total}`;

  if (filtered.length === 0) {
    tableWrap.hidden = true;
    stateMessage.hidden = false;
    stateMessage.textContent = 'Ничего не найдено по выбранным категориям и поиску.';
    return;
  }

  stateMessage.hidden = true;
  stateMessage.textContent = '';
  const fragment = document.createDocumentFragment();
  for (const problem of filtered) {
    fragment.appendChild(createProblemRow(problem));
  }
  problemsBody.appendChild(fragment);
  tableWrap.hidden = false;
}

function refreshArchive() {
  updateResetButton();
  renderTable();
}

// Единая точка обновления списка задач (загрузка, снимок, будущие
// редактирование/удаление): фильтры пересобираются по актуальным задачам,
// поэтому категории без задач автоматически исчезают из выбора.
function setProblems(problems) {
  archive.problems = Array.isArray(problems) ? problems : [];
  updateAllFilters();
  refreshArchive();
}

// Небольшой мост для генератора задач (web/generator.js): ему нужны
// текущее состояние архива и выбранные категории, чтобы построить выборку.
window.archiveState = {
  isOffline: () => archive.offline,
  problemCount: () => archive.problems.length,
  selectedFilters: () => ({
    sectionIds: [...sectionFilter.selected],
    topicIds: [...topicFilter.selected],
    subtopicIds: [...subtopicFilter.selected],
  }),
  // Перечитать базу после очистки (панель «Сервис»).
  reload: () => loadProblems(),
};

searchInput.addEventListener('input', () => {
  searchQuery = searchInput.value;
  refreshArchive();
});

resetFiltersButton.addEventListener('click', () => {
  searchQuery = '';
  searchInput.value = '';
  for (const filter of multiSelects) filter.selected.clear();
  updateAllFilters();
  refreshArchive();
});

// ---------------------------------------------------------------------------
// Загрузка данных
// ---------------------------------------------------------------------------

function getSnapshot() {
  const data = window.ARCHIVE_DATA;
  if (!data || !Array.isArray(data.problems)) return null;
  return data;
}

function applySnapshot(snapshot) {
  archive.offline = true;
  archive.imageBase = typeof snapshot.imageBase === 'string' ? snapshot.imageBase : '';
  archive.images = snapshot.images && typeof snapshot.images === 'object' ? snapshot.images : {};
  setProblems(snapshot.problems);
}

function showLoadError(message) {
  archive.problems = [];
  updateAllFilters();
  problemCount.textContent = '';
  tableWrap.hidden = true;
  stateMessage.hidden = false;
  stateMessage.textContent = `Не удалось загрузить задачи: ${message}`;
}

async function loadProblems() {
  stateMessage.hidden = false;
  stateMessage.textContent = 'Загрузка задач…';
  tableWrap.hidden = true;

  // Страница открыта не через HTTP-сервер (file:// или предпросмотр):
  // fetch к API недоступен, берём снимок данных.
  const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';
  if (!isHttp) {
    const snapshot = getSnapshot();
    if (snapshot) applySnapshot(snapshot);
    else showLoadError('снимок данных web/archive-data.js не найден. Выполните: npm run web:build');
    return;
  }

  try {
    const response = await fetch('/api/problems', { headers: { Accept: 'application/json' } });
    if (!response.ok) {
      let details = '';
      try {
        const body = await response.json();
        if (body?.error) details = body.error;
      } catch {
        // ответ не JSON — покажем только код
      }
      throw new Error(details || `сервер ответил HTTP ${response.status}`);
    }
    const data = await response.json();
    archive.offline = false;
    archive.imageBase = '';
    archive.images = {};
    setProblems(data.problems);
  } catch (error) {
    // Сервер недоступен — страница всё равно работает по снимку данных.
    const snapshot = getSnapshot();
    if (snapshot) {
      applySnapshot(snapshot);
      return;
    }
    showLoadError(`${error.message}. Проверьте, что сервер запущен: npm run web`);
  }
}

// ---------------------------------------------------------------------------
// Загрузка PDF для обработки (только при работе через сервер)
// ---------------------------------------------------------------------------

const isHttpPage = window.location.protocol === 'http:' || window.location.protocol === 'https:';
let uploadBusy = false;
let apiStatusTimer = null;

function setUploadStatus(message, kind = '') {
  uploadStatus.textContent = message;
  uploadStatus.classList.toggle('is-error', kind === 'error');
  uploadStatus.classList.toggle('is-success', kind === 'success');
  uploadStatus.classList.toggle('is-progress', kind === 'progress');
  uploadStatus.title = message;
}

function setUploadBusy(busy) {
  uploadBusy = busy;
  uploadButton.disabled = busy;
  uploadFileInput.disabled = busy;
  uploadOcr.disabled = busy;
}

function clearApiStatusTimer() {
  if (apiStatusTimer) {
    clearTimeout(apiStatusTimer);
    apiStatusTimer = null;
  }
}

// Проверка API-ключа при открытии страницы через сервер.
async function checkApiKeyStatus() {
  if (!isHttpPage) return;

  clearApiStatusTimer();
  setUploadStatus('Проверка API-ключа…', 'progress');

  try {
    const response = await fetch('/api/ai-status', { headers: { Accept: 'application/json' } });

    if (response.status === 404) {
      if (!uploadBusy) {
        setUploadStatus('Сервер запущен со старой версией — перезапустите его (npm run web), чтобы проверять API-ключ.', 'error');
      }
      return;
    }

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data?.error || `сервер ответил HTTP ${response.status}`);
    }
    if (uploadBusy) return; // пользователь уже запустил обработку файла

    if (data.ok) {
      setUploadStatus(data.message || 'API-ключ работает.', 'success');
      apiStatusTimer = setTimeout(() => {
        if (uploadStatus.classList.contains('is-success')) setUploadStatus('');
      }, 5000);
    } else {
      setUploadStatus(`API-ключ не работает: ${data.error || 'неизвестная причина'}`, 'error');
    }
  } catch (error) {
    if (uploadBusy) return;
    setUploadStatus(`Не удалось проверить API-ключ: ${error.message}`, 'error');
  }
}

async function uploadPdf(file) {
  if (!file.name.toLocaleLowerCase('ru').endsWith('.pdf')) {
    setUploadStatus('Можно загрузить только PDF-файл.', 'error');
    return;
  }

  clearApiStatusTimer();
  setUploadBusy(true);
  setUploadStatus(`Обработка «${file.name}»…`, 'progress');

  try {
    const params = new URLSearchParams({ name: file.name });
    if (uploadOcr.checked) params.set('ocr', '1');

    const response = await fetch(`/api/process?${params.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: file,
    });

    let data = null;
    try {
      data = await response.json();
    } catch {
      // ответ не JSON — покажем код ошибки
    }

    if (!response.ok) {
      throw new Error(data?.error || `сервер ответил HTTP ${response.status}`);
    }

    if (Array.isArray(data.problems)) {
      archive.offline = false;
      archive.imageBase = '';
      archive.images = {};
      setProblems(data.problems);
    }

    const summary = data.summary ?? {};
    const failures = Array.isArray(data.errors)
      ? data.errors.filter((item) => item?.error)
      : [];
    const failedCount = Number(summary.failedChunks ?? 0) || failures.length;

    // Частичная ошибка обработки: показываем именно её и причину,
    // а не стандартную сводку «файл обработан».
    if (failedCount > 0 || failures.length > 0) {
      const first = failures[0];
      const pageFrom = first?.page_from;
      const pageTo = first?.page_to;
      let reason = String(first?.error ?? 'причина не указана сервером').trim();
      if (reason.length > 500) reason = `${reason.slice(0, 497)}…`;

      let message = `Ошибка обработки файла «${file.name}»: не удалось обработать ${failedCount || failures.length} фрагмент(ов)`;
      if (pageFrom != null) {
        message += ` (стр. ${pageFrom}${pageTo != null && pageTo !== pageFrom ? `–${pageTo}` : ''})`;
      }
      message += `. Причина: ${reason}`;
      if (failures.length > 1) message += ` И ещё ошибок: ${failures.length - 1}.`;

      setUploadStatus(message, 'error');
      return;
    }

    let message = `Файл «${file.name}» обработан: найдено задач ${summary.tasksFound ?? 0}, добавлено ${summary.inserted ?? 0}`;
    if (summary.duplicates) message += `, дубликатов ${summary.duplicates}`;
    setUploadStatus(message, 'success');
  } catch (error) {
    setUploadStatus(`Ошибка обработки файла: ${error.message}`, 'error');
  } finally {
    setUploadBusy(false);
    uploadFileInput.value = '';
  }
}

uploadButton.addEventListener('click', () => {
  if (!isHttpPage) {
    setUploadStatus('Загрузка и обработка файлов доступны при запуске через сервер: npm run web', 'error');
    return;
  }
  uploadFileInput.click();
});

uploadFileInput.addEventListener('change', () => {
  const file = uploadFileInput.files?.[0];
  if (file) uploadPdf(file);
});

if (!isHttpPage) {
  uploadButton.title = 'Доступно при запуске через сервер: npm run web';
}

loadProblems();
checkApiKeyStatus();
