# Instalar o servidor do CandleDesk no Proxmox (LXC)

Um script no host do Proxmox cria um container Debian 13 e instala lá dentro o servidor do
CandleDesk: a API (NestJS) que guarda as áreas de trabalho, os desenhos, as definições e as
chaves de API, serve os dados de mercado à app de desktop e vigia as APIs, e a página de
administração. Sem Docker.

A app de desktop (Electron, Windows) não se instala aqui: instala-se no PC e liga-se a este
servidor pelo mesmo endereço do admin.

```
┌──────────────────────── CT (Debian 13, unprivileged) ────────────────────────┐
│                                                                               │
│   nginx :80 ──┬── /               → /var/www/candledesk  (admin, ficheiros)   │
│               ├── /api/*          → 127.0.0.1:3000/*     (servidor, systemd)  │
│               └── /api/market/*   → idem, sem buffering  (SSE, ligação longa) │
│                                         │                                     │
│                                    PostgreSQL 17 (só localhost)               │
└───────────────────────────────────────────────────────────────────────────────┘
```

O repositório é o OpenChartsCandle: na raiz está a biblioteca de gráficos e o CandleDesk
vive na pasta `candledesk/` (monorepo de workspaces npm). O CT clona o repositório inteiro,
mas só compila o que o servidor precisa (`packages/shared`, `apps/server`, `apps/admin`).

| Peça | Onde |
|---|---|
| Código | `/opt/candledesk` (clone do repo, utilizador `candledesk`); o CandleDesk em `/opt/candledesk/candledesk` |
| Configuração | `/etc/candledesk/candledesk.env` (root:candledesk, 640) |
| Serviço | `candledesk.service` (`node dist/src/main.js` em `apps/server`) |
| Admin publicado | `/var/www/candledesk` |
| Base de dados | PostgreSQL local, base e utilizador `candledesk` |
| Backups | `/var/backups/candledesk`, todos os dias às 03:30 e antes de cada atualização (`…-before-update.sql.gz`), 14 dias |
| Credenciais geradas | `/root/candledesk-credentials.txt` |
| Scripts que o root corre | `/usr/local/lib/candledesk` (cópia do root de `candledesk/deploy/proxmox`; o cron e `candledesk-*` apontam para lá) |
| Estado das atualizações | `/var/lib/candledesk-updates/state` (do root, legível pelo grupo `candledesk`), os pedidos do admin em `…/request` (do utilizador `candledesk`) e a cópia do repositório do root em `…/repo.git` |

## 1. Criar e instalar

Na **Shell do host** do Proxmox (Datacenter → nó → Shell), uma linha:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/TTiagoSousa/OpenChartsCandle/main/candledesk/deploy/proxmox/ct-create.sh)"
```

Abre um menu (em inglês, ao estilo dos community-scripts):

- **Default settings** — próximo CT livre, primeiro storage ativo, 8 GB, 2 CPUs,
  2 GB de RAM (+512 MB de swap), DHCP, DNS do host, endereço `http://<IP do CT>`, branch `main`.
- **Advanced settings** — ecrã a ecrã, já preenchido com a sugestão:
  - ID e hostname (valida se o ID está livre);
  - storage do disco e dos templates, escolhidos de uma lista com o espaço livre;
  - disco, CPUs, RAM, swap;
  - bridge (lista), **DHCP ou IP estático** (IP/prefixo + gateway), VLAN opcional;
  - DNS do host ou servidores próprios;
  - arrancar com o host;
  - endereço do admin: IP do container ou domínio próprio;
  - utilizador e password do admin (em branco = uma aleatória, mostrada no fim);
  - versão: `main`, `staging` ou `develop`; token só se o repo for privado (serve só para o
    clone e não fica guardado no CT).

Um valor inválido volta a ser pedido em vez de abortar. No fim aparece o ecrã **Review**
com tudo o que foi escolhido: *Create*, *Edit* ou *Cancel*.

