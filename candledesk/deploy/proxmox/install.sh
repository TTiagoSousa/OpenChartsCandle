#!/usr/bin/env bash
# Instala o servidor do CandleDesk dentro de um container Debian 13 (o ct-create.sh
# chama-o; também se pode correr à mão dentro do CT). Corre como root, a partir do repo já
# clonado em /opt/candledesk (o CandleDesk está na subpasta candledesk/).
#
# Deixa a correr: PostgreSQL local, o servidor como serviço systemd (127.0.0.1:3000) e
# o nginx na porta 80 a servir o admin e a encaminhar /api para o servidor.
#
# Pode correr-se outra vez sem estragar nada: os segredos e a base de dados que já
# existem ficam como estão.
#
# Variáveis (todas opcionais):
#   APP_URL         endereço por onde se abre o admin (omissão: http://<IP do CT>)
#   ADMIN_USERNAME  primeiro utilizador, fica ADMIN (omissão: admin)
#   ADMIN_PASSWORD  password dele (omissão: uma aleatória, mostrada uma vez no fim)
#   ADMIN_PASSWORD_FILE  em vez da de cima, um ficheiro com a password, apagado depois
#                   de lido (o ct-create.sh usa-o para não a pôr na linha de comandos)
#   TRUSTED_PROXIES proxy à frente (ex: Nginx Proxy Manager), IPs/CIDRs separados por vírgulas
#   BACKUP_OFFSITE_DIR  pasta montada de outra máquina para uma cópia do dump diário
#   NODE_MAJOR      versão do Node (omissão: a do candledesk/.nvmrc)
#   TZ_NAME         fuso horário do container (omissão: Europe/Lisbon)
set -Eeuo pipefail

# The Debian template only ships the C locale; a LANG inherited from the host shell
# (e.g. en_US.UTF-8) makes perl/apt print locale warnings on every command.
export LANG=C.UTF-8 LC_ALL=C.UTF-8
# pct exec does not always include /usr/local/bin, where Node is installed.
export PATH="/usr/local/bin:$PATH"
# Silence the "new version available" banners of npm and Prisma.
export npm_config_update_notifier=false PRISMA_HIDE_UPDATE_MESSAGE=1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# candledesk/deploy/proxmox → a raiz do repositório fica três pastas acima.
REPO_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

require_root
[ -d "$REPO_DIR/.git" ] || die "$REPO_DIR is not a git clone of the repository."
[ -f "$APP_DIR/package.json" ] || die "Missing $APP_DIR/package.json — is this the OpenChartsCandle repository?"

NODE_MAJOR="${NODE_MAJOR:-$(tr -dc '0-9.' < "$APP_DIR/.nvmrc" 2>/dev/null | cut -d. -f1)}"
NODE_MAJOR="${NODE_MAJOR:-22}"
CREDS_FILE="/root/candledesk-credentials.txt"
TZ_NAME="${TZ_NAME:-Europe/Lisbon}"

ip_address() { hostname -I 2>/dev/null | awk '{print $1}'; }
APP_URL="${APP_URL:-http://$(ip_address)}"
APP_URL="${APP_URL%/}"
ADMIN_USERNAME="${ADMIN_USERNAME:-admin}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-}"
TRUSTED_PROXIES="${TRUSTED_PROXIES:-}"
BACKUP_OFFSITE_DIR="${BACKUP_OFFSITE_DIR:-}"
env_value_ok "$APP_URL" || die "APP_URL has characters that are not allowed."
env_value_ok "$TRUSTED_PROXIES" || die "TRUSTED_PROXIES has characters that are not allowed."
env_value_ok "$BACKUP_OFFSITE_DIR" || die "BACKUP_OFFSITE_DIR has characters that are not allowed."
[ -e "/usr/share/zoneinfo/$TZ_NAME" ] || die "Unknown timezone: $TZ_NAME"
if [ -n "${ADMIN_PASSWORD_FILE:-}" ]; then
  [ -f "$ADMIN_PASSWORD_FILE" ] || die "ADMIN_PASSWORD_FILE not found: $ADMIN_PASSWORD_FILE"
  ADMIN_PASSWORD="$(cat "$ADMIN_PASSWORD_FILE")"
  rm -f "$ADMIN_PASSWORD_FILE"
