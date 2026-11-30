'use strict';
/** Gera exemplo/vendas-exemplo.csv com ~14 meses de vendas fictícias para testar o painel. */
const fs = require('fs');
const path = require('path');

const PRODUTOS = [
  ['Brownie Tradicional', 10, 30],
  ['Brownie de Ninho com Nutella', 15, 24],
  ['Brownie de Doce de Leite', 12, 14],
  ['Brownie de Oreo', 13, 12],
  ['Brownie de Brigadeiro', 12, 11],
  ['Brownie de Pistache', 18, 6],
  ['Brownie Red Velvet', 14, 5],
  ['Caixa Presente (4 un.)', 48, 4],
];
const PAGAMENTOS = [['Pix', 55], ['Cartão de crédito', 20], ['Cartão de débito', 15], ['Dinheiro', 10]];
const CANAIS = [['Instagram', 40], ['WhatsApp', 35], ['Loja', 20], ['iFood', 5]];
// Clientes fictícios: poucos voltam muito, muitos compram uma vez ou outra.
const NOMES = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eduarda', 'Felipe', 'Gabriela', 'Henrique', 'Isabela', 'João', 'Larissa', 'Marcos', 'Natália', 'Otávio', 'Paula', 'Rafael', 'Sofia', 'Tiago', 'Vitória', 'Yasmin'];
const SOBRENOMES = ['Silva', 'Souza', 'Oliveira', 'Lima', 'Pereira', 'Costa', 'Almeida', 'Ribeiro'];
const CLIENTES = [];
NOMES.forEach((n, i) => SOBRENOMES.forEach((s, j) => CLIENTES.push([`${n} ${s}`, 1 + ((i * 7 + j * 3) % 11 === 0 ? 25 : (i + j) % 5)])));

let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const sortear = (lista) => {
  const total = lista.reduce((s, x) => s + x[x.length - 1], 0);
  let r = rnd() * total;
  for (const x of lista) { r -= x[x.length - 1]; if (r <= 0) return x; }
  return lista[0];
};
const pad = (n) => String(n).padStart(2, '0');
const brl = (n) => n.toFixed(2).replace('.', ',');

const fim = new Date(Date.UTC(2026, 10, 27));
const inicio = new Date(Date.UTC(2025, 8, 1));
const linhas = ['data;hora;pedido;produto;quantidade;valor_unitario;valor_total;forma_pagamento;canal;cliente'];
let pedido = 1000;

for (let d = new Date(inicio); d <= fim; d.setUTCDate(d.getUTCDate() + 1)) {
  const dow = d.getUTCDay();
  if (dow === 1) continue; // segunda: loja fechada
  const mes = d.getUTCMonth();
  const crescimento = 1 + (d - inicio) / (fim - inicio) * 0.6;
  const sazonal = mes === 11 ? 1.8 : mes === 1 ? 1.3 : mes === 4 ? 1.25 : 1;
  const fds = dow === 0 || dow === 6 ? 1.6 : dow === 5 ? 1.3 : 1;
  const pedidos = Math.round((6 + rnd() * 8) * crescimento * sazonal * fds);
  const data = `${pad(d.getUTCDate())}/${pad(mes + 1)}/${d.getUTCFullYear()}`;
  for (let p = 0; p < pedidos; p++) {
    pedido++;
    const hora = `${pad(10 + Math.floor(rnd() * 11))}:${pad(Math.floor(rnd() * 60))}`;
    const pag = sortear(PAGAMENTOS)[0];
    const canal = sortear(CANAIS)[0];
    const cliente = canal === 'Loja' && rnd() < 0.6 ? '' : sortear(CLIENTES)[0]; // na loja, muita gente não se identifica
    const itens = 1 + Math.floor(rnd() * rnd() * 3);
    for (let i = 0; i < itens; i++) {
      const [prod, preco] = sortear(PRODUTOS);
      const qtd = 1 + Math.floor(rnd() * rnd() * 4);
      linhas.push([data, hora, pedido, prod, qtd, brl(preco), brl(preco * qtd), pag, canal, cliente].join(';'));
    }
  }
}
const destino = path.join(__dirname, '..', 'exemplo', 'vendas-exemplo.csv');
fs.writeFileSync(destino, '﻿' + linhas.join('\r\n') + '\r\n');
console.log(`${linhas.length - 1} linhas gravadas em ${destino}`);
