# Página pública do estado do serviço

`https://docid.milvendas.ao/estado/` (site: `apps/landing/estado/` e `src/status/`), ligada no
rodapé em "Estado do serviço". Mostra:

- o estado agora: a funcionar, com problemas, manutenção em curso ou sem dados recentes (sem
  sondagem há mais de 5 minutos);
- a disponibilidade de cada um dos últimos 90 dias (verde ≥ 99,9 %, âmbar ≥ 99 %, vermelho
  abaixo, cinzento sem dados) e a dos 90 dias;
- as quebras dos últimos 30 dias, com a duração. **Nunca os motivos** nem detalhes internos.

## De onde vêm os dados

- `scripts/monitor.sh` (cron de minuto a minuto) sonda a API e escreve `service_probes` e
  `service_events` (Fase 15). As sondagens ficam 30 dias.
- `rollupDays` (`apps/api/src/services/status-page.service.ts`) resume-as por dia de Luanda em
  `service_daily` (migração 0044) a cada 10 minutos e antes de apagar as antigas; os resumos
  ficam 400 dias.
- Uma sondagem falhada dentro de uma manutenção anunciada (`monitor.sh maintenance on`) conta
  como manutenção, não como indisponibilidade.
- `GET /public/status` (sem autenticação, guardado 60 s, `Cache-Control: public, max-age=60`).
  Hoje e ontem vêm das sondagens ao vivo; os outros dias dos resumos.

## Limites

- A sondagem corre no mesmo servidor que a API: uma falha do servidor inteiro (ou da rede do
  alojamento) também pára a sondagem, e a página mostra "sem dados recentes" em vez de "em
  baixo". Para isso existe o aviso por Telegram/ntfy/e-mail da monitorização.
- Mede a API (`/health`), não cada funcionalidade.

## Testes

`apps/api/src/__tests__/status-page.test.ts` (resumo por dia, manutenção, 90 dias, sem motivos
internos, rota pública) e `e2e/landing-status.spec.ts` (página com a API real e com dados
simulados).
