# Integrações: API do DocID

Um programa de faturação, um ERP (Primavera, PHC, SAP…), o SuaFatura ou uma automação (n8n, Make)
pode arquivar documentos no DocID sozinho. Para cada documento enviado, o DocID:

1. gera um identificador na categoria indicada;
2. guarda o ficheiro e os dados (cliente, NIF, valor, validade);
3. devolve o identificador e o link do QR de autenticidade.

Se o mesmo documento for enviado duas vezes, fica arquivado uma só vez (ver "Sem duplicados").

## 1. Chave de API

O administrador da organização cria a chave em **Configurações → Integrações → Nova chave**.

- A chave (`did_…`) só se mostra **uma vez**, quando é criada. Guarde-a como uma palavra-passe.
- A chave age em nome de quem a criou. Os documentos ficam no setor dessa pessoa e a auditoria
  regista-os como enviados por ela, através da chave. Se essa pessoa for desativada, a chave
  deixa de funcionar.
- A chave só abre a API de integração (`/integrations/v1`). Não serve para o resto da API.
- Revogar uma chave tem efeito imediato.
- Cada organização pode ter até 20 chaves ativas. Crie uma por programa.

| Permissão | Dá acesso a |
|---|---|
| `documents:write` | arquivar documentos |
| `documents:read` | consultar documentos e listar as categorias |

Envie a chave num destes cabeçalhos:
- `Authorization: Bearer did_…`
- `X-API-Key: did_…`

**Limite:** 120 pedidos por minuto por chave. Acima disso, a API responde `429` com o cabeçalho
`Retry-After: 60`.

## 2. Pedidos

O endereço base é o da API do DocID, seguido de `/integrations/v1`.

### Testar a chave

```
GET /integrations/v1
→ 200 { "data": { "organization": "Empresa, Lda", "scopes": ["documents:write", "documents:read"] } }
```

### Categorias

```
GET /integrations/v1/categories
→ 200 { "data": [ { "id": "FAT", "name": "Factura", "group": "Comercial" }, … ] }
```

Use o `id` da categoria no campo `categoryId`.

### Arquivar um documento

Envie um pedido `POST /integrations/v1/documents` em `multipart/form-data`.

| Campo | Obrigatório | Exemplo |
|---|---|---|
| `file` | sim | o PDF (ou Word, Excel, imagem) |
| `categoryId` | sim | `FAT` |
| `externalSystem` | não (omissão: `api`) | `SuaFatura`, `Primavera` |
| `externalRef` | recomendado | `FT A2026/63` (o número no sistema de origem) |
| `counterparty` | não | `Cliente Exemplo, Lda` |
| `counterpartyNif` | não | `5000000000` |
| `amount` | não | `27800.00` (também aceita `27 800,00`) |
| `currency` | não (omissão: `AOA`) | `AOA`, `USD` ou `EUR` |
| `validUntil` | não | `2027-12-31` |
| `issuedTo` | não (omissão: `counterparty`) | a quem se destina |
| `description` | não | texto livre |
| `sectorId` | não (omissão: o setor de quem criou a chave) | só administradores podem indicar outro setor |
| `visibility` | não | `public` ou `sector_only` |

```bash
curl -X POST https://<api>/integrations/v1/documents \
  -H "Authorization: Bearer did_…" \
  -F "file=@FT_A2026_63.pdf" \
  -F "categoryId=FAT" \
  -F "externalSystem=SuaFatura" \
  -F "externalRef=FT A2026/63" \
  -F "counterparty=Cliente Exemplo, Lda" \
  -F "counterpartyNif=5000000000" \
  -F "amount=27800.00"
```

Resposta `201` (documento novo) ou `200` (já existia):

```json
{
  "data": {
    "identifier": "EX-FAT-2026-1203-001",
    "status": "attached",
    "category": { "id": "FAT", "name": "Factura" },
    "externalSystem": "suafatura",
    "externalRef": "FT A2026/63",
    "documentId": "…",
    "filename": "FT_A2026_63.pdf",
    "issuedTo": "Cliente Exemplo, Lda",
    "counterparty": "Cliente Exemplo, Lda",
    "counterpartyNif": "5000000000",
    "amount": "27800.00",
    "currency": "AOA",
    "validUntil": null,
    "qrUrl": "https://…/v/…",
    "createdAt": "2026-12-03T10:15:30.000Z"
  },
  "duplicate": false
}
```

