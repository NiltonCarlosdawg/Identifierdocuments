# Retenção e legal hold (DocID)

Implementado em Dezembro de 2026 (P0 nº 3 de `docs/ANALISE_COMPETITIVA.md`).

## 1. O que faz

1. **Políticas de retenção**: "guardar N meses" por categoria, ou para todos os documentos.
   Exemplo: contratos 120 meses, documentos de RH 60 meses, tudo o resto 60 meses.
2. **Revisão de eliminação**: quando o prazo termina, o job diário cria uma revisão e avisa os
   administradores. Um administrador decide:
   - **manter** — a próxima revisão fica para o fim de um novo prazo (o da política, ou outro);
   - **eliminar** — o ficheiro, as versões e os registos do documento são apagados. O
     identificador mantém-se; é registado `RETENTION_DOCUMENT_DELETED` na auditoria.
3. **Legal hold**: bloqueia a eliminação de um documento (ou de todos os documentos de um
   identificador) enquanto o motivo existir. O documento bloqueado nem entra em revisão.
   Levantar o bloqueio fica também na auditoria.

## 2. Regras

- Sem política não há revisões: nada é eliminado por omissão.
- A política da categoria manda sobre a regra geral.
- Só um administrador cria políticas, bloqueia e decide revisões.
- Não se elimina um documento com **pedido de assinatura aberto** (`409 SIGNATURE_PENDING`).
- Não se elimina um documento sob **legal hold** (`409 LEGAL_HOLD`).
- A revisão aponta para o identificador do documento (`document_ref`), por isso o histórico
  continua legível depois da eliminação.
- Registos de e-mail e feedback do classificador ficam sem referência ao documento, mas não se
  apagam: são auditoria.

## 3. Prazos de referência

| Tipo | Meses | Nota |
|---|---|---|
| Contabilidade e facturação | 60 | prática fiscal em Angola; confirmar com o contabilista |
| Prevenção de branqueamento (AML) | 120 | 10 anos |
| Contratos | 120 | enquanto o contrato e garantias durarem |
| RH | 60–120 | depende do tipo de processo |

As políticas começam vazias: a organização escolhe os prazos.

## 4. API

| Método | Rota | Para quê |
|---|---|---|
| GET | `/retention/policies` | políticas |
| POST | `/retention/policies` | criar (`name`, `categoryId?`, `retentionMonths`) |
| PATCH | `/retention/policies/:id` | nome, prazo ou activar/desactivar |
| GET | `/retention/holds` | bloqueios activos (`?all=true` inclui levantados) |
| POST | `/retention/holds` | bloquear (`documentId` ou `identifierId`, `reason`, `caseReference?`) |
| POST | `/retention/holds/:id/release` | levantar |
| GET | `/retention/reviews` | revisões (`?status=all` inclui histórico) |
| POST | `/retention/reviews/:id/decide` | `keep` (`extendMonths?`) ou `delete` |
| GET | `/documents/:id/retention` | bloqueios e revisões de um documento |

Código: `apps/api/src/services/retention.service.ts`, `apps/api/src/modules/retention.module.ts`,
migração `0054_retention.sql`.

## 5. No desktop

Configurações → Organização (administradores): políticas, bloqueios activos e revisões pendentes.

## 6. Testes

`apps/api/src/__tests__/retention.integration.test.ts` cobre: somar meses, escolha da política,
permissões, criação de revisões, bloqueios (documento e identificador), "manter" com novo prazo,
eliminação com remoção de ficheiro e auditoria, e recusa de eliminação sob bloqueio.
