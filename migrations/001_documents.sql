-- Документы, их блоки и чанки, плюс привязка задач к источнику.
-- Применяется один раз; версия фиксируется в schema_migrations.

CREATE TABLE IF NOT EXISTS documents (
    id          INTEGER PRIMARY KEY,
    sha256      TEXT    NOT NULL,
    filename    TEXT    NOT NULL,
    title       TEXT    NOT NULL,
    pages       INTEGER,
    status      TEXT    NOT NULL DEFAULT 'new',
    analyzed_at TEXT,
    meta        TEXT,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT uq_documents_sha UNIQUE (sha256)
);

-- Все текстовые блоки PDF, включая теорию, оглавление и ответы.
-- Они не выбрасываются: используются как контекст и остаются в базе.
CREATE TABLE IF NOT EXISTS doc_blocks (
    id           INTEGER PRIMARY KEY,
    document_id  INTEGER NOT NULL,
    block_index  INTEGER NOT NULL,
    page         INTEGER NOT NULL,
    kind         TEXT    NOT NULL,             -- heading | text | answers | toc
    level        INTEGER,
    text         TEXT    NOT NULL,
    heading_path TEXT,                          -- JSON-массив заголовков
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT fk_doc_blocks_document FOREIGN KEY (document_id)
        REFERENCES documents (id) ON DELETE CASCADE,
    CONSTRAINT uq_doc_blocks_index UNIQUE (document_id, block_index)
);

CREATE INDEX IF NOT EXISTS idx_doc_blocks_document ON doc_blocks (document_id, block_index);

-- Фрагменты, которые отправляются модели. Статус позволяет продолжить
-- обработку после сбоя, не отправляя готовые фрагменты повторно.
CREATE TABLE IF NOT EXISTS doc_chunks (
    id              INTEGER PRIMARY KEY,
    document_id     INTEGER NOT NULL,
    chunk_index     INTEGER NOT NULL,
    page_from       INTEGER NOT NULL,
    page_to         INTEGER NOT NULL,
    text            TEXT    NOT NULL,
    heading_path    TEXT,
    context_before  TEXT,
    status          TEXT    NOT NULL DEFAULT 'pending',  -- pending | done | error
    attempts        INTEGER NOT NULL DEFAULT 0,
    tasks_found     INTEGER,
    tasks_inserted  INTEGER,
    raw_response    TEXT,
    error           TEXT,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT fk_doc_chunks_document FOREIGN KEY (document_id)
        REFERENCES documents (id) ON DELETE CASCADE,
    CONSTRAINT uq_doc_chunks_index UNIQUE (document_id, chunk_index),
    CONSTRAINT chk_doc_chunks_status CHECK (status IN ('pending', 'done', 'error'))
);

CREATE INDEX IF NOT EXISTS idx_doc_chunks_document ON doc_chunks (document_id, chunk_index);

-- Журнал предложенных моделью категорий: что создано, что совпало.
CREATE TABLE IF NOT EXISTS category_proposals (
    id           INTEGER PRIMARY KEY,
    document_id  INTEGER NOT NULL,
    section      TEXT    NOT NULL,
    topic        TEXT,
    subtopic     TEXT,
    status       TEXT    NOT NULL,             -- created | matched
    source       TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT fk_category_proposals_document FOREIGN KEY (document_id)
        REFERENCES documents (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_category_proposals_document ON category_proposals (document_id);

-- Привязка задачи к документу и странице.
ALTER TABLE problems ADD COLUMN document_id INTEGER REFERENCES documents (id) ON DELETE SET NULL;
ALTER TABLE problems ADD COLUMN page_from   INTEGER;
ALTER TABLE problems ADD COLUMN page_to     INTEGER;
ALTER TABLE problems ADD COLUMN task_number TEXT;
ALTER TABLE problems ADD COLUMN content_hash TEXT;
ALTER TABLE problems ADD COLUMN confidence  REAL;

CREATE INDEX IF NOT EXISTS idx_problems_document ON problems (document_id);

-- Одна и та же задача внутри одного документа не дублируется.
CREATE UNIQUE INDEX IF NOT EXISTS uq_problems_document_hash
    ON problems (document_id, content_hash)
    WHERE document_id IS NOT NULL AND content_hash IS NOT NULL;