fi

random_secret() { openssl rand -base64 "$1" | tr -d '\n'; }

# --- sistema ------------------------------------------------------------------------

msg "Installing system packages…"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
  ca-certificates curl git xz-utils openssl \
  nginx postgresql \
  build-essential python3 \
  tzdata cron >/dev/null

# As horas do cron (backup às 03:30) e dos logs seguem o fuso do container; sem isto
# fica em UTC.
msg "Timezone: $TZ_NAME"
ln -sf "/usr/share/zoneinfo/$TZ_NAME" /etc/localtime
echo "$TZ_NAME" > /etc/timezone

# --- Node ---------------------------------------------------------------------------

# A versão principal vem do candledesk/.nvmrc; o candledesk-update mantém-na (e às
# correções dela) a par em cada atualização (ensure_node, no lib.sh).
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  install_node "$NODE_MAJOR" || die "Could not install Node ${NODE_MAJOR}."
fi
msg "Node $(node -v), npm $(npm -v)"

# --- utilizador da app --------------------------------------------------------------

if ! id "$APP_USER" >/dev/null 2>&1; then
  msg "Creating system user $APP_USER…"
  useradd --system --home-dir "$APP_HOME" --create-home --shell /usr/sbin/nologin "$APP_USER"
fi
mkdir -p "$APP_HOME"
chown -R "$APP_USER:$APP_USER" "$APP_HOME" "$REPO_DIR"

# --- PostgreSQL ---------------------------------------------------------------------

msg "Setting up PostgreSQL…"
systemctl enable --now postgresql >/dev/null
configure_postgres
ensure_postgres || die "PostgreSQL is not running."

mkdir -p /etc/candledesk
chmod 750 /etc/candledesk

if [ -f "$ENV_FILE" ]; then
  msg "Existing configuration in $ENV_FILE — kept (secrets and database)."
  # Reaproveita a password da base de dados para o caso de ser preciso recriar o role.
  DB_PASS="$(sed -n 's#^DATABASE_URL="postgresql://[^:]*:\([^@]*\)@.*#\1#p' "$ENV_FILE")"
else
  DB_PASS="$(random_secret 24 | tr -d '/+=')"
fi
[ -n "$DB_PASS" ] || die "Could not read the database password from $ENV_FILE (DATABASE_URL=\"postgresql://…\")."

if [ "$(runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'")" != 1 ]; then
  runuser -u postgres -- psql -qc "CREATE ROLE $DB_USER LOGIN PASSWORD '$DB_PASS';"
elif [ ! -f "$ENV_FILE" ]; then
  # O role já existe mas o ficheiro de ambiente desapareceu: a password nova (que vai
  # para o ficheiro novo) tem de passar a ser a do role, senão o servidor não entra.
  msg "Setting a new password for the $DB_USER role (the old one was in the missing $ENV_FILE)…"
  runuser -u postgres -- psql -qc "ALTER ROLE $DB_USER WITH LOGIN PASSWORD '$DB_PASS';"
fi
DB_EXISTED=""
if [ "$(runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'")" != 1 ]; then
  runuser -u postgres -- psql -qc "CREATE DATABASE $DB_NAME OWNER $DB_USER;"
elif [ "$(runuser -u postgres -- psql -d "$DB_NAME" -tAc "SELECT to_regclass('public._prisma_migrations') IS NOT NULL")" = "t" ]; then
  DB_EXISTED="yes"
fi

# --- configuração do servidor -------------------------------------------------------

