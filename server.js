'use strict';
require('dotenv').config({ quiet: true });

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { converterArquivo, normalizarRegistro, ErroCsv } = require('./src/csv');
const { MODOS, planejarImportacao, ordenar } = require('./src/importacao');

// ---------- Configuração ----------
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH;
const JWT_SECRET = process.env.JWT_SECRET;
const SESSAO_HORAS = Number(process.env.SESSION_HOURS) || 8;
const PRODUCAO = process.env.NODE_ENV === 'production';
// Na Vercel só a pasta temporária aceita gravação (e ela é apagada de tempos em tempos).
const NA_VERCEL = Boolean(process.env.VERCEL);
const DATA_DIR = path.resolve(process.env.DATA_DIR || (NA_VERCEL ? path.join(os.tmpdir(), 'gostosao-dados') : path.join(__dirname, 'data')));
const DATA_FILE = path.join(DATA_DIR, 'vendas.json');
const METAS_FILE = path.join(DATA_DIR, 'metas.json');
const HIST_DIR = path.join(DATA_DIR, 'historico');
const HIST_INDICE = path.join(HIST_DIR, 'indice.json');
const HIST_MAX = Number(process.env.HISTORY_MAX) || 15;
const COOKIE = 'gostosao_sessao';

const CONFIG_FALTANDO = [
  !ADMIN_USER && 'ADMIN_USER',
  !ADMIN_PASSWORD_HASH && 'ADMIN_PASSWORD_HASH',
  (!JWT_SECRET || JWT_SECRET.length < 32) && 'JWT_SECRET (mín. 32 caracteres)',
].filter(Boolean);
if (CONFIG_FALTANDO.length) {
  console.error(`[config] Faltam: ${CONFIG_FALTANDO.join(', ')}. Defina no .env (rode "npm run set-password") ou nas variáveis de ambiente da hospedagem.`);
  // Rodando direto no computador, para logo. Na hospedagem, mostra o motivo na página em vez de cair sem explicação.
  if (require.main === module) process.exit(1);
}

fs.mkdirSync(HIST_DIR, { recursive: true });

const log = (evento, dados = {}) =>
  console.log(JSON.stringify({ quando: new Date().toISOString(), evento, ...dados }));

// ---------- Dados ----------
const BASE_VAZIA = { atualizadoEm: null, arquivo: null, vendas: [] };

function lerJson(arquivo, padrao) {
  try {
    return JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  } catch {
    return padrao;
  }
}

function gravarJson(arquivo, dados) {
  const tmp = arquivo + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(dados));
  fs.renameSync(tmp, arquivo); // escrita atômica
}

const lerBase = () => {
  const base = lerJson(DATA_FILE, null);
  return base && Array.isArray(base.vendas) ? base : { ...BASE_VAZIA, vendas: [] };
};
const salvarBase = (base) => gravarJson(DATA_FILE, base);

// ---------- Histórico: cópia da base antes de cada mudança grande, para poder desfazer ----------
const ID_HISTORICO = /^\d{13}-[a-f0-9]{6}$/;
const lerIndice = () => { const i = lerJson(HIST_INDICE, []); return Array.isArray(i) ? i : []; };

/** Guarda a base atual antes de `acao` mudar tudo. Retorna o id da cópia. */
function guardarCopia(acao, descricao, usuario) {
  const base = lerBase();
  const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  gravarJson(path.join(HIST_DIR, `${id}.json`), base);
  const indice = lerIndice();
  indice.unshift({
    id, quando: new Date().toISOString(), acao, descricao, usuario,
    vendasAntes: base.vendas.length, arquivoAntes: base.arquivo,
  });
  for (const velho of indice.splice(HIST_MAX)) fs.rmSync(path.join(HIST_DIR, `${velho.id}.json`), { force: true });
  gravarJson(HIST_INDICE, indice);
  return id;
}

const lerMetas = () => { const m = lerJson(METAS_FILE, {}); return m && typeof m === 'object' ? m : {}; };

// ---------- App ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', NA_VERCEL ? 1 : 'loopback');

if (CONFIG_FALTANDO.length) {
  app.use((req, res) => res.status(500).type('text/plain; charset=utf-8').send(
    `Painel sem configuração. Faltam as variáveis de ambiente: ${CONFIG_FALTANDO.join(', ')}.
` +
    'Na Vercel: Settings > Environment Variables, depois faça Redeploy.'));
}

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: PRODUCAO ? [] : null,
    },
  },
}));
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());

