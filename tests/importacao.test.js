'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ExcelJS = require('exceljs');
const { converterArquivo, normalizarRegistro, parseData, parseHora, ErroCsv } = require('../src/csv');
const { planejarImportacao } = require('../src/importacao');

const venda = (data, produto, valorTotal, extra = {}) => ({ data, hora: null, produto, quantidade: 1, valorUnitario: valorTotal, valorTotal, pedido: null, ...extra });

test('somar: o mesmo arquivo duas vezes não duplica', () => {
  const a = [venda('2026-11-01', 'Brownie', 10), venda('2026-11-02', 'Oreo', 13)];
  const p = planejarImportacao(a, a.map((v) => ({ ...v })), 'adicionar');
  assert.strictEqual(p.entram, 0);
  assert.strictEqual(p.repetidas, 2);
  assert.strictEqual(p.vendas.length, 2);
});

test('somar: vendas iguais legítimas são contadas, não descartadas', () => {
  const atuais = [venda('2026-11-01', 'Brownie', 10), venda('2026-11-01', 'Brownie', 10)];
  const novas = [venda('2026-11-01', 'Brownie', 10), venda('2026-11-01', 'Brownie', 10), venda('2026-11-01', 'Brownie', 10)];
  const p = planejarImportacao(atuais, novas, 'adicionar');
  assert.strictEqual(p.entram, 1);
  assert.strictEqual(p.repetidas, 2);
});

test('somar: mesmo produto em outro pedido não é repetição', () => {
  const atuais = [venda('2026-11-01', 'Brownie', 10, { pedido: '1' })];
  const p = planejarImportacao(atuais, [venda('2026-11-01', 'Brownie', 10, { pedido: '2' })], 'adicionar');
  assert.strictEqual(p.entram, 1);
});

test('trocar dias: só os dias da planilha mudam', () => {
  const atuais = [venda('2026-11-01', 'A', 1), venda('2026-11-02', 'B', 2), venda('2026-11-02', 'C', 3)];
  const p = planejarImportacao(atuais, [venda('2026-11-02', 'D', 4)], 'dias');
  assert.deepStrictEqual(p.vendas.map((v) => v.produto), ['A', 'D']);
  assert.strictEqual(p.saem, 2);
  assert.strictEqual(p.dias, 1);
});

test('substituir: a planilha vira a base, em ordem de data', () => {
  const p = planejarImportacao([venda('2026-01-01', 'A', 1)], [venda('2026-11-02', 'B', 2), venda('2026-11-01', 'C', 3)], 'substituir');
  assert.deepStrictEqual(p.vendas.map((v) => v.produto), ['C', 'B']);
  assert.strictEqual(p.saem, 1);
});

test('datas e horas vindas do Excel', () => {
  assert.deepStrictEqual(parseData(new Date(Date.UTC(2026, 10, 27))), { data: '2026-11-27', hora: null });
  assert.deepStrictEqual(parseData(new Date(Date.UTC(2026, 10, 27, 14, 30))), { data: '2026-11-27', hora: '14:30' });
  assert.deepStrictEqual(parseData(46353), { data: '2026-11-27', hora: null }); // número de série
  assert.strictEqual(parseHora(0.5), '12:00');
  assert.strictEqual(parseHora(new Date(Date.UTC(1899, 11, 30, 9, 5))), '09:05');
});

test('planilha .xlsx com datas, fórmulas e números', async () => {
  const livro = new ExcelJS.Workbook();
  const aba = livro.addWorksheet('Vendas');
  aba.addRow(['Data', 'Hora', 'Sabor', 'Qtd', 'Preço', 'Total', 'Pagamento']);
  aba.addRow([new Date(Date.UTC(2026, 10, 27)), 0.6041666667, 'Brownie de Maracujá', 2, 12.5, { formula: 'D2*E2', result: 25 }, 'Cartão']);
  aba.addRow([]);
  aba.addRow(['27/11/2026', '', 'Sem valor', 1, '', '', '']);
  aba.addRow(['28/11/2026', '15:00', 'Oreo', 1, '13,00', '', 'Pix']);
  const buffer = Buffer.from(await livro.xlsx.writeBuffer());

  const r = await converterArquivo(buffer, 'vendas.xlsx');
  assert.strictEqual(r.vendas.length, 2);
  assert.deepStrictEqual(
    { data: r.vendas[0].data, hora: r.vendas[0].hora, produto: r.vendas[0].produto, total: r.vendas[0].valorTotal },
    { data: '2026-11-27', hora: '14:30', produto: 'Brownie de Maracujá', total: 25 },
  );
  assert.strictEqual(r.vendas[1].valorTotal, 13);
  assert.deepStrictEqual(r.erros, [{ linha: 4, motivo: 'valor inválido' }], 'o número da linha é o do Excel, contando a linha vazia');
  assert.ok(r.mapeamento.some((m) => m.campo === 'produto' && m.original === 'Sabor'));
});

test('arquivo com extensão .xlsx que não é Excel', async () => {
  await assert.rejects(converterArquivo(Buffer.from('data;produto\n'), 'falso.xlsx'), ErroCsv);
});

test('venda manual passa pelas mesmas regras', () => {
  const campos = { data: '2026-11-30', produto: '  Brownie  ', quantidade: '3', valorUnitario: '10,00' };
  const r = normalizarRegistro((k) => campos[k] ?? '');
  assert.strictEqual(r.venda.valorTotal, 30);
  assert.strictEqual(r.venda.produto, 'Brownie');
  assert.match(normalizarRegistro((k) => ({ ...campos, quantidade: '0' })[k] ?? '').erro, /quantidade/);
});
