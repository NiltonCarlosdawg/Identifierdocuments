# Fluxos de aprovação (DocID)

Implementados em Dezembro de 2026 (P1 nº 11 de `docs/ANALISE_COMPETITIVA.md`).

## 1. Como funciona

1. Um administrador cria um **modelo**: nome, categoria (opcional) e 1 a 10 **etapas** por ordem.
   Cada etapa decide-se por **papel** (`ORG_ADMIN`, `SECTOR_SUPERVISOR`) ou por **uma pessoa**.
   `dueDays` fica guardado para o prazo da etapa.
2. Quem tem acesso ao documento **inicia** o fluxo. O documento só pode ter um fluxo a decorrer.
3. Cada etapa é decidida pela pessoa certa: administrador, o papel indicado, a pessoa indicada ou o
   supervisor do sector.
   - **Aprovar** avança para a etapa seguinte; na última, o fluxo fica `approved`.
   - **Recusar** exige motivo e fecha o fluxo como `rejected`.
4. Quem inicia e quem tem de decidir recebem notificação na app. Tudo fica na auditoria
   (`WORKFLOW_*`).

## 2. API

| Método | Rota | Para quê |
|---|---|---|
| GET | `/workflows/templates` | modelos com etapas |
| POST | `/workflows/templates` | criar modelo (`name`, `categoryId?`, `steps[]`) |
| GET | `/workflows/pending` | fluxos à espera da minha decisão |
| GET | `/workflows/documents/:id` | fluxos de um documento, com decisões |
| POST | `/workflows/documents/:id` | iniciar (`templateId`, `title?`) |
| POST | `/workflows/:id/decide` | `approved` / `rejected` (`notes` obrigatório ao recusar) |

Código: `apps/api/src/services/workflow.service.ts`, `apps/api/src/modules/workflows.module.ts`,
migração `0057_workflows.sql`.

## 3. O que ainda não faz

- **Ecrã próprio no desktop**: por agora a configuração e as decisões são pela API; as
  notificações aparecem na campainha.
- **Escalonamento automático**: `dueDays` está guardado, mas ainda não há aviso nem passagem de
  etapa por prazo.
- **Etapas em paralelo** (todos aprovam ao mesmo tempo).
- **Condições** ("se o valor for acima de X, mais uma etapa").

## 4. Testes

`apps/api/src/__tests__/workflows.integration.test.ts` cobre: regras puras, criação só por
administrador, modelo inválido, fluxo duplicado, ordem e papel das etapas, aprovação final,
recusa com motivo e auditoria.
