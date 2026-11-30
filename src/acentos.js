'use strict';
/**
 * Conserta palavras que chegaram com "�" (U+FFFD) no lugar da letra acentuada,
 * como "Cart�o Cr�dito". Isso acontece quando a planilha foi salva em ANSI e
 * alguma ferramenta a leu como UTF-8 antes de chegar ao painel: a letra original
 * se perde, mas dá para recuperar a palavra comparando com palavras conhecidas.
 *
 * Cada "�" vale exatamente uma letra acentuada. Só troca quando existe UMA palavra
 * conhecida que encaixa; se houver dúvida, deixa como está (melhor do que inventar).
 */

const PERDIDO = '�';

// Palavras acentuadas comuns em vendas de doceria/loja (e nomes de clientes).
const DICIONARIO = `
cartão cartões crédito débito pré pós não informação opção padrão promoção promoções balcão coração
transferência espécie refeição alimentação devolução cortesia aplicativo entrega retirada
maracujá limão limões pão pães avelã açaí paçoca café cafés açúcar abóbora maçã côco chá água
amêndoa amêndoas pêssego caramelizado gelado mamão melão romã jabuticaba goiabada cupuaçu
mousse brûlée crème pistache média médio família mini três dúzia unidade unidades sabor sabores
mês número código também até já está são você único única especial delícia
joão josé antônio antônia conceição glória vitória otávio natália júlia lúcia lúcio mônica fábio
fábia márcio márcia sérgio cláudia cláudio flávia flávio patrícia letícia inês luís cecília emília
valéria vinícius andré andréa simão estêvão sebastião tânia vânia sônia débora bárbara jéssica
lívia lígia laís taís thaís adrião célia célio rogério rúbia zé gonçalves magalhães guimarães
simões araújo brandão falcão romão assunção são paulo ribeirão conceição piauí paraná amapá goiás
`.trim().split(/\s+/);

const minuscula = (s) => s.toLocaleLowerCase('pt-BR');
const temAcento = (s) => /[^\u0000-\u007F]/.test(s);
const PALAVRA = /[\p{L}�]+/gu;

/** Cria um reparador que conhece o dicionário e as palavras corretas de `textosConhecidos`. */
function criarReparador(textosConhecidos = []) {
  const porTamanho = new Map();
  const adicionar = (palavra) => {
    const p = minuscula(palavra);
    if (!temAcento(p) || p.includes(PERDIDO)) return;
    const n = [...p].length;
    if (!porTamanho.has(n)) porTamanho.set(n, new Set());
    porTamanho.get(n).add(p);
  };
  DICIONARIO.forEach(adicionar);
  for (const t of textosConhecidos) for (const p of String(t || '').match(PALAVRA) || []) adicionar(p);

  function consertarPalavra(palavra, inicio) {
    const letras = [...palavra];
    const candidatos = porTamanho.get(letras.length);
    if (!candidatos) return palavra;
    const encontrados = [...candidatos].filter((c) => [...c].every((letra, i) => (
      letras[i] === PERDIDO ? temAcento(letra) : minuscula(letras[i]) === letra
    )));
    if (encontrados.length !== 1) return palavra;
    const certo = encontrados[0];
    const visiveis = letras.filter((l) => l !== PERDIDO);
    // Mantém maiúsculas/minúsculas como estavam.
    if (visiveis.length > 1 && visiveis.every((l) => l === l.toLocaleUpperCase('pt-BR') && l !== minuscula(l))) return certo.toLocaleUpperCase('pt-BR');
    const primeira = letras[0] === PERDIDO ? (inicio ? 'M' : 'm') : letras[0];
    const maiuscula = primeira !== minuscula(primeira);
    return maiuscula ? certo.charAt(0).toLocaleUpperCase('pt-BR') + certo.slice(1) : certo;
  }

  return function reparar(texto) {
    if (typeof texto !== 'string' || !texto.includes(PERDIDO)) return texto;
    return texto.replace(PALAVRA, (palavra, pos) => (palavra.includes(PERDIDO) ? consertarPalavra(palavra, pos === 0) : palavra));
  };
}

const CAMPOS_TEXTO = ['produto', 'pagamento', 'canal', 'cliente'];

/**
 * Conserta os textos das vendas (no lugar) e diz quantos valores mudaram
 * e quantos ainda têm "�" sem conserto.
 */
function repararVendas(vendas, textosExtras = []) {
  const conhecidos = [...textosExtras];
  for (const v of vendas) for (const c of CAMPOS_TEXTO) if (v[c] && !v[c].includes(PERDIDO)) conhecidos.push(v[c]);
  const reparar = criarReparador(conhecidos);
  let consertados = 0;
  const pendentes = new Set();
  for (const v of vendas) {
    for (const c of CAMPOS_TEXTO) {
      if (!v[c] || !v[c].includes(PERDIDO)) continue;
      const novo = reparar(v[c]);
      if (novo !== v[c]) { v[c] = novo; consertados++; }
      if (novo.includes(PERDIDO)) pendentes.add(novo);
    }
  }
  return { consertados, pendentes: [...pendentes] };
}

module.exports = { criarReparador, repararVendas, PERDIDO };
