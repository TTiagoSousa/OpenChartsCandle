#!/usr/bin/env bash
# candledesk-update — installs a CandleDesk release (or a branch) and runs it: fetch,
# checkout, dependencies, build, migrations, admin, systemd unit, nginx, restart.
#
# Usage (inside the container, as root):
#   candledesk-update                       # the latest release (candledesk-vX.Y.Z tag)
#   candledesk-update candledesk-v0.2.0     # a specific release
#   candledesk-update develop               # a branch (testing)
#   FORCE=1 candledesk-update               # rebuild even if nothing changed
#   candledesk-update --from-request        # the version asked for in the admin (systemd runs this)
#
# The repository is shared with the chart library: its vX.Y.Z tags are releases of the
# library and are never installed here; only candledesk-vX.Y.Z tags count.
#
# The admin's Versions page writes the version to $REQUEST_FILE and the
# candledesk-updater.path unit runs this with --from-request (releases only, never a branch).
# Progress goes to $STATE_DIR/status.json and the output to $STATE_DIR/update.log.
#
# Root never runs the scripts in the repo, which belongs to the app user (it could change
# the remote, add a tag or swap a file): the versions come from root's own copy of the
# repository ($MIRROR_DIR), where the tag's signature is checked (with $ALLOWED_SIGNERS)
# and from where stage 1 copies the new scripts to a folder of root's and runs stage 2;
# the configure step installs that copy in $ROOT_LIB. The app's repo gets the same commit
# from that copy.
#
# The build that is running is moved aside (not deleted) before the new one is built,
# and the server keeps running until the build is done. Then it is stopped, the
# database is dumped to /var/backups/candledesk and migrated, the service is updated,
# the server restarts (checked through nginx at /api/healthz) and only then is the new
# admin published (the previous one's files stay for pages already open). If a step
# fails, the previous commit and build go back in place (no download, no compile), the
# database is restored from the dump if the migrations had started, and the unit, nginx
# site and root scripts go back to what they were, so the server keeps running on the
# version and the data it had.
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

require_root
export LANG=C.UTF-8 LC_ALL=C.UTF-8 PATH="/usr/local/bin:$PATH"
export npm_config_update_notifier=false PRISMA_HIDE_UPDATE_MESSAGE=1
cd "$REPO_DIR"

json() { # escapes a string for JSON
  local s="$1"
  s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\n'/ }"; s="${s//$'\r'/}"
  printf '"%s"' "$s"
}

# status STATE STEP MESSAGE — written atomically.
status() {
  local finished=null
  case "$1" in success|failed) finished="$(json "$(date -Is)")" ;; esac
  {
    printf '{"state":%s,"target":%s,"from":%s,"step":%s,"message":%s,' \
      "$(json "$1")" "$(json "${TARGET_LABEL:-}")" "$(json "${FROM_LABEL:-}")" "$(json "$2")" "$(json "$3")"
    printf '"startedAt":%s,"finishedAt":%s}\n' "$(json "${STARTED_AT:-}")" "$finished"
  } | write_state_file status.json
}

installed_label() { # candledesk-vX.Y.Z when HEAD is a release, else the short commit
  as_app git describe --tags --exact-match --match "${RELEASE_PREFIX}*" "${1:-HEAD}" 2>/dev/null \
    || as_app git rev-parse --short "${1:-HEAD}"
}

