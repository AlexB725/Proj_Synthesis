-- v_problems создавалось в первой версии схемы без полей источника.
-- DROP + CREATE, чтобы существующие базы получили новые колонки.

DROP VIEW IF EXISTS v_problems;

CREATE VIEW v_problems AS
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
