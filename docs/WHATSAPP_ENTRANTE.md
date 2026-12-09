# Documentos por WhatsApp (entrada)

Implementado em Dezembro de 2026 (P1 nº 9 de `docs/ANALISE_COMPETITIVA.md`), sobre o webhook da
Meta que já existia (migração 0043).

## 1. Como funciona

1. A pessoa tem o número **verificado** no perfil (código recebido por WhatsApp; ver
   `docs/WHATSAPP.md`). Sem verificação, ou depois de "PARAR", nada entra.
2. Envia um **documento** (PDF, foto como ficheiro) para o número da empresa.
3. O webhook da Meta recebe `messages[].type = "document"`. O DocID:
   - procura o utilizador pelo número (`users.whatsapp_phone`);
   - descarrega o ficheiro da Graph API;
   - gera um identificador na **categoria configurada** pela organização;
   - arquiva o ficheiro como documento novo e regista tudo em
     `whatsapp_inbound_documents`.
4. O mesmo `message_id` não entra duas vezes.

## 2. Configuração

| Quem | O quê |
|---|---|
| Provedora | `WHATSAPP_ENABLED=true`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` |
| Administrador | `PUT /me/whatsapp/inbound-category` com `{ "categoryId": "…" }` (null desliga) |
| Pessoa | Confirma o número em Configurações → Notificações |

## 3. Regras e limites

- Só números **verificados** e com consentimento (`whatsapp_opt_out_at` nulo).
- Sem categoria configurada, a mensagem fica `ignored` com o motivo ("categoria por configurar").
- Ficheiro grande ou fora do género aceite pela Meta: erro registado com a mensagem da Graph API.
- Um documento com erro não impede os outros do mesmo payload.
- O remetente não escolhe a categoria nem o sector: é a organização que define.

## 4. API

| Método | Rota | Para quê |
|---|---|---|
| GET | `/me/whatsapp/inbound` | últimos documentos recebidos (estado, identificador, erro) |
| PUT | `/me/whatsapp/inbound-category` | categoria de destino (administrador) |

Código: `apps/api/src/services/whatsapp-inbound.service.ts`, migração `0056_whatsapp_inbound.sql`.

## 5. O que ainda não faz

- **Responder com o identificador** na conversa do WhatsApp: a resposta livre só é possível
  dentro das 24 h e fora de modelo aprovado; fica para quando houver um modelo aprovado pela Meta.
- **Escolher a categoria pela legenda** da mensagem ("fatura", "recibo").
- Imagens enviadas como *foto* (não ficheiro). O webhook só trata `type = "document"`.

## 6. Testes

`apps/api/src/__tests__/whatsapp-inbound.integration.test.ts` cobre: extracção do payload,
número verificado, arquivo com identificador, deduplicação, número desconhecido, categoria em
falta e falha de descarga.
