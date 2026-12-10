# Plano: tasks 13–15 de e-mail (DocID)

Data: 10/12/2026. Este plano cobre as três ideias de maior impacto. As tasks 1–12 já estão
commitadas. A task 16 (alternar de remetente) e a task 17 (duas línguas nos templates) ficam
para depois, porque a 16 precisa de autorização explícita e a 17 toca em todos os templates.

## Task 13 — Código por e-mail para entrar e 2.º fator

### 13.1 O que já existe

- `passwordResetTokens` guarda um código (hash SHA-256) com prazo de 15 minutos e uso único.
- `forgotPassword` / `resetPassword` enviam o código pela plataforma (`sendResetPasswordEmail`).
- `login` devolve `mfaRequired` + `mfaToken` quando `totpEnabled` está activo; o 2.º passo
  usa `completeMfaLogin` com código TOTP ou de recuperação.
- `onPasswordChanged` avisa o próprio utilizador (obrigatório).

### 13.2 Decisões de segurança (a confirmar)

1. **Código por e-mail não substitui a password.** Serve como segundo fator (MFA por e-mail)
   e, em separado, como entrada sem password (passwordless) para quem o administrador activar.
   A password continua a ser o primeiro factor por defeito.
2. **MFA por e-mail só pode ser activado por um administrador** ou pelo próprio utilizador
   depois de provar a password, tal como a TOTP. Nunca por pedido anónimo.
3. **Um só código activo por utilizador** (apaga os anteriores, como `forgotPassword`).
4. **Limite de tentativas**: 5 tentativas por código, depois bloqueia 15 minutos
   (`checkRateLimit` por utilizador e por IP).
5. **O código não é guardado em claro** (hash SHA-256, como hoje).
6. **O e-mail de código não leva link de acção**: só o código. Sempre com o mesmo texto,
   para não revelar se a conta existe.

### 13.3 Alterações previstas

- **Base de dados**: reutilizar `passwordResetTokens` com uma coluna `purpose`
  (`reset` | `login` | `mfa`). Migração 0070. O índice único por utilizador + propósito
  evita dois códigos activos do mesmo tipo.
- **Serviço**: `requestLoginCode(email, organizationSlug?)` e `verifyLoginCode(email, code, ...)`,
  mais `requestEmailMfa(userId)` e `verifyEmailMfa(userId, code)`.
- **MFA**: novo campo `emailMfaEnabled` em `users` (booleano, defeito false) e preferência
  `email_mfa` em `NOTIFICATION_PREFERENCE_KEYS`. O login devolve `mfaRequired` com um
  `mfaToken` que também aceita código por e-mail quando essa opção estiver activa.
- **Endpoints**: `POST /auth/login/email-code`, `POST /auth/login/email-code/verify`,
  `POST /auth/mfa/email/enable`, `POST /auth/mfa/email/verify`.
- **E-mail**: novo assunto "Código para entrar no DocID" / "Código de verificação", usando
  o mesmo transporte da plataforma (sem configuração por tenant, como o reset).
- **Desktop**: separador "Entrar com código" no login e opção "Receber código por e-mail"
  no 2.º passo, quando disponível.
- **Testes**: unitários do hash/limite e integração do fluxo completo com PostgreSQL.

### 13.4 Riscos

- Conta tomada se o e-mail do utilizador estiver comprometido. Mitigação: código curto
  (6 dígitos, 10 minutos), limite de tentativas, aviso `password_changed` equivalente
  "novo dispositivo" quando entrar por código.
- Enumeração de contas: resposta uniforme, como no reset.

## Task 14 — Responder ao e-mail cria um comentário no documento

### 14.1 O que já existe

- `GET /email-links/download` entrega o ficheiro com token assinado.
- `signatureRequests` e `approvals` já usam links assinados para acções a partir do e-mail.
- Não existe captura de respostas de e-mail nem comentários em documentos.

### 14.2 Decisões de segurança (a confirmar)

1. **Só respostas ao e-mail de partilha** (`document_shared`) criam comentário. Outros e-mails
   ignoram a resposta.
2. **O remetente tem de ser o destinatário do e-mail original** (mesmo endereço). Caso
   contrário, o e-mail é ignorado e registado.
3. **O comentário fica ligado ao documento** e aparece na aplicação, com o nome do autor
   resolvido pelo e-mail (se for utilizador activo do tenant).
