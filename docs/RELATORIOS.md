# Relatórios (DocID)

Implementados em Dezembro de 2026 (P1 nº 13 de `docs/ANALISE_COMPETITIVA.md`).

## 1. O que mostra

Por mês (`AAAA-MM`, ou o mês corrente):

- identificadores criados (total e por estado);
- documentos na organização e quantos entraram no mês;
- assinaturas concluídas no mês;
- fluxos aprovados e recusados no mês;
- documentos eliminados pela retenção no mês;
- identificadores por categoria (até 10) e por setor;
- identificadores por dia do mês.

Só administradores vêem. O ecrã está em Configurações → Organização → Relatório do mês.

## 2. API

| Método | Rota | Para quê |
|---|---|---|
| GET | `/reports/monthly?month=AAAA-MM` | números do mês (JSON) |
| GET | `/reports/monthly.csv?month=AAAA-MM` | o mesmo em CSV (`;`, BOM para o Excel) |

Código: `apps/api/src/services/reports.service.ts`, `apps/api/src/modules/reports.module.ts`,
ecrã `apps/desktop/src/interfaces/components/ReportsSettings.tsx`.
Não há migração: os números vêm das tabelas que já existem.

## 3. Limites

- Os meses são UTC. Em Angola (UTC+1), um documento das 23:30 de dia 31 conta para o mês
  seguinte. Fica para corrigir quando o fuso for configurável por organização.
- Não há agendamento nem envio por e-mail do relatório: descarrega-se à mão.
- A exportação está limitada a 10 por hora e por endereço IP.

## 4. Testes

`apps/api/src/__tests__/reports.integration.test.ts`: validação do mês, CSV com aspas e vírgulas,
contagem no mês, mês vazio, só administradores e conteúdo do CSV.
