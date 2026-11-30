#!/bin/bash
# Monitorização própria da DocID API (BACKLOG, Fase 15). Chamado pelo run.sh a cada minuto,
# que é quem corre mesmo com a API em baixo: a própria API não consegue avisar que caiu.
#
#   monitor.sh observe <ok|fail> <ms> <none|restart> [motivo]
#       Regista a medição do /health e, na passagem em cima → em baixo (ou de volta), um evento
#       e um alerta. Enquanto continuar em baixo, repete o alerta a cada MONITOR_REALERT_MIN.
#       Um reinício que resultou (a API voltou no mesmo minuto) gera só um aviso discreto.
#   monitor.sh notify <urgent|info> <título> <mensagem>
#       Envia um alerta pelos mesmos canais (usado pelo scripts/backup.sh). Respeita a manutenção.
#   monitor.sh maintenance on [minutos] | off | status
#       Em manutenção os eventos continuam a ser registados, mas não sai nenhum alerta.
#
# Ficheiros em MONITOR_DIR (por omissão ./monitor):
#   events.jsonl  medições e eventos, lidos e apagados pela API (service_probes / service_events)
#   state         "up|down <desde> <último alerta> <motivo>"
#   maintenance   epoch até quando dura a manutenção
#   api-alerts/   alertas da própria API (ex.: QR com a chave roubada, qr-security.service.ts):
#                 um ficheiro *.alert por alerta (nível, título, texto), entregue e apagado aqui
#
# Alertas (cada canal só se estiver configurado no .env):
#   MONITOR_NTFY_URL     https://ntfy.sh/<tópico>  (notificação no telemóvel, app ntfy)
#   MONITOR_ALERT_EMAIL  destino; envia pelo SMTP da API (SMTP_HOST, SMTP_PORT, SMTP_SECURE,
#                        SMTP_USER, SMTP_PASS, SMTP_FROM)
#   MONITOR_TELEGRAM_BOT_TOKEN + MONITOR_TELEGRAM_CHAT_ID
#                        mensagem de um bot do Telegram (criado no @BotFather)
set -u

DIR="${MONITOR_DIR:-./monitor}"
NAME="${MONITOR_NAME:-DocID API}"
REALERT_MIN="${MONITOR_REALERT_MIN:-30}"
mkdir -p "$DIR"
EVENTS="$DIR/events.jsonl"
STATE="$DIR/state"
MAINT="$DIR/maintenance"

now() { date +%s; }
iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; }
hm() { date -d "@$1" +%H:%M; }
json_str() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\000-\037'; }
human() { # segundos → "3 min" / "2 h 05 min"
  local s=$1
  if [ "$s" -lt 3600 ]; then echo "$(( (s + 59) / 60 )) min"; else printf '%d h %02d min' $((s / 3600)) $(((s % 3600) / 60)); fi
}

in_maintenance() { [ -f "$MAINT" ] && [ "$(cat "$MAINT" 2>/dev/null || echo 0)" -gt "$(now)" ]; }

emit() { # kind reason durationS
  local m=false; in_maintenance && m=true
  printf '{"ts":"%s","kind":"%s","reason":"%s","durationS":%s,"maintenance":%s}\n' \
    "$(iso "$(now)")" "$1" "$(json_str "${2:-}")" "${3:-null}" "$m" >> "$EVENTS"
}

send_ntfy() { # title message priority(1-5) tag
  [ -n "${MONITOR_NTFY_URL:-}" ] || return 0
  local base="${MONITOR_NTFY_URL%/*}" topic="${MONITOR_NTFY_URL##*/}"
  curl -s -m 10 -o /dev/null -H "Content-Type: application/json" \
    -d "{\"topic\":\"$(json_str "$topic")\",\"title\":\"$(json_str "$1")\",\"message\":\"$(json_str "$2")\",\"priority\":$3,\"tags\":[\"$4\"]}" \
    "$base" || true
}

send_email() { # subject body
  [ -n "${MONITOR_ALERT_EMAIL:-}" ] && [ -n "${SMTP_HOST:-}" ] || return 0
  local from scheme port cfg
  from=$(printf '%s' "${SMTP_FROM:-${SMTP_USER:-}}" | sed -E 's/.*<([^>]+)>.*/\1/')
  port="${SMTP_PORT:-465}"
  if [ "${SMTP_SECURE:-}" = "true" ] || [ "$port" = 465 ]; then scheme=smtps; else scheme=smtp; fi
  # Credenciais num ficheiro temporário, não na linha de comandos.
  cfg=$(mktemp); chmod 600 "$cfg"
  printf 'user = "%s:%s"\n' "${SMTP_USER:-}" "${SMTP_PASS:-}" > "$cfg"
  {
    printf 'From: %s\r\nTo: %s\r\nSubject: =?UTF-8?B?%s?=\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n' \
      "${SMTP_FROM:-$from}" "$MONITOR_ALERT_EMAIL" "$(printf '%s' "$1" | base64 -w0)"
    printf '%s\r\n' "$2"
  } | curl -s -m 15 --ssl-reqd -K "$cfg" --url "$scheme://$SMTP_HOST:$port" \
      --mail-from "$from" --mail-rcpt "$MONITOR_ALERT_EMAIL" -T - >/dev/null 2>&1 || true
  rm -f "$cfg"
}

