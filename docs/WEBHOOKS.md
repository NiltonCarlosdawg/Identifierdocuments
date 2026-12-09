# Webhooks de saída (DocID)

Implementados em Dezembro de 2026 (P1 nº 12 de `docs/ANALISE_COMPETITIVA.md`).

## 1. Como funciona

1. Um administrador cria um **endereço** em Configurações → Integrações → Webhooks (só `https://`,
   ou `http://localhost` para desenvolvimento) e escolhe os eventos. Sem escolha, recebe todos.
2. Quando o evento acontece, o DocID cria uma **entrega** na mesma transacção da acção.
3. Um job (a cada minuto) envia um `POST` JSON. Cada entrega é repetida até 5 vezes com espera crescente
   (1, 5, 30, 120, 360 minutos). Depois fica `failed`.
4. A app mostra as últimas entregas (estado, tentativas, HTTP, erro).

## 2. Corpo e assinatura

```json
{ "event": "signature.completed", "deliveryId": "…", "createdAt": "2026-12-09T10:00:00.000Z",
  "data": { "requestId": "…", "documentId": "…", "title": "Contrato", "completionHash": "…" } }
```

Cabeçalhos: `x-docid-event`, `x-docid-delivery`, `x-docid-timestamp` (segundos) e
`x-docid-signature`. A assinatura é `sha256=` + HMAC-SHA256 do texto
`"<timestamp>.<corpo>"`, com o segredo da caixa. O receptor deve:

1. Confirmar que o timestamp tem menos de 5 minutos (evita repetição de um pedido antigo).
2. Calcular o HMAC e comparar com o cabeçalho.
3. Responder `2xx` depressa; trabalho demorado fica na fila do receptor.

O segredo mostra-se uma vez, ao criar o webhook. Apagar o webhook apaga as entregas por enviar.

## 3. Eventos

`signature.completed`, `signature.declined`, `workflow.approved`, `workflow.rejected`,
`retention.deleted`, `document.created`, `document.shared`, e `ping` (teste).

Os eventos que ainda não têm emissor (`document.created`, `document.shared`,
`signature.declined`) ficam na lista para ligar sem mudar o esquema.

## 4. API

| Método | Rota | Para quê |
|---|---|---|
| GET | `/webhooks` | endereços (sem o segredo) |
| GET | `/webhooks/events` | eventos possíveis |
| POST | `/webhooks` | criar (`url`, `description?`, `events[]`) |
| DELETE | `/webhooks/:id` | apagar |
| POST | `/webhooks/:id/test` | pôr um `ping` na fila |
| GET | `/webhooks/deliveries?limit=20` | últimas entregas |

Código: `apps/api/src/services/webhook.service.ts`, `apps/api/src/modules/webhooks.module.ts`,
migração `0058_webhooks.sql`, ecrã `apps/desktop/src/interfaces/components/WebhooksSettings.tsx`.

## 5. Testes

`apps/api/src/__tests__/webhooks.integration.test.ts`: regras puras (URL, HMAC, eventos),
só administradores, endereço inválido, entrega com HMAC verificado num servidor local, erro 500
com nova tentativa e apagar.
