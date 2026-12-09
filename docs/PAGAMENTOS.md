# Pagamentos automáticos (DocID)

Implementado em Dezembro de 2026 (P0 nº 5 de `docs/ANALISE_COMPETITIVA.md`).

## Como funciona

1. O cliente paga por Multicaixa (ou outro fornecedor) e o fornecedor chama `POST /payments/webhook`
   com o segredo partilhado no cabeçalho `X-Payment-Secret`.
2. O DocID verifica o segredo, aprova o pedido (`approveOrder`) e emite a licença anual.
3. Sem o segredo configurado (`PAYMENT_WEBHOOK_SECRET`) ou sem o utilizador de sistema
   (`PAYMENT_SYSTEM_PROVIDER_ID`), o endpoint responde 503 e a aprovação continua manual pelo
   painel da provedora (`POST /provider/orders/:id/approve`).

## Variáveis de ambiente

- `PAYMENT_WEBHOOK_SECRET`: segredo partilhado com o fornecedor de pagamentos.
- `PAYMENT_SYSTEM_PROVIDER_ID`: id de um utilizador da provedora que assina as aprovações
  automáticas (auditoria).

## Corpo do pedido

```json
{ "orderId": "<id do pedido>", "reference": "<referência opcional>" }
```

## O que falta

- Ligar o fornecedor de pagamentos (Multicaixa/EMIS) ao webhook, com o formato de evento
  correspondente.
- Confirmar o formato de notificação do fornecedor e adaptar o corpo se necessário.
