'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Base de teste isolada: nunca toca no data/ de verdade.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gostosao-teste-'));
process.env.DATA_DIR = DATA_DIR;
const app = require('../server');

let srv, base, headers;
test.before(() => new Promise((ok) => { srv = app.listen(0, () => { base = `http://127.0.0.1:${srv.address().port}`; ok(); }); }));
test.after(() => { srv.close(); fs.rmSync(DATA_DIR, { recursive: true, force: true }); });

const login = (usuario, senha) => fetch(base + '/api/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario, senha }),
});

const planilha = (conteudo, nome = 'teste.csv', modo = 'substituir') => {
  const form = new FormData();
  form.append('modo', modo);
  form.append('arquivo', new Blob([conteudo]), nome);
  return form;
};
const enviar = async (rota, form) => {
  const r = await fetch(base + rota, { method: 'POST', headers, body: form });
  return { status: r.status, corpo: await r.json() };
};
const json = async (rota, metodo = 'GET', dados) => {
  const r = await fetch(base + rota, {
    method: metodo,
    headers: { ...headers, ...(dados ? { 'Content-Type': 'application/json' } : {}) },
    body: dados ? JSON.stringify(dados) : undefined,
  });
  return { status: r.status, corpo: await r.json() };
};
const vendas = async () => (await json('/api/vendas')).corpo.vendas;

test('rotas protegidas exigem login', async () => {
  assert.strictEqual((await fetch(base + '/api/vendas')).status, 401);
  assert.strictEqual((await fetch(base + '/api/historico')).status, 401);
  assert.strictEqual((await fetch(base + '/api/metas')).status, 401);
  const r = await fetch(base + '/', { redirect: 'manual' });
  assert.strictEqual(r.status, 302);
  assert.strictEqual(r.headers.get('location'), '/login');
});

test('senha errada é recusada', async () => {
  const r = await login('admin', 'errada');
  assert.strictEqual(r.status, 401);
  assert.strictEqual(r.headers.get('set-cookie'), null);
});

test('login padrão', async () => {
  const r = await login('admin', 'Admin@1234!$');
  assert.strictEqual(r.status, 200);
  const cookie = r.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  headers = { cookie: cookie.split(';')[0] };
});

const CSV = 'data;hora;produto;quantidade;valor_unitario\n27/11/2026;10:00;Brownie;2;10,00\n27/11/2026;11:00;Oreo;1;13\n28/11/2026;12:00;Brownie;1;10\n';

test('prévia mostra o que vai acontecer sem gravar nada', async () => {
  const { status, corpo } = await enviar('/api/importar/previa', planilha(CSV));
  assert.strictEqual(status, 200, JSON.stringify(corpo));
  assert.strictEqual(corpo.validas, 3);
  assert.strictEqual(corpo.entram, 3);
  assert.deepStrictEqual(corpo.periodo, { inicio: '2026-11-27', fim: '2026-11-28' });
  assert.ok(corpo.mapeamento.some((m) => m.campo === 'valorUnitario' && m.original === 'valor_unitario'));
  assert.strictEqual(corpo.amostra.length, 3);
  assert.strictEqual((await vendas()).length, 0, 'a prévia não pode gravar');
});

test('importar, somar sem duplicar, trocar dias e desfazer', async () => {
  let r = await enviar('/api/importar', planilha(CSV));
  assert.strictEqual(r.status, 200, JSON.stringify(r.corpo));
  assert.strictEqual(r.corpo.importadas, 3);
  assert.ok(r.corpo.historicoId);
  assert.strictEqual((await vendas())[0].valorTotal, 20);

  // Mesmo arquivo de novo no modo "somar": nada entra.
  r = await enviar('/api/importar/previa', planilha(CSV, 'teste.csv', 'adicionar'));
  assert.strictEqual(r.corpo.entram, 0);
  assert.strictEqual(r.corpo.repetidas, 3);
  r = await enviar('/api/importar', planilha(CSV + '29/11/2026;09:00;Pistache;1;18\n', 'mais.csv', 'adicionar'));
  assert.strictEqual(r.corpo.importadas, 1);
  assert.strictEqual(r.corpo.repetidas, 3);
  assert.strictEqual((await vendas()).length, 4);

  // Trocar só o dia 27: sai o que havia nele, os outros dias ficam.
  r = await enviar('/api/importar', planilha('data;produto;valor_total\n27/11/2026;Ninho;50\n', 'dia27.csv', 'dias'));
  assert.strictEqual(r.corpo.saem, 2);
  const depois = await vendas();
  assert.deepStrictEqual(depois.map((v) => v.produto), ['Ninho', 'Brownie', 'Pistache']);

  // Desfazer a troca de dias volta para as 4 vendas.
  const restaurou = await json(`/api/historico/${r.corpo.historicoId}/restaurar`, 'POST');
  assert.strictEqual(restaurou.status, 200);
  assert.strictEqual((await vendas()).length, 4);

  const { corpo } = await json('/api/historico');
  assert.ok(corpo.itens.length >= 4);
  assert.strictEqual(corpo.itens[0].acao, 'restauracao');
});