# ======================================================================================
# Stage 1 — work out the target, check it out, copy the *new* scripts to a folder of
# root's and run stage 2 from there: the checkout may have changed lib.sh or this file.
# ======================================================================================
if [ "${CANDLEDESK_STAGE:-1}" = 1 ]; then
  ensure_update_dirs

  TARGET="${1:-latest}"
  FROM_REQUEST=0
  if [ "$TARGET" = "--from-request" ]; then
    # Lido e apagado antes do cadeado: enquanto o ficheiro existe, a path unit volta a correr.
    FROM_REQUEST=1
    TARGET="$(read_update_request)"
  fi

  # One update (or restore) at a time; the lock is inherited by stage 2.
  exec 9>"$STATE_DIR/.lock"
  flock -n 9 || die "Another update or restore is already running."
  if [ "$FROM_REQUEST" = 1 ] && [ -z "$TARGET" ]; then
    STARTED_AT="$(date -Is)"; TARGET_LABEL=""
    status failed request "Invalid update request"
    die "Invalid update request (not a release)."
  fi
  STARTED_AT="$(date -Is)"
  TARGET_LABEL="$TARGET"
  # vX.Y.Z is a release of the chart library that shares the repository, not of CandleDesk.
  if [[ "$TARGET" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    status failed request "$TARGET is a release of the chart library; CandleDesk releases are ${RELEASE_PREFIX}X.Y.Z"
    die "$TARGET is a release of the chart library, not of CandleDesk. Did you mean ${RELEASE_PREFIX}${TARGET#v}?"
  fi

  start_state_log update.log

  FROM_LABEL="$(installed_label)"
  status running fetch "Fetching releases"
  # Only the checkout can have changed at this stage: put it back (a new tag left in
  # HEAD made the next try say "Already up to date" without building) and record it.
  # In a ( … ) subshell the ERR trap fires there and again in this shell: only here.
  trap '[ "$BASHPID" = "$$" ] || exit 1
    [ -z "${BEFORE:-}" ] || as_app git checkout --quiet --force "$BEFORE" || true
    status failed fetch "Could not fetch or check out ${TARGET_LABEL} (see update.log)"' ERR
  trap '[ -z "${UPDATE_WORK:-}" ] || rm -rf "$UPDATE_WORK"' EXIT

  msg "Fetching from origin (root's copy of the repository)…"
  ensure_mirror
  fetch_mirror
  if [ "$TARGET" = latest ]; then
    TARGET="$(mirror_git tag -l "${RELEASE_PREFIX}*" --sort=-v:refname | grep -E "$RELEASE_RE" | head -1 || true)"
    # No CandleDesk release yet: follow main.
    [ -n "$TARGET" ] || TARGET=main
  fi
  TARGET_LABEL="$TARGET"
  # Pedido do admin: só para a frente (as migrações da base de dados não andam para trás).
  if [ "$FROM_REQUEST" = 1 ] && [[ "$FROM_LABEL" =~ $RELEASE_RE ]] && [[ "$TARGET" =~ $RELEASE_RE ]] \
      && [ "$(printf "%s\n%s\n" "$FROM_LABEL" "$TARGET" | sort -V | tail -1)" = "$FROM_LABEL" ]; then
    status failed request "$TARGET is not newer than $FROM_LABEL"
    die "$TARGET is not newer than the installed $FROM_LABEL."
  fi

  # What is really running: the commit of the last update that finished. HEAD is not
  # enough — an update cut off after the checkout (power loss) left it on the new tag
  # with the old build, and the next run would skip the build.
  BEFORE="$(as_app git rev-parse HEAD)"
  # The commit the build on disk belongs to, when that is known (HEAD and the last good
  # install agree): stage 2 moves that build aside and the rollback puts it back.
  BUILD_OF=""
  installed="$(head -c 64 "$STATE_DIR/installed-commit" 2>/dev/null | tr -d '[:space:]' || true)"
  [ "$installed" != "$BEFORE" ] || BUILD_OF="$BEFORE"
  if [[ "$installed" =~ ^[0-9a-f]{40}$ ]] && [ "$installed" != "$BEFORE" ] \
      && as_app git cat-file -e "$installed^{commit}" 2>/dev/null; then
    warn "The last update did not finish (code at $(as_app git rev-parse --short HEAD), last good install $(as_app git rev-parse --short "$installed")): building again."
    BEFORE="$installed"
    # Cut off after its build was moved aside: that build is the good one.
    if [ "$(as_app cat "$PREVIOUS_BUILD_DIR/.commit" 2>/dev/null || true)" = "$installed" ]; then
      BUILD_OF="$installed"
    fi
    FROM_LABEL="$(installed_label "$installed")"
  fi
  # The commit comes from root's copy: a tag or branch the app user made in its own repo
  # does not count.
  if [[ "$TARGET" =~ $RELEASE_RE ]]; then
    COMMIT="$(mirror_git rev-parse -q --verify "refs/tags/$TARGET^{commit}" || true)"
    [ -n "$COMMIT" ] || { status failed fetch "Release $TARGET does not exist"; die "Release $TARGET does not exist."; }
    if ! verify_release_tag "$TARGET"; then
      status failed fetch "The release $TARGET is not signed by a trusted key"
      die "The release $TARGET is not signed by a trusted key."
    fi
  else
    if [[ ! "$TARGET" =~ ^[A-Za-z0-9._/-]+$ ]] || [[ "$TARGET" == -* ]]; then
      status failed fetch "Invalid branch name: $TARGET"; die "Invalid branch name: $TARGET"
    fi
    COMMIT="$(mirror_git rev-parse -q --verify "refs/heads/$TARGET^{commit}" || true)"
    [ -n "$COMMIT" ] || { status failed fetch "Branch $TARGET does not exist"; die "Branch $TARGET does not exist."; }
    if [ -f "$ALLOWED_SIGNERS" ]; then warn "Branch $TARGET: only release tags carry a signature to check."; fi
  fi

  msg "Checking out $TARGET (${COMMIT:0:7})…"
  app_fetch_from_mirror
  if [[ "$TARGET" =~ $RELEASE_RE ]]; then
    as_app git checkout --quiet --force --detach "$COMMIT"
  else
    as_app git checkout --quiet --force -B "$TARGET" "$COMMIT"
  fi
  [ "$(as_app git rev-parse HEAD)" = "$COMMIT" ] || die "The checkout is not at $COMMIT."

  UPDATE_WORK="$(mktemp -d /var/tmp/candledesk-update.XXXXXX)"
  stage_root_scripts_from_mirror "$COMMIT" "$UPDATE_WORK/scripts"

  # exec does not run the EXIT trap: stage 2 cleans $UPDATE_WORK up.
  export UPDATE_WORK
  CANDLEDESK_STAGE=2 BEFORE="$BEFORE" AFTER="$COMMIT" BUILD_OF="$BUILD_OF" TARGET_LABEL="$TARGET_LABEL" \
    FROM_LABEL="$FROM_LABEL" STARTED_AT="$STARTED_AT" exec bash "$UPDATE_WORK/scripts/update.sh"
fi

# ======================================================================================
# Stage 2 — build and switch to the new code; roll back if anything fails.
# ======================================================================================
if [ -z "${UPDATE_WORK:-}" ] || [ -z "${BEFORE:-}" ]; then
  die "Stage 2 is only started by stage 1 (run candledesk-update)."
fi
trap 'rm -rf "$UPDATE_WORK"' EXIT
AFTER="${AFTER:-$(as_app git rev-parse HEAD)}"

if [ "$BEFORE" = "$AFTER" ] && [ "${FORCE:-}" != "1" ]; then
  msg "Already up to date (${TARGET_LABEL}). To rebuild anyway: FORCE=1 candledesk-update"
  printf '%s\n' "$AFTER" | write_state_file installed-commit
  status success "done" "Already on $TARGET_LABEL"
  exit 0
fi

msg "Updating ${FROM_LABEL} → ${TARGET_LABEL}"
as_app git log --oneline "$BEFORE..$AFTER" -- "$APP_SUBDIR" 2>/dev/null | head -20 || true

# The unit, the nginx site, the cron and $ROOT_LIB as they are now, for the rollback.
SNAPSHOT="$UPDATE_WORK/system.tar"
if ! snapshot_system "$SNAPSHOT"; then
  status failed configure "Could not save the current service before updating (see update.log)"
  die "Could not save the current service and scripts."
fi

STEP=""
MIGRATED=0
DB_DUMP=""
rollback() {
  # A failure inside a ( … ) subshell fires the trap there and again here: only here.
  [ "$BASHPID" = "$$" ] || exit 1
  local failed_step="$STEP" restored=true
  trap - ERR
  set +e
  warn "Step '$failed_step' failed — rolling back to $FROM_LABEL."
  status running rollback "Step '$failed_step' failed — restoring $FROM_LABEL"
  # As migrações já correram (ou começaram): a base de dados volta ao dump de antes.
  if [ "$MIGRATED" = 1 ] && [ -n "$DB_DUMP" ]; then
    restore_db "$DB_DUMP" || restored=false
  fi
  if ! $restored; then
    # A base ficou como estava antes da tentativa de reposição: arranca o que está em
    # disco em vez de deixar o CandleDesk desligado.
    systemctl start "$SERVICE" || true
    status failed "$failed_step" "Update failed at '$failed_step' and the database could not be restored (the dump is $DB_DUMP). Check update.log."
    exit 1
  fi
  # O build de antes volta sem rede nem compilar; sem ele (não se sabia de que commit era
  # o que estava em disco) compila-se.
  if as_app git checkout --quiet --force "$BEFORE" \
      && { restore_stashed_build "$BEFORE" || build_app; } \
      && restore_system "$SNAPSHOT" && restart_backend && publish_admin; then
    printf '%s\n' "$BEFORE" | write_state_file installed-commit
    status failed "$failed_step" "Update to $TARGET_LABEL failed at '$failed_step'. Still running $FROM_LABEL."
  else
    systemctl start "$SERVICE" || true
    status failed "$failed_step" "Update failed at '$failed_step' and the rollback failed too. Check update.log."
  fi
  exit 1
}
trap rollback ERR

step() { STEP="$1"; status running "$1" "$2"; }

protect_from_oom

# Room for the new node_modules and build next to the previous ones, and for the dump.
step space "Checking the free disk space"
require_free_space "$APP_DIR" 1500
require_free_space "$BACKUP_DIR" 300
step node "Checking Node";                             ensure_node
# The server keeps running on the previous build (moved aside, not deleted) while the
# new one is built.
step build "Installing dependencies and building"
if [ -n "${BUILD_OF:-}" ]; then stash_build "$BUILD_OF"; fi
build_app
# Only now does the server stop: the dump is taken with nothing writing to the database
# (a rollback would lose those writes) and the old code never runs on the new schema.
step stop "Stopping the server";                       systemctl stop "$SERVICE"
step dump "Saving the database";                      dump_db
MIGRATED=1
step migrate "Applying database migrations";          migrate_db
step configure "Updating the service and nginx"
configure_postgres
install_root_scripts "$UPDATE_WORK/scripts"
configure_service
configure_backup_cron
install_commands
configure_updater
configure_nginx
step restart "Restarting the server";                  restart_backend; wait_public
# After the restart: the pages already open keep the previous files until they reload.
step publish "Publishing the admin";                   publish_admin

trap - ERR
drop_stashed_build
# Only now is the new version the installed one.
printf '%s\n' "$AFTER" | write_state_file installed-commit
status success "done" "Updated to $TARGET_LABEL"
msg "Updated to $TARGET_LABEL."