O `qrUrl` é o link do QR de autenticidade. Pode imprimi-lo no documento para que qualquer pessoa
confirme a origem pelo telemóvel. Vem `null` se o servidor ainda não tiver o QR ativo.

### Sem duplicados

O par `externalSystem` + `externalRef` é único em cada organização. O nome do sistema é guardado
em minúsculas e sem acentos (`SuaFatura` → `suafatura`).

Se reenviar o mesmo documento, por exemplo depois de um erro de rede, recebe `200` com
`"duplicate": true` e o identificador do primeiro envio. O ficheiro não é guardado outra vez.
Dois envios em simultâneo também resultam num só documento.

### Consultar

```
GET /integrations/v1/documents?externalSystem=SuaFatura&externalRef=FT%20A2026/63
GET /integrations/v1/documents/EX-FAT-2026-1203-001
→ 200 { "data": { …como acima… } }   ou   404
```

## 3. Erros

As respostas de erro têm a forma `{ "error": { "code": "...", "message": "..." } }`. A mensagem
está em português e pode ser mostrada ao utilizador.

| Estado | Código | Quando |
|---|---|---|
| 401 | `UNAUTHORIZED` | chave em falta, inválida ou revogada |
| 403 | `MISSING_SCOPE` | a chave não tem a permissão necessária |
| 403 | `API_KEY_SCOPE` | a chave foi usada fora de `/integrations/v1` |
| 403 | `LICENSE_READ_ONLY` | a licença expirou: só é possível consultar |
| 403 | limite do plano | atingiu os identificadores do mês |
| 422 | `VALIDATION_ERROR`, `INVALID_NIF`, `INVALID_AMOUNT`, `INVALID_CURRENCY`, `INVALID_DATE` | dados inválidos |
| 429 | `RATE_LIMITED` | mais de 120 pedidos num minuto |

Quando um pedido falha, nada fica a meio: não é gerado nenhum identificador nem guardado nenhum ficheiro.

## 4. SuaFatura (ligação pronta, sem programação)

Em **Configurações → Integrações → SuaFatura**, o administrador:

1. cola o endereço da API do SuaFatura e uma chave do SuaFatura (`sf_…`) com a permissão
   `documents:read`. O DocID testa a chave antes de guardar;
2. escolhe em que categoria fica cada tipo de documento. Por omissão:
   - FT e FR → Factura;
   - NC → Nota de Crédito;
   - ND → Nota de Débito;
   - RC → Recibo;
   - PF e OR → Cotação;
   - GR e GT → Guia de Entrega;

   "Não arquivar" ignora esse tipo;
3. regista no SuaFatura o endereço de webhook que o DocID mostra e cola no DocID o segredo
   (`whsec_…`) que o SuaFatura gera.

**O que o DocID faz com cada aviso:**
- `document.issued`: pede o PDF oficial (ferramenta MCP `documents_get_pdf`) e arquiva-o como
  `externalSystem=suafatura`, `externalRef=<código do documento>`, com o cliente, o NIF, o total e
  a moeda;
- `document.cancelled`: revoga o QR de autenticidade do documento, com o motivo "anulado no
  SuaFatura", visível a quem verificar o QR.

**Segurança e repetições:**
- A assinatura `SuaFatura-Signature` é verificada (HMAC-SHA256, até 5 minutos).
- Cada aviso fica registado em `integration_events` pelo `SuaFatura-Event-Id` e é processado uma só vez.
- Se algo falhar (SuaFatura sem resposta, licença em modo só consulta…), o DocID responde `503` e
  o SuaFatura volta a tentar durante 24 horas. O ecrã mostra o último erro e os últimos avisos.
- A chave e o segredo ficam cifrados com `EMAIL_SECRETS_KEY` e não voltam a aparecer no ecrã.
- O endereço do SuaFatura tem de ser `https` e público. O servidor recusa endereços internos.
- Os documentos ficam em nome de quem guardou a ligação, no setor dessa pessoa. Se essa pessoa
  for desativada, outro administrador tem de voltar a guardar a ligação.

## 5. Testes

- API: `apps/api/src/__tests__/integrations.integration.test.ts` e `suafatura-connector.integration.test.ts`. Este último usa um SuaFatura falso, com o MCP e o PDF.
- De ponta a ponta: `e2e/integrations.spec.ts` e `e2e/suafatura-connector.spec.ts`.