if [ ! -f "$ENV_FILE" ]; then
  msg "Generating $ENV_FILE…"
  cat > "$ENV_FILE" <<EOF
# Configuração do servidor CandleDesk. Edita com:  candledesk-config
# (abre um menu, grava e reinicia o servidor se houver alterações)

NODE_ENV=production
# O servidor só ouve o nginx local.
HOST=127.0.0.1
PORT=${BACKEND_PORT}

# O proxy à frente (ex: Nginx Proxy Manager), IPs ou CIDRs separados por vírgulas. Sem
# ele todos os pedidos parecem vir do proxy e o travão do login apanha toda a gente.
TRUSTED_PROXIES="${TRUSTED_PROXIES}"

DATABASE_URL="postgresql://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}"

# Assina as sessões do admin e os tokens da app de desktop. Mudar termina todas as sessões.
JWT_SECRET="$(random_secret 48)"

# ⚠ NÃO ALTERAR: cifra as chaves de API guardadas na base de dados. Se mudar, ficam
# ilegíveis e têm de ser escritas outra vez. Guarda uma cópia (está também em
# ${CREDS_FILE}).
TOKEN_ENCRYPTION_KEY="$(random_secret 32)"

# Endereço por onde se abre o admin: origem do CORS e decide o cookie seguro (https → secure).
FRONTEND_URL="${APP_URL}"

# De quanto em quanto tempo as APIs são verificadas (segundos) e quantos dias de histórico ficam.
HEALTH_INTERVAL_SECONDS=60
HEALTH_HISTORY_DAYS=7

# Pasta montada noutra máquina (NFS, SMB, PBS…) para onde vai uma cópia do dump diário
# (só o backup.sh a lê). Sem ela as cópias ficam só neste container.
BACKUP_OFFSITE_DIR="${BACKUP_OFFSITE_DIR}"

EOF
fi
chown root:"$APP_USER" "$ENV_FILE"
chmod 640 "$ENV_FILE"

# --- build e base de dados -----------------------------------------------------------

build_app
# Por cima de uma instalação que já tem dados: dump antes das migrações e, se falharem,
# a base volta a ele.
if [ -n "$DB_EXISTED" ]; then
  dump_db before-install || die "Could not save the database before migrating it."
  if ! migrate_db; then
    restore_db "$DB_DUMP" || warn "Putting the database back failed too — the dump is $DB_DUMP."
    systemctl start "$SERVICE" 2>/dev/null || true
    die "The migrations failed; the database is back as it was ($DB_DUMP)."
  fi
else
  migrate_db
fi
publish_admin

# --- serviço systemd e nginx (lib.sh) -----------------------------------------------

# Os scripts que o root corre (cron, candledesk-*) vão para uma pasta só dele: o repo é
# do utilizador da app.
refresh_root_scripts "$SCRIPT_DIR"
# A cópia do repositório do root, de onde o candledesk-update tira as versões e os scripts.
ensure_update_dirs
ensure_mirror || warn "No root copy of the repository yet — candledesk-update creates it (set CANDLEDESK_REPO_URL if origin is not https)."
configure_service
restart_backend || die "The server did not start. Logs: journalctl -u $SERVICE -n 100"
configure_nginx
wait_public || warn "The server runs, but nginx does not pass /api/healthz to it yet."
# A versão instalada, de onde o candledesk-update parte (ver update.sh).
as_app git -C "$REPO_DIR" rev-parse HEAD | write_state_file installed-commit

# --- comandos de manutenção e backups ------------------------------------------------

msg "Installing the candledesk-update, candledesk-config and candledesk-restore commands…"
install_commands
configure_updater
configure_backup_cron
systemctl enable --now cron >/dev/null

# --- primeiro utilizador ------------------------------------------------------------

