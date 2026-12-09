# Captura de documentos por e-mail (DocID)

Implementada em Dezembro de 2026 (P1 nº 8 de `docs/ANALISE_COMPETITIVA.md`).

## 1. Como funciona

1. O administrador cria uma **caixa** em Configurações → Organização. Recebe um endereço
   (ex.: `faturas@empresa.ao`) e um **segredo** que só se mostra uma vez (`emc_…`).
2. No fornecedor de e-mail, uma regra de encaminhamento envia cada mensagem dessa caixa para
   `POST /webhooks/email/<id da caixa>` em JSON, com o cabeçalho `x-docid-email-secret`.
3. O DocID aplica as **regras** (remetente contém / assunto contém → categoria e setor) e arquiva
   **cada anexo como documento novo**, com identificador próprio. Sem regra que case, usa a
   categoria por omissão da caixa. Sem categoria, o e-mail fica `ignored`.
4. O mesmo e-mail nunca entra duas vezes: `messageId` é único por organização.

## 2. Contrato do webhook

```http
POST /webhooks/email/{accountId}
x-docid-email-secret: emc_…

{
  "messageId": "<CABEÇALHO Message-ID>",
  "from": "Fornecedor <faturas@fornecedor.ao>",
  "subject": "Fatura 12/2026",
  "receivedAt": "2026-12-08T10:00:00Z",
  "attachments": [
    { "filename": "fatura.pdf", "contentType": "application/pdf", "contentBase64": "JVBERi0x..." }
  ]
}
```

Resposta:

```json
{ "data": { "duplicate": false, "archived": 1, "errors": [] } }
```

Limites: 10 anexos, 15 MB por anexo. Base64 inválido, remetente inválido ou `messageId` em falta
dão `400`; segredo errado dá `401`; mais de 60 pedidos por minuto por IP dá `429`.

## 3. Configurar o fornecedor

- **Mailgun / SendGrid / Postmark**: regra de *inbound parse* para o endereço da caixa, com
  *webhook URL* `https://<api>/webhooks/email/<accountId>` e cabeçalho personalizado com o
  segredo. Converta o corpo para o JSON acima (os três oferecem esse formato; nos que enviam
  `multipart/form-data`, um pequeno Worker/função converte).
- **cPanel**: regra de e-mail → *pipe to a program* que corre um script que monta o JSON.
- **Cloudflare Email Routing + Worker**: o Worker recebe o e-mail, separa os anexos e chama o
  webhook.

Não está incluído: ligação IMAP directa (o DocID não guarda passwords de caixas). O webhook
cobre os mesmos casos sem guardar credenciais de e-mail.

## 4. API de administração

| Método | Rota | Para quê |
|---|---|---|
| GET | `/email-capture/accounts` | caixas |
| POST | `/email-capture/accounts` | criar (`name`, `address`, `defaultCategoryId?`, `defaultSectorId?`) |
| PATCH | `/email-capture/accounts/:id` | activar/desactivar, mudar nome |
| GET | `/email-capture/rules` | regras |
| POST | `/email-capture/rules` | criar (`accountId`, `senderContains?`, `subjectContains?`, `categoryId`, `sectorId?`, `priority?`) |
| GET | `/email-capture/messages` | últimos e-mails recebidos |

Código: `apps/api/src/services/email-capture.service.ts`,
`apps/api/src/modules/email-capture.module.ts`, migração `0055_email_capture.sql`.

## 5. Segurança

- O segredo é guardado só em SHA-256; a comparação é feita no servidor.
- O webhook procura a caixa fora do tenant (ligação `lookupClient`, política `email_capture_lookup`,
  só leitura) e só depois entra no tenant com RLS.
- Caixa inexistente e segredo errado dão a mesma resposta (`401`), para não revelar caixas.
- O remetente é registado tal como veio; o arquivo não confia nele para permissões.

## 6. Testes

`apps/api/src/__tests__/email-capture.integration.test.ts` cobre: escolha de regra por prioridade,
validação do corpo, criação da caixa e do segredo, segredo errado, arquivo de anexo com documento
novo, deduplicação e e-mail ignorado.
