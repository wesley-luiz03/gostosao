'use strict';
/**
 * Conserta acentos estragados ("Cart�o") nas vendas já importadas.
 * Guarda uma cópia de data/vendas.json antes de mudar qualquer coisa.
 *   npm run reparar-acentos            -> conserta
 *   npm run reparar-acentos -- --ver   -> só mostra o que mudaria
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { repararVendas } = require('../src/acentos');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const ARQUIVO = path.join(DATA_DIR, 'vendas.json');
const soVer = process.argv.includes('--ver');

if (!fs.existsSync(ARQUIVO)) { console.log('Nenhuma venda importada ainda.'); process.exit(0); }
const base = JSON.parse(fs.readFileSync(ARQUIVO, 'utf8'));
const antes = base.vendas.map((v) => ({ ...v }));
const { consertados, pendentes } = repararVendas(base.vendas);

const trocas = new Map();
base.vendas.forEach((v, i) => {
  for (const c of ['produto', 'pagamento', 'canal', 'cliente']) {
    if (antes[i][c] !== v[c]) trocas.set(`${antes[i][c]} → ${v[c]}`, (trocas.get(`${antes[i][c]} → ${v[c]}`) || 0) + 1);
  }
});

if (!consertados) console.log('Nada para consertar.');
else {
  console.log(`${consertados} ${consertados === 1 ? 'texto consertado' : 'textos consertados'}:`);
  for (const [t, n] of trocas) console.log(`  ${t}  (${n}x)`);
}
if (pendentes.length) console.log(`Sem conserto (a letra se perdeu e há dúvida): ${pendentes.join(', ')}`);

if (consertados && !soVer) {
  const copia = path.join(DATA_DIR, `vendas.antes-do-reparo-${Date.now()}.json`);
  fs.copyFileSync(ARQUIVO, copia);
  const tmp = ARQUIVO + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(base));
  fs.renameSync(tmp, ARQUIVO);
  console.log(`Salvo. Cópia do original em ${copia}`);
} else if (soVer && consertados) console.log('(--ver: nada foi gravado)');
