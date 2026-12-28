# Atom — Central do Admin

Painel interno que mostra **quanto usamos da Cloudflare**: tráfego dos sites, Workers, D1, R2, KV e Pages,
comparando o uso com os limites do plano.

Roda 100% na Cloudflare:

- **Worker** (Hono) — API + coletor
- **Cron Trigger** — coleta de hora em hora (hoje e ontem)
- **D1** — histórico diário das métricas
- **Static Assets** — o painel (HTML/JS puro, sem build)
- **Login com senha** — próprio do Atom (secret `ATOM_SENHA`); o Cloudflare Access continua opcional

```
Cloudflare GraphQL/REST API ──(cron 1h)──► Worker ──► D1 (histórico)
                                              │
                         navegador ◄── painel + /api/*  (protegido por Access)
```

## O que aparece

| Seção | Dados |
|---|---|
| Tráfego dos sites | requisições, banda, taxa de cache, ameaças (mês atual) |
| Uso x limite | Workers, D1, R2, KV contra os limites do plano (Free ou Workers Paid), com status OK / Atenção (≥70%) / Crítico (≥90%) |
| Histórico | gráfico diário de qualquer métrica (7, 30 ou 90 dias) + tabela |
| Recursos | cada site, worker, banco D1, bucket R2, namespace KV e projeto Pages com o uso do mês |

Os limites ficam em `src/limits.ts`. Confira os valores do seu plano e ajuste se precisar.

## Publicação automática (GitHub Actions)

O workflow **Publicar Atom** (`.github/workflows/publicar.yml`) faz tudo sozinho a cada push na `main`
ou pelo botão **Run workflow** na aba Actions: cria o banco D1 `atom` se não existir, preenche o
`wrangler.jsonc`, aplica as migrations, publica o Worker e guarda o token de leitura.

Em **Settings → Secrets and variables → Actions** cadastre:

| Nome | Tipo | O que é |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Secret | Token de **deploy**: modelo "Edit Cloudflare Workers" + **D1: Edit** + **Hyperdrive: Edit** |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | ID da conta Cloudflare |
| `CF_API_TOKEN` | Secret | Token **somente leitura** do passo 1 abaixo (usado pelo coletor) |
| `ATOM_SENHA` | Secret | Senha para entrar no painel (use 12+ caracteres) |
| `CF_PLAN` | Variable (opcional) | `paid` (padrão desta conta) ou `free` |
| `CF_CICLO_DIA` | Variable (opcional) | Dia em que começa o ciclo de cobrança da Cloudflare (padrão 24) |
| `VM_ACCESS_CLIENT_ID` / `VM_ACCESS_CLIENT_SECRET` | Secret (opcional) | Service Token do Access do túnel do banco da VM (o mesmo do Alicerce) |
| `ATOM_VM_DB_USER` / `ATOM_VM_DB_PASSWORD` | Secret (opcional) | Usuário só leitura do Atom no Postgres da VM (`GRANT pg_monitor`) |
| `SUPABASE_DB_URL` | Secret (opcional) | Conexão do Supabase (Session pooler), de preferência com usuário só leitura |
| `SUPABASE_NOME` / `SUPABASE_PLANO` | Variable (opcional) | Nome exibido (ex.: CAPFLOW) e `free` ou `pro` |
| `ATOM_VM_BANCOS` | Variable (opcional) | Bancos da VM para o raio-x, separados por vírgula (ex.: `alicerce,permutas`). Cria um Hyperdrive por banco |
| `ALERTA_EMAIL_URL` / `ALERTA_EMAIL_CHAVE` | Secret (opcional) | Alertas por e-mail: URL do Apps Script (`scripts/apps-script-alertas.gs`) e a chave combinada com ele |
| `ALERTA_GCHAT_WEBHOOK` | Secret (opcional) | Alertas também num espaço do Google Chat |
| `ATOM_MAPA` | Variable (opcional) | Liga sistema ao banco quando o nome não bate (ex.: `permuta=permutas`) |
| `ATOM_SITES` | Variable (opcional) | Endereços extras para monitorar (os Workers da conta já são descobertos sozinhos) |
| `ALERTA_RAM` / `ALERTA_DISCO` / `ALERTA_CPU` / `ALERTA_CONEXOES` | Variable (opcional) | Limites em % (padrão 90 / 85 / 90 / 85) |