# Direto na base de dados (create-admin.cjs): o servidor não tem registo público. Sem
# password escolhida, é gerada uma aleatória (mostrada uma vez no fim e guardada só em
# $CREDS_FILE).
USERS="$(runuser -u postgres -- psql -d "$DB_NAME" -tAc 'SELECT count(*) FROM "User"')"
ADMIN_CREATED=""
if [ "$USERS" = "0" ]; then
  msg "Creating the ${ADMIN_USERNAME} account (ADMIN)…"
  [ -n "$ADMIN_PASSWORD" ] || ADMIN_PASSWORD="$(random_secret 15 | tr '+/' '-_')"
  load_env
  # A password vai pelo stdin e não pela linha de comandos (que o ps mostra). Corre em
  # apps/server, como o utilizador da app; o NODE_PATH garante que o bcrypt e o pg do
  # projeto se encontram mesmo que o npm não os tenha posto na raiz do node_modules.
  if printf '%s' "$ADMIN_PASSWORD" | ( cd "$SERVER_DIR" && as_app env -u ADMIN_PASSWORD \
        NODE_PATH="$SERVER_DIR/node_modules:$APP_DIR/node_modules" \
        DATABASE_URL="$DATABASE_URL" ADMIN_USERNAME="$ADMIN_USERNAME" \
        node "$SCRIPT_DIR/create-admin.cjs" ); then
    ADMIN_CREATED="yes"
  else
    warn "Could not create the ${ADMIN_USERNAME} account."
  fi
fi

# --- credenciais --------------------------------------------------------------------

if [ -n "$ADMIN_CREATED" ] || [ ! -f "$CREDS_FILE" ]; then
  load_env
  {
    echo "CandleDesk — credentials generated at install time ($(date '+%Y-%m-%d %H:%M'))"
    echo
    echo "Admin:                ${APP_URL}"
    [ -n "$ADMIN_CREATED" ] && echo "User:                 ${ADMIN_USERNAME}"
    [ -n "$ADMIN_CREATED" ] && echo "Password:             ${ADMIN_PASSWORD}"
    echo
  } > "$CREDS_FILE"
  write_credentials_keys "$CREDS_FILE"
fi

# --- resumo -------------------------------------------------------------------------

cat <<EOF

$(printf '\033[1;32m')CandleDesk server installed.$(printf '\033[0m')

  Admin:          ${APP_URL}
  Desktop app:    connect it to ${APP_URL}
$( [ -n "$ADMIN_CREATED" ] && printf '  User:           %s\n  Password:       %s\n' "$ADMIN_USERNAME" "$ADMIN_PASSWORD")
  Credentials:    ${CREDS_FILE}   (root only)
  Configure:      candledesk-config     (edits ${ENV_FILE} and restarts)
  Update:         candledesk-update     (latest candledesk-vX.Y.Z release: build, migrations, restart)
  Restore:        candledesk-restore    (a database dump from ${BACKUP_DIR})
  Logs:           journalctl -u ${SERVICE} -f
  Health:         ${APP_URL}/api/healthz
  Backups:        ${BACKUP_DIR}   (daily at 03:30, kept 14 days)

$( [ -n "$ADMIN_CREATED" ] && printf '  \033[1;33mWrite the password down: it is not shown again (a copy stays in %s).\033[0m\n\n' "$CREDS_FILE")
$( [ -n "$ADMIN_CREATED" ] && [ "${#ADMIN_PASSWORD}" -lt 12 ] && printf '  \033[1;33m⚠ The admin password is weak. Change it in the admin before exposing it to the internet.\033[0m\n\n')
$( [ -n "$TRUSTED_PROXIES" ] || printf '  Still to configure (candledesk-config):\n    - TRUSTED_PROXIES: the address of the reverse proxy in front (e.g. Nginx Proxy\n      Manager); without it the login limit is shared by everyone.\n')
$( [ -f "$ALLOWED_SIGNERS" ] || printf '  Release signatures are not checked until %s exists (see README).\n' "$ALLOWED_SIGNERS")
  The API keys of the market data providers go in the admin (stored encrypted).

EOF