**Utilizador inicial: `admin`, com uma password aleatória** que aparece uma única vez no fim
(fica também em `/root/candledesk-credentials.txt` no CT, só root). Se escolheres uma, vai
para dentro do CT por um ficheiro temporário (600, apagado logo) e não pela linha de
comandos; dentro do CT o `install.sh` passa-a ao `create-admin.cjs` pelo stdin.

Sem menus (automação): `NONINTERACTIVE=1` e as variáveis que quiseres mudar — lista
no cabeçalho do `ct-create.sh`:

```bash
NONINTERACTIVE=1 STORAGE=local-lvm NET_MODE=static IP=192.168.1.50/24 GATEWAY=192.168.1.1 APP_URL=https://candledesk.example.com bash -c "$(curl -fsSL https://raw.githubusercontent.com/TTiagoSousa/OpenChartsCandle/main/candledesk/deploy/proxmox/ct-create.sh)"
```

O que o `install.sh` faz dentro do CT: pacotes (nginx, PostgreSQL, build-essential para o
`bcrypt`), o Node da versão principal de `candledesk/.nvmrc` (tarball do nodejs.org com o
checksum verificado), o utilizador `candledesk`, a base de dados, o ficheiro de ambiente com
segredos aleatórios, o `npm ci` só dos workspaces do servidor, o build, as migrações do
Prisma, o admin, o serviço, o nginx, o cron dos backups, os comandos `candledesk-*` e o
primeiro utilizador. No fim confirma `GET /api/healthz` pelo nginx.

### Dependências e scripts de instalação do npm

O `npm ci` corre na pasta `candledesk/`, como o utilizador `candledesk`:

```bash
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --include=dev --no-audit --no-fund \
  --workspace @candledesk/shared --workspace @candledesk/server --workspace @candledesk/admin \
  --include-workspace-root
```

Sem o workspace da app de desktop, o Electron (e o electron-builder) não entram; o
`ELECTRON_SKIP_BINARY_DOWNLOAD` fica como rede de segurança. Os scripts de instalação das
dependências **correm** (não há `--ignore-scripts`): o `bcrypt` precisa do binário nativo e o
Prisma dos motores. O npm 11 avisa
`npm warn allow-scripts … packages have install scripts not yet covered by allowScripts`
(`bcrypt`, `@prisma/engines`, `@parcel/watcher`, …): nesta versão o aviso é só informativo e
os scripts correm na mesma. Não se usa `--dangerously-allow-all-scripts`. Quando o npm passar
a bloquear os scripts não aprovados, aprova-os no repositório com `npm approve-scripts`
(escreve o campo `allowScripts` do `candledesk/package.json`) — não aqui.

## 2. Domínio e SSL

No Nginx Proxy Manager: `candledesk.example.com` → `http://<IP do CT>:80`, com SSL.
Os dados de mercado ao vivo chegam por **Server-Sent Events** (`/api/market/stream` e
`/api/market/quotes`): no proxy da frente não ponhas cache nesse caminho e deixa o timeout de
leitura longo (o nginx do CT já tem `proxy_buffering off` e `proxy_read_timeout 1h` lá).

O `APP_URL` tem de ser o endereço por onde abres o admin: vai para `FRONTEND_URL`, que é a
origem do CORS e decide se o cookie de sessão é `secure` (só com `https`). Se o mudares
depois, ajusta `FRONTEND_URL` com o `candledesk-config`. A app de desktop liga-se ao mesmo
endereço.

## 3. Configurar

Dentro do CT (`pct enter <CTID>`):

```bash
candledesk-config
```

Abre um menu com as definições e o valor atual de cada uma: ↑/↓ escolhe, Enter abre a caixa
para alterar, **Save** grava e pergunta se reinicia o servidor para aplicar. As alteradas
ficam marcadas com `*`; **Quit** sai sem gravar. A base de dados, o `JWT_SECRET` e o
`TOKEN_ENCRYPTION_KEY` não aparecem no menu. `candledesk-config --raw` abre o ficheiro
inteiro no nano.

