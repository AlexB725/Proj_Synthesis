// Генерация типовой задачи по задачам архива и решение по запросу.
// Задача создаётся по нескольким похожим примерам из выбранных категорий,
// а краткое или подробное решение запрашивается отдельно — только когда
// пользователь его открывает.

export const GENERATE_SAMPLE_LIMIT = 6;
export const MAX_GENERATED_STATEMENT_CHARS = 4000;
export const MAX_GENERATED_ANSWER_CHARS = 2000;
export const MAX_SOLVE_PROBLEM_CHARS = 6000;
export const MAX_SOLVE_ANSWER_CHARS = 2000;
export const MAX_SOLUTION_CHARS = 20_000;
const MAX_SAMPLE_STATEMENT_CHARS = 1200;
const MAX_SAMPLE_ANSWER_CHARS = 400;

const GENERATE_SYSTEM = `Ты — опытный преподаватель математики и автор задач.
Ты составляешь новые тренировочные задачи по образцу уже имеющихся, сохраняя тип,
уровень сложности и формат ответа, но не копируя примеры.
Отвечай только валидным JSON без пояснений и без markdown.`;

const SOLVE_SYSTEM = `Ты — преподаватель математики. Ты решаешь задачи аккуратно и объясняешь
рассуждения понятным языком, не пропуская важные шаги. Ты не придумываешь данные,
которых нет в условии, и честно указываешь, если условие неполное.
Пиши обычным текстом; формулы записывай понятно: x^2, sqrt(x), a/b, ∫.`;

function clean(value, limit) {
  let text = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (text.length > limit) text = `${text.slice(0, limit).trimEnd()}…`;
  return text;
}

// В условиях из архива встречаются ссылки на картинки вида <*Адрес*>.
// Модель картинку не увидит, поэтому заменяем ссылку пометкой.
function withoutImageRefs(value) {
  return String(value ?? '').replace(/<\*[^*\n]+\*>/g, '[рисунок]');
}

function uniqueNames(problems, field) {
  return [...new Set(
    problems
      .map((problem) => String(problem?.[field] ?? '').trim())
      .filter(Boolean),
  )];
}

// Оставляет задачи, подходящие под выбранные разделы/темы/подтемы
// (как фильтры в архиве: условия разных уровней объединяются через И).
export function filterProblemsByCategories(
  problems,
  { sectionIds = [], topicIds = [], subtopicIds = [] } = {},
) {
  const sections = new Set((sectionIds ?? []).map(Number).filter(Number.isFinite));
  const topics = new Set((topicIds ?? []).map(Number).filter(Number.isFinite));
  const subtopics = new Set((subtopicIds ?? []).map(Number).filter(Number.isFinite));

  return (Array.isArray(problems) ? problems : []).filter((problem) => {
    if (sections.size > 0 && !sections.has(Number(problem?.section_id))) return false;
    if (topics.size > 0 && !topics.has(Number(problem?.topic_id))) return false;
    if (subtopics.size > 0 && !subtopics.has(Number(problem?.subtopic_id))) return false;
    return true;
  });
}

// Случайная выборка примеров; при малом числе задач возвращает все.
export function pickSampleProblems(
  problems,
  { limit = GENERATE_SAMPLE_LIMIT, random = Math.random } = {},
) {
  const pool = (Array.isArray(problems) ? problems : [])
    .filter((problem) => String(problem?.statement ?? '').trim());
  const size = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  if (size === 0) return [];
  if (pool.length <= size) return pool.slice();

  const copy = pool.slice();
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy.slice(0, size);
}

// Человекочитаемое описание выборки: «Алгебра · Квадратные уравнения».
export function describeBasis(problems) {
  const list = Array.isArray(problems) ? problems : [];
  const sections = uniqueNames(list, 'section');
  const topics = uniqueNames(list, 'topic');
  const subtopics = uniqueNames(list, 'subtopic');
  const parts = [];

  if (sections.length === 1) parts.push(sections[0]);
  else if (sections.length > 1) parts.push('разные разделы');

  if (topics.length === 1) parts.push(topics[0]);
  else if (topics.length > 1) parts.push('разные темы');

  if (subtopics.length === 1) parts.push(subtopics[0]);
  else if (subtopics.length > 1) parts.push('разные подтемы');

  return parts.join(' · ') || 'архив задач';
}