// ---------- Autenticação ----------
function lerSessao(req) {
  const token = req.cookies[COOKIE];
  if (!token) return null;
  try {
    return jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
}

function exigirLogin(req, res, next) {
  const sessao = lerSessao(req);
  if (!sessao) {
    if (req.path.startsWith('/api/')) return res.status(401).json({ erro: 'Sessão expirada. Entre novamente.' });
    return res.redirect('/login');
  }
  req.usuario = sessao.sub;
  next();
}

// Proteção CSRF simples: requisições que alteram dados precisam vir da mesma origem.
function mesmaOrigem(req, res, next) {
  const origem = req.get('origin');
  if (origem && new URL(origem).host !== req.get('host')) {
    log('csrf_bloqueado', { origem, ip: req.ip });
    return res.status(403).json({ erro: 'Origem não permitida.' });
  }
  next();
}

const limiteLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  handler: (req, res) => {
    log('login_bloqueado_rate_limit', { ip: req.ip });
    res.status(429).json({ erro: 'Muitas tentativas. Aguarde 15 minutos e tente de novo.' });
  },
});

// Hash fictício para que a comparação leve o mesmo tempo mesmo com usuário errado.
const HASH_FICTICIO = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

function comparaSegura(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

app.post('/api/login', mesmaOrigem, limiteLogin, async (req, res) => {
  const { usuario, senha } = req.body || {};
  if (typeof usuario !== 'string' || typeof senha !== 'string' || !usuario || !senha || usuario.length > 100 || senha.length > 200) {
    return res.status(400).json({ erro: 'Informe usuário e senha.' });
  }
  const usuarioOk = comparaSegura(usuario.trim().toLowerCase(), ADMIN_USER.toLowerCase());
  const senhaOk = await bcrypt.compare(senha, usuarioOk ? ADMIN_PASSWORD_HASH : HASH_FICTICIO);

  if (!usuarioOk || !senhaOk) {
    log('login_falhou', { ip: req.ip });
    return res.status(401).json({ erro: 'Usuário ou senha incorretos.' });
  }

  const token = jwt.sign({ sub: ADMIN_USER }, JWT_SECRET, { algorithm: 'HS256', expiresIn: `${SESSAO_HORAS}h` });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: PRODUCAO,
    maxAge: SESSAO_HORAS * 3600 * 1000,
    path: '/',
  });
  log('login_ok', { usuario: ADMIN_USER, ip: req.ip });
  res.json({ ok: true });
});

app.post('/api/logout', mesmaOrigem, (req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

// ---------- Páginas ----------
const enviarPagina = (arquivo) => (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'views', arquivo));
};

app.get('/login', (req, res, next) => (lerSessao(req) ? res.redirect('/') : next()), enviarPagina('login.html'));
app.get('/', exigirLogin, enviarPagina('painel.html'));

app.use('/vendor/chart.umd.min.js', exigirLogin, (req, res) =>
  res.sendFile(path.join(__dirname, 'node_modules/chart.js/dist/chart.umd.min.js')));
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: PRODUCAO ? '1h' : 0 }));

// ---------- API de vendas ----------
const upload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8', // navegadores mandam o nome do arquivo em UTF-8 (o padrão latin1 estragava acentos)
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const okExt = /\.(csv|txt|xlsx)$/i.test(file.originalname);
    cb(okExt ? null : new ErroCsv('Envie uma planilha .csv ou .xlsx (Excel).'), okExt);
  },
});

/** Recebe o arquivo do formulário e já o converte em vendas. */
function receberPlanilha(req, res) {
  return new Promise((ok, falha) => {
    upload.single('arquivo')(req, res, async (errUpload) => {
      try {
        if (errUpload) {
          throw new ErroCsv(errUpload.code === 'LIMIT_FILE_SIZE' ? 'O arquivo passa de 10 MB.' : errUpload.message);
        }
        if (!req.file) throw new ErroCsv('Selecione uma planilha .csv ou .xlsx.');
        const resultado = await converterArquivo(req.file.buffer, req.file.originalname);
        const modo = MODOS.includes(req.body.modo) ? req.body.modo : 'substituir';
        // Mantém letras acentuadas ("vendas março.csv"); só troca o que não é letra, número ou pontuação simples.
        const nomeArquivo = path.basename(req.file.originalname).replace(/[^\p{L}\p{N}_.\- ()]/gu, '_').slice(0, 100);
        ok({ resultado, modo, nomeArquivo });
      } catch (e) {
        falha(e);
      }
    });
  });
}

