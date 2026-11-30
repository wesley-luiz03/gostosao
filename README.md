# Painel de vendas · Gostosão Brownies

Painel web para acompanhar as vendas da loja por **dia, semana, mês e ano**.
O painel começa zerado. Ao importar uma planilha `.csv`, o servidor converte as vendas
para `data/vendas.json` e todas as abas passam a ser calculadas a partir desse arquivo.

## Como rodar

Requisitos: Node.js 18 ou superior.

```bash
npm install
npm start            # http://localhost:3000
```

Login inicial: usuário `admin`, senha `Admin@1234!$`.
**Troque a senha antes de usar de verdade:**

```bash
npm run set-password -- admin 'NovaSenha@2026'
```

O `.env` guarda só o **hash bcrypt** da senha, nunca a senha em texto puro, e uma chave
`JWT_SECRET` aleatória usada para assinar a sessão.

## Formato da planilha

Separador `;` ou `,`. Valores aceitam `R$` e vírgula decimal. Datas `dd/mm/aaaa` ou `aaaa-mm-dd`.

| Coluna | Obrigatória | Exemplo |
|---|---|---|
| `data` | sim | 27/11/2026 |
| `produto` | sim | Brownie de Ninho com Nutella |
| `valor_total` ou `valor_unitario` | sim (uma das duas) | 30,00 |
| `quantidade` | não (padrão 1) | 2 |
| `hora` | não, habilita o gráfico por hora | 14:30 |
| `pedido` | não, conta pedidos com vários itens como um | 1045 |
| `forma_pagamento` | não, habilita o painel de pagamentos | Pix |
| `canal` | não, habilita o painel de canais | Instagram |

Nomes alternativos também são aceitos (`qtd`, `preço`, `total`, `sabor`, `item`...).
O modelo pode ser baixado dentro do painel. Para testar, use `exemplo/vendas-exemplo.csv`
(14 meses de vendas fictícias; para gerar de novo: `npm run gerar-exemplo`).

Linhas com erro (data inválida, produto vazio, valor inválido) são ignoradas e listadas
na tela com o número da linha; o resto da planilha é importado normalmente.

## Estrutura

```
server.js              Express: login, sessão, importação, API
src/csv.js             Leitura e validação do CSV
scripts/set-password.js  Define usuário/senha no .env (hash bcrypt)
scripts/gerar-exemplo.js Gera a planilha de exemplo
views/                 Páginas (login e painel; o painel exige sessão)
public/                CSS, JS do navegador, logo, modelo de planilha
data/vendas.json       Base gerada pela importação (não versionar)
tests/                 Testes (npm test)
```

## Segurança

- Senha com hash bcrypt (custo 12); comparação em tempo constante também para usuário inexistente.
- Sessão em cookie `HttpOnly`, `SameSite=Strict` (e `Secure` com `NODE_ENV=production`), validade de 8 h.
- Limite de 10 tentativas de login falhas a cada 15 minutos por IP.
- Bloqueio de requisições de outras origens nas rotas que alteram dados.
- Cabeçalhos de segurança e CSP restritiva via Helmet; nenhum script inline.
- Upload limitado a 10 MB, apenas `.csv`; textos da planilha são escapados antes de ir para a tela.
- Eventos de login, importação e limpeza são registrados no console em JSON.

Para publicar na internet, rode atrás de HTTPS (ex.: Nginx ou Caddy) com `NODE_ENV=production`.
