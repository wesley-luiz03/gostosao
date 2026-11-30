'use strict';
/* Painel de vendas do Gostosão: lê /api/vendas (JSON gerado a partir da planilha)
   e monta os relatórios diário, semanal, mensal, anual e por datas no navegador.
   O estado da tela (período, data, comparação e filtros) fica no endereço da página,
   então recarregar, voltar e mandar o link funcionam. */
(() => {
  // ---------- Utilidades ----------
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const brlCurto = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  const num = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
  const pct = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 0 });
  const pad = (n) => String(n).padStart(2, '0');
  const normalizar = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const maiuscula = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const ISO = /^\d{4}-\d{2}-\d{2}$/;

  // Datas tratadas sempre como 'AAAA-MM-DD' em UTC, para não sofrer com fuso.
  const paraData = (iso) => { const [a, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(a, m - 1, d)); };
  const paraIso = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  const somarDias = (iso, n) => { const d = paraData(iso); d.setUTCDate(d.getUTCDate() + n); return paraIso(d); };
  const diasEntre = (a, b) => Math.round((paraData(b) - paraData(a)) / 864e5);
  const menosUmAno = (iso) => {
    const [a, m, d] = iso.split('-').map(Number);
    const ultimo = new Date(Date.UTC(a - 1, m, 0)).getUTCDate();
    return `${a - 1}-${pad(m)}-${pad(Math.min(d, ultimo))}`;
  };
  const hojeIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const agoraHora = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fmt = (iso, opcoes) => paraData(iso).toLocaleDateString('pt-BR', { timeZone: 'UTC', ...opcoes });
  const dataCurta = (iso) => fmt(iso, { day: '2-digit', month: '2-digit' });
  const dataLonga = (iso) => fmt(iso, { day: '2-digit', month: '2-digit', year: 'numeric' });
  const diaSemana = (iso) => (paraData(iso).getUTCDay() + 6) % 7; // 0 = segunda
  const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const MESES_LONGOS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const DIAS_SEMANA = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];
  const PERIODOS = ['dia', 'semana', 'mes', 'ano', 'intervalo'];
  const CAMPOS_FILTRO = { produto: 'Produto', pagamento: 'Pagamento', canal: 'Canal', cliente: 'Cliente' };
  const NAO_INFORMADO = 'Não informado';

  /** "10,50" / "R$ 1.234,56" / "10.5" -> número */
  function numeroBr(txt) {
    let s = String(txt ?? '').replace(/R\$|\s/g, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return s && Number.isFinite(n) ? n : NaN;
  }
  const decimalBr = (n) => n.toFixed(2).replace('.', ',');

  // Formas do "período anterior" já com a preposição certa.
  const NOMES = {
    dia: { curto: 'dia anterior', de: 'do dia anterior', em: 'no dia anterior', ao: 'ao do dia anterior' },
    semana: { curto: 'semana anterior', de: 'da semana anterior', em: 'na semana anterior', ao: 'ao da semana anterior' },
    mes: { curto: 'mês anterior', de: 'do mês anterior', em: 'no mês anterior', ao: 'ao do mês anterior' },
    ano: { curto: 'ano anterior', de: 'do ano anterior', em: 'no ano anterior', ao: 'ao do ano anterior' },
    intervalo: { curto: 'período anterior', de: 'do período anterior', em: 'no período anterior', ao: 'ao do período anterior' },
  };
  const NOMES_ANO_PASSADO = { curto: 'ano passado', de: 'do mesmo período do ano passado', em: 'no mesmo período do ano passado', ao: 'ao do mesmo período do ano passado' };
  const nomes = () => (estado.comparar === 'ano' ? NOMES_ANO_PASSADO : NOMES[estado.periodo]);

  // ---------- Estado ----------
  const estado = {
    base: { vendas: [] },
    versao: 0,
    periodo: 'semana',
    ref: null,
    de: null,
    ate: null,
    comparar: 'anterior',
    filtros: {},
    metas: {},
    ordemRanking: 'valor',
    rankingTodos: false,
    limiteTabela: 100,
    busca: '',
    ordemTabela: { col: 'data', dir: 'desc' },
    imprimindo: false,
    arquivo: null,
    grafico: null,
  };

  function lerPreferencia(chave, padrao) {
    try { return localStorage.getItem('gostosao.' + chave) || padrao; } catch { return padrao; }
  }
  function salvarPreferencia(chave, valor) {
    try { localStorage.setItem('gostosao.' + chave, valor); } catch { /* sem armazenamento */ }
  }

  // ---------- Endereço da página (estado compartilhável) ----------
  function lerUrl() {
    const p = new URLSearchParams(location.search);
    const data = (k) => (ISO.test(p.get(k) || '') ? p.get(k) : null);
    estado.periodo = PERIODOS.includes(p.get('periodo')) ? p.get('periodo') : lerPreferencia('periodo', 'semana');
    estado.ref = data('data');
    estado.de = data('de');
    estado.ate = data('ate');
    if (estado.de && estado.ate && estado.de > estado.ate) [estado.de, estado.ate] = [estado.ate, estado.de];
    if (estado.periodo === 'intervalo' && !(estado.de && estado.ate)) estado.periodo = 'mes';
    estado.comparar = p.get('comparar') === 'ano' ? 'ano' : 'anterior';
    estado.filtros = {};
    for (const campo of Object.keys(CAMPOS_FILTRO)) {
      const v = p.get(campo);
      if (v) estado.filtros[campo] = v.slice(0, 80);
    }
  }

  function escreverUrl(modo = 'push') {
    const p = new URLSearchParams();
    p.set('periodo', estado.periodo);
    if (estado.periodo === 'intervalo') { p.set('de', estado.de); p.set('ate', estado.ate); } else if (estado.ref) p.set('data', estado.ref);
    if (estado.comparar === 'ano') p.set('comparar', 'ano');
    for (const [k, v] of Object.entries(estado.filtros)) p.set(k, v);
    const url = `${location.pathname}?${p}`;
    if (url === location.pathname + location.search) return;
    history[modo === 'push' ? 'pushState' : 'replaceState'](null, '', url);
  }

  window.addEventListener('popstate', () => {
    lerUrl();
    ajustarReferencia();
    estado.limiteTabela = 100;
    renderizar();
  });

  // ---------- API ----------
  async function api(url, opcoes = {}) {
    const resp = await fetch(url, { credentials: 'same-origin', ...opcoes });
    if (resp.status === 401) { window.location.replace('/login'); throw new Error('Sessão expirada.'); }
    const corpo = await resp.json().catch(() => ({}));
    if (!resp.ok) { const e = new Error(corpo.erro || 'Falha na comunicação com o servidor.'); e.detalhes = corpo; throw e; }
    return corpo;
  }
  const apiJson = (url, metodo, dados) => api(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) });

  async function carregar() {
    const [base, metas] = await Promise.all([api('/api/vendas'), api('/api/metas').catch(() => ({ metas: {} }))]);
    estado.base = base;
    estado.metas = metas.metas || {};
    estado.versao++;
    const vendas = estado.base.vendas || [];
    estado.ultimaData = vendas.length ? vendas[vendas.length - 1].data : null;
    estado.primeiraData = vendas.length ? vendas[0].data : null;
    estado.temHora = vendas.some((v) => v.hora);
    estado.temPagamento = vendas.some((v) => v.pagamento);
    estado.temCanal = vendas.some((v) => v.canal);
    estado.temPedido = vendas.some((v) => v.pedido);
    estado.temCliente = vendas.some((v) => v.cliente);
    estado.temManual = vendas.some((v) => v.id);
    const horas = vendas.filter((v) => v.hora).map((v) => Number(v.hora.slice(0, 2)));
    estado.horaMin = horas.length ? Math.min(...horas) : 0;
    estado.horaMax = horas.length ? Math.max(...horas) : 23;
    ajustarReferencia();
    escreverUrl('replace');
    renderizar();
  }

  /** Garante uma data de referência válida (ex.: depois de importar ou ao abrir um link antigo). */
  function ajustarReferencia() {
    if (!estado.ultimaData) return;
    if (!estado.ref) estado.ref = estado.ultimaData;
    if (estado.periodo === 'intervalo' && !(estado.de && estado.ate)) {
      estado.de = `${estado.ref.slice(0, 8)}01`;
      estado.ate = estado.ref;
    }
  }

  // ---------- Períodos ----------
  function intervalo(periodo, ref) {
    const d = paraData(ref);
    if (periodo === 'dia') return { inicio: ref, fim: ref };
    if (periodo === 'semana') {
      const inicio = somarDias(ref, -diaSemana(ref)); // semana de segunda a domingo
      return { inicio, fim: somarDias(inicio, 6) };
    }
    if (periodo === 'mes') {
      const a = d.getUTCFullYear(), m = d.getUTCMonth();
      return { inicio: paraIso(new Date(Date.UTC(a, m, 1))), fim: paraIso(new Date(Date.UTC(a, m + 1, 0))) };
    }
    const a = d.getUTCFullYear();
    return { inicio: `${a}-01-01`, fim: `${a}-12-31` };
  }

  const intervaloAtual = () => (estado.periodo === 'intervalo'
    ? { inicio: estado.de, fim: estado.ate }
    : intervalo(estado.periodo, estado.ref));

  function deslocar(periodo, ref, passo) {
    if (periodo === 'dia') return somarDias(ref, passo);
    if (periodo === 'semana') return somarDias(ref, 7 * passo);
    const d = paraData(ref);
    if (periodo === 'mes') {
      const alvo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + passo, 1));
      const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
      alvo.setUTCDate(Math.min(d.getUTCDate(), ultimo));
      return paraIso(alvo);
    }
    return `${d.getUTCFullYear() + passo}-${pad(d.getUTCMonth() + 1)}-${pad(Math.min(d.getUTCDate(), 28))}`;
  }

  /** Intervalo usado na comparação: o período imediatamente anterior ou o mesmo do ano passado. */
  function intervaloComparacao(intv) {
    const p = estado.periodo;
    if (estado.comparar === 'ano') {
      // Dia e semana voltam 52 semanas, para comparar sábado com sábado.
      if (p === 'dia' || p === 'semana') return { inicio: somarDias(intv.inicio, -364), fim: somarDias(intv.fim, -364) };
      if (p === 'mes' || p === 'ano') return intervalo(p, menosUmAno(intv.inicio));
      return { inicio: menosUmAno(intv.inicio), fim: menosUmAno(intv.fim) };
    }
    if (p === 'intervalo') {
      const n = diasEntre(intv.inicio, intv.fim) + 1;
      return { inicio: somarDias(intv.inicio, -n), fim: somarDias(intv.inicio, -1) };
    }
    return intervalo(p, deslocar(p, estado.ref, -1));
  }

  function tituloPeriodo(periodo, { inicio, fim }) {
    if (periodo === 'dia') {
      const t = fmt(inicio, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      return inicio === hojeIso() ? `Hoje, ${t}` : maiuscula(t);
    }
    if (periodo === 'semana') {
      const mi = fmt(inicio, { month: 'short' }).replace('.', ''), mf = fmt(fim, { month: 'short' }).replace('.', '');
      const di = paraData(inicio).getUTCDate(), df = paraData(fim).getUTCDate();
      const ano = paraData(fim).getUTCFullYear();
      return mi === mf ? `Semana de ${di} a ${df} de ${mf}. de ${ano}` : `Semana de ${di} de ${mi}. a ${df} de ${mf}. de ${ano}`;
    }
    if (periodo === 'mes') {
      const d = paraData(inicio);
      return `${maiuscula(MESES_LONGOS[d.getUTCMonth()])} de ${d.getUTCFullYear()}`;
    }
    if (periodo === 'intervalo') {
      if (inicio === fim) return maiuscula(fmt(inicio, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
      const mesmoAno = inicio.slice(0, 4) === fim.slice(0, 4);
      const a = fmt(inicio, { day: 'numeric', month: 'short', ...(mesmoAno ? {} : { year: 'numeric' }) }).replace('.', '');
      const b = fmt(fim, { day: 'numeric', month: 'short', year: 'numeric' }).replace('.', '');
      return `De ${a} a ${b} (${diasEntre(inicio, fim) + 1} dias)`;
    }
    return `Ano de ${inicio.slice(0, 4)}`;
  }

  function prefixoFrase(periodo, { inicio, fim }) {
    if (periodo === 'dia') return inicio === hojeIso() ? 'Hoje' : `Em ${fmt(inicio, { weekday: 'long', day: 'numeric', month: 'long' })}`;
    if (periodo === 'semana') return 'Nesta semana';
    if (periodo === 'mes') return `Em ${MESES_LONGOS[paraData(inicio).getUTCMonth()]}`;
    if (periodo === 'intervalo') return `De ${dataCurta(inicio)} a ${dataCurta(fim)}`;
    return `Em ${inicio.slice(0, 4)}`;
  }

  // ---------- Filtros e agregações ----------
  let cacheFiltro = { chave: null, vendas: [] };
  /** Todas as vendas que passam pelos filtros ativos (produto, pagamento, canal, cliente). */
  function vendasBase() {
    const chave = `${estado.versao}|${JSON.stringify(estado.filtros)}`;
    if (cacheFiltro.chave !== chave) {
      const f = Object.entries(estado.filtros);
      const vendas = f.length
        ? estado.base.vendas.filter((v) => f.every(([k, val]) => (v[k] || NAO_INFORMADO) === val))
        : estado.base.vendas;
      cacheFiltro = { chave, vendas, clientes: null };
    }
    return cacheFiltro.vendas;
  }
  const temFiltro = () => Object.keys(estado.filtros).length > 0;

  const filtrar = ({ inicio, fim }) => vendasBase().filter((v) => v.data >= inicio && v.data <= fim);

  function resumir(vendas) {
    const pedidos = new Set();
    let faturamento = 0, itens = 0;
    vendas.forEach((v, i) => {
      faturamento += v.valorTotal;
      itens += v.quantidade;
      pedidos.add(v.pedido ? `p${v.pedido}` : `l${v.data}${i}`);
    });
    return { faturamento, itens, pedidos: pedidos.size, ticket: pedidos.size ? faturamento / pedidos.size : 0 };
  }

  function agrupar(vendas, chave) {
    const mapa = new Map();
    for (const v of vendas) {
      const k = v[chave] || NAO_INFORMADO;
      const g = mapa.get(k) || { nome: k, valor: 0, qtd: 0 };
      g.valor += v.valorTotal; g.qtd += v.quantidade;
      mapa.set(k, g);
    }
    return [...mapa.values()];
  }

  /** Divide o período em barras do gráfico: horas, dias da semana, dias do mês, meses ou dias/meses do intervalo. */
  function baldes(periodo, intv) {
    const dia = (iso, extra = {}) => ({
      rotulo: dataCurta(iso), titulo: fmt(iso, { weekday: 'long', day: 'numeric', month: 'long' }),
      inicio: iso, fim: iso, ir: { periodo: 'dia', ref: iso }, ...extra,
    });
    if (periodo === 'dia') {
      if (estado.temHora) {
        const lista = [];
        for (let h = estado.horaMin; h <= estado.horaMax; h++) lista.push({ rotulo: `${h}h`, titulo: `${pad(h)}:00 às ${pad(h)}:59`, teste: (v) => v.hora && Number(v.hora.slice(0, 2)) === h });
        return { lista, titulo: 'Faturamento por hora', comparar: true };
      }
      const lista = [];
      for (let i = 6; i >= 0; i--) lista.push(dia(somarDias(intv.inicio, -i), { destaque: i === 0 }));
      return { lista, titulo: 'Faturamento dos últimos 7 dias', comparar: false };
    }
    if (periodo === 'semana') {
      const lista = DIAS_SEMANA.map((nome, i) => {
        const iso = somarDias(intv.inicio, i);
        return dia(iso, { rotulo: `${nome} ${paraData(iso).getUTCDate()}`, indice: i });
      });
      return { lista, titulo: 'Faturamento por dia da semana', comparar: true };
    }
    if (periodo === 'mes') {
      const total = paraData(intv.fim).getUTCDate();
      const lista = [];
      for (let d = 1; d <= total; d++) lista.push(dia(`${intv.inicio.slice(0, 8)}${pad(d)}`, { rotulo: String(d), indice: d - 1 }));
      return { lista, titulo: 'Faturamento por dia do mês', comparar: true };
    }
    if (periodo === 'intervalo') {
      const n = diasEntre(intv.inicio, intv.fim) + 1;
      if (n <= 62) {
        const lista = [];
        for (let i = 0; i < n; i++) {
          const iso = somarDias(intv.inicio, i);
          lista.push(dia(iso, { rotulo: n <= 14 ? `${DIAS_SEMANA[diaSemana(iso)]} ${paraData(iso).getUTCDate()}` : dataCurta(iso), indice: i }));
        }
        return { lista, titulo: 'Faturamento por dia', comparar: true };
      }
      const lista = [];
      let cursor = `${intv.inicio.slice(0, 8)}01`;
      while (cursor <= intv.fim) {
        const mes = intervalo('mes', cursor);
        const m = paraData(cursor).getUTCMonth();
        lista.push({
          rotulo: `${MESES[m]}/${cursor.slice(2, 4)}`, titulo: `${MESES_LONGOS[m]} de ${cursor.slice(0, 4)}`,
          inicio: mes.inicio < intv.inicio ? intv.inicio : mes.inicio, fim: mes.fim > intv.fim ? intv.fim : mes.fim,
          ir: { periodo: 'mes', ref: cursor }, mensal: true,
        });
        cursor = somarDias(mes.fim, 1);
      }
      return { lista, titulo: 'Faturamento por mês', comparar: true };
    }
    const ano = intv.inicio.slice(0, 4);
    const lista = MESES.map((m, i) => {
      const inicio = `${ano}-${pad(i + 1)}-01`;
      return { rotulo: m, titulo: `${MESES_LONGOS[i]} de ${ano}`, inicio, fim: intervalo('mes', inicio).fim, indice: i, ir: { periodo: 'mes', ref: inicio } };
    });
    return { lista, titulo: 'Faturamento por mês', comparar: true };
  }

  function somaBalde(vendas, b) {
    let s = 0;
    for (const v of vendas) {
      if (b.teste ? b.teste(v) : v.data >= b.inicio && v.data <= b.fim) s += v.valorTotal;
    }
    return s;
  }

  /** Mesmo balde no período de comparação (mesma hora / mesmo dia da semana / mesmo dia / mesmo mês). */
  function baldeAnterior(periodo, b, intv, intvAnt) {
    if (b.teste) return b;
    if (periodo === 'semana') { const iso = somarDias(intvAnt.inicio, b.indice); return { inicio: iso, fim: iso }; }
    if (periodo === 'mes') {
      const iso = somarDias(intvAnt.inicio, b.indice);
      return iso <= intvAnt.fim ? { inicio: iso, fim: iso } : null;
    }
    if (periodo === 'ano') {
      const inicio = `${intvAnt.inicio.slice(0, 4)}-${pad(b.indice + 1)}-01`;
      return { inicio, fim: intervalo('mes', inicio).fim };
    }
    if (periodo === 'intervalo') {
      if (b.mensal && estado.comparar === 'ano') return { inicio: menosUmAno(b.inicio), fim: menosUmAno(b.fim) };
      const desloc = diasEntre(intv.inicio, intvAnt.inicio);
      return { inicio: somarDias(b.inicio, desloc), fim: somarDias(b.fim, desloc) };
    }
    return null;
  }

  // ---------- Renderização ----------
  function renderizar() {
    const vendas = estado.base.vendas || [];
    atualizarCabecalho();
    marcarAba();
    const temDados = vendas.length > 0;
    $('vazio').hidden = temDados;
    $('relatorio').hidden = !temDados;
    $('abas').style.visibility = temDados ? '' : 'hidden';
    if (!temDados) { destruirGrafico(); return; }

    const intv = intervaloAtual();
    const intvAnt = intervaloComparacao(intv);
    const atuais = filtrar(intv);
    const anteriores = filtrar(intvAnt);
    const r = resumir(atuais);

    // Período em andamento (ex.: semana que vai até sexta): compara só com os
    // mesmos dias do período de comparação, senão a queda aparece maior do que é.
    estado.parcial = estado.periodo !== 'dia' && intv.fim > estado.ultimaData && intv.inicio <= estado.ultimaData;
    let comparaveis = anteriores;
    if (estado.parcial) {
      const fimAnt = somarDias(intvAnt.inicio, diasEntre(intv.inicio, estado.ultimaData));
      comparaveis = anteriores.filter((v) => v.data <= fimAnt);
    }
    const rAnt = resumir(comparaveis);
    // A planilha só cobre parte do período de comparação? Então a comparação engana: não mostra.
    estado.semBase = intvAnt.inicio < estado.primeiraData && estado.periodo !== 'dia';

    $('titulo-periodo').textContent = tituloPeriodo(estado.periodo, intv);
    const intervaloLivre = estado.periodo === 'intervalo';
    $('caixa-data').hidden = intervaloLivre;
    $('caixa-intervalo').hidden = !intervaloLivre;
    for (const id of ['data-ref', 'data-de', 'data-ate']) { $(id).min = estado.primeiraData; $(id).max = estado.ultimaData; }
    $('data-ref').value = estado.ref;
    $('data-de').value = estado.de || '';
    $('data-ate').value = estado.ate || '';
    $('comparar').value = estado.comparar;
    $('anterior').disabled = intv.inicio <= estado.primeiraData;
    $('proximo').disabled = intv.fim >= estado.ultimaData;
    $('ir-ultimo').hidden = estado.ref === estado.ultimaData && estado.periodo === 'dia';

    const baldesInfo = baldes(estado.periodo, intv);
    renderizarFiltros();
    renderizarResumo(atuais, r, rAnt, intv, baldesInfo);
    renderizarIndicadores(r, rAnt, anteriores.length > 0);
    renderizarMeta(r, intv);
    renderizarGrafico(atuais, anteriores, intv, intvAnt, baldesInfo);
    renderizarRanking(atuais);
    renderizarBarras('pagamentos', 'painel-pagamento', 'pagamento', estado.temPagamento, agrupar(atuais, 'pagamento'), r.faturamento);
    renderizarBarras('canais', 'painel-canal', 'canal', estado.temCanal, agrupar(atuais, 'canal'), r.faturamento);
    renderizarCalor(atuais);
    renderizarClientes(atuais, intv);
    renderizarTabela(atuais);
  }

  function atualizarCabecalho() {
    const b = estado.base;
    if (!b.vendas || !b.vendas.length) { $('info-base').textContent = 'Nenhuma planilha importada'; return; }
    const quando = b.atualizadoEm ? new Date(b.atualizadoEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
    $('info-base').textContent = `${b.arquivo || 'Planilha'} · atualizada em ${quando}`;
  }

  function marcarAba() {
    document.querySelectorAll('#abas [role="tab"]').forEach((t) => {
      const ativa = t.dataset.periodo === estado.periodo;
      t.setAttribute('aria-selected', String(ativa));
      t.tabIndex = ativa ? 0 : -1;
    });
  }

  function renderizarFiltros() {
    const f = Object.entries(estado.filtros);
    const caixa = $('filtros-ativos');
    caixa.hidden = !f.length;
    if (!f.length) { caixa.innerHTML = ''; return; }
    caixa.innerHTML = '<span class="filtros-rotulo">Filtrando:</span>'
      + f.map(([k, v]) => `<button type="button" class="chip" data-remover="${esc(k)}" aria-label="Remover filtro ${esc(CAMPOS_FILTRO[k])}: ${esc(v)}">`
        + `${esc(CAMPOS_FILTRO[k])}: <b>${esc(v)}</b><span aria-hidden="true">✕</span></button>`).join('')
      + '<button type="button" class="botao-texto" data-remover="*">Limpar filtros <kbd>Esc</kbd></button>';
  }

  function variacao(atual, anterior) {
    if (!anterior) return null;
    return (atual - anterior) / anterior;
  }

  function renderizarResumo(vendas, r, rAnt, intv, baldesInfo) {
    const caixa = $('resumo');
    const prefixo = prefixoFrase(estado.periodo, intv);
    const quem = temFiltro() ? 'foram vendidos' : 'o Gostosão vendeu';
    if (!vendas.length) {
      $('frase').innerHTML = `${esc(prefixo)}, nenhuma venda foi registrada${temFiltro() ? ' com esses filtros' : ''}.`;
      $('frase-detalhe').textContent = 'Use as setas para ver outro período, tire os filtros ou importe uma planilha mais recente.';
    } else {
      const itens = `${num.format(r.itens)} ${r.itens === 1 ? 'item' : 'itens'}`;
      $('frase').innerHTML = `${esc(prefixo)}, ${quem} <b>${esc(brl.format(r.faturamento))}</b> em ${esc(itens)}.`;

      const partes = [];
      const campeao = agrupar(vendas, 'produto').sort((a, b) => b.qtd - a.qtd)[0];
      if (campeao && !estado.filtros.produto) partes.push(`<b>${esc(campeao.nome)}</b> foi o mais pedido, com ${esc(num.format(campeao.qtd))} unidades.`);

      if (estado.periodo !== 'dia' || estado.temHora) {
        const melhor = baldesInfo.lista.map((b) => ({ b, v: somaBalde(vendas, b) })).sort((a, b) => b.v - a.v)[0];
        if (melhor && melhor.v > 0) {
          const mensal = baldesInfo.lista[0] && (baldesInfo.lista[0].mensal || estado.periodo === 'ano');
          const rotulo = mensal ? 'Melhor mês' : estado.periodo === 'dia' ? 'Horário mais forte' : 'Melhor dia';
          partes.push(`${rotulo}: ${esc(melhor.b.titulo)} (${esc(brl.format(melhor.v))}).`);
        }
      }

      const n = nomes();
      const v = estado.semBase ? null : variacao(r.faturamento, rAnt.faturamento);
      if (estado.semBase) partes.push(esc(`A planilha não cobre todo o ${n.curto}, então não dá para comparar.`.replace('o semana', 'a semana')));
      if (v !== null) {
        const trecho = estado.parcial ? ', comparando os mesmos dias' : '';
        const texto = Math.abs(v) < 0.005 ? `Faturamento igual ${n.ao}${trecho}.`
          : `Faturamento ${pct.format(Math.abs(v))} ${v > 0 ? 'acima' : 'abaixo'} ${n.de}${trecho}.`;
        partes.push(esc(texto));
      }
      $('frase-detalhe').innerHTML = partes.join(' ');
    }
    caixa.classList.remove('atualizado');
    void caixa.offsetWidth; // reinicia a animação
    caixa.classList.add('atualizado');
  }

  const SETA_CIMA = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5"/></svg>';
  const SETA_BAIXO = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3.5 8.5L8 13l4.5-4.5"/></svg>';

  function renderizarIndicadores(r, rAnt, temAnterior) {
    const itens = [
      ['Faturamento', brl.format(r.faturamento), r.faturamento, rAnt.faturamento],
      ['Itens vendidos', num.format(r.itens), r.itens, rAnt.itens],
      [estado.temPedido ? 'Pedidos' : 'Vendas', num.format(r.pedidos), r.pedidos, rAnt.pedidos],
      ['Ticket médio', brl.format(r.ticket), r.ticket, rAnt.ticket],
    ];
    const n = nomes();
    const sufixo = estado.parcial ? ' (mesmos dias)' : '';
    $('indicadores').innerHTML = itens.map(([rotulo, valor, atual, anterior]) => {
      let linha;
      const v = temAnterior && !estado.semBase ? variacao(atual, anterior) : null;
      if (estado.semBase) linha = '<span class="variacao">Sem base de comparação</span>';
      else if (v === null) linha = `<span class="variacao">Sem vendas ${esc(n.em)}${esc(sufixo)}</span>`;
      else if (Math.abs(v) < 0.005) linha = `<span class="variacao">Igual ${esc(n.ao)}${esc(sufixo)}</span>`;
      else {
        const sobe = v > 0;
        linha = `<span class="variacao ${sobe ? 'sobe' : 'desce'}">${sobe ? SETA_CIMA : SETA_BAIXO}${sobe ? '+' : '−'}${esc(pct.format(Math.abs(v)))} vs. ${esc(n.curto)}${esc(sufixo)}</span>`;
      }
      return `<div class="indicador"><dt>${esc(rotulo)}</dt><dd><span class="valor">${esc(valor)}</span>${linha}</dd></div>`;
    }).join('');
  }

  // ---------- Meta e projeção ----------
  /**
   * Projeta o fechamento de um período em andamento: soma o que já foi vendido com a
   * média de cada dia da semana nas últimas 8 semanas, para os dias que faltam.
   * (Assim um dia em que a loja fecha conta como zero, e o sábado forte pesa mais.)
   */
  function projetar(intv, faturamento) {
    const fimJanela = estado.ultimaData;
    let inicioJanela = somarDias(fimJanela, -55);
    if (inicioJanela < estado.primeiraData) inicioJanela = estado.primeiraData;
    const soma = Array(7).fill(0), dias = Array(7).fill(0);
    for (let d = inicioJanela; d <= fimJanela; d = somarDias(d, 1)) dias[diaSemana(d)]++;
    for (const v of estado.base.vendas) if (v.data >= inicioJanela && v.data <= fimJanela) soma[diaSemana(v.data)] += v.valorTotal;
    const media = soma.map((s, i) => (dias[i] ? s / dias[i] : 0));
    let resto = 0, diasRestantes = 0, diasAbertos = 0;
    for (let d = somarDias(fimJanela, 1); d <= intv.fim; d = somarDias(d, 1)) {
      resto += media[diaSemana(d)];
      diasRestantes++;
      if (media[diaSemana(d)] > 0) diasAbertos++;
    }
    return { valor: faturamento + resto, diasRestantes, diasAbertos, semanas: Math.max(1, Math.round((diasEntre(inicioJanela, fimJanela) + 1) / 7)) };
  }

  function metaDoPeriodo(intv) {
    if (estado.periodo === 'mes') return estado.metas[intv.inicio.slice(0, 7)] || null;
    if (estado.periodo === 'ano') {
      const ano = intv.inicio.slice(0, 4);
      const meses = Object.entries(estado.metas).filter(([m]) => m.startsWith(ano));
      return meses.length ? { valor: meses.reduce((s, [, v]) => s + v, 0), meses: meses.length } : null;
    }
    return null;
  }

  function renderizarMeta(r, intv) {
    const painel = $('painel-meta');
    const p = estado.periodo;
    const emAndamento = intv.inicio <= estado.ultimaData && intv.fim > estado.ultimaData;
    const metaInfo = metaDoPeriodo(intv);
    const meta = metaInfo && typeof metaInfo === 'object' ? metaInfo.valor : metaInfo;
    // Meta é sobre o faturamento total: com filtro ligado ela não faz sentido.
    if (temFiltro() || !['semana', 'mes', 'ano'].includes(p) || (!emAndamento && !meta && p !== 'mes')) {
      painel.hidden = true; painel.innerHTML = ''; return;
    }
    painel.hidden = false;

    const nomePeriodo = p === 'mes' ? MESES_LONGOS[paraData(intv.inicio).getUTCMonth()] : p === 'ano' ? intv.inicio.slice(0, 4) : 'a semana';
    const titulo = p === 'mes' ? `Meta de ${nomePeriodo}` : p === 'ano' ? `Meta de ${nomePeriodo}` : 'Projeção da semana';
    const proj = emAndamento ? projetar(intv, r.faturamento) : null;
    const fat = r.faturamento;

    const numeros = [['Vendido', brl.format(fat)]];
    if (proj) numeros.push(['Projeção', brl.format(proj.valor)]);
    if (meta) numeros.push(['Meta', brl.format(meta)]);

    let frase = '', status = '';
    if (meta && proj) {
      const falta = meta - fat;
      if (falta <= 0) {
        status = '<span class="status bom">✓ Meta batida</span>';
        frase = `Já passou da meta em ${brl.format(-falta)}, e ainda faltam ${proj.diasRestantes} dias.`;
      } else {
        const noRitmo = proj.valor >= meta;
        status = noRitmo ? '<span class="status bom">✓ No ritmo</span>' : '<span class="status ruim">! Abaixo do ritmo</span>';
        const porDia = proj.diasAbertos ? falta / proj.diasAbertos : falta;
        const dias = proj.diasAbertos === 1 ? 'no último dia de loja aberta' : `por dia nos ${proj.diasAbertos} dias de loja aberta que restam`;
        frase = `Faltam <b>${esc(brl.format(falta))}</b>: ${esc(brl.format(porDia))} ${dias}. `
          + `No ritmo atual, fecha em ${esc(brl.format(proj.valor))} (${esc(pct.format(proj.valor / meta))} da meta).`;
      }
    } else if (meta) {
      const parcela = fat / meta;
      status = parcela >= 1 ? '<span class="status bom">✓ Meta batida</span>' : '<span class="status ruim">! Meta não batida</span>';
      frase = parcela >= 1 ? `Vendeu ${esc(pct.format(parcela))} da meta.` : `Ficou em ${esc(pct.format(parcela))} da meta (faltaram ${esc(brl.format(meta - fat))}).`;
    } else if (proj) {
      frase = `No ritmo atual, ${p === 'semana' ? 'a semana' : nomePeriodo} fecha em <b>${esc(brl.format(proj.valor))}</b>.`;
      if (p === 'mes') frase += ' Defina uma meta para saber quanto falta por dia.';
    } else {
      frase = 'Nenhuma meta definida para este mês.';
    }
    if (p === 'ano' && metaInfo) frase += ` <small>(Meta do ano = soma das metas de ${metaInfo.meses} ${metaInfo.meses === 1 ? 'mês' : 'meses'}.)</small>`;
    if (proj) frase += ` <small>Projeção pela média de cada dia da semana nas últimas ${proj.semanas} semanas.</small>`;

    const escala = Math.max(meta || 0, proj ? proj.valor : 0, fat) || 1;
    const barra = `<div class="meta-trilho" role="img" aria-label="${esc(`Vendido ${brl.format(fat)}${proj ? `, projeção ${brl.format(proj.valor)}` : ''}${meta ? `, meta ${brl.format(meta)}` : ''}`)}">`
      + (proj ? `<span class="meta-projetado" data-largura="${(proj.valor / escala * 100).toFixed(1)}"></span>` : '')
      + `<span class="meta-feito" data-largura="${(fat / escala * 100).toFixed(1)}"></span>`
      + (meta ? `<span class="meta-alvo" data-esquerda="${(meta / escala * 100).toFixed(1)}"></span>` : '')
      + '</div>';

    const editavel = p === 'mes';
    painel.innerHTML = `<header class="painel-cabecalho"><h3>${esc(maiuscula(titulo))}</h3>${status}`
      + (editavel ? `<button type="button" class="botao-texto" id="editar-meta">${meta ? 'Alterar meta' : 'Definir meta'}</button>` : '') + '</header>'
      + `<dl class="meta-numeros">${numeros.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
      + barra
      + (proj || meta ? `<ul class="legenda meta-legenda"><li><span class="chave"></span>Vendido</li>${proj ? '<li><span class="chave projetado"></span>Projeção</li>' : ''}${meta ? '<li><span class="chave alvo"></span>Meta</li>' : ''}</ul>` : '')
      + `<p class="meta-frase">${frase}</p>`
      + (editavel ? `<form class="form-meta" id="form-meta" hidden>
          <label><span>Meta de ${esc(nomePeriodo)} (R$)</span><input type="text" inputmode="decimal" id="valor-meta" value="${meta ? esc(decimalBr(meta)) : ''}" placeholder="15.000,00"></label>
          <button type="submit" class="botao botao-primario">Salvar</button>
          ${meta ? '<button type="button" class="botao-texto perigo" id="remover-meta">Remover meta</button>' : ''}
          <button type="button" class="botao-texto" id="cancelar-meta">Cancelar</button>
        </form>` : '');
    aplicarLarguras(painel);
    painel.dataset.mes = intv.inicio.slice(0, 7);
  }

  async function salvarMeta(valor) {
    const mes = $('painel-meta').dataset.mes;
    try {
      const r = await apiJson(`/api/metas/${mes}`, 'PUT', { valor });
      estado.metas = r.metas || {};
      renderizar();
      avisar(valor === null ? 'Meta removida.' : `Meta de ${brl.format(valor)} salva.`);
    } catch (e) { avisar(e.message); }
  }

  $('painel-meta').addEventListener('click', (e) => {
    if (e.target.id === 'editar-meta') { $('form-meta').hidden = false; $('valor-meta').focus(); $('valor-meta').select(); }
    if (e.target.id === 'cancelar-meta') $('form-meta').hidden = true;
    if (e.target.id === 'remover-meta') salvarMeta(null);
  });
  $('painel-meta').addEventListener('submit', (e) => {
    e.preventDefault();
    const valor = numeroBr($('valor-meta').value);
    if (!Number.isFinite(valor) || valor <= 0) { avisar('Digite a meta em reais, por exemplo 15.000,00.'); return; }
    salvarMeta(valor);
  });

  // ---------- Gráfico ----------
  function cor(nome) { return getComputedStyle(document.documentElement).getPropertyValue(nome).trim(); }

  function destruirGrafico() { if (estado.grafico) { estado.grafico.destroy(); estado.grafico = null; } }

  function renderizarGrafico(atuais, anteriores, intv, intvAnt, info) {
    $('titulo-grafico').textContent = info.titulo;
    const atual = info.lista.map((b) => somaBalde(estado.periodo === 'dia' && !b.teste ? vendasBase() : atuais, b));
    const anterior = info.comparar
      ? info.lista.map((b) => { const ba = baldeAnterior(estado.periodo, b, intv, intvAnt); return ba ? somaBalde(anteriores, ba) : null; })
      : null;
    const nomeAnterior = maiuscula(nomes().curto);
    const navegavel = info.lista.some((b) => b.ir);
    $('dica-grafico').hidden = !navegavel;

    const legenda = [`<li><span class="chave"></span>${esc(estado.periodo === 'dia' && !estado.temHora ? 'Faturamento diário' : 'Este período')}</li>`];
    if (anterior) legenda.push(`<li><span class="chave linha"></span>${esc(nomeAnterior)}</li>`);
    $('legenda-grafico').innerHTML = legenda.join('');
    $('grafico').setAttribute('aria-label', `${info.titulo}. Os valores também estão na tabela de vendas abaixo.`);

    const azul = cor('--azul'), azulFundo = cor('--azul-fundo'), cinza = cor('--anterior');
    const tinta = cor('--tinta'), suave = cor('--tinta-suave'), linha = cor('--linha'), papel = cor('--papel');
    const coresBarras = info.lista.map((b) => (estado.periodo === 'dia' && !estado.temHora && !b.destaque ? azulFundo : azul));

    const datasets = [{
      type: 'bar', label: 'Este período', data: atual, order: 2,
      backgroundColor: coresBarras, hoverBackgroundColor: tinta,
      borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: 'start',
      maxBarThickness: 36, categoryPercentage: .8, barPercentage: .9,
    }];
    if (anterior) {
      datasets.push({
        type: 'line', label: nomeAnterior, data: anterior, order: 1,
        borderColor: cinza, borderWidth: 2, borderDash: [5, 4], pointRadius: 0, pointHoverRadius: 5,
        pointHoverBackgroundColor: cinza, pointHoverBorderColor: papel, pointHoverBorderWidth: 2,
        cubicInterpolationMode: 'monotone', spanGaps: true,
      });
    }

    const config = {
      data: { labels: info.lista.map((b) => b.rotulo), datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: matchMedia('(prefers-reduced-motion: reduce)').matches ? false : { duration: 300 },
        interaction: { mode: 'index', intersect: false },
        hover: { mode: 'index', intersect: false },
        // Clicar em qualquer ponto da coluna (não só na barra) abre aquele dia/mês.
        onClick: (evt, _elementos, grafico) => {
          const b = baldeNoPonto(evt, grafico);
          if (b && b.ir) irPara(b.ir);
        },
        onHover: (evt, _elementos, grafico) => {
          const b = baldeNoPonto(evt, grafico);
          evt.native.target.style.cursor = b && b.ir ? 'pointer' : 'default';
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: tinta, titleColor: papel, bodyColor: papel, footerColor: papel, padding: 10, cornerRadius: 8,
            titleFont: { family: 'Baloo 2', weight: '700' }, bodyFont: { family: 'Baloo 2' }, footerFont: { family: 'Baloo 2', weight: '400', size: 11 },
            callbacks: {
              title: (ctx) => maiuscula(info.lista[ctx[0].dataIndex].titulo),
              label: (ctx) => (ctx.raw === null ? null : ` ${ctx.dataset.type === 'line' ? nomeAnterior : 'Faturamento'}: ${brl.format(ctx.raw)}`),
              footer: (ctx) => (info.lista[ctx[0].dataIndex].ir ? 'Clique para ver o detalhe' : ''),
            },
          },
        },
        scales: {
          x: { grid: { display: false }, border: { color: linha }, ticks: { color: suave, font: { family: 'Baloo 2', size: 12 }, maxRotation: 0, autoSkipPadding: 6 } },
          y: { beginAtZero: true, grid: { color: linha, drawTicks: false }, border: { display: false }, ticks: { color: suave, padding: 8, maxTicksLimit: 5, font: { family: 'Baloo 2', size: 12 }, callback: (v) => brlCurto.format(v) } },
        },
      },
    };

    function baldeNoPonto(evt, grafico) {
      const area = grafico.chartArea;
      if (!area || evt.x < area.left || evt.x > area.right || evt.y < area.top || evt.y > area.bottom) return null;
      const indice = Math.round(grafico.scales.x.getValueForPixel(evt.x));
      return info.lista[indice] || null;
    }

    destruirGrafico();
    estado.grafico = new Chart($('grafico'), config);
  }

  // ---------- Ranking e barras (clicáveis: viram filtro) ----------
  function linhaBarra(campo, nome, valorTxt, extraTxt, fracao) {
    const ativo = estado.filtros[campo] === nome;
    const acao = ativo ? 'Tirar o filtro' : 'Filtrar o painel por';
    return `<li><button type="button" class="item-barra" data-campo="${esc(campo)}" data-valor="${esc(nome)}" aria-pressed="${ativo}" title="${esc(`${acao} ${nome}`)}">`
      + `<span class="item-nome">${esc(nome)}</span>`
      + `<span class="item-valor">${esc(valorTxt)}${extraTxt ? `<small>${esc(extraTxt)}</small>` : ''}</span>`
      + `<span class="trilho" aria-hidden="true"><span data-largura="${Math.max(fracao * 100, 1.5).toFixed(1)}"></span></span></button></li>`;
  }

  function aplicarLarguras(el) {
    el.querySelectorAll('[data-largura]').forEach((b) => { b.style.width = `${Math.min(Number(b.dataset.largura), 100)}%`; });
    el.querySelectorAll('[data-esquerda]').forEach((b) => { b.style.left = `${Math.min(Number(b.dataset.esquerda), 100)}%`; });
  }

  const LIMITE_RANKING = 8;

  function renderizarRanking(vendas) {
    const lista = agrupar(vendas, 'produto');
    const chave = estado.ordemRanking;
    lista.sort((a, b) => b[chave] - a[chave]);
    const botao = $('ranking-todos');
    if (!lista.length) { $('ranking').innerHTML = '<li class="vazio-painel">Nenhum produto vendido neste período.</li>'; botao.hidden = true; return; }
    const max = lista[0][chave];
    const total = lista.reduce((s, x) => s + x[chave], 0);
    const visiveis = estado.rankingTodos ? lista : lista.slice(0, LIMITE_RANKING);
    $('ranking').innerHTML = visiveis.map((p) => linhaBarra(
      'produto',
      p.nome,
      chave === 'valor' ? brl.format(p.valor) : `${num.format(p.qtd)} un.`,
      pct.format(p[chave] / total),
      p[chave] / max,
    )).join('');
    botao.hidden = lista.length <= LIMITE_RANKING;
    botao.textContent = estado.rankingTodos ? `Mostrar só os ${LIMITE_RANKING} primeiros` : `Ver todos os ${lista.length} produtos`;
    botao.setAttribute('aria-expanded', String(estado.rankingTodos));
    aplicarLarguras($('ranking'));
  }

  function renderizarBarras(idLista, idPainel, campo, existe, grupos, total) {
    $(idPainel).hidden = !existe;
    if (!existe) return;
    grupos.sort((a, b) => b.valor - a.valor);
    if (!grupos.length) { $(idLista).innerHTML = '<li class="vazio-painel">Nenhuma venda neste período.</li>'; return; }
    const max = grupos[0].valor || 1;
    $(idLista).innerHTML = grupos.map((g) => linhaBarra(campo, g.nome, pct.format(total ? g.valor / total : 0), brl.format(g.valor), g.valor / max)).join('');
    aplicarLarguras($(idLista));
  }

  // ---------- Mapa de calor: dia da semana × hora ----------
  function renderizarCalor(vendas) {
    const painel = $('painel-calor');
    painel.hidden = !estado.temHora || estado.periodo === 'dia';
    if (painel.hidden) return;
    const horas = [];
    for (let h = estado.horaMin; h <= estado.horaMax; h++) horas.push(h);
    const grade = DIAS_SEMANA.map(() => horas.map(() => 0));
    let max = 0;
    for (const v of vendas) {
      if (!v.hora) continue;
      const h = Number(v.hora.slice(0, 2)) - estado.horaMin;
      const linha = grade[diaSemana(v.data)];
      linha[h] += v.valorTotal;
      if (linha[h] > max) max = linha[h];
    }
    if (!max) { $('calor').innerHTML = '<p class="vazio-painel">Nenhuma venda com horário neste período.</p>'; $('calor-legenda').textContent = ''; return; }
    const nivel = (v) => (v <= 0 ? 0 : Math.max(1, Math.ceil((v / max) * 5)));
    $('calor').innerHTML = '<table class="calor"><caption class="sr">Faturamento somado por dia da semana e horário</caption>'
      + `<thead><tr><td></td>${horas.map((h) => `<th scope="col">${h}h</th>`).join('')}</tr></thead><tbody>`
      + DIAS_SEMANA.map((dia, i) => `<tr><th scope="row">${dia}</th>${grade[i].map((v, j) => {
        const rotulo = `${dia}, ${horas[j]}h: ${brl.format(v)}`;
        return `<td class="nivel-${nivel(v)}" title="${esc(rotulo)}"><span class="sr">${esc(rotulo)}</span></td>`;
      }).join('')}</tr>`).join('')
      + '</tbody></table>';
    $('calor-legenda').innerHTML = 'menos <span class="calor-escala" aria-hidden="true">'
      + [1, 2, 3, 4, 5].map((n) => `<i class="nivel-${n}"></i>`).join('') + '</span> mais';
  }

  // ---------- Clientes ----------
  /** Datas de compra de cada cliente (todo o histórico, respeitando os filtros), calculado uma vez. */
  function historicoClientes() {
    vendasBase();
    if (!cacheFiltro.clientes) {
      const mapa = new Map();
      for (const v of cacheFiltro.vendas) {
        if (!v.cliente) continue;
        const datas = mapa.get(v.cliente) || [];
        if (datas[datas.length - 1] !== v.data) datas.push(v.data); // vendas já vêm em ordem de data
        mapa.set(v.cliente, datas);
      }
      cacheFiltro.clientes = mapa;
    }
    return cacheFiltro.clientes;
  }

  function renderizarClientes(vendas, intv) {
    const painel = $('painel-clientes');
    painel.hidden = !estado.temCliente;
    if (painel.hidden) return;
    const doPeriodo = new Map();
    for (const v of vendas) {
      if (!v.cliente) continue;
      const c = doPeriodo.get(v.cliente) || { nome: v.cliente, valor: 0, compras: new Set() };
      c.valor += v.valorTotal;
      c.compras.add(v.pedido || `${v.data}${v.hora || ''}`);
      doPeriodo.set(v.cliente, c);
    }
    if (!doPeriodo.size) { $('clientes').innerHTML = '<p class="vazio-painel">Nenhuma venda com cliente informado neste período.</p>'; return; }

    const hist = historicoClientes();
    let novos = 0, somaIntervalos = 0, intervalos = 0;
    for (const nome of doPeriodo.keys()) {
      const datas = (hist.get(nome) || []).filter((d) => d <= intv.fim);
      if (!datas.length || datas[0] >= intv.inicio) novos++;
      for (let i = 1; i < datas.length; i++) { somaIntervalos += diasEntre(datas[i - 1], datas[i]); intervalos++; }
    }
    const total = doPeriodo.size;
    const voltaram = total - novos;
    const top = [...doPeriodo.values()].sort((a, b) => b.valor - a.valor).slice(0, 5);
    const maxValor = top[0].valor || 1;

    $('clientes').innerHTML = `<dl class="mini-numeros">
        <div><dt>Compraram</dt><dd>${esc(num.format(total))}</dd></div>
        <div><dt>Primeira compra</dt><dd>${esc(num.format(novos))}</dd></div>
        <div><dt>Voltaram</dt><dd>${esc(num.format(voltaram))} <small>${esc(pct.format(voltaram / total))}</small></dd></div>
      </dl>`
      + (intervalos ? `<p class="ajuda">Quem volta, volta em média a cada <b>${esc(num.format(somaIntervalos / intervalos))} dias</b>.</p>` : '')
      + '<p class="subtitulo">Quem mais comprou</p><ul class="barras">'
      + top.map((c) => linhaBarra('cliente', c.nome, brl.format(c.valor), `${c.compras.size} ${c.compras.size === 1 ? 'compra' : 'compras'}`, c.valor / maxValor)).join('')
      + '</ul>';
    aplicarLarguras($('clientes'));
  }

  // ---------- Tabela de vendas ----------
  function colunasTabela() {
    return [
      { id: 'data', titulo: 'Data', mostrar: (v) => dataCurta(v.data), ordem: (v) => v.data + (v.hora || '') },
      estado.temHora && { id: 'hora', titulo: 'Hora', mostrar: (v) => v.hora || '', ordem: (v) => v.hora || '' },
      estado.temPedido && { id: 'pedido', titulo: 'Pedido', mostrar: (v) => v.pedido || '', ordem: (v) => v.pedido || '' },
      { id: 'produto', titulo: 'Produto', mostrar: (v) => v.produto, ordem: (v) => normalizar(v.produto) },
      { id: 'quantidade', titulo: 'Qtd.', mostrar: (v) => num.format(v.quantidade), ordem: (v) => v.quantidade, num: true },
      { id: 'valorUnitario', titulo: 'Valor unit.', mostrar: (v) => brl.format(v.valorUnitario), ordem: (v) => v.valorUnitario, num: true },
      { id: 'valorTotal', titulo: 'Total', mostrar: (v) => brl.format(v.valorTotal), ordem: (v) => v.valorTotal, num: true },
      estado.temPagamento && { id: 'pagamento', titulo: 'Pagamento', mostrar: (v) => v.pagamento || '', ordem: (v) => normalizar(v.pagamento) },
      estado.temCanal && { id: 'canal', titulo: 'Canal', mostrar: (v) => v.canal || '', ordem: (v) => normalizar(v.canal) },
      estado.temCliente && { id: 'cliente', titulo: 'Cliente', mostrar: (v) => v.cliente || '', ordem: (v) => normalizar(v.cliente) },
    ].filter(Boolean);
  }

  /** Vendas do período depois da busca e da ordenação escolhida (as mesmas que vão para o CSV). */
  function linhasTabela(vendas) {
    const termo = normalizar(estado.busca.trim());
    let linhas = termo
      ? vendas.filter((v) => normalizar([v.produto, v.pedido, v.cliente, v.pagamento, v.canal].join(' ')).includes(termo))
      : vendas.slice();
    const col = colunasTabela().find((c) => c.id === estado.ordemTabela.col) || colunasTabela()[0];
    const dir = estado.ordemTabela.dir === 'asc' ? 1 : -1;
    linhas = linhas.sort((a, b) => {
      const x = col.ordem(a), y = col.ordem(b);
      return (x < y ? -1 : x > y ? 1 : 0) * dir;
    });
    return linhas;
  }

  function renderizarTabela(vendas) {
    const cols = colunasTabela();
    const linhas = linhasTabela(vendas);
    const limite = estado.imprimindo ? Infinity : estado.limiteTabela;
    const visiveis = linhas.slice(0, limite);
    const busca = estado.busca.trim();
    $('contador-vendas').textContent = vendas.length
      ? `${num.format(visiveis.length)} de ${num.format(linhas.length)} ${linhas.length === 1 ? 'linha' : 'linhas'}${busca ? ` com “${busca}”` : ''}` : '';
    const tabela = $('tabela-vendas');
    const { col, dir } = estado.ordemTabela;
    tabela.tHead.innerHTML = `<tr>${cols.map((c) => {
      const ativa = c.id === col;
      const sort = ativa ? (dir === 'asc' ? 'ascending' : 'descending') : 'none';
      const seta = ativa ? (dir === 'asc' ? '▲' : '▼') : '';
      return `<th scope="col"${c.num ? ' class="num"' : ''} aria-sort="${sort}"><button type="button" class="ordenar" data-ordenar="${c.id}">${esc(c.titulo)}<span aria-hidden="true">${seta}</span></button></th>`;
    }).join('')}${estado.temManual ? '<th scope="col"><span class="sr">Ações</span></th>' : ''}</tr>`;
    const totalCols = cols.length + (estado.temManual ? 1 : 0);
    tabela.tBodies[0].innerHTML = visiveis.length
      ? visiveis.map((v) => `<tr${v.id ? ' class="manual"' : ''}>${cols.map((c) => `<td${c.num ? ' class="num"' : ''}>${esc(c.mostrar(v))}</td>`).join('')}`
        + (estado.temManual ? `<td>${v.id ? `<button type="button" class="botao-texto perigo pequeno" data-excluir="${esc(v.id)}" aria-label="Excluir a venda lançada de ${esc(v.produto)}">Excluir</button>` : ''}</td>` : '')
        + '</tr>').join('')
      : `<tr><td colspan="${totalCols}">${busca ? 'Nenhuma venda encontrada com essa busca.' : 'Nenhuma venda neste período.'}</td></tr>`;
    $('mostrar-mais').hidden = linhas.length <= limite;
  }

  const vendasDoPeriodo = () => filtrar(intervaloAtual());

  function baixar(nome, conteudo, tipo) {
    const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
    const a = document.createElement('a');
    a.href = url; a.download = nome;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** Célula de CSV segura: aspas quando precisa e sem virar fórmula no Excel. */
  function celulaCsv(valor, texto) {
    let s = String(valor ?? '');
    if (texto && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function exportarCsv() {
    const linhas = linhasTabela(vendasDoPeriodo());
    if (!linhas.length) { avisar('Não há vendas para exportar neste período.'); return; }
    // Mesmas colunas do modelo de importação: o arquivo exportado pode ser importado de volta.
    const cab = ['data', 'hora', 'pedido', 'produto', 'quantidade', 'valor_unitario', 'valor_total', 'forma_pagamento', 'canal', 'cliente'];
    const corpo = linhas.map((v) => [
      celulaCsv(dataLonga(v.data)), celulaCsv(v.hora), celulaCsv(v.pedido, true), celulaCsv(v.produto, true),
      celulaCsv(String(v.quantidade).replace('.', ',')), celulaCsv(decimalBr(v.valorUnitario)), celulaCsv(decimalBr(v.valorTotal)),
      celulaCsv(v.pagamento, true), celulaCsv(v.canal, true), celulaCsv(v.cliente, true),
    ].join(';'));
    const { inicio, fim } = intervaloAtual();
    const sufixo = Object.values(estado.filtros).map((f) => `-${normalizar(f).replace(/[^a-z0-9]+/g, '-')}`).join('').slice(0, 60);
    baixar(`vendas-${inicio}${inicio === fim ? '' : `_a_${fim}`}${sufixo}.csv`, '﻿' + [cab.join(';'), ...corpo].join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
    avisar(`${num.format(linhas.length)} ${linhas.length === 1 ? 'venda exportada' : 'vendas exportadas'}.`);
  }

  // ---------- Navegação ----------
  function irPara({ periodo, ref, de, ate } = {}, { historico = 'push' } = {}) {
    if (periodo && periodo !== estado.periodo) {
      const atual = intervaloAtual();
      if (periodo === 'intervalo' && !(de && ate)) {
        // Começa com o período que estava na tela (sem passar da última venda).
        de = atual.inicio;
        ate = atual.fim > estado.ultimaData && atual.inicio <= estado.ultimaData ? estado.ultimaData : atual.fim;
      }
      if (estado.periodo === 'intervalo' && !ref) ref = estado.ate > estado.ultimaData ? estado.ultimaData : estado.ate;
      estado.periodo = periodo;
      salvarPreferencia('periodo', periodo);
    }
    if (ref) estado.ref = ref;
    if (de) estado.de = de;
    if (ate) estado.ate = ate;
    estado.limiteTabela = 100;
    escreverUrl(historico);
    renderizar();
  }

  function andar(passo) {
    if (estado.periodo === 'intervalo') {
      const n = (diasEntre(estado.de, estado.ate) + 1) * passo;
      irPara({ de: somarDias(estado.de, n), ate: somarDias(estado.ate, n) });
    } else irPara({ ref: deslocar(estado.periodo, estado.ref, passo) });
  }

  function alternarFiltro(campo, valor) {
    if (!CAMPOS_FILTRO[campo]) return;
    if (estado.filtros[campo] === valor) delete estado.filtros[campo];
    else estado.filtros[campo] = valor;
    estado.limiteTabela = 100;
    escreverUrl();
    renderizar();
  }

  function limparFiltros(campo = '*') {
    if (campo === '*') estado.filtros = {}; else delete estado.filtros[campo];
    escreverUrl();
    renderizar();
  }

  function alternarComparacao(valor) {
    estado.comparar = valor || (estado.comparar === 'ano' ? 'anterior' : 'ano');
    escreverUrl();
    renderizar();
  }

  const abas = [...document.querySelectorAll('#abas [role="tab"]')];
  abas.forEach((aba, i) => {
    aba.addEventListener('click', () => irPara({ periodo: aba.dataset.periodo }));
    aba.addEventListener('keydown', (e) => {
      const passo = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!passo) return;
      e.preventDefault();
      const prox = abas[(i + passo + abas.length) % abas.length];
      prox.focus();
      irPara({ periodo: prox.dataset.periodo });
    });
  });

  $('anterior').addEventListener('click', () => andar(-1));
  $('proximo').addEventListener('click', () => andar(1));
  $('ir-ultimo').addEventListener('click', () => irPara({ periodo: 'dia', ref: estado.ultimaData }));
  $('data-ref').addEventListener('change', (e) => { if (ISO.test(e.target.value)) irPara({ ref: e.target.value }); });
  function mudarIntervalo() {
    let de = $('data-de').value, ate = $('data-ate').value;
    if (!ISO.test(de) || !ISO.test(ate)) return;
    if (de > ate) [de, ate] = [ate, de];
    irPara({ de, ate });
  }
  $('data-de').addEventListener('change', mudarIntervalo);
  $('data-ate').addEventListener('change', mudarIntervalo);
  $('comparar').addEventListener('change', (e) => alternarComparacao(e.target.value));

  $('mostrar-mais').addEventListener('click', () => { estado.limiteTabela += 200; renderizarTabela(vendasDoPeriodo()); });
  let esperaBusca;
  $('busca').addEventListener('input', (e) => {
    clearTimeout(esperaBusca);
    esperaBusca = setTimeout(() => { estado.busca = e.target.value; estado.limiteTabela = 100; renderizarTabela(vendasDoPeriodo()); }, 150);
  });
  $('exportar-csv').addEventListener('click', exportarCsv);
  $('imprimir').addEventListener('click', () => window.print());
  window.addEventListener('beforeprint', () => {
    estado.imprimindo = true;
    renderizarTabela(vendasDoPeriodo());
    if (estado.grafico) estado.grafico.resize();
  });
  window.addEventListener('afterprint', () => {
    estado.imprimindo = false;
    renderizarTabela(vendasDoPeriodo());
    if (estado.grafico) estado.grafico.resize();
  });

  $('tabela-vendas').addEventListener('click', async (e) => {
    const ordenar = e.target.closest('[data-ordenar]');
    if (ordenar) {
      const col = ordenar.dataset.ordenar;
      const mesma = estado.ordemTabela.col === col;
      const numerica = ['quantidade', 'valorUnitario', 'valorTotal', 'data'].includes(col);
      estado.ordemTabela = { col, dir: mesma ? (estado.ordemTabela.dir === 'asc' ? 'desc' : 'asc') : (numerica ? 'desc' : 'asc') };
      renderizarTabela(vendasDoPeriodo());
      const botao = $('tabela-vendas').querySelector(`[data-ordenar="${col}"]`);
      if (botao) botao.focus();
      return;
    }
    const excluir = e.target.closest('[data-excluir]');
    if (excluir && confirm('Excluir esta venda lançada no painel?')) {
      try {
        await api(`/api/vendas/${encodeURIComponent(excluir.dataset.excluir)}`, { method: 'DELETE' });
        await carregar();
        avisar('Venda excluída.');
      } catch (err) { avisar(err.message); }
    }
  });

  document.querySelectorAll('.alternar button').forEach((b) => b.addEventListener('click', () => {
    estado.ordemRanking = b.dataset.ordem;
    document.querySelectorAll('.alternar button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderizarRanking(vendasDoPeriodo());
  }));
  $('ranking-todos').addEventListener('click', () => { estado.rankingTodos = !estado.rankingTodos; renderizarRanking(vendasDoPeriodo()); });

  // Clique em produto, pagamento, canal ou cliente filtra o painel inteiro.
  $('relatorio').addEventListener('click', (e) => {
    const item = e.target.closest('[data-campo][data-valor]');
    if (item) { alternarFiltro(item.dataset.campo, item.dataset.valor); return; }
    const remover = e.target.closest('[data-remover]');
    if (remover) limparFiltros(remover.dataset.remover);
  });

  $('sair').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    window.location.replace('/login');
  });

  // Fechar qualquer diálogo pelo botão ✕.
  document.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

  // ---------- Atalhos de teclado ----------
  const ATALHOS_PERIODO = { d: 'dia', s: 'semana', m: 'mes', a: 'ano', p: 'intervalo' };
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const alvo = e.target;
    if (alvo.closest && alvo.closest('input, textarea, select, [contenteditable="true"]')) {
      if (e.key === 'Escape' && alvo.id === 'busca' && alvo.value) {
        alvo.value = ''; estado.busca = ''; renderizarTabela(vendasDoPeriodo());
      }
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    const temDados = estado.base.vendas.length > 0;
    const tecla = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    if (tecla === '?') { e.preventDefault(); $('dialogo-atalhos').showModal(); return; }
    if (tecla === 'i') { e.preventDefault(); abrirImportar(); return; }
    if (tecla === 'n') { e.preventDefault(); abrirVenda(); return; }
    if (!temDados) return;
    if (tecla === 'ArrowLeft' && !$('anterior').disabled) { e.preventDefault(); andar(-1); } else if (tecla === 'ArrowRight' && !$('proximo').disabled) { e.preventDefault(); andar(1); } else if (ATALHOS_PERIODO[tecla]) { e.preventDefault(); irPara({ periodo: ATALHOS_PERIODO[tecla] }); } else if (tecla === 'c') { e.preventDefault(); alternarComparacao(); } else if (tecla === 'u') { e.preventDefault(); irPara({ periodo: 'dia', ref: estado.ultimaData }); } else if (tecla === '/') { e.preventDefault(); $('busca').focus(); } else if (tecla === 'Escape' && temFiltro()) { e.preventDefault(); limparFiltros(); }
  });
  $('abrir-atalhos').addEventListener('click', () => $('dialogo-atalhos').showModal());

  // ---------- Importação com prévia ----------
  const dialogo = $('dialogo-importar');
  const inputArquivo = $('arquivo');
  const resultado = $('resultado-importar');
  const previa = $('previa');
  let pedidoPrevia = 0;
  let ultimaPrevia = null;

  const modoEscolhido = () => (estado.base.vendas.length ? document.querySelector('input[name="modo"]:checked').value : 'substituir');

  function abrirImportar() {
    resultado.textContent = ''; resultado.className = 'resultado';
    previa.innerHTML = '';
    estado.arquivo = null;
    ultimaPrevia = null;
    $('arquivo-escolhido').textContent = 'ou clique para escolher o arquivo (.csv ou .xlsx)';
    $('enviar-importar').disabled = true;
    $('enviar-importar').textContent = 'Importar vendas';
    $('modo-importacao').hidden = !estado.base.vendas.length;
    $('limpar-base').hidden = !estado.base.vendas.length;
    if (!dialogo.open) dialogo.showModal();
  }
  $('abrir-importar').addEventListener('click', abrirImportar);

  function escolherArquivo(arquivo) {
    if (!arquivo) return;
    if (!dialogo.open) abrirImportar();
    if (!/\.(csv|txt|xlsx)$/i.test(arquivo.name)) {
      mostrarResultado(false, /\.xls$/i.test(arquivo.name)
        ? 'Arquivos .xls (Excel antigo) não são aceitos. No Excel, use “Salvar como” e escolha “Pasta de Trabalho do Excel (.xlsx)” ou CSV.'
        : 'Esse arquivo não é uma planilha .csv ou .xlsx.');
      return;
    }
    if (arquivo.size > 10 * 1024 * 1024) { mostrarResultado(false, 'O arquivo passa de 10 MB.'); return; }
    estado.arquivo = arquivo;
    $('arquivo-escolhido').textContent = `${arquivo.name} (${num.format(arquivo.size / 1024)} KB) · clique para trocar`;
    pedirPrevia();
  }

  function ligarSoltar(el) {
    const abrir = () => { inputArquivo.value = ''; inputArquivo.click(); };
    el.addEventListener('click', abrir);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrir(); } });
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('arrastando'); });
    el.addEventListener('dragleave', () => el.classList.remove('arrastando'));
    el.addEventListener('drop', (e) => {
      e.preventDefault(); el.classList.remove('arrastando');
      escolherArquivo(e.dataTransfer.files[0]);
    });
  }
  ligarSoltar($('soltar-dialogo'));
  ligarSoltar($('soltar-vazio'));
  inputArquivo.addEventListener('change', () => escolherArquivo(inputArquivo.files[0]));
  document.querySelectorAll('input[name="modo"]').forEach((r) => r.addEventListener('change', () => { if (estado.arquivo) pedirPrevia(); }));

  function mostrarResultado(ok, mensagem, erros = []) {
    if (!dialogo.open) dialogo.showModal();
    resultado.className = `resultado${ok ? '' : ' falha'}`;
    resultado.innerHTML = `<strong>${esc(mensagem)}</strong>`
      + (erros.length ? `<ul>${erros.map((e) => `<li>Linha ${esc(e.linha)}: ${esc(e.motivo)}</li>`).join('')}</ul>` : '');
  }

  const formularioArquivo = (modo) => {
    const dados = new FormData();
    dados.append('modo', modo);
    dados.append('arquivo', estado.arquivo);
    return dados;
  };

  async function pedirPrevia() {
    const meu = ++pedidoPrevia;
    const botao = $('enviar-importar');
    botao.disabled = true;
    resultado.textContent = ''; resultado.className = 'resultado';
    previa.innerHTML = '<p class="ajuda">Lendo a planilha…</p>';
    try {
      const p = await api('/api/importar/previa', { method: 'POST', body: formularioArquivo(modoEscolhido()) });
      if (meu !== pedidoPrevia) return; // chegou uma prévia mais nova
      ultimaPrevia = p;
      renderizarPrevia(p);
      botao.disabled = p.entram === 0;
      botao.textContent = p.entram === 0 ? 'Nada novo para importar' : `Importar ${num.format(p.entram)} ${p.entram === 1 ? 'venda' : 'vendas'}`;
    } catch (e) {
      if (meu !== pedidoPrevia) return;
      previa.innerHTML = '';
      mostrarResultado(false, e.message, (e.detalhes && e.detalhes.erros) || []);
      botao.textContent = 'Importar vendas';
    }
  }

  const NOME_CAMPO = {
    data: 'Data', hora: 'Hora', produto: 'Produto', quantidade: 'Quantidade', valorUnitario: 'Valor unitário',
    valorTotal: 'Valor total', pagamento: 'Pagamento', canal: 'Canal', pedido: 'Pedido', cliente: 'Cliente',
  };

  function renderizarPrevia(p) {
    const plural = (n, um, varios) => `${num.format(n)} ${n === 1 ? um : varios}`;
    let efeito, classe = '';
    if (!p.vendasAtuais) efeito = `Todas as ${plural(p.entram, 'venda vai', 'vendas vão')} entrar no painel.`;
    else if (p.modo === 'adicionar') {
      if (!p.entram) efeito = `<b>Todas as ${plural(p.repetidas, 'venda', 'vendas')} desta planilha já estão no painel.</b> Nada vai mudar.`;
      else {
        efeito = `Entram <b>${plural(p.entram, 'venda nova', 'vendas novas')}</b>.`;
        if (p.repetidas) efeito += ` ${plural(p.repetidas, 'venda já estava', 'vendas já estavam')} no painel e ${p.repetidas === 1 ? 'será ignorada' : 'serão ignoradas'}.`;
        efeito += ` O painel fica com ${plural(p.totalDepois, 'venda', 'vendas')}.`;
      }
    } else if (p.modo === 'dias') {
      efeito = `Os <b>${plural(p.dias, 'dia', 'dias')}</b> da planilha serão trocados: saem ${plural(p.saem, 'venda atual', 'vendas atuais')} desses dias e entram ${plural(p.entram, 'venda', 'vendas')}. Os outros dias ficam como estão.`;
    } else {
      efeito = `<b>As ${plural(p.vendasAtuais, 'venda atual sai', 'vendas atuais saem')}</b> e ${p.entram === 1 ? 'entra 1 venda' : `entram ${num.format(p.entram)} vendas`} desta planilha.`;
      classe = ' alerta';
    }

    const colunas = p.mapeamento.map((m) => `<li><b>${esc(NOME_CAMPO[m.campo] || m.campo)}</b> ← “${esc(m.original)}”</li>`).join('');
    const amostraCols = [
      ['Data', (v) => dataCurta(v.data)], ['Hora', (v) => v.hora || ''], ['Produto', (v) => v.produto],
      ['Qtd.', (v) => num.format(v.quantidade), true], ['Total', (v) => brl.format(v.valorTotal), true],
      ['Pagamento', (v) => v.pagamento || ''], ['Canal', (v) => v.canal || ''], ['Cliente', (v) => v.cliente || ''],
    ].filter(([titulo, f]) => ['Data', 'Produto', 'Qtd.', 'Total'].includes(titulo) || p.amostra.some((v) => f(v)));

    previa.innerHTML = `<div class="previa-caixa${classe}">
        <p class="previa-titulo"><b>${esc(p.arquivo)}</b> · ${plural(p.validas, 'venda válida', 'vendas válidas')} de ${plural(p.totalLinhas, 'linha', 'linhas')} · de ${esc(dataLonga(p.periodo.inicio))} a ${esc(dataLonga(p.periodo.fim))}</p>
        <p class="previa-efeito">${efeito}</p>
      </div>
      <details class="previa-detalhe">
        <summary>Colunas reconhecidas (${p.mapeamento.length})</summary>
        <ul class="colunas">${colunas}</ul>
        ${p.ignoradas.length ? `<p class="ajuda">Colunas ignoradas: ${p.ignoradas.map((c) => `“${esc(c)}”`).join(', ')}.</p>` : ''}
      </details>
      <details class="previa-detalhe" open>
        <summary>Primeiras vendas</summary>
        <div class="tabela-rolagem"><table class="tabela tabela-mini">
          <thead><tr>${amostraCols.map(([t, , n]) => `<th scope="col"${n ? ' class="num"' : ''}>${esc(t)}</th>`).join('')}</tr></thead>
          <tbody>${p.amostra.map((v) => `<tr>${amostraCols.map(([, f, n]) => `<td${n ? ' class="num"' : ''}>${esc(f(v))}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>
      </details>
      ${p.acentosConsertados ? `<p class="ajuda">✓ ${plural(p.acentosConsertados, 'texto chegou', 'textos chegaram')} com acentos estragados (“�”) e ${p.acentosConsertados === 1 ? 'foi consertado' : 'foram consertados'} automaticamente.</p>` : ''}
      ${p.acentosPendentes && p.acentosPendentes.length ? `<div class="previa-caixa alerta"><p class="previa-efeito"><b>Alguns acentos se perderam na planilha</b> e não deu para adivinhar: ${p.acentosPendentes.slice(0, 5).map((t) => `“${esc(t)}”`).join(', ')}${p.acentosPendentes.length > 5 ? '…' : ''}. No Excel, use “Salvar como” → <b>CSV UTF-8</b> ou <b>.xlsx</b> e importe de novo.</p></div>` : ''}
      ${p.totalErros ? `<details class="previa-detalhe previa-erros">
        <summary>${plural(p.totalErros, 'linha com erro será ignorada', 'linhas com erro serão ignoradas')}</summary>
        <ul>${p.erros.slice(0, 10).map((e) => `<li>Linha ${esc(e.linha)}: ${esc(e.motivo)}</li>`).join('')}</ul>
        <button type="button" class="botao-texto" id="baixar-erros">Baixar a lista de erros (.csv)</button>
      </details>` : ''}`;
  }

  previa.addEventListener('click', (e) => {
    if (e.target.id !== 'baixar-erros' || !ultimaPrevia) return;
    const linhas = ultimaPrevia.erros.map((x) => `${x.linha};${celulaCsv(x.motivo, true)}`);
    baixar(`erros-${ultimaPrevia.arquivo.replace(/\.\w+$/, '')}.csv`, '﻿' + ['linha;motivo', ...linhas].join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
  });

  async function importar() {
    if (!estado.arquivo) return;
    const botao = $('enviar-importar');
    botao.disabled = true; botao.textContent = 'Importando…';
    try {
      const r = await api('/api/importar', { method: 'POST', body: formularioArquivo(modoEscolhido()) });
      dialogo.close();
      estado.ref = null;
      if (estado.periodo === 'intervalo') { estado.de = null; estado.ate = null; }
      await carregar();
      let msg = `${num.format(r.importadas)} ${r.importadas === 1 ? 'venda importada' : 'vendas importadas'}`;
      if (r.repetidas) msg += `, ${num.format(r.repetidas)} repetidas ignoradas`;
      if (r.ignoradas) msg += `, ${num.format(r.ignoradas)} com erro`;
      avisar(`${msg}.`, { rotulo: 'Desfazer', acao: () => restaurar(r.historicoId) });
    } catch (e) {
      mostrarResultado(false, e.message, (e.detalhes && e.detalhes.erros) || []);
      botao.textContent = 'Importar vendas';
      botao.disabled = !estado.arquivo;
    }
  }
  $('enviar-importar').addEventListener('click', importar);

  $('limpar-base').addEventListener('click', async () => {
    if (!confirm('Apagar todas as vendas do painel? Fica uma cópia no histórico, então dá para desfazer.')) return;
    try {
      const r = await api('/api/vendas', { method: 'DELETE' });
      estado.ref = null;
      dialogo.close();
      await carregar();
      avisar('Vendas apagadas. O painel está zerado.', { rotulo: 'Desfazer', acao: () => restaurar(r.historicoId) });
    } catch (e) { mostrarResultado(false, e.message); }
  });

  // ---------- Histórico e desfazer ----------
  async function restaurar(id) {
    try {
      const r = await api(`/api/historico/${encodeURIComponent(id)}/restaurar`, { method: 'POST' });
      estado.ref = null;
      if (estado.periodo === 'intervalo') { estado.de = null; estado.ate = null; }
      await carregar();
      avisar(`Pronto, o painel voltou para ${num.format(r.total)} ${r.total === 1 ? 'venda' : 'vendas'}.`,
        r.historicoId ? { rotulo: 'Refazer', acao: () => restaurar(r.historicoId) } : undefined);
    } catch (e) { avisar(e.message); }
  }

  const NOME_ACAO = { importacao: 'Importação', limpeza: 'Limpeza', restauracao: 'Desfazer' };

  async function abrirHistorico() {
    const lista = $('lista-historico');
    lista.innerHTML = '<li class="ajuda">Carregando…</li>';
    if (dialogo.open) dialogo.close();
    $('dialogo-historico').showModal();
    try {
      const { itens } = await api('/api/historico');
      lista.innerHTML = itens.length
        ? itens.map((i) => {
          const quando = new Date(i.quando).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
          return `<li><div><span class="historico-acao">${esc(NOME_ACAO[i.acao] || i.acao)}</span><strong>${esc(i.descricao)}</strong>`
            + `<span class="ajuda">${esc(quando)} · antes disso o painel tinha ${esc(num.format(i.vendasAntes))} vendas</span></div>`
            + `<button type="button" class="botao botao-fantasma" data-restaurar="${esc(i.id)}">Voltar para antes disso</button></li>`;
        }).join('')
        : '<li class="ajuda">Ainda não há nada no histórico. Ele começa a ser guardado na próxima importação.</li>';
    } catch (e) { lista.innerHTML = `<li class="erro">${esc(e.message)}</li>`; }
  }
  $('abrir-historico').addEventListener('click', abrirHistorico);
  $('lista-historico').addEventListener('click', (e) => {
    const b = e.target.closest('[data-restaurar]');
    if (!b || !confirm('Voltar as vendas do painel para como estavam antes desta ação? O estado de agora também fica guardado.')) return;
    $('dialogo-historico').close();
    restaurar(b.dataset.restaurar);
  });

  // ---------- Venda manual ----------
  const dialogoVenda = $('dialogo-venda');
  const formVenda = $('form-venda');
  let valorAutomatico = true;

  function preencherListas() {
    const contar = (campo) => {
      const mapa = new Map();
      for (const v of estado.base.vendas) if (v[campo]) mapa.set(v[campo], (mapa.get(v[campo]) || 0) + 1);
      return [...mapa.entries()].sort((a, b) => b[1] - a[1]).slice(0, 300).map(([nome]) => `<option value="${esc(nome)}"></option>`).join('');
    };
    $('lista-produtos').innerHTML = contar('produto');
    $('lista-pagamentos').innerHTML = contar('pagamento');
    $('lista-canais').innerHTML = contar('canal');
    $('lista-clientes').innerHTML = contar('cliente');
  }

  function atualizarTotalVenda() {
    const qtd = numeroBr(formVenda.quantidade.value);
    const unit = numeroBr(formVenda.valorUnitario.value);
    $('venda-total').textContent = `Total: ${Number.isFinite(qtd) && Number.isFinite(unit) ? brl.format(qtd * unit) : '—'}`;
  }

  function limparVenda(manterCabecalho) {
    if (!manterCabecalho) {
      formVenda.reset();
      formVenda.data.value = hojeIso();
      formVenda.hora.value = agoraHora();
    } else {
      for (const campo of ['produto', 'valorUnitario', 'pedido']) formVenda[campo].value = '';
      formVenda.quantidade.value = '1';
    }
    valorAutomatico = true;
    $('erro-venda').textContent = '';
    atualizarTotalVenda();
  }

  function abrirVenda() {
    if (dialogo.open) dialogo.close();
    preencherListas();
    limparVenda(false);
    dialogoVenda.showModal();
    formVenda.produto.focus();
  }
  $('abrir-venda').addEventListener('click', abrirVenda);
  $('vazio-venda').addEventListener('click', abrirVenda);

  // Ao escolher o produto, sugere o último preço vendido.
  formVenda.produto.addEventListener('change', () => {
    if (!valorAutomatico && formVenda.valorUnitario.value) return;
    const nome = normalizar(formVenda.produto.value.trim());
    const vendas = estado.base.vendas;
    for (let i = vendas.length - 1; i >= 0; i--) {
      if (normalizar(vendas[i].produto) === nome) { formVenda.valorUnitario.value = decimalBr(vendas[i].valorUnitario); break; }
    }
    atualizarTotalVenda();
  });
  formVenda.valorUnitario.addEventListener('input', () => { valorAutomatico = false; atualizarTotalVenda(); });
  formVenda.quantidade.addEventListener('input', atualizarTotalVenda);

  formVenda.addEventListener('submit', async (e) => {
    e.preventDefault();
    const erro = $('erro-venda');
    const f = formVenda;
    const qtd = numeroBr(f.quantidade.value);
    const unit = numeroBr(f.valorUnitario.value);
    if (!ISO.test(f.data.value)) { erro.textContent = 'Informe a data da venda.'; f.data.focus(); return; }
    if (!f.produto.value.trim()) { erro.textContent = 'Informe o produto.'; f.produto.focus(); return; }
    if (!Number.isFinite(qtd) || qtd <= 0) { erro.textContent = 'A quantidade precisa ser maior que zero.'; f.quantidade.focus(); return; }
    if (!Number.isFinite(unit) || unit < 0) { erro.textContent = 'Informe o valor unitário, por exemplo 12,50.'; f.valorUnitario.focus(); return; }
    erro.textContent = '';

    const botao = $('salvar-venda');
    botao.disabled = true;
    try {
      const { venda } = await apiJson('/api/vendas', 'POST', {
        data: f.data.value, hora: f.hora.value, produto: f.produto.value, quantidade: qtd, valorUnitario: unit,
        pagamento: f.pagamento.value, canal: f.canal.value, pedido: f.pedido.value, cliente: f.cliente.value,
      });
      const outra = $('venda-outra').checked;
      if (outra) { limparVenda(true); f.produto.focus(); } else dialogoVenda.close();
      await carregar();
      if (outra) preencherListas();
      avisar(`Venda de ${brl.format(venda.valorTotal)} (${venda.produto}) lançada.`, {
        rotulo: 'Desfazer',
        acao: async () => {
          try { await api(`/api/vendas/${encodeURIComponent(venda.id)}`, { method: 'DELETE' }); await carregar(); avisar('Venda desfeita.'); } catch (err) { avisar(err.message); }
        },
      });
    } catch (err) {
      erro.textContent = err.message;
    } finally {
      botao.disabled = false;
    }
  });

  // ---------- Aviso rápido (toast) acessível, com ação opcional ----------
  function avisar(texto, opcao) {
    let t = document.getElementById('aviso-rapido');
    if (!t) {
      t = document.createElement('div');
      t.id = 'aviso-rapido'; t.className = 'aviso-rapido'; t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    t.innerHTML = `<span>${esc(texto)}</span>`;
    if (opcao) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = opcao.rotulo;
      b.addEventListener('click', () => { t.classList.remove('visivel'); opcao.acao(); });
      t.appendChild(b);
    }
    t.classList.toggle('com-acao', !!opcao);
    t.classList.add('visivel');
    clearTimeout(avisar.timer);
    avisar.timer = setTimeout(() => t.classList.remove('visivel'), opcao ? 10000 : 4000);
  }

  lerUrl();
  carregar().catch((e) => avisar(e.message));
})();