export function buildGenerateMessages({ category, samples }) {
  const list = (Array.isArray(samples) ? samples : []).slice(0, GENERATE_SAMPLE_LIMIT);
  const examples = list.map((sample, index) => {
    const statement = clean(withoutImageRefs(sample?.statement), MAX_SAMPLE_STATEMENT_CHARS);
    const answer = clean(sample?.answer, MAX_SAMPLE_ANSWER_CHARS);
    return `Пример ${index + 1}.
Условие: ${statement}${answer ? `\nОтвет: ${answer}` : ''}`;
  }).join('\n\n');

  const user = `Категория: ${category || 'математика'}

Похожие задачи из архива:
${examples || '(примеров нет)'}

Составь одну новую типовую задачу для тренировки.

Требования:
1. Задача должна быть того же типа и примерно той же сложности, что примеры, но с другими числами, формулировкой и контекстом. Не копируй примеры и не пересказывай их.
2. Условие самодостаточно: все данные есть в тексте; рисунок не требуется. Если без рисунка задачу не составить, выбери другой тип в рамках категории.
3. У задачи должен быть однозначный, проверяемый ответ.
4. Ответ короткий: число, выражение, кортеж или несколько значений — без решения и пояснений.
5. Не ссылайся на примеры, архив или «данную категорию».

Ответ строго в формате:
{"statement":"текст условия","answer":"краткий ответ"}`;

  return [
    { role: 'system', content: GENERATE_SYSTEM },
    { role: 'user', content: user },
  ];
}

export function normalizeGeneratedProblem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Модель вернула задачу в неверном формате.');
  }

  const statement = clean(
    raw.statement ?? raw.problem ?? raw.task ?? raw.text,
    MAX_GENERATED_STATEMENT_CHARS,
  );
  if (statement.length < 10) {
    throw new Error('Модель вернула пустое или слишком короткое условие задачи.');
  }

  const answer = clean(
    raw.answer ?? raw.result ?? raw.answerText,
    MAX_GENERATED_ANSWER_CHARS,
  );

  return {
    statement,
    answer: answer || null,
  };
}

export function buildSolveMessages({ problem, answer, mode = 'short', category }) {
  const detailed = mode === 'detailed';
  const categoryLine = category ? `Категория: ${category}\n` : '';
  const answerLine = answer ? `\nИзвестный ответ (используй для проверки, но решение должно быть обоснованным): ${answer}\n` : '';

  const instruction = detailed
    ? `Дай подробное решение по шагам.
Объясни идею, выполни все ключевые преобразования, обоснуй переходы и в конце проверь ответ.
Пиши так, чтобы решение было понятно ученику. Объём — примерно 300–600 слов, без лишних повторов.`
    : `Дай краткое решение: 2–5 ключевых шагов и итоговый ответ.
Без длинных объяснений и теории, только самое важное. Объём — до 200 слов.`;

  const user = `Реши задачу.
${categoryLine}Условие:
"""
${problem}
"""
${answerLine}
${instruction}

В конце обязательно напиши отдельной строкой: «Ответ: …».
Не заменяй задачу похожей и не добавляй данные, которых нет в условии.
Если условие неполное, прямо скажи, чего не хватает.`;

  return [
    { role: 'system', content: SOLVE_SYSTEM },
    { role: 'user', content: user },
  ];
}

export function normalizeSolution(text) {
  let value = String(text ?? '').trim();
  value = value
    .replace(/^```[a-z]*\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .trim();

  if (!value) throw new Error('Модель вернула пустое решение.');

  if (value.length > MAX_SOLUTION_CHARS) {
    value = `${value.slice(0, MAX_SOLUTION_CHARS).trimEnd()}\n\n[… решение сокращено]`;
  }
  return value;
}