send_telegram() { # title message silent(true|false)
  [ -n "${MONITOR_TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${MONITOR_TELEGRAM_CHAT_ID:-}" ] || return 0
  local api="${MONITOR_TELEGRAM_API:-https://api.telegram.org}" cfg
  # O token vai no URL: fica num ficheiro temporário, não na linha de comandos.
  cfg=$(mktemp); chmod 600 "$cfg"
  printf 'url = "%s/bot%s/sendMessage"\n' "$api" "$MONITOR_TELEGRAM_BOT_TOKEN" > "$cfg"
  curl -s -m 10 -o /dev/null -K "$cfg" \
    --data-urlencode "chat_id=$MONITOR_TELEGRAM_CHAT_ID" \
    --data-urlencode "text=$1"$'\n\n'"$2" \
    --data-urlencode "disable_notification=$3" || true
  rm -f "$cfg"
}

alert() { # level(urgent|info) title body
  if in_maintenance; then return 0; fi
  emit alert "$2"
  if [ "$1" = urgent ]; then
    send_ntfy "$2" "$3" 5 rotating_light
    send_email "$2" "$3"
    send_telegram "🚨 $2" "$3" false
  else
    send_ntfy "$2" "$3" 3 information_source
    send_telegram "ℹ️ $2" "$3" true
  fi
}

# Cópia de segurança atrasada (scripts/backup.sh escreve monitor/backup-last.json todos os dias).
# Sem isto, uma cópia que deixa de correr (cron apagado, servidor mudado) não gera erro nenhum.
check_backup_age() {
  local last="$DIR/backup-last.json" flag="$DIR/backup-late-alerted" t age max
  [ -f "$last" ] || return 0 # ainda não há cópias configuradas
  t=$(now); max=$(( ${MONITOR_BACKUP_MAX_HOURS:-26} * 3600 ))
  age=$(( t - $(stat -c %Y "$last") ))
  if [ "$age" -le "$max" ]; then rm -f "$flag"; return 0; fi
  [ -f "$flag" ] && [ $(( t - $(stat -c %Y "$flag") )) -lt 86400 ] && return 0 # um aviso por dia
  touch "$flag"
  alert urgent "Cópia de segurança do DocID atrasada" "A última cópia tem $(human "$age"). A cópia diária (scripts/backup.sh run, cron 03:15) não está a correr."
}

deliver_api_alerts() {
  # Em manutenção ficam à espera (não se perdem): saem na primeira volta depois.
  in_maintenance && return 0
  local f level title body
  for f in "$DIR"/api-alerts/*.alert; do
    [ -f "$f" ] || continue
    level=$(sed -n 1p "$f"); title=$(sed -n 2p "$f"); body=$(sed -n '3,$p' "$f")
    case "$level" in urgent|info) ;; *) level=info ;; esac
    alert "$level" "${title:-$NAME}" "$body"
    rm -f "$f"
  done
}

observe() {
  local result=$1 ms=$2 action=${3:-none} reason=${4:-} t
  t=$(now)
  local ok=false; [ "$result" = ok ] && ok=true
  printf '{"ts":"%s","kind":"probe","ok":%s,"ms":%s}\n' "$(iso "$t")" "$ok" "${ms:-0}" >> "$EVENTS"

  local status=up since=$t last=0 why=""
  [ -f "$STATE" ] && read -r status since last why < "$STATE"

  if $ok; then
    if [ "$status" = down ]; then
      local dur=$((t - since))
      emit up "$why" "$dur"
      alert urgent "$NAME voltou" "Voltou às $(hm "$t") depois de $(human "$dur") em baixo. Motivo: ${why:-desconhecido}."
    elif [ "$action" = restart ]; then
      emit restart "$reason"
      alert info "$NAME reiniciada" "Reiniciada automaticamente às $(hm "$t") e já responde. Motivo: ${reason:-desconhecido}."
    fi
    echo "up $t 0" > "$STATE"
  else
    if [ "$status" != down ]; then
      [ "$action" = restart ] && emit restart "$reason" # só a 1.ª tentativa; depois repete a cada minuto
      emit down "$reason"
      alert urgent "$NAME em baixo" "Não responde desde as $(hm "$t"). Motivo: ${reason:-desconhecido}. O watchdog continua a tentar repô-la a cada minuto."
      echo "down $t $t $reason" > "$STATE"
    elif [ $((t - last)) -ge $((REALERT_MIN * 60)) ]; then
      alert urgent "$NAME continua em baixo" "Em baixo há $(human $((t - since))) (desde as $(hm "$since")). Motivo: ${why:-desconhecido}."
      echo "down $since $t $why" > "$STATE"
    fi
  fi
}

case "${1:-}" in
  observe) shift; observe "$@"; check_backup_age; deliver_api_alerts ;;
  notify) shift; alert "${1:-info}" "${2:-$NAME}" "${3:-}" ;;
  maintenance)
    case "${2:-status}" in
      on) echo $(( $(now) + ${3:-60} * 60 )) > "$MAINT"; echo "manutenção até $(hm "$(cat "$MAINT")")" ;;
      off) rm -f "$MAINT"; echo "manutenção desligada" ;;
      *) if in_maintenance; then echo "em manutenção até $(hm "$(cat "$MAINT")")"; else echo "sem manutenção"; fi ;;
    esac ;;
  *) echo "uso: monitor.sh observe <ok|fail> <ms> <none|restart> [motivo] | notify <urgent|info> <título> <mensagem> | maintenance on [min]|off|status" >&2; exit 2 ;;
esac
