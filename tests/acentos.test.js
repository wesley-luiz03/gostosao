'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { criarReparador } = require('../src/acentos');
const { converterCsv } = require('../src/csv');

const L = '�';

test('conserta palavras comuns com a letra perdida', () => {
  const r = criarReparador();
  assert.strictEqual(r(`Cart${L}o Cr${L}dito`), 'Cartão Crédito');
  assert.strictEqual(r(`Cart${L}o D${L}bito`), 'Cartão Débito');
  assert.strictEqual(r(`Brownie de Maracuj${L}`), 'Brownie de Maracujá');
  assert.strictEqual(r(`${L}gua`), 'Água');
  assert.strictEqual(r(`CART${L}O`), 'CARTÃO');
  assert.strictEqual(r(`Jo${L}o Silva`), 'João Silva');
});

test('aprende com as palavras corretas da própria planilha', () => {
  const r = criarReparador(['Brownie de Paçoquinha']);
  assert.strictEqual(r(`Brownie de Pa${L}oquinha`), 'Brownie de Paçoquinha');
});

test('na dúvida, não inventa', () => {
  const r = criarReparador(['Pó', 'Pá']);
  assert.strictEqual(r(`P${L}`), `P${L}`);
  assert.strictEqual(r(`Xyz${L}w`), `Xyz${L}w`);
  assert.strictEqual(r('Cartão'), 'Cartão');
});

test('planilha que já chega estragada é consertada na importação', () => {
  const r = converterCsv(`data;produto;valor_total;forma_pagamento\n27/11/2026;Brownie;10;Cart${L}o Cr${L}dito\n27/11/2026;Brownie;10;Dinheiro\n`);
  assert.strictEqual(r.vendas[0].pagamento, 'Cartão Crédito');
  assert.strictEqual(r.acentosConsertados, 1);
  assert.deepStrictEqual(r.acentosPendentes, []);
});

test('arquivo misturado: linhas em UTF-8 e em ANSI mantêm os acentos', () => {
  const buf = Buffer.concat([
    Buffer.from('data;produto;valor_total;forma_pagamento\n27/11/2026;Pão de mel;10;Cartão\n', 'utf8'),
    Buffer.from('28/11/2026;Maracujá;12;Crédito\n', 'latin1'),
  ]);
  const r = converterCsv(buf);
  assert.deepStrictEqual(r.vendas.map((v) => [v.produto, v.pagamento]), [['Pão de mel', 'Cartão'], ['Maracujá', 'Crédito']]);
});
