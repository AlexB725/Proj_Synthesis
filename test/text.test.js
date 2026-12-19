import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanCategoryName,
  hashStatement,
  normKey,
  similarity,
  statementKey,
} from '../src/text.js';

test('cleanCategoryName убирает нумерацию и служебные префиксы', () => {
  assert.equal(cleanCategoryName('Глава 1. Алгебра'), 'Алгебра');
  assert.equal(cleanCategoryName('1.1. Интегралы'), 'Интегралы');
  assert.equal(cleanCategoryName('1.1.1. Интегрирование рациональных дробей'), 'Интегрирование рациональных дробей');
  assert.equal(cleanCategoryName('§ 3. Пределы'), 'Пределы');
  assert.equal(cleanCategoryName('  Тема 2: Векторы  '), 'Векторы');
  assert.equal(cleanCategoryName('Интегралы.'), 'Интегралы');
});

test('normKey не зависит от регистра, ё и пунктуации', () => {
  assert.equal(normKey('Интегралы'), normKey('ИНТЕГРАЛЫ'));
  assert.equal(normKey('Ёмкость и объём'), normKey('емкость и объем'));
  assert.equal(normKey('Теория  вероятностей'), normKey('теория вероятностей!'));
  assert.equal(normKey('x² − 4'), normKey('X2 4'));
});

test('similarity ловит почти одинаковые названия', () => {
  assert.ok(similarity(normKey('Интегралы'), normKey('Интеграл')) >= 0.88);
  assert.ok(similarity(normKey('Треугольники'), normKey('Треугольник')) >= 0.88);
  assert.ok(similarity(normKey('Интегралы'), normKey('Пределы')) < 0.88);
});

test('hashStatement игнорирует пробелы и пунктуацию, но не смысл', () => {
  assert.equal(
    hashStatement('Вычислите интеграл: ∫ (x² − 4) dx'),
    hashStatement('вычислите интеграл ∫(x²−4)dx'),
  );
  assert.notEqual(
    hashStatement('Вычислите интеграл: ∫ (x² − 4) dx'),
    hashStatement('Вычислите интеграл: ∫ (x² + 4) dx'),
  );
  assert.equal(statementKey('Ответ: 42'), 'ответ42');
});
