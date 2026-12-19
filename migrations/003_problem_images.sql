-- Изображения документов и привязка картинок (чертежей, рисунков) к задачам.
-- Файлы лежат в папке рядом с базой: <файл базы>.images.
-- В statement задачи адреса добавляются строками <*Адрес*>.

CREATE TABLE IF NOT EXISTS document_images (
    id           INTEGER PRIMARY KEY,
    document_id  INTEGER NOT NULL,
    page         INTEGER NOT NULL,
    image_index  INTEGER NOT NULL,             -- номер картинки на странице, с 1
    filename     TEXT    NOT NULL,
    path         TEXT    NOT NULL,             -- адрес относительно папки с базой
    width        INTEGER,
    height       INTEGER,
    bbox_top     REAL,
    bbox_bottom  REAL,
    sha256       TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT fk_document_images_document FOREIGN KEY (document_id)
        REFERENCES documents (id) ON DELETE CASCADE,
    CONSTRAINT uq_document_images_index UNIQUE (document_id, page, image_index)
);

CREATE INDEX IF NOT EXISTS idx_document_images_document ON document_images (document_id, page);

CREATE TABLE IF NOT EXISTS problem_images (
    id           INTEGER PRIMARY KEY,
    problem_id   INTEGER NOT NULL,
    document_id  INTEGER,
    page         INTEGER,
    filename     TEXT,
    path         TEXT    NOT NULL,             -- тот же адрес, что в <*Адрес*>
    width        INTEGER,
    height       INTEGER,
    sha256       TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),

    CONSTRAINT fk_problem_images_problem FOREIGN KEY (problem_id)
        REFERENCES problems (id) ON DELETE CASCADE,
    CONSTRAINT fk_problem_images_document FOREIGN KEY (document_id)
        REFERENCES documents (id) ON DELETE CASCADE,
    CONSTRAINT uq_problem_images_path UNIQUE (problem_id, path)
);

CREATE INDEX IF NOT EXISTS idx_problem_images_problem ON problem_images (problem_id);
CREATE INDEX IF NOT EXISTS idx_problem_images_document ON problem_images (document_id);
