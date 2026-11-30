'use strict';
/**
 * Converte a planilha de vendas (CSV ou Excel .xlsx) em registros normalizados.
 * Aceita separador ";" ou ",", valores no formato brasileiro (R$ 1.234,56)
 * e datas dd/mm/aaaa, dd-mm-aaaa ou aaaa-mm-dd (com hora opcional).
 * As mesmas regras validam a venda lançada à mão no painel.
 */
const { parse } = require('csv-parse/sync');
const { repararVendas } = require('./acentos');

const MAX_LINHAS = 200000;

// Nome canônico -> apelidos aceitos no cabeçalho (já normalizados).
const COLUNAS = {
  data: ['data', 'date', 'dia', 'data_venda', 'data_da_venda', 'data_hora', 'datahora'],
  hora: ['hora', 'horario', 'time', 'hora_venda'],
  produto: ['produto', 'item', 'sabor', 'descricao', 'product', 'nome_produto'],
  quantidade: ['quantidade', 'qtd', 'qtde', 'quant', 'qty', 'unidades'],
  valorUnitario: ['valor_unitario', 'preco', 'preco_unitario', 'valor_unit', 'unit_price', 'vl_unitario'],
  valorTotal: ['valor_total', 'total', 'valor', 'subtotal', 'vl_total', 'valor_venda'],
  pagamento: ['forma_pagamento', 'pagamento', 'forma_de_pagamento', 'payment', 'meio_pagamento'],
  canal: ['canal', 'origem', 'channel', 'canal_venda'],
  pedido: ['pedido', 'id_pedido', 'numero_pedido', 'n_pedido', 'venda', 'id_venda', 'order_id', 'comanda'],
  cliente: ['cliente', 'nome_cliente', 'customer'],
};

