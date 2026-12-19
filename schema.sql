-- ============================================================================
--  База задач по математике
--  Иерархия: Раздел -> Тема -> Подтема -> Задача
--  Диалект: SQLite 3 (см. README.md про перенос на PostgreSQL)
--
--  Файл создаёт только структуру. Начальное наполнение — в seed.sql.
--  Скрипт идемпотентен: повторный запуск не ломает существующую базу.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ----------------------------------------------------------------------------
-- 1. Раздел — верхний уровень (Алгебра, Геометрия, ...)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sections (
    id          INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL COLLATE NOCASE,
    description TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT uq_sections_name  UNIQUE (name),
    CONSTRAINT chk_sections_name CHECK (length(trim(name)) > 0)
);

-- ----------------------------------------------------------------------------
-- 2. Тема — принадлежит разделу (Интегралы, Уравнения, ...)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS topics (
    id          INTEGER PRIMARY KEY,
    section_id  INTEGER NOT NULL,
    name        TEXT    NOT NULL COLLATE NOCASE,
    description TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT fk_topics_section FOREIGN KEY (section_id)
        REFERENCES sections (id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT uq_topics_name  UNIQUE (section_id, name),
    CONSTRAINT chk_topics_name CHECK (length(trim(name)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_topics_section ON topics (section_id);

-- ----------------------------------------------------------------------------
-- 3. Подтема — принадлежит теме (Интегрирование рациональных дробей, ...)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS subtopics (
    id          INTEGER PRIMARY KEY,
    topic_id    INTEGER NOT NULL,
    name        TEXT    NOT NULL COLLATE NOCASE,
    description TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT fk_subtopics_topic FOREIGN KEY (topic_id)
        REFERENCES topics (id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT uq_subtopics_name  UNIQUE (topic_id, name),
    CONSTRAINT chk_subtopics_name CHECK (length(trim(name)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_subtopics_topic ON subtopics (topic_id);

-- ----------------------------------------------------------------------------
-- 4. Задача — всегда привязана к подтеме
--    difficulty: 1 (лёгкая) ... 5 (олимпиадная), NULL = не задана
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS problems (
    id          INTEGER PRIMARY KEY,
    subtopic_id INTEGER NOT NULL,
    statement   TEXT    NOT NULL,               -- текст/условие задачи
    answer      TEXT,                           -- ответ (может отсутствовать)
    solution    TEXT,                           -- решение/указание
    difficulty  INTEGER,
    source      TEXT,                           -- откуда задача
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT fk_problems_subtopic FOREIGN KEY (subtopic_id)
        REFERENCES subtopics (id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT chk_problems_statement  CHECK (length(trim(statement)) > 0),
    CONSTRAINT chk_problems_difficulty CHECK (difficulty IS NULL OR difficulty BETWEEN 1 AND 5)
);

CREATE INDEX IF NOT EXISTS idx_problems_subtopic  ON problems (subtopic_id);
CREATE INDEX IF NOT EXISTS idx_problems_difficulty ON problems (difficulty);

-- Автоматически обновляем updated_at при изменении задачи.
-- Условие WHEN защищает от рекурсии, если включён PRAGMA recursive_triggers.
CREATE TRIGGER IF NOT EXISTS trg_problems_touch
AFTER UPDATE ON problems
FOR EACH ROW
WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE problems
       SET updated_at = datetime('now')
     WHERE id = OLD.id;
END;

-- ----------------------------------------------------------------------------
-- Представления
-- ----------------------------------------------------------------------------

-- Полное дерево категорий (включая пустые ветки) + число задач в подтеме.
CREATE VIEW IF NOT EXISTS v_catalog AS
SELECT
    s.id               AS section_id,
    s.name             AS section,
    t.id               AS topic_id,
    t.name             AS topic,
    st.id              AS subtopic_id,
    st.name            AS subtopic,
    (SELECT count(*) FROM problems p WHERE p.subtopic_id = st.id) AS problems_count
FROM sections s
LEFT JOIN topics     t  ON t.section_id = s.id
LEFT JOIN subtopics  st ON st.topic_id  = t.id
ORDER BY s.sort_order, s.name,
         t.sort_order, t.name,
         st.sort_order, st.name;

-- Все задачи с полным путём по иерархии.
CREATE VIEW IF NOT EXISTS v_problems AS
SELECT
    p.id,
    s.name      AS section,
    t.name      AS topic,
    st.name     AS subtopic,
    p.statement,
    p.answer,
    p.solution,
    p.difficulty,
    p.source,
    p.document_id,
    p.page_from,
    p.page_to,
    p.task_number,
    p.confidence,
    p.created_at,
    p.updated_at
FROM problems p
JOIN subtopics st ON st.id = p.subtopic_id
JOIN topics    t  ON t.id  = st.topic_id
JOIN sections  s  ON s.id  = t.section_id
ORDER BY s.sort_order, s.name,
         t.sort_order, t.name,
         st.sort_order, st.name,
         p.id;
