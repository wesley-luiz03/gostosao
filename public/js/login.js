'use strict';
(() => {
  const form = document.getElementById('form-login');
  const usuario = document.getElementById('usuario');
  const senha = document.getElementById('senha');
  const erro = document.getElementById('erro-login');
  const botao = document.getElementById('botao-entrar');
  const verSenha = document.getElementById('ver-senha');
  const avisoCaps = document.getElementById('aviso-caps');

  verSenha.addEventListener('click', () => {
    const mostrar = senha.type === 'password';
    senha.type = mostrar ? 'text' : 'password';
    verSenha.textContent = mostrar ? 'Ocultar' : 'Mostrar';
    verSenha.setAttribute('aria-pressed', String(mostrar));
    senha.focus();
  });

  senha.addEventListener('keyup', (e) => {
    avisoCaps.hidden = !(e.getModifierState && e.getModifierState('CapsLock'));
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    erro.textContent = '';
    if (!usuario.value.trim() || !senha.value) {
      erro.textContent = 'Preencha usuário e senha.';
      (usuario.value.trim() ? senha : usuario).focus();
      return;
    }
    botao.disabled = true;
    botao.textContent = 'Entrando…';
    try {
      const resp = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: usuario.value.trim(), senha: senha.value }),
      });
      const corpo = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(corpo.erro || 'Não foi possível entrar.');
      window.location.replace('/');
    } catch (err) {
      erro.textContent = err.message === 'Failed to fetch' ? 'Sem conexão com o servidor.' : err.message;
      senha.value = '';
      senha.focus();
      botao.disabled = false;
      botao.textContent = 'Entrar';
    }
  });
})();
