-- ============================================================================
--  Примеры запросов к базе задач по математике
--  Запускать после schema.sql и seed.sql.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- 1. Всё дерево категорий (включая пустые ветки) с числом задач.
SELECT section, topic, subtopic, problems_count
FROM v_catalog;

-- 2. Все задачи с полным путём по иерархии.
SELECT section, topic, subtopic, statement, answer
FROM v_problems;

-- 3. Задачи конкретного раздела.
SELECT topic, subtopic, statement
FROM v_problems
WHERE section = 'Алгебра'
ORDER BY topic, subtopic;

-- 4. Задачи конкретной подтемы.
SELECT statement, answer, difficulty
FROM v_problems
WHERE section = 'Алгебра'
  AND topic = 'Интегралы'
  AND subtopic = 'Интегрирование рациональных дробей';

-- 5. Поиск по тексту задачи (регистронезависимо для латиницы;
--    для кириллицы регистр учитывается — см. README).
SELECT section, topic, subtopic, statement
FROM v_problems
WHERE statement LIKE '%интеграл%';

-- 6. Сколько задач в каждом разделе и теме.
SELECT section, topic, count(*) AS problems
FROM v_problems
GROUP BY section, topic
ORDER BY section, topic;

-- 7. Задачи без ответа (чтобы дозаполнить).
SELECT id, statement
FROM problems
WHERE answer IS NULL OR trim(answer) = '';

-- 8. Случайная задача из подтемы (удобно для тренировки).
SELECT statement, answer
FROM v_problems
WHERE subtopic = 'Треугольники'
ORDER BY random()
LIMIT 1;

-- 9. Подтемы, в которых пока нет задач.
SELECT section, topic, subtopic
FROM v_catalog
WHERE subtopic IS NOT NULL AND problems_count = 0;

-- 10. Добавить задачу, зная только названия категорий.
-- INSERT INTO problems (subtopic_id, statement, answer, difficulty)
-- SELECT st.id, 'Текст задачи', 'Ответ', 3
-- FROM subtopics st
-- JOIN topics   t ON t.id = st.topic_id
-- JOIN sections s ON s.id = t.section_id
-- WHERE s.name = 'Геометрия' AND t.name = 'Планиметрия' AND st.name = 'Треугольники';

-- 11. Удалить задачу — безопасно, категории не затрагиваются.
-- DELETE FROM problems WHERE id = 1;

-- 12. Удалить пустую подтему.
-- DELETE FROM subtopics WHERE id = 3
--   AND NOT EXISTS (SELECT 1 FROM problems WHERE subtopic_id = 3);

-- 13. Задачи из конкретного PDF: номер, страница, условие, ответ.
SELECT task_number, page_from, page_to, statement, answer
FROM v_problems
WHERE document_id = 1
ORDER BY page_from, task_number;

-- 14. Что сохранено из документа, включая не-задачный текст.
SELECT kind, count(*) AS blocks
FROM doc_blocks
WHERE document_id = 1
GROUP BY kind
ORDER BY kind;

-- 15. Предложенные моделью категории и их судьба.
SELECT section, topic, subtopic, status, source
FROM category_proposals
WHERE document_id = 1
ORDER BY id;