| Variável | Para quê |
|---|---|
| `FRONTEND_URL` | O endereço do admin (CORS e cookie seguro) |
| `TRUSTED_PROXIES` | O IP do Nginx Proxy Manager (ou outro proxy à frente), IPs/CIDRs separados por vírgulas. Sem ele todos os pedidos parecem vir do proxy e o limite de tentativas de login bloqueia toda a gente ao mesmo tempo |
| `HEALTH_INTERVAL_SECONDS` | De quanto em quanto tempo as APIs de mercado são verificadas (omissão 60, mínimo 15) |
| `HEALTH_HISTORY_DAYS` | Quantos dias de histórico das verificações ficam (omissão 7) |
| `BACKUP_OFFSITE_DIR` | Uma pasta montada de outra máquina (NFS, SMB…) que recebe uma cópia de cada dump diário. Só o `backup.sh` a lê; sem ela as cópias ficam só no CT |

Os valores não podem ter `"`, `$`, `` ` `` nem `\` (o ficheiro é lido como root).
`TRUSTED_PROXIES` e `BACKUP_OFFSITE_DIR` também se podem passar ao instalador
(`TRUSTED_PROXIES=… BACKUP_OFFSITE_DIR=… bash …/install.sh`).

As chaves de API dos fornecedores de dados de mercado não vão aqui: põem-se no admin, que
as guarda cifradas na base de dados.

> ⚠ **`TOKEN_ENCRYPTION_KEY` não se muda.** Cifra as chaves de API guardadas; com outra
> chave ficam ilegíveis e têm de ser escritas outra vez. O `candledesk-config` recusa gravar
> uma alteração a essa linha. Está também em `/root/candledesk-credentials.txt`.

## 4. Atualizar

A partir da 0.3.0, a página **Versões** do admin mostra as versões publicadas e instala uma
mais recente com um botão. O servidor (sem privilégios) só escreve a versão em
`/var/lib/candledesk-updates/request/update`. A unit `candledesk-updater.path` (root) vê o
ficheiro e corre `candledesk-update --from-request`, que aceita só tags `candledesk-vX.Y.Z`
mais recentes do que a instalada. O ficheiro é lido como o utilizador da app e um pedido
inválido nunca é escrito no log.

Uma instalação anterior à 0.3.0 ainda não tem a unit: atualiza-se uma vez pela consola, e a
partir daí pelo admin. A consola continua a funcionar:

```bash
candledesk-update                      # a última release (tag candledesk-vX.Y.Z)
candledesk-update candledesk-v0.2.0    # uma release específica
candledesk-update develop              # um branch (testes)
FORCE=1 candledesk-update              # recompilar mesmo sem nada novo
```

**Só contam as tags `candledesk-vX.Y.Z`.** O repositório é partilhado com a biblioteca de
gráficos, cujas releases são `vX.Y.Z`: essas nunca se instalam aqui (`candledesk-update v1.1.0`
recusa e sugere `candledesk-v1.1.0`). Sem nenhuma release do CandleDesk ainda, a
atualização segue o `main`.

Os passos, por ordem:

1. **fetch** na cópia do repositório do root (`/var/lib/candledesk-updates/repo.git`), escolha
   da versão lá, verificação da assinatura da tag (com `/etc/candledesk/allowed_signers`, ver
   abaixo) e checkout desse commit no repo da app;
2. **space**: pelo menos 1,5 GB livres no disco da app e 300 MB no dos backups;
3. **node**: o Node na versão principal de `candledesk/.nvmrc` e na última correção dela;
4. **build**: o build que está a correr (`node_modules`, `dist`, cliente do Prisma) é posto de
   lado em `/opt/candledesk/candledesk/.previous-build` (um `mv`, não uma cópia) e só depois
   vêm o `npm ci` e o build — o servidor continua a correr entretanto;
5. **stop**: o servidor para (daqui em diante nada escreve na base de dados);
6. **dump**: `/var/backups/candledesk/candledesk-<data>-before-update.sql.gz` (`pg_dump --clean`,
   permissões 600; apagado com os do cron ao fim de 14 dias);
7. **migrate**, **configure** (unit, nginx, cron, `/usr/local/lib/candledesk`), **restart**
   (espera pelo `/healthz` do servidor e depois pelo `/api/healthz` através do nginx);
8. **publish**: o admin novo só entra depois do restart. Os ficheiros de `/assets` da versão
   anterior ficam (quem tem a página aberta continua a navegar); saem na atualização seguinte.

**Se um passo falhar, volta sozinho à versão anterior** e o servidor continua a funcionar: se
as migrações já tinham começado, `restore_db` carrega o dump numa base à parte
(`candledesk_restoring`) e só no fim troca as duas pelo nome — se o dump não carregar, a base
fica como estava e o servidor volta a arrancar em vez de ficar parado; depois o checkout do
commit anterior e o build guardado volta ao lugar (**sem rede nem compilar**; só compila se não
se souber de que commit era o build em disco), a unit, o nginx, o cron e
`/usr/local/lib/candledesk` voltam a ser os de antes, restart e o admin anterior.

O progresso fica em `/var/lib/candledesk-updates/state/status.json` e o output em
`…/state/update.log`.

### Tags assinadas (`allowed_signers`)

Com o ficheiro `/etc/candledesk/allowed_signers` (formato do `ssh-keygen`, uma linha por
chave), só se instalam tags assinadas por uma dessas chaves; uma tag sem assinatura ou com
outra chave **não se instala** e nada muda. **Sem o ficheiro, a atualização só avisa**
(`No /etc/candledesk/allowed_signers: the signature of … is not checked.`) e instala na mesma.
O instalador não o cria: para ligar a verificação, no CT,

```bash
# a chave pública com que assinas as tags (a mesma de user.signingkey do git)
echo 'candledesk-release namespaces="git" ssh-ed25519 AAAA…' > /etc/candledesk/allowed_signers
chmod 644 /etc/candledesk/allowed_signers
```

Os branches (`candledesk-update develop`) não têm assinatura para verificar: com o ficheiro
presente, a atualização avisa que só as tags são verificadas.

### Segurança do CT

- **O root nunca corre ficheiros que o `candledesk` possa alterar.** O repo em `/opt/candledesk`
  é do `candledesk` (o `npm ci` e o servidor correm como ele), por isso o root não corre os
  scripts de lá: o `install.sh` e cada atualização copiam `lib.sh`, `update.sh`, `restore.sh`,
  `backup.sh` e `config.sh` para `/usr/local/lib/candledesk` (root:root, 755/644), e o cron e
  `/usr/bin/candledesk-*` apontam para essa cópia.
- **A versão vem de uma cópia do repositório só do root.** O `candledesk` pode mudar o
  `remote.origin.url` do repo dele, criar uma tag `candledesk-v99.0.0` ou trocar um script
  entre o checkout e a cópia; por isso a atualização faz o fetch (só `https`) para
  `/var/lib/candledesk-updates/repo.git` (root), escolhe lá a versão e o commit, verifica a
  assinatura, passa esse commit ao repo da app e tira os scripts do root **dessa cópia**
  (`git show <commit>:candledesk/deploy/proxmox/…`). Se o origin não for `https`, define
  `CANDLEDESK_REPO_URL`.
- **Segredos fora da linha de comandos.** O `ct-create.sh` passa a password do admin e o token
  do repositório por ficheiros temporários (`pct push`, 600, apagados logo), e o `install.sh`
  passa a password ao `create-admin.cjs` pelo stdin.
- **O ficheiro de ambiente não é executado.** O `load_env` lê `/etc/candledesk/candledesk.env`
  linha a linha (como o `EnvironmentFile` do systemd), sem `source`: um valor com `$(…)` fica
  texto. O `candledesk-config` recusa `"`, `$`, `` ` `` e `\`.