test('nome do arquivo com acento chega inteiro', async () => {
  const r = await enviar('/api/importar/previa', planilha(CSV, 'vendas março – Gostosão.csv'));
  assert.strictEqual(r.status, 200, JSON.stringify(r.corpo));
  assert.strictEqual(r.corpo.arquivo, 'vendas março _ Gostosão.csv');
});

test('histórico recusa ids inválidos', async () => {
  assert.strictEqual((await json('/api/historico/..%2F..%2Fvendas/restaurar', 'POST')).status, 404);
  assert.strictEqual((await json('/api/historico/1234567890123-abcdef/restaurar', 'POST')).status, 404);
});

test('venda manual: lançar, validar e excluir', async () => {
  const ruim = await json('/api/vendas', 'POST', { data: '31/02/2026', produto: 'X', valorUnitario: '10' });
  assert.strictEqual(ruim.status, 400);
  assert.match(ruim.corpo.erro, /data/);

  const ok = await json('/api/vendas', 'POST', {
    data: '2026-11-30', hora: '15:20', produto: 'Brownie de Ninho', quantidade: 2, valorUnitario: '15,50', pagamento: 'Pix', cliente: 'Maria',
  });
  assert.strictEqual(ok.status, 201, JSON.stringify(ok.corpo));
  assert.strictEqual(ok.corpo.venda.valorTotal, 31);
  assert.match(ok.corpo.venda.id, /^m-/);
  const lista = await vendas();
  assert.strictEqual(lista[lista.length - 1].id, ok.corpo.venda.id);

  assert.strictEqual((await json('/api/vendas/qualquer', 'DELETE')).status, 400);
  assert.strictEqual((await json(`/api/vendas/${ok.corpo.venda.id}`, 'DELETE')).status, 200);
  assert.ok(!(await vendas()).some((v) => v.id === ok.corpo.venda.id));
});

test('metas mensais', async () => {
  assert.strictEqual((await json('/api/metas/2026-13', 'PUT', { valor: 10 })).status, 400);
  assert.strictEqual((await json('/api/metas/2026-11', 'PUT', { valor: 'abc' })).status, 400);
  let r = await json('/api/metas/2026-11', 'PUT', { valor: 15000 });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual((await json('/api/metas')).corpo.metas, { '2026-11': 15000 });
  r = await json('/api/metas/2026-11', 'PUT', { valor: null });
  assert.deepStrictEqual(r.corpo.metas, {});
});

test('arquivos inválidos, CSRF e limpeza com desfazer', async () => {
  assert.strictEqual((await enviar('/api/importar', planilha('x', 'planilha.pdf'))).status, 400);
  assert.strictEqual((await enviar('/api/importar', planilha('x', 'planilha.xlsx'))).status, 400);

  const csrf = await fetch(base + '/api/vendas', { method: 'DELETE', headers: { ...headers, origin: 'https://malicioso.example' } });
  assert.strictEqual(csrf.status, 403);

  const antes = (await vendas()).length;
  const limpeza = await json('/api/vendas', 'DELETE');
  assert.strictEqual(limpeza.status, 200);
  assert.strictEqual((await vendas()).length, 0);
  await json(`/api/historico/${limpeza.corpo.historicoId}/restaurar`, 'POST');
  assert.strictEqual((await vendas()).length, antes);
});
