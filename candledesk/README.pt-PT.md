# CandleDesk

[English](README.md) · Português

**[Transferir para Windows](https://ttiagosousa.github.io/OpenChartsCandle/candledesk/)**

Terminal de gráficos para Windows, feito com os gráficos da biblioteca [OpenChartsCandle](../README.pt-PT.md), com um servidor próprio para guardar tudo e um admin web.

- **App de desktop** (Electron):
  - perfis, separadores e até 8 gráficos por separador, com 16 disposições, gráfico maximizado e o mesmo símbolo ou intervalo em todos;
  - barra lateral com watchlists (várias, com secções e 5 cores), detalhe do símbolo, alertas de preço com notificações do Windows, notas por símbolo e screener técnico;
  - pesquisa global (Ctrl+K), tema escuro ou claro, português ou inglês.
- **Servidor** (NestJS + PostgreSQL): utilizadores, dispositivos, área de trabalho e desenhos de cada um, fontes de mercado, chaves de API cifradas, estado das APIs com histórico, e dados de mercado por REST e Server-Sent Events.
- **Admin** (React): ver se as APIs estão online, ligar e desligar fontes, gerir chaves, utilizadores e dispositivos.

A app funciona sozinha (modo local: as fontes correm no computador e as chaves ficam cifradas pelo Windows) ou ligada a um servidor. Ligada a um servidor, usa tudo de lá: fontes, chaves, perfis, indicadores e desenhos, iguais em todos os computadores, e guarda uma cópia para abrir sem rede.

O plano das próximas funcionalidades está em [docs/ROADMAP.md](docs/ROADMAP.md).

## Estrutura

| Pasta | O que é |
| --- | --- |
| `packages/shared` | Tipos, fontes de mercado (simulador, Binance…), modelo da área de trabalho. Usado pelo servidor e pela app. |
| `packages/charts` | Cópia de trabalho do terminal de velas da biblioteca (ver `UPSTREAM.md`). |
| `apps/server` | API (NestJS 11, Prisma 7, PostgreSQL). |
| `apps/admin` | Admin web (React 19, Vite). |
| `apps/desktop` | App Windows (Electron, React). |
| `deploy/proxmox` | Instalar e atualizar num container LXC do Proxmox ([README](deploy/proxmox/README.md)). |

## Desenvolvimento

Precisa de Node 22 e de um PostgreSQL.

```bash
cd candledesk
npm install
npx install-electron                    # o binário do Electron (uma vez)

cp apps/server/.env.example apps/server/.env   # e preenche DATABASE_URL, JWT_SECRET, TOKEN_ENCRYPTION_KEY
npm run db:create                       # cria a base de dados se não existir
cd apps/server && npx prisma migrate deploy && cd ../..
node deploy/proxmox/create-admin.cjs    # o primeiro administrador (corre em apps/server)

npm run dev                             # servidor em :3400 e admin em :5400
npm run dev:desktop                     # a app
```

Outros comandos: `npm run typecheck`, `npm test`, `npm run build`, `npm run dist:desktop` (instalador Windows em `apps/desktop/release`).

As migrações novas fazem-se com `npm run migration:new -w @candledesk/server -- <nome>` (gera o SQL com `prisma migrate diff`). Nunca uses `prisma migrate dev` numa base de dados partilhada.

## Instalador e atualizações automáticas

- `npm run version:set -- X.Y.Z` muda a versão de tudo (servidor, admin, app).
- Depois do commit e do merge até à `main`, a tag `candledesk-vX.Y.Z`:
  - atualiza o servidor no Proxmox (`deploy/proxmox/update.sh`);
  - faz o workflow `.github/workflows/candledesk-desktop.yml` gerar o instalador Windows e publicá-lo no release `candledesk-vX.Y.Z`.
- A app instalada procura versões novas ao abrir e de 6 em 6 horas, no release fixo `candledesk-latest` (nunca marcado como Latest, porque esse é o da biblioteca). Descarrega em segundo plano e instala ao reiniciar. Em **Definições → Sobre** dá para procurar à mão.
- **Assinatura:** o instalador não tem assinatura digital. Num Windows com o Smart App Control ligado é bloqueado; nos outros aparece o aviso do SmartScreen. Para assinar, configura a assinatura no `electron-builder.yml` e os segredos no GitHub.

## Instalar o servidor

Num nó Proxmox, como root:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/TTiagoSousa/OpenChartsCandle/main/candledesk/deploy/proxmox/ct-create.sh)"
```

Os detalhes (atualizações por tags `candledesk-vX.Y.Z`, backups, restauro, TLS com Nginx Proxy Manager) estão em [deploy/proxmox/README.md](deploy/proxmox/README.md).

## Licença

`packages/charts` é GPL-3.0-only, como a biblioteca. A app de desktop inclui esse código, por isso a app distribuída também fica sob a GPL-3.0.