- **Serviço com poucos privilégios.** `candledesk.service` corre como `candledesk`, só em
  `127.0.0.1:3000`, com `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=full` e
  `ProtectHome`; o OOM killer escolhe-o antes do PostgreSQL (que o systemd volta a arrancar).
- **Cabeçalhos do nginx.** `/etc/nginx/snippets/candledesk-headers.conf` (`nosniff`,
  `X-Frame-Options: SAMEORIGIN`, `frame-ancestors 'self'`, `Referrer-Policy:
  strict-origin-when-cross-origin`), incluído no `server` e em cada `location` com
  `add_header` próprio; `server_tokens off`; corpo dos pedidos até 5 MB (os desenhos).

## Releases

Uma release do CandleDesk é uma tag anotada `candledesk-vX.Y.Z` no `main`, de preferência
assinada. As tags `vX.Y.Z` continuam a ser da biblioteca (e só essas disparam o workflow de
release da biblioteca, `tags: ['v*.*.*']`). No `main` atualizado:

```bash
git tag -s candledesk-v0.1.0 -m "CandleDesk v0.1.0"   # -s assina com user.signingkey (gpg.format=ssh)
git push origin candledesk-v0.1.0
```

Depois, em cada CT: `candledesk-update`.

## 5. Manutenção

```bash
journalctl -u candledesk -f                       # logs do servidor
systemctl status candledesk nginx postgresql
curl -s http://127.0.0.1/api/healthz              # {"ok":true,"db":true,…,"version":"…"}
/usr/local/lib/candledesk/backup.sh               # backup agora
/usr/local/lib/candledesk/backup.sh --verify      # backup agora e teste de reposição
candledesk-restore                                # lista os dumps
candledesk-restore /var/backups/candledesk/<ficheiro>.sql.gz   # repõe (pede RESTORE)
```

