// Генерирует демонстрационный PDF с текстовым слоем:
// theory-текст, заголовки, нумерованные задачи и раздел ответов.
// Запуск: node scripts/make-sample.mjs

import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import PDFDocument from 'pdfkit';

const outDir = path.join(process.cwd(), 'samples');
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, 'sample-textbook.pdf');

const doc = new PDFDocument({ size: 'A4', margin: 56, autoFirstPage: true });
const stream = fs.createWriteStream(outPath);
doc.pipe(stream);

const fontPath = 'C:/Windows/Fonts/arial.ttf';
if (fs.existsSync(fontPath)) doc.font(fontPath);
doc.fontSize(10);

const page = () => doc.addPage();

const title = (text) => {
  doc.moveDown(1).fontSize(22).text(text, { align: 'center' });
  doc.moveDown(0.6).fontSize(10);
};
const chapter = (text) => {
  doc.addPage();
  doc.fontSize(18).text(text);
  doc.moveDown(0.5).fontSize(11);
};
const section = (text) => {
  doc.moveDown(0.4).fontSize(14).text(text);
  doc.moveDown(0.3).fontSize(11);
};
const subsection = (text) => {
  doc.moveDown(0.4).fontSize(12).text(text);
  doc.moveDown(0.3).fontSize(11);
};
const para = (text) => {
  doc.text(text, { align: 'justify' });
  doc.moveDown(0.4);
};
const task = (text) => {
  doc.text(text, { align: 'justify', indent: 0 });
  doc.moveDown(0.3);
};

// --- Титул ---------------------------------------------------------------
title('Математика: учебное пособие для подготовки к экзамену');
doc.fontSize(12).text('Алгебра и геометрия. Издание второе, исправленное.', { align: 'center' });

// --- Оглавление ----------------------------------------------------------
page();
doc.fontSize(16).text('Оглавление');
doc.moveDown(0.5).fontSize(11);
para('Глава 1. Алгебра');
para('1.1. Интегралы');
para('1.1.1. Интегрирование рациональных дробей');
para('1.1.2. Замена переменной');
para('Глава 2. Геометрия');
para('2.1. Планиметрия');
para('2.1.1. Треугольники');

// --- Глава 1 -------------------------------------------------------------
chapter('Глава 1. Алгебра');

para('Алгебра изучает операции над числами и выражениями, а также уравнения и функции. В этой главе собраны задачи на первообразную и определённый интеграл. Перед решением полезно повторить таблицу основных интегралов и свойства линейности.');

section('1.1. Интегралы');
para('Неопределённым интегралом функции f(x) называют множество всех её первообразных. Основные методы вычисления: разложение на простейшие дроби, замена переменной и интегрирование по частям. Ниже приведены упражнения для самостоятельного решения.');

subsection('1.1.1. Интегрирование рациональных дробей');
para('Если подынтегральная функция является правильной рациональной дробью, её раскладывают на сумму простейших дробей с неопределёнными коэффициентами. Этот приём сводит интеграл к сумме табличных.');

task('1. Вычислите интеграл: ∫ (x + 3) / (x² − 5x + 6) dx.');
task('2. Найдите интеграл: ∫ dx / (x² − 4).');
task('3. Вычислите интеграл: ∫ (2x + 1) / (x² + x) dx.');

subsection('1.1.2. Замена переменной');
para('Метод замены переменной основан на формуле ∫ f(g(x)) g′(x) dx = ∫ f(t) dt, где t = g(x). Удачная замена упрощает подынтегральное выражение.');

task('4. Вычислите интеграл: ∫ x · e^(x²) dx.');
task('5. Найдите интеграл: ∫ cos(3x) dx.');

// --- Глава 2 -------------------------------------------------------------
chapter('Глава 2. Геометрия');

section('2.1. Планиметрия');
para('Планиметрия изучает свойства фигур на плоскости. Для вычисления площадей и длин используют теоремы синусов и косинусов, формулу Герона и свойства подобия.');

subsection('2.1.1. Треугольники');
para('Площадь треугольника можно найти через основание и высоту, через две стороны и угол между ними, а также по формуле Герона, если известны все три стороны.');

task('6. В треугольнике ABC известно: AB = 13, BC = 14, AC = 15. Найдите площадь треугольника.');
task('7. В прямоугольном треугольнике катеты равны 5 и 12. Найдите гипотенузу.');

// --- Ответы --------------------------------------------------------------
page();
doc.fontSize(16).text('Ответы');
doc.moveDown(0.5).fontSize(11);
para('1. −5·ln|x − 2| + 6·ln|x − 3| + C');
para('2. (1/4)·ln|(x − 2)/(x + 2)| + C');
para('3. ln|x² + x| + C');
para('4. (1/2)·e^(x²) + C');
para('5. (1/3)·sin(3x) + C');
para('6. 84');
para('7. 13');

doc.end();

await once(stream, 'finish');
console.log('Создан', outPath);
