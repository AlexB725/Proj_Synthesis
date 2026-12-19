-- ============================================================================
--  Начальное наполнение базы задач по математике
--
--  Здесь только минимальный каркас: 2 раздела, несколько тем и подтем,
--  2 демонстрационные задачи. Остальное добавляйте по шаблонам в конце файла.
--
--  Файл можно запускать повторно: категории вставляются через INSERT OR IGNORE,
--  демо-задачи — только если таблица problems пуста.
-- ============================================================================

PRAGMA foreign_keys = ON;

BEGIN;

-- ----------------------------------------------------------------------------
-- Разделы
-- ----------------------------------------------------------------------------
INSERT OR IGNORE INTO sections (name, sort_order) VALUES ('Алгебра',   1);
INSERT OR IGNORE INTO sections (name, sort_order) VALUES ('Геометрия', 2);

-- ----------------------------------------------------------------------------
-- Темы
-- ----------------------------------------------------------------------------
INSERT OR IGNORE INTO topics (section_id, name, sort_order)
SELECT id, 'Интегралы', 1 FROM sections WHERE name = 'Алгебра';

INSERT OR IGNORE INTO topics (section_id, name, sort_order)
SELECT id, 'Уравнения', 2 FROM sections WHERE name = 'Алгебра';

INSERT OR IGNORE INTO topics (section_id, name, sort_order)
SELECT id, 'Планиметрия', 1 FROM sections WHERE name = 'Геометрия';

-- ----------------------------------------------------------------------------
-- Подтемы
-- ----------------------------------------------------------------------------
INSERT OR IGNORE INTO subtopics (topic_id, name, sort_order)
SELECT t.id, 'Интегрирование рациональных дробей', 1
FROM topics t
JOIN sections s ON s.id = t.section_id
WHERE s.name = 'Алгебра' AND t.name = 'Интегралы';

INSERT OR IGNORE INTO subtopics (topic_id, name, sort_order)
SELECT t.id, 'Замена переменной', 2
FROM topics t
JOIN sections s ON s.id = t.section_id
WHERE s.name = 'Алгебра' AND t.name = 'Интегралы';

INSERT OR IGNORE INTO subtopics (topic_id, name, sort_order)
SELECT t.id, 'Квадратные уравнения', 1
FROM topics t
JOIN sections s ON s.id = t.section_id
WHERE s.name = 'Алгебра' AND t.name = 'Уравнения';

INSERT OR IGNORE INTO subtopics (topic_id, name, sort_order)
SELECT t.id, 'Треугольники', 1
FROM topics t
JOIN sections s ON s.id = t.section_id
WHERE s.name = 'Геометрия' AND t.name = 'Планиметрия';

-- ----------------------------------------------------------------------------
-- Демонстрационные задачи (добавляются только в пустую таблицу problems)
-- ----------------------------------------------------------------------------
WITH demo (subtopic_id, statement, answer, solution, difficulty, source) AS (
    SELECT
        (SELECT st.id
           FROM subtopics st
           JOIN topics   t ON t.id = st.topic_id
           JOIN sections s ON s.id = t.section_id
          WHERE s.name  = 'Алгебра'
            AND t.name  = 'Интегралы'
            AND st.name = 'Интегрирование рациональных дробей'),
        'Вычислите интеграл: ∫ x · ln(x) dx',
        '(x²/2)·ln(x) − x²/4 + C',
        'Интегрируем по частям: u = ln(x), dv = x dx. Тогда du = dx/x, v = x²/2, и интеграл равен (x²/2)·ln(x) − ∫ (x/2) dx = (x²/2)·ln(x) − x²/4 + C.',
        3,
        'Демо-пример'
    UNION ALL
    SELECT
        (SELECT st.id
           FROM subtopics st
           JOIN topics   t ON t.id = st.topic_id
           JOIN sections s ON s.id = t.section_id
          WHERE s.name  = 'Геометрия'
            AND t.name  = 'Планиметрия'
            AND st.name = 'Треугольники'),
        'В прямоугольном треугольнике катеты равны 6 и 8. Найдите гипотенузу.',
        '10',
        'По теореме Пифагора: c = √(6² + 8²) = √100 = 10.',
        1,
        'Демо-пример'
)
INSERT INTO problems (subtopic_id, statement, answer, solution, difficulty, source)
SELECT subtopic_id, statement, answer, solution, difficulty, source
FROM demo
WHERE NOT EXISTS (SELECT 1 FROM problems);

COMMIT;

-- ============================================================================
--  ШАБЛОНЫ ДОБАВЛЕНИЯ КАТЕГОРИЙ
--  Раскомментируйте нужный блок и подставьте свои названия.
--  ID знать не нужно — связи находятся по именам.
-- ============================================================================

-- Новый раздел (например, «Дискретная математика»):
--
-- INSERT INTO sections (name, sort_order) VALUES ('Дискретная математика', 3);

-- Новая тема в существующем разделе:
--
-- INSERT INTO topics (section_id, name)
-- SELECT id, 'Комбинаторика' FROM sections WHERE name = 'Дискретная математика';

-- Новая подтема в существующей теме:
--
-- INSERT INTO subtopics (topic_id, name)
-- SELECT t.id, 'Перестановки и размещения'
-- FROM topics t
-- JOIN sections s ON s.id = t.section_id
-- WHERE s.name = 'Дискретная математика' AND t.name = 'Комбинаторика';

-- Новая задача в существующей подтеме:
--
-- INSERT INTO problems (subtopic_id, statement, answer, solution, difficulty, source)
-- SELECT st.id, 'Сколькими способами можно ...?', '120', 'По формуле ...', 2, 'Сборник задач'
-- FROM subtopics st
-- JOIN topics   t ON t.id = st.topic_id
-- JOIN sections s ON s.id = t.section_id
-- WHERE s.name = 'Дискретная математика'
--   AND t.name = 'Комбинаторика'
--   AND st.name = 'Перестановки и размещения';

-- Переименование категории:
--
-- UPDATE sections SET name = 'Алгебра и начала анализа' WHERE name = 'Алгебра';

-- Перенос темы в другой раздел:
--
-- UPDATE topics
--    SET section_id = (SELECT id FROM sections WHERE name = 'Алгебра')
--  WHERE name = 'Планиметрия'
--    AND section_id = (SELECT id FROM sections WHERE name = 'Геометрия');