Funções opcionais na VM (rodar no pgAdmin, banco `postgres`, como superusuário): `scripts/vm-atom-sistema.sql`
(RAM, CPU, tempo ligado), `scripts/vm-atom-cpu.sql` (CPU em % no Ao vivo) e `scripts/vm-atom-disco.sql` (disco).
| `ACCESS_TEAM` | Variable (opcional) | Só se for usar o Cloudflare Access em vez da senha |
| `ACCESS_AUD` | Variable (opcional) | Só se for usar o Cloudflare Access em vez da senha |

Sem os três primeiros secrets, o workflow não publica nada (só avisa). Sem `ATOM_SENHA` (nem Access),
ele publica, mas a API não entrega dados. A sessão dura 12 horas; trocar a senha derruba todas as sessões.
Depois de 10 senhas erradas em 15 minutos, o IP fica bloqueado por 15 minutos. Os placeholders do `wrangler.jsonc` continuam no
repositório de propósito: o workflow os preenche só na hora do deploy.

## Configuração manual (alternativa)

### 1. Token da API da Cloudflare

Em **My Profile → API Tokens → Create Token → Custom token**, com permissões **somente leitura**:

| Escopo | Permissão |
|---|---|
| Account | Account Analytics: Read |
| Account | Workers Scripts: Read |
| Account | D1: Read |
| Account | Workers R2 Storage: Read |
| Account | Workers KV Storage: Read |
| Account | Cloudflare Pages: Read |
| Zone (todas as zonas) | Zone: Read |
| Zone (todas as zonas) | Analytics: Read |

Se faltar alguma permissão, só aquela parte falha e o painel mostra qual foi.

### 2. Criar o banco e configurar

```bash
npm install
npx wrangler login
npx wrangler d1 create atom          # copie o database_id para o wrangler.jsonc
npm run db:migrate                   # cria as tabelas no D1 remoto
npx wrangler secret put CF_API_TOKEN # cole o token do passo 1
```

No `wrangler.jsonc`, preencha `CF_ACCOUNT_ID` e `CF_PLAN` (`free` ou `paid`).

### 3. Deploy

```bash
npm run deploy
```

### 4. Proteger com Cloudflare Access

1. **Zero Trust → Access → Applications → Add → Self-hosted**, apontando para o domínio do Worker
   (ex.: `atom.<seu-subdominio>.workers.dev` ou um domínio próprio).
2. Política: **Allow** → Emails → o seu e-mail.
3. Copie o **Application Audience (AUD) Tag** e o nome do time (`<time>.cloudflareaccess.com`) para
   `ACCESS_AUD` e `ACCESS_TEAM` no `wrangler.jsonc` e rode `npm run deploy` de novo.

Sem `ACCESS_TEAM`/`ACCESS_AUD`, a API só responde em `localhost`, então nada fica exposto por engano.

### 5. Primeira coleta

Abra o painel e clique em **Atualizar agora**. A primeira coleta busca os últimos 31 dias; depois disso o
cron mantém tudo atualizado.

## Desenvolvimento local

```bash
npm install
npm run db:migrate:local
npm run seed:local   # dados FICTÍCIOS, só para ver a interface
npm run dev          # http://localhost:8787
```

Para coletar dados reais localmente, crie `.dev.vars` com `CF_API_TOKEN=...` (já está no `.gitignore`).

## Estrutura

```
src/
  index.ts       rotas da API + handler do cron
  cloudflare.ts  coletor (GraphQL Analytics + REST)
  store.ts       grava métricas/inventário no D1
  limits.ts      limites dos planos
  auth.ts        validação do JWT do Cloudflare Access
public/          painel (index.html, app.js, styles.css)
migrations/      schema do D1
scripts/         seed de dados fictícios para dev local
```

## API

| Rota | Descrição |
|---|---|
| `GET /api/overview` | uso x limite, tráfego do mês, última coleta |
| `GET /api/history?service=workers&metric=requests&days=30` | série diária |
| `GET /api/resources` | inventário + uso por recurso |
| `POST /api/collect?days=2` | coleta manual (máx. 31 dias) |
| `GET /api/runs` | últimas execuções do coletor |

## Próximos passos

- Alertas (e-mail/Slack/WhatsApp) quando passar de 80% ou a coleta falhar
- Custos/billing da conta
- Postgres interno: tamanho, conexões, backups (via um agente na rede interna que envia para o Atom)
