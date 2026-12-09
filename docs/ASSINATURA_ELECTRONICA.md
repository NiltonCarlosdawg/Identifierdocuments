# Assinatura electrónica (DocID)

Implementada em Dezembro de 2026 (P0 nº 2 de `docs/ANALISE_COMPETITIVA.md`). Permite pedir,
assinar, recusar e guardar a prova de uma assinatura **dentro da organização**.

## 1. O que é

Assinatura **simples/avançada**: quem assina usa a conta DocID, escreve o nome completo e aceita
o texto de consentimento. Fica registado:

| Dado | Onde |
|---|---|
| Quem assinou (utilizador, nome, e-mail) | `signature_signers` |
| Quando assinou (data e hora UTC) | `signature_signers.signed_at` |
| De que IP e navegador | `signer_ip`, `signer_agent` |
| Que versão do documento assinou | `signature_requests.version_id` e `document_sha256` |
| Texto de consentimento aceite | `consent_text` |
| Hash do registo canónico da assinatura | `record_hash` |
| Hash de conclusão (todos os registos) | `signature_requests.completion_hash` |
| Ações no registo de auditoria | `audit_logs` (`SIGNATURE_*`) |

No fim, o certificado de conclusão em PDF lista todos estes dados.

Base legal: **Decreto Legislativo Presidencial 14/26** (assinaturas electrónicas e ICP-AO) e
**Lei 23/11, artigo 28**. Não é assinatura **qualificada**: ainda não há prestador ICP-AO
comercial em Angola. O certificado diz isso.

## 2. Regras

1. **Quem pede**: quem carregou o documento, o supervisor do sector ou um administrador da
   organização.
2. **Quem assina**: pessoas da organização, até 10 por pedido, por ordem. O segundo só assina
   depois do primeiro.
3. **Prazo**: 1 a 90 dias (14 por omissão). O job diário marca como `expired` os pedidos fora
   do prazo; a assinatura é recusada depois disso.
4. **Nome escrito**: tem de ser igual ao nome do perfil (sem acentos nem maiúsculas a contar).
5. **Consentimento**: obrigatório. Sem ele a assinatura não é aceite.
6. **Recusa**: qualquer assinante pode recusar, com motivo. O pedido fecha como `declined`.
7. **Cancelamento**: quem criou o pedido, ou um administrador, pode cancelar enquanto estiver
   aberto.
8. **Documento trocado**: o hash da versão fica no pedido. Mudar o ficheiro não altera o hash
   guardado, por isso a prova continua a apontar para o que foi assinado.

## 3. API

Todas as rotas exigem sessão (JWT) e o contexto da organização.

| Método | Rota | Para quê |
|---|---|---|
| POST | `/documents/:id/signatures` | criar pedido (`title`, `message?`, `signerUserIds`, `expiresInDays?`) |
| GET | `/documents/:id/signatures` | pedidos do documento, com assinantes |
| GET | `/signatures/:id` | um pedido |
| POST | `/signatures/:id/sign` | assinar (`kind`: `typed`/`drawn`, `signatureData`, `consent`) |
| POST | `/signatures/:id/decline` | recusar (`reason?`) |
| POST | `/signatures/:id/cancel` | cancelar |
| GET | `/signatures/:id/certificate` | certificado PDF |
| GET | `/signatures/pending` | pedidos à espera de quem está autenticado |

O serviço está em `apps/api/src/services/signature.service.ts` e as rotas em
`apps/api/src/modules/signatures.module.ts`.

## 4. No desktop

No painel do documento, separador **Assinaturas**:

- **Pedir assinatura**: nome do pedido, mensagem, prazo e assinantes por ordem.
- **Assinar**: nome escrito e consentimento; mostra o estado de cada assinante.
- **Recusar** e **Cancelar pedido**.
- **Certificado**: descarrega o PDF depois de todas as assinaturas.

Quem tem um pedido à espera recebe uma notificação na app.

## 5. O que ainda não faz

- **Assinatura de pessoas de fora** da organização por link público (o próximo passo).
- **Assinatura qualificada** (prestador ICP-AO).
- **Desenho da assinatura com o dedo** já é aceite pela API (`kind: "drawn"`), mas o desktop
  só usa o nome escrito.
- **Selo de tempo** de uma autoridade externa.

## 6. Testes

`apps/api/src/__tests__/signatures.integration.test.ts` cobre: criação, permissões, ordem,
nome errado, consentimento, hashes, certificado, recusa, cancelamento, expiração e notificações.