function normalizarChave(txt) {
  return String(txt || '')
    .replace(/^﻿/, '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function detectarSeparador(texto) {
  const primeira = texto.split(/\r?\n/, 1)[0] || '';
  const conta = (c) => primeira.split(c).length - 1;
  const opcoes = [';', ',', '\t'].map((c) => [c, conta(c)]).sort((a, b) => b[1] - a[1]);
  return opcoes[0][1] > 0 ? opcoes[0][0] : ';';
}

function mapearCabecalho(cabecalho) {
  const mapa = {};
  cabecalho.forEach((col, idx) => {
    const chave = normalizarChave(col);
    for (const [canonico, apelidos] of Object.entries(COLUNAS)) {
      if (mapa[canonico] === undefined && apelidos.includes(chave)) mapa[canonico] = idx;
    }
  });
  return mapa;
}

function parseNumero(bruto) {
  if (bruto === undefined || bruto === null) return NaN;
  if (typeof bruto === 'number') return Number.isFinite(bruto) ? bruto : NaN; // célula numérica do Excel
  let s = String(bruto).trim().replace(/R\$/i, '').replace(/\s/g, '');
  if (!s) return NaN;
  const negativo = /^-|^\(.*\)$/.test(s);
  s = s.replace(/[()\-+]/g, '');
  if (s.includes(',')) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if ((s.match(/\./g) || []).length > 1) {
    s = s.replace(/\./g, '');
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  const n = Number(s);
  return negativo ? -n : n;
}

function dataValida(a, m, d) {
  const dt = new Date(Date.UTC(a, m - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const pad = (n) => String(n).padStart(2, '0');

// O Excel conta os dias a partir de 30/12/1899.
const EPOCA_EXCEL = Date.UTC(1899, 11, 30);

/** Data do Excel (o ExcelJS entrega o valor exibido como se fosse UTC). */
function dataDeDate(dt) {
  if (Number.isNaN(dt.getTime())) return null;
  const a = dt.getUTCFullYear();
  if (a < 1990 || a > 2100) return null;
  const h = dt.getUTCHours(), m = dt.getUTCMinutes();
  return {
    data: `${a}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`,
    hora: h || m ? `${pad(h)}:${pad(m)}` : null,
  };
}

/** Retorna { data: 'AAAA-MM-DD', hora: 'HH:MM' | null } ou null. */
function parseData(bruto) {
  if (bruto instanceof Date) return dataDeDate(bruto);
  if (typeof bruto === 'number') {
    // Número de série do Excel (célula de data sem formatação).
    if (bruto < 30000 || bruto > 80000) return null;
    return dataDeDate(new Date(EPOCA_EXCEL + Math.round(bruto * 86400) * 1000));
  }
  const s = String(bruto || '').trim();
  if (!s) return null;
  let a, m, d, resto;
  let r = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/);
  if (r) {
    [, a, m, d, resto] = r;
  } else {
    r = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)(.*)$/);
    if (!r) return null;
    [, d, m, a, resto] = r;
    if (a.length === 2) a = '20' + a;
  }
  a = Number(a); m = Number(m); d = Number(d);
  if (!dataValida(a, m, d)) return null;
  const h = String(resto || '').match(/(\d{1,2}):(\d{2})/);
  const hora = h && Number(h[1]) < 24 && Number(h[2]) < 60 ? `${pad(h[1])}:${h[2]}` : null;
  return { data: `${a}-${pad(m)}-${pad(d)}`, hora };
}

function parseHora(bruto) {
  if (bruto instanceof Date) {
    if (Number.isNaN(bruto.getTime())) return null;
    return `${pad(bruto.getUTCHours())}:${pad(bruto.getUTCMinutes())}`;
  }
  if (typeof bruto === 'number') {
    // Hora do Excel é uma fração do dia (0,5 = 12:00).
    if (bruto < 0 || bruto >= 1) return null;
    const min = Math.round(bruto * 1440);
    return min >= 1440 ? null : `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
  }
  const h = String(bruto || '').trim().match(/^(\d{1,2})(?::|h)(\d{2})?/i);
  if (!h || Number(h[1]) > 23) return null;
  const min = h[2] || '00';
  if (Number(min) > 59) return null;
  return `${pad(h[1])}:${min}`;
}

/**
 * O Excel no Windows salva "CSV (separado por vírgulas)" em Windows-1252 (ANSI),
 * não em UTF-8. Tenta UTF-8 primeiro; se os bytes não forem UTF-8 válido, lê como
 * Windows-1252 — assim "Cartão" não vira "Cart�o".
 */
function decodificar(buffer) {
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const ansi = new TextDecoder('windows-1252');
  try {
    return utf8.decode(buffer);
  } catch {
    // Arquivo misturado (ex.: linhas coladas de outra planilha): decide linha a linha,
    // para os acentos das linhas em UTF-8 não virarem "Ã£".
    const partes = [];
    let inicio = 0;
    for (let i = 0; i <= buffer.length; i++) {
      if (i === buffer.length || buffer[i] === 0x0a) {
        const linha = buffer.subarray(inicio, Math.min(i + 1, buffer.length));
        try { partes.push(utf8.decode(linha)); } catch { partes.push(ansi.decode(linha)); }
        inicio = i + 1;
      }
    }
    return partes.join('');
  }
}

function texto(v, max = 120) {
  if (v instanceof Date) v = Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  const s = String(v ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, max);
}

const vazio = (v) => v === undefined || v === null || (!(v instanceof Date) && typeof v !== 'number' && !String(v).trim());

/**
 * Valida e normaliza uma venda. `campo(nome)` devolve o valor bruto de cada coluna canônica.
 * @returns {{ venda: object } | { erro: string }}
 */
function normalizarRegistro(campo, { temQuantidade = true } = {}) {
  const dt = parseData(campo('data'));
  if (!dt) return { erro: `data inválida "${texto(campo('data'), 30)}"` };

  const produto = texto(campo('produto'), 80);
  if (!produto) return { erro: 'produto em branco' };

  const quantidade = !temQuantidade || vazio(campo('quantidade')) ? 1 : parseNumero(campo('quantidade'));
  if (!Number.isFinite(quantidade) || quantidade <= 0 || quantidade > 100000) return { erro: 'quantidade inválida' };

  let unit = parseNumero(campo('valorUnitario'));
  let total = parseNumero(campo('valorTotal'));
  if (!Number.isFinite(total) && Number.isFinite(unit)) total = unit * quantidade;
  if (!Number.isFinite(unit) && Number.isFinite(total)) unit = total / quantidade;
  if (!Number.isFinite(total) || total < 0 || total > 1e8) return { erro: 'valor inválido' };

  const hora = vazio(campo('hora')) ? dt.hora : parseHora(campo('hora')) || dt.hora;

  return {
    venda: {
      data: dt.data,
      hora: hora || null,
      produto,
      quantidade: Math.round(quantidade * 1000) / 1000,
      valorUnitario: Math.round(unit * 100) / 100,
      valorTotal: Math.round(total * 100) / 100,
      pagamento: texto(campo('pagamento'), 40) || null,
      canal: texto(campo('canal'), 40) || null,
      pedido: texto(campo('pedido'), 40) || null,
      cliente: texto(campo('cliente'), 80) || null,
    },
  };
}

/**
 * Converte linhas já lidas (a primeira é o cabeçalho) em vendas.
 * `numeros[i]` é o número da linha na planilha original (para as mensagens de erro).
 */
function converterLinhas(linhas, numeros) {
  if (linhas.length < 2) throw new ErroCsv('O arquivo precisa ter um cabeçalho e pelo menos uma linha de venda.');
  if (linhas.length - 1 > MAX_LINHAS) throw new ErroCsv(`O arquivo tem mais de ${MAX_LINHAS} linhas.`);

  const cabecalho = linhas[0].map((c) => texto(c, 60));
  const mapa = mapearCabecalho(cabecalho);
  const faltando = [];
  if (mapa.data === undefined) faltando.push('data');
  if (mapa.produto === undefined) faltando.push('produto');
  if (mapa.valorTotal === undefined && mapa.valorUnitario === undefined) faltando.push('valor_total ou valor_unitario');
  if (faltando.length) {
    throw new ErroCsv(`Colunas obrigatórias não encontradas: ${faltando.join(', ')}. Baixe o modelo de planilha para ver o formato.`);
  }

  const vendas = [];
  const erros = [];
  const opcoes = { temQuantidade: mapa.quantidade !== undefined };

  for (let i = 1; i < linhas.length; i++) {
    const linha = linhas[i];
    if (linha.every(vazio)) continue;
    const r = normalizarRegistro((nome) => (mapa[nome] === undefined ? '' : linha[mapa[nome]]), opcoes);
    if (r.erro) erros.push({ linha: numeros ? numeros[i] : i + 1, motivo: r.erro });
    else vendas.push(r.venda);
  }

  // Letras que já chegaram perdidas ("Cart�o"): recupera pelas palavras conhecidas.
  const acentos = repararVendas(vendas);

  const usadas = new Set(Object.values(mapa));
  return {
    vendas,
    erros,
    acentosConsertados: acentos.consertados,
    acentosPendentes: acentos.pendentes.slice(0, 20),
    totalLinhas: linhas.length - 1,
    colunas: Object.keys(mapa),
    // Quais colunas da planilha viraram quais campos do painel (para a prévia).
    mapeamento: Object.entries(mapa).map(([campo, idx]) => ({ campo, original: cabecalho[idx] })),
    ignoradas: cabecalho.filter((c, idx) => c && !usadas.has(idx)),
  };
}

/**
 * @param {string|Buffer} conteudo
 * @returns {{ vendas: object[], erros: {linha:number, motivo:string}[], totalLinhas: number, colunas: string[] }}
 */
function converterCsv(conteudo) {
  const textoCsv = Buffer.isBuffer(conteudo) ? decodificar(conteudo) : String(conteudo);
  if (!textoCsv.trim()) throw new ErroCsv('O arquivo está vazio.');

  let linhas;
  try {
    linhas = parse(textoCsv, {
      delimiter: detectarSeparador(textoCsv),
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
      relax_quotes: true,
      trim: true,
    });
  } catch (e) {
    throw new ErroCsv(`Não foi possível ler o CSV: ${e.message}`);
  }
  return converterLinhas(linhas);
}

/** Valor "cru" de uma célula do ExcelJS: fórmulas viram o resultado, texto rico vira texto. */
function valorCelula(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date || typeof v !== 'object') return v;
  if ('result' in v) return valorCelula(v.result);
  if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
  if ('text' in v) return String(v.text);
  return '';
}

async function converterXlsx(buffer) {
  const ExcelJS = require('exceljs');
  const livro = new ExcelJS.Workbook();
  try {
    await livro.xlsx.load(buffer);
  } catch {
    throw new ErroCsv('Não foi possível ler a planilha do Excel. Confira se o arquivo é .xlsx (o formato antigo .xls não é aceito).');
  }
  const aba = livro.worksheets.find((w) => w.actualRowCount > 0);
  if (!aba) throw new ErroCsv('A planilha do Excel está vazia.');
  if (aba.actualRowCount - 1 > MAX_LINHAS) throw new ErroCsv(`O arquivo tem mais de ${MAX_LINHAS} linhas.`);

  const linhas = [];
  const numeros = [];
  aba.eachRow({ includeEmpty: false }, (linha) => {
    const valores = [];
    for (let c = 1; c <= linha.cellCount; c++) valores.push(valorCelula(linha.getCell(c).value));
    linhas.push(valores);
    numeros.push(linha.number);
  });
  return converterLinhas(linhas, numeros);
}

const EH_XLSX = /\.xlsx$/i;

/** Lê CSV ou .xlsx conforme a extensão (o .xlsx também é reconhecido pela assinatura ZIP). */
async function converterArquivo(buffer, nome = '') {
  const zip = buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (EH_XLSX.test(nome) || zip) {
    if (!zip) throw new ErroCsv('Esse arquivo não parece ser uma planilha do Excel válida.');
    return converterXlsx(buffer);
  }
  return converterCsv(buffer);
}

class ErroCsv extends Error {}

module.exports = { converterCsv, converterArquivo, converterLinhas, normalizarRegistro, parseNumero, parseData, parseHora, ErroCsv };