function responderErro(res, e, contexto) {
  if (e instanceof ErroCsv) return res.status(400).json({ erro: e.message, erros: e.erros || [] });
  log(`erro_${contexto}`, { mensagem: e.message });
  return res.status(500).json({ erro: 'Não foi possível concluir. Tente novamente.' });
}

function semLinhasValidas(resultado) {
  const e = new ErroCsv('Nenhuma linha válida foi encontrada no arquivo.');
  e.erros = resultado.erros.slice(0, 10);
  return e;
}

const DESCRICAO_MODO = { substituir: 'substituiu tudo', adicionar: 'somou às vendas', dias: 'trocou os dias da planilha' };

app.get('/api/vendas', exigirLogin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(lerBase());
});

app.get('/api/me', exigirLogin, (req, res) => res.json({ usuario: req.usuario }));

// Prévia: lê a planilha e diz o que vai acontecer, sem gravar nada.
app.post('/api/importar/previa', exigirLogin, mesmaOrigem, async (req, res) => {
  try {
    const { resultado, modo, nomeArquivo } = await receberPlanilha(req, res);
    if (!resultado.vendas.length) throw semLinhasValidas(resultado);
    const atual = lerBase();
    const plano = planejarImportacao(atual.vendas, resultado.vendas, modo);
    const datas = resultado.vendas.map((v) => v.data).sort();
    res.json({
      arquivo: nomeArquivo,
      modo,
      totalLinhas: resultado.totalLinhas,
      validas: resultado.vendas.length,
      totalErros: resultado.erros.length,
      erros: resultado.erros.slice(0, 500),
      mapeamento: resultado.mapeamento,
      ignoradas: resultado.ignoradas,
      acentosConsertados: resultado.acentosConsertados,
      acentosPendentes: resultado.acentosPendentes,
      amostra: resultado.vendas.slice(0, 5),
      periodo: { inicio: datas[0], fim: datas[datas.length - 1] },
      vendasAtuais: atual.vendas.length,
      entram: plano.entram,
      repetidas: plano.repetidas,
      saem: plano.saem,
      dias: plano.dias,
      totalDepois: plano.vendas.length,
    });
  } catch (e) {
    responderErro(res, e, 'previa');
  }
});

app.post('/api/importar', exigirLogin, mesmaOrigem, async (req, res) => {
  try {
    const { resultado, modo, nomeArquivo } = await receberPlanilha(req, res);
    if (!resultado.vendas.length) throw semLinhasValidas(resultado);

    const atual = lerBase();
    const plano = planejarImportacao(atual.vendas, resultado.vendas, modo);
    const historicoId = guardarCopia('importacao', `Importou ${nomeArquivo} (${DESCRICAO_MODO[modo]})`, req.usuario);
    salvarBase({ atualizadoEm: new Date().toISOString(), arquivo: nomeArquivo, vendas: plano.vendas });
    log('importacao', {
      usuario: req.usuario, arquivo: nomeArquivo, modo,
      linhas: resultado.vendas.length, entram: plano.entram, repetidas: plano.repetidas, saem: plano.saem, ignoradas: resultado.erros.length,
    });

    res.json({
      ok: true,
      modo,
      importadas: plano.entram,
      repetidas: plano.repetidas,
      saem: plano.saem,
      ignoradas: resultado.erros.length,
      erros: resultado.erros.slice(0, 10),
      total: plano.vendas.length,
      historicoId,
    });
  } catch (e) {
    responderErro(res, e, 'importacao');
  }
});

// Venda lançada à mão no painel.
const CAMPOS_VENDA = ['data', 'hora', 'produto', 'quantidade', 'valorUnitario', 'valorTotal', 'pagamento', 'canal', 'pedido', 'cliente'];
const ID_MANUAL = /^m-[a-z0-9]{8,24}$/;

