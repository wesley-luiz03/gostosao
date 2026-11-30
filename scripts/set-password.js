'use strict';
/**
 * Define (ou troca) o usuário e a senha do painel.
 * A senha é gravada no .env apenas como hash bcrypt — nunca em texto puro.
 *
 * Uso: npm run set-password -- <usuario> <senha>
 *      npm run set-password            (pergunta no terminal)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const bcrypt = require('bcryptjs');

const ENV = path.join(__dirname, '..', '.env');

function senhaForte(s) {
  return s.length >= 8 && /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s) && /[^A-Za-z0-9]/.test(s);
}

function lerEnv() {
  if (!fs.existsSync(ENV)) return {};
  const out = {};
  for (const linha of fs.readFileSync(ENV, 'utf8').split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z_]+)\s*=\s*'?(.*?)'?\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function gravar(usuario, senha) {
  if (!senhaForte(senha)) {
    console.error('Senha fraca: use 8+ caracteres com maiúscula, minúscula, número e símbolo.');
    process.exit(1);
  }
  const atual = lerEnv();
  const env = {
    PORT: atual.PORT || '3000',
    NODE_ENV: atual.NODE_ENV || 'development',
    SESSION_HOURS: atual.SESSION_HOURS || '8',
    ADMIN_USER: usuario,
    ADMIN_PASSWORD_HASH: bcrypt.hashSync(senha, 12),
    JWT_SECRET: atual.JWT_SECRET && atual.JWT_SECRET.length >= 32 ? atual.JWT_SECRET : crypto.randomBytes(48).toString('hex'),
  };
  const conteudo = [
    '# Painel Gostosão — configuração local. NÃO envie este arquivo para repositórios.',
    '# A senha fica guardada apenas como hash bcrypt. Para trocar: npm run set-password',
    ...Object.entries(env).map(([k, v]) => `${k}='${v}'`),
    '',
  ].join('\n');
  fs.writeFileSync(ENV, conteudo, { mode: 0o600 });
  console.log(`Usuário "${usuario}" salvo no .env (senha com hash bcrypt). Reinicie o servidor.`);
}

const [, , usuarioArg, senhaArg] = process.argv;
if (usuarioArg && senhaArg) {
  gravar(usuarioArg.trim(), senhaArg);
} else {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('Usuário: ', (u) => rl.question('Nova senha: ', (s) => { rl.close(); gravar(u.trim(), s); }));
}
