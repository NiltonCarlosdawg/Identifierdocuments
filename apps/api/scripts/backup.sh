#!/bin/bash
# Cópias de segurança da DocID API (base de dados + ficheiros enviados + .env), encriptadas.
#
#   backup.sh run            cópia diária (cron 03:15): exporta, encripta, verifica, envia para o
#                            Backblaze B2 e apaga as cópias locais além de BACKUP_KEEP_LOCAL (7)
#   backup.sh restore-test   teste mensal (cron dia 1, 04:15): descarrega a cópia mais recente do
#                            B2 (ou a local), repõe-a numa base de dados temporária e compara as
#                            linhas de cada tabela com as que a cópia registou
#
# Configuração no .env:
#   BACKUP_PASSPHRASE   palavra-passe da encriptação (GPG, AES-256). GUARDE-A TAMBÉM FORA DO
#                       SERVIDOR: sem ela, nenhuma cópia se consegue abrir.
#   B2_KEY_ID, B2_APP_KEY, B2_BUCKET   destino fora do servidor (scripts/b2.py)
#   BACKUP_DIR (./backups), BACKUP_KEEP_LOCAL (7)
#   BACKUP_RESTORE_URL  só para testes: base de dados vazia onde repor (em produção cria-se uma
#                       temporária pelo cPanel, milvendas_restoretest, e apaga-se no fim)
# Uma falha envia um alerta urgente pelos canais do scripts/monitor.sh.
set -euo pipefail

APP_DIR="${BACKUP_APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$APP_DIR"
# PG_BIN (opcional): outra versão do pg_dump/pg_restore à frente (o CI usa a 16; o cPanel não precisa).
export PATH=${PG_BIN:+$PG_BIN:}/opt/alt/alt-nodejs22/root/usr/bin:/usr/local/bin:/usr/bin:/bin:$PATH
set -a; . ./.env; set +a
DIR="${BACKUP_DIR:-./backups}"
KEEP="${BACKUP_KEEP_LOCAL:-7}"
PREFIX="docid/"
mkdir -p "$DIR" monitor
chmod 700 "$DIR"
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT

log() { printf '%s %s\n' "$(date -Is)" "$*" | tee -a "$DIR/backup.log" >&2; }
notify() { [ -f scripts/monitor.sh ] && bash scripts/monitor.sh notify "$@" >/dev/null 2>&1 || true; }
fail() { log "ERRO: $*"; notify urgent "Cópia de segurança do DocID falhou" "$*"; exit 1; }
offsite() { [ -n "${B2_KEY_ID:-}" ] && [ -n "${B2_APP_KEY:-}" ] && [ -n "${B2_BUCKET:-}" ]; }
encrypt() { gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 -o "$2" "$1" 3<<< "$BACKUP_PASSPHRASE"; }
decrypt() { gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt -o "$2" "$1" 3<<< "$BACKUP_PASSPHRASE"; }

# Linhas por tabela, lidas com a política de leitura das cópias (migração 0036).
COUNT_SQL="SELECT format('SELECT %L || '' '' || count(*) FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r' AND n.nspname IN ('public', 'drizzle') ORDER BY 1 \\gexec"
table_counts() { # url → "tabela linhas" por linha (base de dados parada, como a reposta)
  printf '%s\n' "$COUNT_SQL" | PGOPTIONS="-c app.backup=on" psql "$1" -At -v ON_ERROR_STOP=1
}

# Exporta e conta as linhas no MESMO instante da base de dados: as tabelas de monitorização
# mudam a cada minuto, e contar depois do pg_dump dava diferenças falsas no teste de reposição.
dump_with_counts() { # url dump counts
  coproc PSQL { PGOPTIONS="-c app.backup=on" psql "$1" -At -q -v ON_ERROR_STOP=1 2>&1; }
  local line snap=""
  printf '%s\n' "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" "SELECT 'SNAP:' || pg_export_snapshot();" >&"${PSQL[1]}"
  while read -r -t 60 line <&"${PSQL[0]}"; do case "$line" in SNAP:*) snap="${line#SNAP:}"; break ;; esac; done
  [ -n "$snap" ] || { kill "$PSQL_PID" 2>/dev/null; echo "não consegui abrir o instantâneo da base de dados" > "$W/dump.err"; return 1; }
  PGOPTIONS="-c app.backup=on" pg_dump -Fc --enable-row-security --snapshot="$snap" -f "$2" "$1" 2> "$W/dump.err" \
    || { kill "$PSQL_PID" 2>/dev/null; return 1; }
  printf '%s\n' "$COUNT_SQL" "SELECT 'END';" >&"${PSQL[1]}"
  : > "$3"
  while read -r -t 60 line <&"${PSQL[0]}"; do [ "$line" = END ] && break; echo "$line" >> "$3"; done
  printf '%s\n' "COMMIT;" "\\q" >&"${PSQL[1]}"
  wait "$PSQL_PID" 2>/dev/null || true
  [ "$line" = END ] && [ -s "$3" ] || { echo "a contagem das linhas não terminou: $(tail -c 200 "$3")" > "$W/dump.err"; return 1; }
}

