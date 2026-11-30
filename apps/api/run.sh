#!/bin/bash
# Arranca/repara a DocID API. Corre a cada minuto pelo cron: se estiver morta ou
# pendurada, repõe-na; se estiver bem, sai sem fazer nada.
# crontab: * * * * * /bin/bash /mnt/homer2/milvendas/didall.milvendas.ao/run.sh >/dev/null 2>&1
cd /mnt/homer2/milvendas/didall.milvendas.ao || exit 1
export PATH=/opt/alt/alt-nodejs22/root/usr/bin:$PATH
export NODE_ENV=production
set -a && . ./.env && set +a
PIDFILE=docid-api.pid
WATCHLOG=docid-api-watchdog.log
PORT=${PORT:-3000}

# evita dois arranques simultâneos se uma execução demorar mais de 1 minuto
exec 9>watchdog.lock; flock -n 9 || exit 0

log() { printf '%s %s\n' "$(date -Is)" "$*" >> "$WATCHLOG"; }
alive() { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }
healthy() { curl -fs -m 5 -o /dev/null "http://127.0.0.1:$PORT/health"; }
# probe: mede o /health e deixa o tempo de resposta (ms) em PROBE_MS; sucesso = HTTP 200.
probe() {
  local out; out=$(curl -s -m 5 -o /dev/null -w '%{http_code} %{time_total}' "http://127.0.0.1:$PORT/health" 2>/dev/null)
  PROBE_MS=$(awk '{ printf "%d", $2 * 1000 }' <<< "${out:-000 0}")
  [ "${out%% *}" = 200 ]
}
# Monitorização (scripts/monitor.sh): medições, eventos e alertas por ntfy/e-mail.
observe() { [ -f scripts/monitor.sh ] && bash scripts/monitor.sh observe "$@" >/dev/null 2>&1; return 0; }

# Rotação do log: acima de 50 MB guarda os últimos 10 MB em docid-api.log.1 e esvazia o
# original no sítio (a API escreve em modo append, por isso continua sem reiniciar).
# Só lê 10 MB: ler o ficheiro inteiro esbarra no limite de I/O do alojamento (CloudLinux).
if [ -f docid-api.log ] && [ "$(stat -c %s docid-api.log)" -gt $((50 * 1024 * 1024)) ]; then
  tail -c $((10 * 1024 * 1024)) docid-api.log > docid-api.log.1 && truncate -s 0 docid-api.log && log "log rodado (últimos 10 MB em docid-api.log.1)"
fi

# Redis (socket privado, ver scripts/redis.sh): repõe-o mesmo com a API saudável,
# senão a verificação diária das subscrições (BullMQ) deixava de correr sem ninguém notar.
# 9>&-: o Redis fica a correr como daemon e não pode herdar o watchdog.lock (ver redis.sh).
[ -f scripts/redis.sh ] && bash scripts/redis.sh ensure >/dev/null 2>&1 9>&-

# Reinício pedido no painel da provedora (POST /platform/service/restart): a API não se consegue
# reiniciar a si própria de forma limpa, por isso deixa este ficheiro e é o watchdog que reinicia.
RESTART_REQ=monitor/restart-requested
if [ -f "$RESTART_REQ" ]; then
  REASON="pedido no painel da plataforma"
  rm -f "$RESTART_REQ"
  log "reinício pedido no painel — a reiniciar"
  if alive; then kill "$(cat "$PIDFILE")" 2>/dev/null; sleep 3; kill -9 "$(cat "$PIDFILE")" 2>/dev/null; fi
elif alive && probe; then observe ok "$PROBE_MS" none; exit 0
elif alive; then
  sleep 10  # um health lento não chega para matar: segunda leitura antes de decidir
  if probe; then log "health recuperou sozinho"; observe ok "$PROBE_MS" none; exit 0; fi
  REASON="pendurada (sem resposta ao /health em 2 tentativas)"
  log "pendurado (pid $(cat "$PIDFILE")) — a reiniciar"
  kill "$(cat "$PIDFILE")" 2>/dev/null; sleep 3; kill -9 "$(cat "$PIDFILE")" 2>/dev/null
else
  REASON="processo parado"
  log "em baixo — a arrancar"
fi

# 9>&- fecha o fd do watchdog.lock no filho: sem isto o node herda o lock e
# nenhum watchdog futuro consegue executar run.sh (flock -n falha sempre).
setsid nohup node dist/index.js 9>&- >> docid-api.log 2>&1 < /dev/null &
echo $! > "$PIDFILE"
sleep 15
if probe; then
  log "ok (pid $(cat "$PIDFILE"))"
  observe ok "$PROBE_MS" restart "$REASON"
else
  log "FALHOU a arrancar — ver docid-api.log"
  observe fail 0 restart "$REASON; não arrancou (ver docid-api.log)"
  exit 1
fi
