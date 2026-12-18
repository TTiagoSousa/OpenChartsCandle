#!/usr/bin/env bash
# candledesk-restore — repõe a base de dados do CandleDesk a partir de um dump (.sql.gz)
# do backup diário (/var/backups/candledesk) ou de antes de uma atualização. Tudo o que
# está agora na base (utilizadores, áreas de trabalho, desenhos, definições, chaves de
# API, dispositivos) é substituído pelo que está no dump.
#
#   candledesk-restore                     lista os dumps que há em /var/backups/candledesk
#   candledesk-restore <ficheiro.sql.gz>   repõe esse dump (pede RESTORE para confirmar)
#   FORCE=1 candledesk-restore <ficheiro>  o mesmo, sem perguntar (automação)
#
# O admin ainda não tem um botão para repor: só pela consola, como root.
#
# Antes de mexer guarda um dump da base atual (…-before-restore.sql.gz). O dump escolhido
# é carregado numa base à parte e só no fim trocam as duas pelo nome (restore_db, no
# lib.sh); se não carregar, a base atual fica como estava. Depois aplicam-se as migrações
# (um dump de uma versão anterior fica com o esquema desta) e o servidor arranca. Se um
# passo falhar, a base volta ao dump de antes da reposição.
#
# As chaves de API estão cifradas com a TOKEN_ENCRYPTION_KEY do servidor onde o dump foi
# feito. Num CT novo, põe essa chave (e a JWT_SECRET) em /etc/candledesk/candledesk.env à
# mão (nano) antes de repor; senão as chaves ficam ilegíveis e têm de ser escritas outra vez.
# O progresso vai para $STATE_DIR/restore-status.json e o output para $STATE_DIR/restore.log.
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

require_root
export LANG=C.UTF-8 LC_ALL=C.UTF-8 PATH="/usr/local/bin:$PATH"
export npm_config_update_notifier=false PRISMA_HIDE_UPDATE_MESSAGE=1

DUMP="${1:-}"
DUMP_NAME=""
STARTED_AT="$(date -Is)"

json() {
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\n'/ }"; s="${s//$'\r'/}"
  printf '"%s"' "$s"
}

# status STATE STEP MESSAGE — escrito de forma atómica.
status() {
  local finished=null
  case "$1" in success|failed) finished="$(json "$(date -Is)")" ;; esac
  {
    printf '{"state":%s,"step":%s,"message":%s,"dump":%s,' \
      "$(json "$1")" "$(json "$2")" "$(json "$3")" "$(json "$DUMP_NAME")"
    printf '"startedAt":%s,"finishedAt":%s}\n' "$(json "$STARTED_AT")" "$finished"
  } | write_state_file restore-status.json
}

# Sem argumento: a lista dos dumps, do mais recente para o mais antigo.
if [ -z "$DUMP" ]; then
  msg "Dumps in $BACKUP_DIR (newest first):"
  found=0
  while IFS= read -r -d '' file; do
    printf '  %s  (%s)\n' "$file" "$(du -h "$file" | cut -f1)"
    found=1
  done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.sql.gz' -printf '%T@ %p\0' 2>/dev/null \
             | sort -zrn | cut -z -d' ' -f2-)
  [ "$found" = 1 ] || echo "  (none)"
  echo
  echo "Usage: candledesk-restore <file.sql.gz>"
  exit 0
fi

regular_file "$DUMP" || die "Not a regular file: $DUMP"
DUMP="$(readlink -f "$DUMP")"
DUMP_NAME="$(basename "$DUMP")"
gzip -t "$DUMP" 2>/dev/null || die "$DUMP is not a valid .gz file."
[ -f "$ENV_FILE" ] || die "Missing $ENV_FILE — run install.sh first."

ensure_update_dirs
# Uma coisa de cada vez: o mesmo cadeado das atualizações e do backup.
exec 9>"$STATE_DIR/.lock"
flock -n 9 || die "An update, a backup or another restore is already running."

if [ "${FORCE:-}" != 1 ]; then
  warn "This replaces ALL CandleDesk data with the dump $DUMP_NAME."
  read -rp "Type RESTORE to continue: " answer
  [ "$answer" = "RESTORE" ] || die "Cancelled."
fi
start_state_log restore.log

STEP=""
REPLACED=0
DB_DUMP=""
BEFORE_DUMP=""
rollback() {
  # Uma falha dentro de um subshell ( … ) dispara o trap lá e outra vez aqui: só aqui.
  [ "$BASHPID" = "$$" ] || exit 1
  trap - ERR
  set +e
  warn "Step '$STEP' failed — putting back what was there before."
  status running rollback "Step '$STEP' failed — restoring the previous data"
  local restored=true
  if [ "$REPLACED" = 1 ] && [ -n "$BEFORE_DUMP" ]; then
    restore_db "$BEFORE_DUMP" || restored=false
  fi
  systemctl start "$SERVICE"
  if $restored && wait_backend; then
    status failed "$STEP" "Restore failed at '$STEP'. The previous data is back."
  else
    status failed "$STEP" "Restore failed at '$STEP' and putting the previous data back failed too (the dump is $BEFORE_DUMP). Check restore.log."
  fi
  exit 1
}
trap rollback ERR
step() { STEP="$1"; status running "$1" "$2"; }

step space "Checking the free disk space"
require_free_space "$BACKUP_DIR" 300

step dump "Saving the current database"
dump_db before-restore
BEFORE_DUMP="$DB_DUMP"

step database "Restoring the data"
# restore_db para o servidor antes da troca. Se falhar, a base atual ficou como estava (o
# rollback só volta a arrancar o servidor); a partir da troca, a base já é a do dump.
restore_db "$DUMP"
REPLACED=1

step migrate "Applying database migrations"
migrate_db

step start "Starting CandleDesk"
systemctl start "$SERVICE"
wait_backend

trap - ERR
status success "done" "Restored the dump $DUMP_NAME."
msg "Restored $DUMP_NAME. The previous database is in $BEFORE_DUMP."
msg "The admin and the desktop apps may need to sign in again (the users and devices are the restored ones)."