run() {
  [ -n "${BACKUP_PASSPHRASE:-}" ] || fail "BACKUP_PASSPHRASE não está no .env"
  local ts name out
  ts=$(date -u +%Y%m%dT%H%M%SZ); name="docid-$ts.tar.gpg"; out="$DIR/$name"

  # O RLS forçado bloqueia o pg_dump; app.backup liga a política só de leitura (0036).
  dump_with_counts "$DATABASE_URL" "$W/db.dump" "$W/counts.txt" || fail "pg_dump: $(tail -c 300 "$W/dump.err")"
  pg_restore --list "$W/db.dump" > /dev/null || fail "a exportação não se consegue ler (pg_restore --list)"

  local files=(.env); [ -d "${UPLOAD_DIR:-./uploads}" ] && files+=("${UPLOAD_DIR:-./uploads}"); [ -d thumbnails ] && files+=(thumbnails)
  [ -d keys ] && files+=(keys) # chave que assina os QR de autenticidade (encriptada)
  tar czf "$W/files.tar.gz" "${files[@]}" || fail "não consegui juntar os ficheiros enviados"
  printf '{"createdAt":"%s","host":"%s","database":"%s"}\n' "$ts" "$(hostname)" "$(psql "$DATABASE_URL" -At -c 'select current_database()')" > "$W/manifest.json"
  tar cf "$W/bundle.tar" -C "$W" manifest.json db.dump counts.txt files.tar.gz

  encrypt "$W/bundle.tar" "$out" || fail "a encriptação falhou"
  chmod 600 "$out"
  # Prova que a cópia abre com a palavra-passe antes de a dar como feita.
  decrypt "$out" "$W/check.tar" && tar tf "$W/check.tar" | grep -qx db.dump || fail "a cópia encriptada não abre ou está incompleta"

  local where="só neste servidor"
  if offsite; then
    python3 -I scripts/b2.py upload "$out" "$PREFIX$name" > /dev/null 2> "$W/b2.err" || fail "envio para o B2: $(tail -c 300 "$W/b2.err")"
    where="no servidor e no B2 ($B2_BUCKET)"
  else
    notify urgent "Cópia de segurança do DocID só local" "A cópia $name foi feita, mas o B2 não está configurado: se o servidor falhar, perde-se com ele."
  fi

  ls -1t "$DIR"/docid-*.tar.gpg 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
  local bytes; bytes=$(stat -c %s "$out")
  printf '{"ts":"%s","file":"%s","bytes":%s,"offsite":%s}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$name" "$bytes" "$(offsite && echo true || echo false)" > monitor/backup-last.json
  log "ok: $name ($bytes bytes), $where"
}

restore_test() {
  [ -n "${BACKUP_PASSPHRASE:-}" ] || fail "BACKUP_PASSPHRASE não está no .env"
  local src name
  if offsite; then
    name=$(python3 -I scripts/b2.py latest "$PREFIX" 2> "$W/b2.err") || fail "não encontrei cópias no B2: $(tail -c 300 "$W/b2.err")"
    python3 -I scripts/b2.py download "$name" "$W/latest.tar.gpg" 2> "$W/b2.err" || fail "descarregar $name do B2: $(tail -c 300 "$W/b2.err")"
    src="$W/latest.tar.gpg"; name="B2:$name"
  else
    src=$(ls -1t "$DIR"/docid-*.tar.gpg 2>/dev/null | head -1); [ -n "$src" ] || fail "não há cópias locais para testar"
    name="local:$(basename "$src")"
  fi
  decrypt "$src" "$W/bundle.tar" || fail "a cópia $name não abre com a BACKUP_PASSPHRASE actual"
  tar xf "$W/bundle.tar" -C "$W" || fail "a cópia $name está corrompida"

  local scratch="${BACKUP_RESTORE_URL:-}" created=""
  if [ -z "$scratch" ]; then
    local db="milvendas_restoretest" user
    user=$(python3 -I -c 'import sys,urllib.parse as u; print(u.urlparse(sys.argv[1]).username)' "$DATABASE_URL")
    uapi Postgresql delete_database name="$db" > /dev/null 2>&1 || true
    uapi --output=json Postgresql create_database name="$db" | grep -q '"status":1' || fail "não consegui criar a base de dados temporária pelo cPanel"
    created="$db"
    uapi --output=json Postgresql grant_all_privileges user="$user" database="$db" | grep -q '"status":1' || fail "não consegui dar acesso à base de dados temporária"
    scratch=$(python3 -I -c 'import sys,urllib.parse as u; p=u.urlparse(sys.argv[1]); print(p._replace(path="/"+sys.argv[2]).geturl())' "$DATABASE_URL" "$db")
  fi
  cleanup_scratch() { [ -n "$created" ] && uapi Postgresql delete_database name="$created" > /dev/null 2>&1 || true; }

  if ! pg_restore --no-owner --no-privileges --exit-on-error -d "$scratch" "$W/db.dump" 2> "$W/restore.err"; then
    cleanup_scratch; fail "a reposição de $name falhou: $(tail -c 300 "$W/restore.err")"
  fi
  table_counts "$scratch" > "$W/restored.txt" || { cleanup_scratch; fail "não consegui contar as linhas repostas"; }
  cleanup_scratch

  if ! diff -u "$W/counts.txt" "$W/restored.txt" > "$W/diff.txt"; then
    fail "a cópia $name não repõe as mesmas linhas: $(grep -E '^[-+][^-+]' "$W/diff.txt" | head -5 | tr '\n' ' ')"
  fi
  local tables rows
  tables=$(wc -l < "$W/restored.txt"); rows=$(awk '{s+=$2} END {print s+0}' "$W/restored.txt")
  printf '{"ts":"%s","source":"%s","tables":%s,"rows":%s}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$name" "$tables" "$rows" > monitor/restore-test-last.json
  log "teste de reposição ok: $name, $tables tabelas, $rows linhas iguais às da cópia"
  notify info "Teste de reposição do DocID passou" "A cópia $name foi reposta numa base de dados temporária: $tables tabelas e $rows linhas, iguais às registadas na cópia."
}

case "${1:-}" in
  run) run ;;
  restore-test) restore_test ;;
  *) echo "uso: backup.sh run | restore-test" >&2; exit 2 ;;
esac
