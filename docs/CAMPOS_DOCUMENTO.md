# Campos do documento

Cada documento (o identificador) pode ter quatro campos, além do "Emitido para":

| Campo | Coluna (`identifiers`, migração 0041) | Regras |
|---|---|---|
| Outra parte | `counterparty` | cliente, fornecedor ou colaborador; até 200 caracteres |
| NIF | `counterparty_nif` | 10 algarismos (empresa) ou o número do BI; guarda-se sem espaços, pontos nem hífens |
| Valor | `amount` `numeric(18,2)` + `currency` | aceita "125 000,50 Kz", "125.000,50" ou "125000.50"; moeda AOA (por omissão), USD ou EUR |
| Válido até | `valid_until` `date` | alimenta o aviso de "documento a expirar" |

- Editar: `PATCH /identifiers/:identifier/fields` (só os campos enviados; `null` ou `""` apaga),
  com as mesmas permissões de escrita do identificador, auditado (`UPDATE_FIELDS`, com o antes e
  o depois). Não se edita um identificador anulado. Código em
  `apps/api/src/services/identifier-fields.service.ts`.
- O valor sai sempre como texto com duas casas (`"2500000.00"`): o pg devolve `numeric` como
  texto, mas as consultas relacionais do Drizzle devolvem número (`amountText`).
- No desktop: painel do documento → "Dados do documento".

## Pesquisa e filtros

- A pesquisa dos Documentos (`?q=`) também procura na outra parte e no NIF.
- `?validity=` : `expiring` (expira nos próximos 30 dias), `expired`, `valid`, `none`. No
  desktop: Filtros → Validade. A lista mostra "Expira em N dias" / "Expirou há N dias".

## Aviso "documento a expirar"

Na verificação diária (BullMQ, 08:00 UTC, `jobs/document-expiry.ts`), por e-mail a quem criou o
identificador, a quem carregou o documento e ao supervisor do sector:

| Fase (`expiry_stage`) | Quando |
|---|---|
| 1 | faltam 30 dias ou menos |
| 2 | faltam 7 dias ou menos (inclui o próprio dia) |
| 3 | expirou há 7 dias ou menos |

- Cada fase sai uma vez; "≤ N dias" garante o aviso mesmo que a verificação falhe num dia.
- Mudar a validade põe a fase a 0: um documento renovado volta a avisar antes da nova data.
- Validades que já tinham expirado há mais de 7 dias quando foram registadas não avisam.
- Não avisa identificadores anulados nem revogados.
- Preferência própria: Configurações → Notificações → "Documento a expirar"
  (`email_document_expiring`).
- Sem Redis (BullMQ) não há verificação diária, tal como para os avisos de licença.