app.post('/api/vendas', exigirLogin, mesmaOrigem, (req, res) => {
  const corpo = req.body && typeof req.body === 'object' ? req.body : {};
  const campo = (nome) => {
    const v = CAMPOS_VENDA.includes(nome) ? corpo[nome] : undefined;
    return typeof v === 'string' || typeof v === 'number' ? v : '';
  };
  const r = normalizarRegistro(campo);
  if (r.erro) return res.status(400).json({ erro: `Confira a venda: ${r.erro}.` });

  const venda = { ...r.venda, id: `m-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`, origem: 'manual' };
  const base = lerBase();
  base.vendas.push(venda);
  ordenar(base.vendas);
  salvarBase({ ...base, atualizadoEm: new Date().toISOString(), arquivo: base.arquivo || 'Lançamentos manuais' });
  log('venda_manual', { usuario: req.usuario, id: venda.id, valor: venda.valorTotal });
  res.status(201).json({ ok: true, venda });
});

app.delete('/api/vendas/:id', exigirLogin, mesmaOrigem, (req, res) => {
  const { id } = req.params;
  if (!ID_MANUAL.test(id)) return res.status(400).json({ erro: 'Só vendas lançadas no painel podem ser excluídas uma a uma.' });
  const base = lerBase();
  const restantes = base.vendas.filter((v) => v.id !== id);
  if (restantes.length === base.vendas.length) return res.status(404).json({ erro: 'Venda não encontrada.' });
  salvarBase({ ...base, atualizadoEm: new Date().toISOString(), vendas: restantes });
  log('venda_manual_excluida', { usuario: req.usuario, id });
  res.json({ ok: true });
});

app.delete('/api/vendas', exigirLogin, mesmaOrigem, (req, res) => {
  const historicoId = guardarCopia('limpeza', 'Apagou todas as vendas', req.usuario);
  salvarBase({ ...BASE_VAZIA, vendas: [] });
  log('base_limpa', { usuario: req.usuario });
  res.json({ ok: true, historicoId });
});

// ---------- Histórico (desfazer) ----------
app.get('/api/historico', exigirLogin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ itens: lerIndice() });
});

app.post('/api/historico/:id/restaurar', exigirLogin, mesmaOrigem, (req, res) => {
  const { id } = req.params;
  const item = ID_HISTORICO.test(id) && lerIndice().find((i) => i.id === id);
  if (!item) return res.status(404).json({ erro: 'Esse ponto do histórico não existe mais.' });
  const copia = lerJson(path.join(HIST_DIR, `${id}.json`), null);
  if (!copia || !Array.isArray(copia.vendas)) return res.status(410).json({ erro: 'A cópia desse ponto do histórico não pôde ser lida.' });

  const historicoId = guardarCopia('restauracao', `Desfez: ${item.descricao}`, req.usuario);
  salvarBase({ ...copia, atualizadoEm: new Date().toISOString() });
  log('historico_restaurado', { usuario: req.usuario, id });
  res.json({ ok: true, total: copia.vendas.length, historicoId });
});

// ---------- Metas mensais ----------
const MES = /^\d{4}-(0[1-9]|1[0-2])$/;

app.get('/api/metas', exigirLogin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ metas: lerMetas() });
});

app.put('/api/metas/:mes', exigirLogin, mesmaOrigem, (req, res) => {
  const { mes } = req.params;
  if (!MES.test(mes)) return res.status(400).json({ erro: 'Mês inválido.' });
  const bruto = req.body && req.body.valor;
  const valor = bruto === null || bruto === '' || bruto === 0 ? null : Number(bruto);
  if (valor !== null && (!Number.isFinite(valor) || valor < 0 || valor > 1e9)) {
    return res.status(400).json({ erro: 'Informe a meta em reais (ex.: 15000).' });
  }
  const metas = lerMetas();
  if (valor === null) delete metas[mes];
  else metas[mes] = Math.round(valor * 100) / 100;
  gravarJson(METAS_FILE, metas);
  log('meta_definida', { usuario: req.usuario, mes, valor });
  res.json({ ok: true, metas });
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ erro: 'Rota não encontrada.' });
  res.redirect('/');
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  log('erro', { mensagem: err.message });
  res.status(500).json({ erro: 'Erro interno.' });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Painel Gostosão rodando em http://localhost:${PORT}`));
}

module.exports = app;
