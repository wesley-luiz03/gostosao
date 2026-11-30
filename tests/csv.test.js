'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { converterCsv, parseNumero, parseData, ErroCsv } = require('../src/csv');

test('números no formato brasileiro', () => {
  assert.strictEqual(parseNumero('R$ 1.234,56'), 1234.56);
  assert.strictEqual(parseNumero('12,5'), 12.5);
  assert.strictEqual(parseNumero('12.50'), 12.5);
  assert.strictEqual(parseNumero('1.234.567'), 1234567);
  assert.ok(Number.isNaN(parseNumero('abc')));
});

test('datas em vários formatos', () => {
  assert.deepStrictEqual(parseData('27/11/2026'), { data: '2026-11-27', hora: null });
  assert.deepStrictEqual(parseData('2026-11-27 14:05'), { data: '2026-11-27', hora: '14:05' });
  assert.deepStrictEqual(parseData('1/2/26'), { data: '2026-02-01', hora: null });
  assert.strictEqual(parseData('31/02/2026'), null);
});

test('CSV com ; e cabeçalhos com acento', () => {
  const r = converterCsv('﻿Data;Produto;Qtd;Preço\n27/11/2026;Brownie;2;10,00\n28/11/2026;Oreo;1;13\n');
  assert.strictEqual(r.vendas.length, 2);
  assert.strictEqual(r.vendas[0].valorTotal, 20);
  assert.strictEqual(r.vendas[1].quantidade, 1);
});

test('CSV salvo pelo Excel em Windows-1252 (ANSI) mantém os acentos', () => {
  const ansi = Buffer.from('data;produto;valor_total;forma_pagamento\n27/11/2026;Brownie de Maracujá;10;Cartão Crédito\n', 'latin1');
  const r = converterCsv(ansi);
  assert.strictEqual(r.vendas[0].produto, 'Brownie de Maracujá');
  assert.strictEqual(r.vendas[0].pagamento, 'Cartão Crédito');
});

test('CSV em UTF-8 continua funcionando', () => {
  const r = converterCsv(Buffer.from('﻿data;produto;valor_total;forma_pagamento\n27/11/2026;Pão;10;Cartão\n', 'utf8'));
  assert.strictEqual(r.vendas[0].produto, 'Pão');
  assert.strictEqual(r.vendas[0].pagamento, 'Cartão');
});

test('CSV com , e valor total sem unitário', () => {
  const r = converterCsv('date,item,total\n2026-11-27,"Brownie, grande",15.5\n');
  assert.strictEqual(r.vendas[0].produto, 'Brownie, grande');
  assert.strictEqual(r.vendas[0].valorUnitario, 15.5);
});

test('linhas inválidas são relatadas, não derrubam a importação', () => {
  const r = converterCsv('data;produto;valor_total\n99/99/2026;X;1\n27/11/2026;;1\n27/11/2026;Y;abc\n27/11/2026;Z;5\n');
  assert.strictEqual(r.vendas.length, 1);
  assert.deepStrictEqual(r.erros.map((e) => e.linha), [2, 3, 4]);
});

test('colunas obrigatórias ausentes geram erro claro', () => {
  assert.throws(() => converterCsv('nome;idade\nA;1\n'), (e) => e instanceof ErroCsv && /data/.test(e.message));
  assert.throws(() => converterCsv(''), ErroCsv);
});
