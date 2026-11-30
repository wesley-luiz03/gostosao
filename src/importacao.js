'use strict';
/**
 * Decide como as vendas de uma planilha entram na base, conforme o modo:
 *  - substituir: a planilha passa a ser a base inteira;
 *  - adicionar: soma à base, ignorando vendas que já estão lá (mesma data, hora,
 *    pedido, produto, quantidade e valor);
 *  - dias: troca só os dias que aparecem na planilha e mantém os outros.
 *
 * Na comparação de "adicionar", vendas idênticas são contadas, não só marcadas:
 * se a base tem 2 vendas iguais e a planilha tem 3, entra 1. Assim, importar
 * o mesmo arquivo duas vezes não duplica nada, mas duas vendas legítimas iguais
 * no mesmo dia (sem hora/pedido) continuam sendo duas.
 */

const MODOS = ['substituir', 'adicionar', 'dias'];

const chaveVenda = (v) => [
  v.data, v.hora || '', v.pedido || '', String(v.produto).toLowerCase(), v.quantidade, v.valorTotal,
].join('|');

const ordenar = (vendas) =>
  vendas.sort((a, b) => (a.data + (a.hora || '')).localeCompare(b.data + (b.hora || '')));

/**
 * @returns {{ vendas: object[], entram: number, repetidas: number, saem: number, dias: number }}
 */
function planejarImportacao(atuais, novas, modo) {
  if (modo === 'adicionar') {
    const contagem = new Map();
    for (const v of atuais) { const k = chaveVenda(v); contagem.set(k, (contagem.get(k) || 0) + 1); }
    const entram = [];
    let repetidas = 0;
    for (const v of novas) {
      const k = chaveVenda(v);
      const n = contagem.get(k) || 0;
      if (n > 0) { contagem.set(k, n - 1); repetidas++; } else entram.push(v);
    }
    return { vendas: ordenar(atuais.concat(entram)), entram: entram.length, repetidas, saem: 0, dias: 0 };
  }

  if (modo === 'dias') {
    const dias = new Set(novas.map((v) => v.data));
    const mantidas = atuais.filter((v) => !dias.has(v.data));
    return {
      vendas: ordenar(mantidas.concat(novas)),
      entram: novas.length,
      repetidas: 0,
      saem: atuais.length - mantidas.length,
      dias: dias.size,
    };
  }

  return { vendas: ordenar(novas.slice()), entram: novas.length, repetidas: 0, saem: atuais.length, dias: 0 };
}

module.exports = { MODOS, planejarImportacao, chaveVenda, ordenar };
