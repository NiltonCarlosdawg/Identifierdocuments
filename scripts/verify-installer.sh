#!/usr/bin/env bash
# Confere os instaladores publicados em docid.milvendas.ao/downloads:
#  - o .exe, o .exe offline e o .deb da versão anunciada na landing respondem 200 e têm o
#    tamanho do ficheiro no release desktop-vX.Y.Z do GitHub;
#  - o .exe descarregado bate com o hash da landing e com o SHA256SUMS publicado.
# Com RESTORE=1 (e DEPLOY_KEY, SSH_TARGET, SITE_DIR), repõe a partir do release o que faltar
# ou estiver errado, e termina com erro na mesma para o GitHub avisar por e-mail.
# Em 28/11/2026 os .exe desapareceram do servidor sem nenhum deploy e o site ficou com 404.
set -euo pipefail

BASE="${BASE:-https://docid.milvendas.ao/downloads}"
SOURCE="apps/landing/src/components/ui/download-section.tsx"
RESTORE="${RESTORE:-0}"

FILE=$(python3 - "$SOURCE" <<'PY'
import re, sys
src = open(sys.argv[1], encoding="utf-8").read()
print(re.search(r'/downloads/([^"]+)', src).group(1))
PY
)
expected=$(python3 - "$SOURCE" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
print(re.search(r'sha256:\s*"([a-f0-9]{64})"', text).group(1))
PY
)
VERSION=$(sed -nE 's/^DocID_(.+)_x64-setup\.exe$/\1/p' <<< "$FILE")
[ -n "$VERSION" ] || { echo "ERRO: não percebo a versão em $FILE" >&2; exit 1; }
TAG="desktop-v$VERSION"
FILES=("DocID_${VERSION}_x64-setup.exe" "DocID_${VERSION}_x64-setup-offline.exe" "DocID_${VERSION}_amd64.deb")

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Tamanhos de referência: os ficheiros do release.
gh release view "$TAG" --json assets -q '.assets[] | "\(.name) \(.size)"' > "$tmp/assets"

problems=()
check_all() {
  problems=()
  for f in "${FILES[@]}"; do
    want=$(awk -v n="$f" '$1 == n { print $2 }' "$tmp/assets")
    [ -n "$want" ] || { echo "ERRO: $f não está no release $TAG" >&2; exit 1; }
    code=$(curl -sIL -m 30 -o "$tmp/h" -w '%{http_code}' "$BASE/$f" || echo 000)
    got=$(tr -d '\r' < "$tmp/h" | awk 'tolower($1) == "content-length:" { v = $2 } END { print v }')
    if [ "$code" = 200 ] && [ "$got" = "$want" ]; then
      echo "ok       $f ($got bytes)"
    else
      echo "PROBLEMA $f: HTTP $code, ${got:-?} bytes (release: $want)"
      problems+=("$f")
    fi
  done

  curl -fsSL --retry 3 --max-time 30 -o "$tmp/SHA256SUMS" "$BASE/SHA256SUMS" || { echo "PROBLEMA SHA256SUMS em falta"; problems+=(SHA256SUMS); return; }
  [[ " ${problems[*]} " == *" ${FILES[0]} "* ]] && return
  curl -fsSL --retry 3 --max-time 900 -o "$tmp/$FILE" "$BASE/$FILE"
  actual=$(sha256sum "$tmp/$FILE" | cut -d' ' -f1)
  echo "landing:      $expected"
  echo "descarregado: $actual"
  [ "$expected" = "$actual" ] || { echo "PROBLEMA hash do $FILE não bate com a landing"; problems+=("$FILE"); return; }
  grep -Fxq "$actual  $FILE" "$tmp/SHA256SUMS" || { echo "PROBLEMA SHA256SUMS não bate"; problems+=(SHA256SUMS); }
}

restore() {
  : "${DEPLOY_KEY:?}" "${SSH_TARGET:?}" "${SITE_DIR:?}"
  local ssh_opts=(-i "$DEPLOY_KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o ConnectTimeout=30)
  local dl="$SITE_DIR/downloads" up="$SITE_DIR/downloads/.upload-restore" send=()
  mkdir -p "$tmp/rel"
  gh release download "$TAG" -D "$tmp/rel" -p "${FILES[0]}" -p "${FILES[1]}" -p "${FILES[2]}"
  for f in "${problems[@]}"; do [ "$f" != SHA256SUMS ] && send+=("$tmp/rel/$f"); done
  (cd "$tmp/rel" && sha256sum "${FILES[@]}") > "$tmp/rel/SHA256SUMS"
  send+=("$tmp/rel/SHA256SUMS")
  echo "a repor: ${send[*]##*/}"
  ssh "${ssh_opts[@]}" "$SSH_TARGET" "rm -rf $up && mkdir -p $up"
  # -l 16000: o tecto de I/O da conta é partilhado com a API (ver build.yml).
  scp "${ssh_opts[@]}" -l 16000 "${send[@]}" "$SSH_TARGET:$up/"
  ssh "${ssh_opts[@]}" "$SSH_TARGET" "set -e; cd $up; mv -f * $dl/; cd $dl; rmdir $up; echo reposto"
}

check_all
if [ ${#problems[@]} -eq 0 ]; then echo "OK: instaladores e SHA256SUMS conferidos"; exit 0; fi

if [ "$RESTORE" != 1 ]; then echo "ERRO: ${problems[*]}" >&2; exit 1; fi
restore
check_all
if [ ${#problems[@]} -gt 0 ]; then echo "ERRO: a reposição não resolveu: ${problems[*]}" >&2; exit 1; fi
echo "::error::Os instaladores publicados estavam em falta ou errados e foram repostos a partir do $TAG. Ver quem os apagou no servidor."
exit 1