4. **Sem anexos na resposta** nesta fase: só o texto. Anexos na resposta ficam para a task 15.
5. **Limite de tamanho do texto** (ex.: 4 000 caracteres) e limite de frequência por remetente.

### 14.3 Alterações previstas

- **Base de dados**: tabela `document_comments` (migração 0071) com `tenant_id`, `document_id`,
  `author_user_id` (nullable, se o remetente não for utilizador), `author_email`,
  `body`, `source` (`app` | `email`), `email_message_id`, `created_at`. RLS por tenant.
- **Serviço**: `addComment(tx, ...)` e `listComments(tx, documentId)`.
- **Entrada por e-mail**: novo endpoint `POST /webhooks/email-reply` (ou extensão da captura
  existente) que recebe `{ inReplyTo, from, subject, text }`, resolve o documento pelo
  cabeçalho `Message-ID` guardado em `email_logs.message_id`, valida o remetente e cria
  o comentário. Regista o evento em `email_capture_messages` ou tabela própria.
- **Identificador no assunto**: o assunto dos e-mails de partilha passa a incluir o
  identificador entre colchetes (ex.: `[EA-PROP-2026-1123-001]`), para reconhecimento
  mesmo sem `In-Reply-To`.
- **Notificação**: quem carregou o documento recebe aviso `document_commented` (novo tipo
  de e-mail) com o texto.
- **Desktop**: secção "Comentários" no painel do documento, com indicação "por e-mail".
- **Testes**: integração com PostgreSQL (remetente certo cria comentário; remetente errado
  é ignorado; texto demasiado longo é truncado).

### 14.4 Riscos

- Injecção de HTML no comentário: todo o texto é escapado na apresentação.
- Spam: limite de frequência por remetente e por documento.
- Privacidade: o comentário fica visível a quem tem acesso ao documento (RLS + partilhas).

## Task 15 — Ampliar a captura de entrada

### 15.1 O que já existe

- `email-capture.service.ts` arquiva cada anexo como documento novo, com regras por
  remetente/assunto.
- Migração 0055, endpoints em `/email-capture`.

### 15.2 Alterações previstas

1. **Nova versão de documento existente**: se o assunto ou o nome do anexo contiver um
   identificador já existente no tenant, o anexo entra como nova versão desse documento,
   em vez de documento novo. Usa `createDocumentVersion` com `uploadSource: "integration"`.
2. **Resposta automática**: após arquivar, enviar um e-mail de confirmação ("Recebido,
   registado como X") ao remetente, usando o transporte da plataforma. Opcional por caixa.
3. **Classificação automática pela categoria**: quando não há regra que case, tentar
   classificar o anexo com o serviço de IA já existente (`classifier.service.ts`) antes
   de usar a categoria por omissão. Só se `CLASSIFIER_ENABLED=true`.
4. **Registo**: gravar em `email_capture_messages` o identificador resolvido e a acção
   (`new_document` | `new_version` | `ignored`).

### 15.3 Riscos

- Falso positivo na detecção de identificador: só aceitar correspondência exacta do
  identificador normalizado, e registar a decisão para revisão.
- Custo de IA: limitar a uma chamada por anexo e só quando não há regra.
- Resposta automática pode gerar ciclos: não responder a mensagens de sistema nem a
  endereços `no-reply`.

## Ordem sugerida de implementação

1. Task 13 (código por e-mail): começa pela base de dados e pelo serviço, depois os
   endpoints, depois o desktop. Commit no fim.
2. Task 14 (comentários por e-mail): depende da task 13? Não directamente, mas partilha
   a infra-estrutura de links assinados. Pode avançar em paralelo.
3. Task 15 (captura ampliada): depende da task 14 para a resposta automática reutilizar
   o mesmo canal de e-mail.

## Task 16 e 17

- **Task 16** (alternar de remetente quando o do cliente falha): precisa de autorização
  explícita do utilizador antes de implementar, porque muda o remetente de saída e a
  rastreabilidade. Não implementar sem essa autorização.
- **Task 17** (duas línguas nos templates): toca em todos os templates e em `formatDateTime`,
  `esc` e nas preferências do utilizador. Fazer depois de 13–15, para não reescrever duas vezes.

## Próximo passo

Confirmar se se inicia a task 13 com o âmbito descrito em 13.2 e 13.3, ou se se ajusta
alguma decisão de segurança antes de escrever código.
