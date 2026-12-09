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

## Sugestões (assistente)

`POST /identifiers/:identifier/fields/suggest` (só quem pode editar os campos; 20 por minuto):
lê o texto guardado da versão actual do documento principal (extraído pela API ou do OCR do
desktop) e devolve sugestões. **Não grava nada**: o painel preenche os campos vazios, mostra
"Sugerido de: «frase»" em cada um, e a pessoa confirma ao guardar.

- **Regras** (sempre, no servidor): NIF a seguir a "NIF"/"Contribuinte", o último "Total",
  "válido até"/"validade" com a data.
- **IA** (Groq, `KAMBA_AI_*`) só se a organização o permitir: Configurações → Organização →
  "Assistente de IA" (`organizations.ai_document_text`, migração 0042, desligado por omissão;
  a alteração é auditada `AI_DOCUMENT_TEXT`). Vai o início do texto (5000 caracteres) e o fim
  (1500), com o nome da organização para a IA não a confundir com a outra parte. A IA manda e
  as regras preenchem o que ela não encontrou.
- **Nada inventado passa**: cada sugestão tem de trazer a frase exacta do documento, que tem de
  estar no texto (sem distinguir acentos, maiúsculas e espaços) e conter o valor; a data tem de
  ser a que está na frase (`verifySuggestions`).
- Auditoria `AI_FIELDS_SUGGEST`: só os nomes dos campos sugeridos e se o texto foi à IA, nunca
  os valores.
- Testes: `ai-fields.test.ts` (regras, IA falsa que inventa valores, permissões) e
  `e2e/ai-fields.spec.ts`. Com a IA real (Groq), uma factura e um contrato fictícios saíram com
  os quatro campos certos, em cerca de 1 s.

## Sugestões a partir do texto, com confiança (P1 nº 10)

`GET /identifiers/:codigo/fields/suggestions` lê o texto actual do documento (extraído ou OCR) e
devolve os campos que conseguiu ler, cada um com:

- `value` — o valor já normalizado (NIF em maiúsculas, valor com dois decimais, data AAAA-MM-DD);
- `confidence` — 0 a 1 (0,9 quando o rótulo e a moeda/data estão presentes; 0,75 para valor sem
  moeda; 0,65 para o nome do cliente/fornecedor);
- `source` — `label` quando o rótulo estava no texto;
- `evidence` — a linha onde apareceu, para a pessoa confirmar.

Não grava nada: a pessoa revê e grava com `PATCH /identifiers/:codigo/fields`. Não usa IA e não
inventa campos: texto curto devolve `{}`.

**Ainda não faz:** caixa (coordenadas) no documento. Para isso é preciso guardar as posições das
palavras que o Tesseract devolve no desktop; hoje o texto chega à API sem posições.

Testes: `apps/api/src/__tests__/field-suggestions.test.ts`.