O backup do Proxmox (vzdump) apanha o container inteiro, mas um snapshot com o Postgres
a correr nem sempre é consistente — o dump diário é o que garante a base de dados.

O dump diário (03:30, cron) espera que acabe uma atualização ou reposição em curso (o mesmo
cadeado), não deixa `.tmp` para trás se o disco encher e, com `BACKUP_OFFSITE_DIR`, copia o dump
para essa pasta (tem de ser um ponto de montagem). **Ao domingo é reposto numa base à parte**
(`candledesk_verify`), confirma-se que tem utilizadores e a base é apagada. O resultado fica em
`/var/lib/candledesk-updates/state/backup-status.json` (o admin ainda não o mostra) e o output
em `/var/log/candledesk-backup.log`. `GET /api/healthz` (público) diz se o servidor e a base de
dados respondem, para um monitor externo.

### Repor um dump

`candledesk-restore <ficheiro.sql.gz>` substitui **toda** a base de dados (utilizadores,
áreas de trabalho, desenhos, definições, chaves de API, dispositivos) pelo dump. Antes guarda a
base atual (`…-before-restore.sql.gz`); o dump é carregado numa base à parte e só no fim trocam
as duas; depois aplicam-se as migrações (um dump de uma versão anterior fica com o esquema
desta) e o servidor arranca. Se um passo falhar, a base volta à de antes. `FORCE=1` salta a
pergunta.

Para passar para um CT novo: instala-o (`ct-create.sh`), copia o dump para lá e, **antes de
repor**, põe em `/etc/candledesk/candledesk.env` (com `nano`, não com o `candledesk-config`)
o `TOKEN_ENCRYPTION_KEY` e o `JWT_SECRET` do servidor antigo (estão no
`/root/candledesk-credentials.txt` dele) — sem a chave antiga, as chaves de API do dump ficam
ilegíveis. Depois `systemctl restart candledesk` e `candledesk-restore <dump>`.

## Utilizadores

O instalador cria o primeiro utilizador (ADMIN, por omissão `admin` com uma password
aleatória) diretamente na base de dados (`create-admin.cjs`). O servidor não tem registo
público: as contas novas criam-se no admin.

## Reinstalar por cima

`bash /opt/candledesk/candledesk/deploy/proxmox/install.sh` dentro do CT pode correr outra vez:
a configuração, os segredos e a base de dados que já existem ficam como estão. Com dados, antes
das migrações grava um dump (`…-before-install.sql.gz`) e, se as migrações falharem, a base
volta a ele. Se o `/etc/candledesk/candledesk.env` tiver desaparecido, o ficheiro novo leva uma
password nova da base de dados, que passa também a ser a do role `candledesk` (e um
`TOKEN_ENCRYPTION_KEY` novo: as chaves de API guardadas têm de ser escritas outra vez).
