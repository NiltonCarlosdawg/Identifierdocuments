# Notificações por e-mail por tenant

Data: 23/11/2026, revisto a 27/11/2026. Âmbito: API (`apps/api`) e desktop (Configurações › E-mail, só `ORG_ADMIN`).

## 1. O que faz

| Evento | Quando dispara | Quem recebe |
|---|---|---|
| **Documento aprovado** (`document_approved`) | `PATCH /approvals/:id` com `approved`, ou `PATCH /documents/:param/access-requests/:id` com `approved` | Quem carregou o documento, mais os interessados (requerente do pedido de acesso, autor da partilha). Nunca o próprio aprovador. |
| **Documento enviado** (`document_shared`) | Partilha **activa**: directa (mesmo sector) ou depois da aprovação cross-sector | O utilizador destino, ou todos os membros activos do sector destino, excepto quem partilhou. |

Uma partilha em `pending_approval` **não** envia e-mail: o destinatário só recebe o link quando já tem acesso.

Convites e reposições de password usam o SMTP da plataforma (`mailer.service.ts`), não a configuração por tenant. `POST /users/:id/resend-invite` (só `ORG_ADMIN`) gera uma nova password temporária, envia o convite e termina as sessões abertas. Em produção, se o e-mail não sair, a password não é alterada.

### Acções que pedem atenção (desde 27/11/2026, migração `0031_attention_emails.sql`)

Usam um template genérico (`renderAttention`): título, etiqueta colorida, resumo em tabela, motivo destacado e o que fazer a seguir. Os handlers ficam em `tenant-email.service.ts` e correm dentro da transacção da acção, como os anteriores.

| Evento | Quando dispara | Quem recebe |
|---|---|---|
| **Aprovação pendente** (`approval_requested`) | Partilha entre sectores fica em `pending_approval` | O supervisor do sector destino |
| **Pedido de acesso** (`access_requested`) | `POST /documents/:param/access-requests` | O supervisor do sector do documento |
| **Pedido recusado** (`document_rejected`) | `PATCH /approvals/:id` com `rejected`, ou recusa de um pedido de acesso | Partilha: quem partilhou. Acesso: quem pediu. Nunca quem recusou. Inclui o motivo. |
| **Password alterada** (`password_changed`) | `PATCH /auth/me/password` e `POST /auth/reset-password` | O próprio utilizador. **Obrigatório**: sai mesmo com os e-mails desligados. |
| **Nova função** (`role_granted`) | `POST /users/:id/roles` | O utilizador que recebeu a função (não quando se atribui a si próprio) |
| **Novo computador** (`device_registered`) | `POST /devices` | Os administradores (`ORG_ADMIN`), excepto quem registou |
| **Identificador anulado** (`identifier_cancelled`) | `PATCH /identifiers/:identifier/cancel` | Os administradores, excepto quem anulou. Inclui o motivo. |

| **Licença** (`license_alert`, migração `0032`) | Verificação diária (BullMQ, 08:00 UTC, `jobs/license-alerts.ts`): faltam ≤14, ≤7, ≤3 e ≤1 dias; licença terminou (tolerância); último dia da tolerância; organização em só consulta (até 30 dias depois) | Todos os administradores. **Obrigatório.** Uma vez por momento e por prazo de licença (dedupe `license:<data de fim>:<momento>`; uma renovação recomeça a contagem). A verificação diária ignora licenças suspensas: a suspensão tem um aviso próprio. |
| **Licença suspensa** (`license_alert`) | No momento da suspensão: painel da provedora ("Suspender" organização ou estado da licença) ou `PATCH /platform/licenses/:n` com `status: "suspended"`. Só na passagem para suspensa; voltar a gravar "suspended" não repete o aviso | Todos os administradores. **Obrigatório.** Indica o contacto `LICENSE_SUPPORT_CONTACT` para saber o motivo e reactivar. |

O Redis de produção corre num socket privado (`apps/api/scripts/redis.sh`), mantido pelo `run.sh`.

### Assinatura electrónica (desde 10/12/2026, migração `0061_signature_emails.sql`)

| Evento | Quando dispara | Quem recebe |
|---|---|---|
| **Assinatura pedida** (`signature_requested`) | `POST /documents/:param/signatures`, e quando o assinante anterior assina | Só o assinante da vez: a assinatura é em sequência. O botão abre o formulário público (`/email-links/sign`), onde assina com o nome escrito ou recusa com motivo. |
| **Assinatura concluída** (`signature_completed`) | Última assinatura do pedido | Quem criou o pedido e todos os assinantes |
| **Assinatura recusada** (`signature_declined`) | Assinante recusa, na aplicação ou pelo link | Quem criou o pedido, com o motivo |

O link de assinatura é pessoal (tenant + pedido + assinante), expira com `EMAIL_LINK_TTL_HOURS` e não dá acesso por si: o servidor confirma a conta activa, o pedido aberto e a vez do assinante. Os avisos respeitam as preferências `email_signature_requested`, `email_signature_completed` e `email_signature_declined`.

Os e-mails de **aprovação pendente** e **pedido de acesso** (secção anterior) também levam um link pessoal (`/email-links/approval`) para aprovar ou recusar com observações. O servidor confirma a conta activa e que o pedido continua atribuído a essa pessoa: depois de encaminhado, o link antigo deixa de funcionar.

### Marca da organização (desde 10/12/2026, migração `0066_email_branding.sql`)

Cada organização pode pôr a sua marca nos e-mails que saem pelo DocID:

| Campo | Regra |
|---|---|
| `logoUrl` | Endereço público `http(s)` de uma imagem. Vai no topo do e-mail |
| `accentColor` | `#RRGGBB`. Usado no botão de acção |
| `footerNote` | Até 200 caracteres. Aparece no rodapé |

Os valores são validados na API e por um `CHECK` na base. Um valor inválido antigo (ex.: imagem que deixou de existir) não parte o e-mail: o template ignora a cor fora do formato e o logótipo que não seja `http(s)`. O worker carrega a marca dentro de `withTenant` e injecta-a no template no momento do envio, por isso uma alteração aplica-se também aos e-mails que já estão na fila.

### Verificação do domínio (desde 10/12/2026)

`POST /email/domain-check` lê o DNS público do domínio do remetente e devolve:

| Registo | O que procura |
|---|---|
| SPF | TXT no domínio que comece por `v=spf1` |
| DMARC | TXT em `_dmarc.<domínio>` com `v=DMARC1`; mostra a política `p=` |
| DKIM | TXT em `<selector>._domainkey.<domínio>`; testa os selectores mais usados (resend, sendgrid, s1, s2, google, default, mail, k1, selector1, selector2) |

É só leitura e não bloqueia envios; serve de guia ao administrador. Cada consulta tem 4 segundos de limite, o resultado não fica guardado e o botão está em Configurações › E-mail › "Verificar domínio". Limite: 10 pedidos por 10 minutos e organização.

### Preferências

O utilizador escolhe em Configurações › Notificações › "Avisos por e-mail" (separador visível a todos os utilizadores, não só aos administradores). Na API ficam em `notification_preferences`: `email: false` desliga tudo, e `email_<evento>: false` desliga um tipo (ex.: `email_approval_requested`). `password_changed` ignora as preferências. As chaves aceites estão em `NOTIFICATION_PREFERENCE_KEYS` (`auth.module.ts`); chaves desconhecidas são descartadas.

## 2. Arquitectura: fila transaccional em PostgreSQL (outbox)

```
pedido HTTP ─┐
             ├─ withTenant(tx) ── aprova/partilha ── INSERT email_logs (status=queued) ── COMMIT
             │
worker ──────┴─ email_outbox_claim()  (FOR UPDATE SKIP LOCKED, lease 120 s)
                  └─ por e-mail: withTenant(tenant_id) → carrega config + dados
                                 → render template → envia (fora da transacção)
                                 → sent | queued (+backoff) | failed | skipped
```

Porquê PostgreSQL e não Redis/BullMQ:
- **Atómico:** o e-mail entra na mesma transacção do evento. Se a aprovação fizer rollback, o e-mail desaparece também. Se fizer commit, o e-mail fica garantido.
- **Funciona sem Redis**, que no cPanel nem sempre está disponível. O projecto já tinha a regra de não pôr segredos no Redis.
- **Seguro com várias instâncias:** `SKIP LOCKED` impede que dois processos enviem o mesmo e-mail.
- **Sem duplicados:** índice único `(tenant_id, dedupe_key)`, por exemplo `approved:<approvalId>:<userId>`.

O worker arranca com a API (`startEmailWorker()` em `index.ts`), corre a cada `EMAIL_WORKER_INTERVAL_MS` (10 s por defeito) e é acordado logo após cada novo e-mail.

### Tentativas
- Falha temporária (rede, SMTP 4xx, HTTP 429/5xx): volta à fila com espera de 1 min, 5 min, 25 min, ~2 h e 6 h (máx. 5 tentativas).
- Falha definitiva (SMTP 5xx, HTTP 4xx, destinatário inválido): `failed` de imediato, com a mensagem em `last_error`.
- Processo morto a meio do envio: a lease expira e a linha volta a ser reclamada. Se já esgotou as tentativas, passa a `failed`.
- Sem configuração (`EMAIL_FALLBACK_MODE=block`) ou envio desactivado: `skipped`.
- Um admin pode repor na fila: `POST /email/logs/:id/retry`.

### Estado real de entrega (desde 10/12/2026, migração `0062_email_delivery_events.sql`)

O envio guarda o id do fornecedor em `message_id`. O fornecedor pode depois avisar o resultado:

| Estado | Significado | Resend | SendGrid |
|---|---|---|---|
| `delivered` | O servidor do destinatário aceitou a mensagem | `email.delivered` | `delivered` |
| `bounced` | Devolvido (endereço inválido, caixa cheia, recusa) | `email.bounced` | `bounce`, `dropped` |
| `complained` | Marcado como spam pelo destinatário | `email.complained` | `spamreport` |

O aviso chega em `POST /webhooks/email-events/resend` ou `/sendgrid`, com o segredo partilhado `EMAIL_PROVIDER_WEBHOOK_SECRET` no cabeçalho `x-docid-email-secret` (ou `?token=`, quando o fornecedor não deixa pôr cabeçalhos — nesse caso proteja os registos de acesso). A actualização corre na função `email_delivery_event` (`SECURITY DEFINER`, migração 0065), com a mesma ideia do `email_outbox_claim`: a API não ganha um pool com acesso a todos os tenants. Só aceita `delivered`, `bounced` e `complained`, e no máximo 500 eventos por lote. Sem esse segredo (mínimo 16 caracteres) o endpoint responde 503. O histórico em Configurações › E-mail mostra o estado. Um `delivered` atrasado não apaga um `bounced` nem um `complained`.

### Lista de bloqueio e cancelar subscrição (desde 10/12/2026, migração `0063_email_suppressions.sql`)

- Um `bounced` ou `complained` põe o endereço em `email_suppressions` (por tenant). O worker consulta a lista antes de enviar e regista `skipped` com `SUPPRESSED`, sem gastar uma tentativa de envio.
- Os administradores vêem e gerem a lista em Configurações › E-mail › Endereços bloqueados (`GET/POST/DELETE /email/suppressions`).
- Todos os e-mails levam os cabeçalhos `List-Unsubscribe` e `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058). O link é pessoal e assinado (`/email-links/unsubscribe`) e vale `EMAIL_UNSUBSCRIBE_TTL_DAYS` (90 dias por defeito). Os avisos obrigatórios e o e-mail de teste não levam estes cabeçalhos, porque não podem ser desligados.
- O botão "Deixar de receber" grava `email: false` em `notification_preferences`. Os avisos obrigatórios (`password_changed` e `license_alert`) continuam a sair, como manda a regra de segurança.

### Resumo diário (desde 10/12/2026, migração `0064_daily_digest_email.sql`)

Na verificação diária (08:00 UTC), cada pessoa com trabalho à espera recebe **um** e-mail com as aprovações pendentes e os pedidos de assinatura que já pode assinar (jobs/daily-digest.ts). Não sai e-mail a quem não tem nada. A dedupe `daily-digest:<dia>` garante um só e-mail por pessoa e por dia. Preferência: `email_daily_digest`.

### Quota de e-mails por plano (desde 10/12/2026, migração `0067_email_quota.sql`)

Cada plano tem `monthly_emails`: o número de e-mails que uma organização pode pedir por mês. O plano gratuito fica com **30**; nos outros planos a provedora define o valor no painel (Planos › E-mails por mês). Um valor vazio no painel significa **sem limite**.

- A quota conta todos os e-mails do mês em `email_logs`, incluindo os que falharam, porque mede o volume pedido. Os registos bloqueados por quota não contam.
- A verificação corre dentro da transacção do evento (`emailQuotaLeft`) e lê a quota **uma só vez por transacção**. Cada e-mail posto na fila baixa o valor lido; assim não há uma contagem por e-mail.
- Com a quota esgotada, o e-mail não entra na fila e fica registado como `skipped`, com o motivo `QUOTA_EXCEEDED: limite de e-mails do plano atingido`. Aparece no histórico em Configurações › E-mail, onde os administradores o podem reenviar.
- Os avisos obrigatórios (`password_changed` e `license_alert`) não contam para a quota e saem sempre.
- A quota repõe-se no primeiro dia do mês (UTC), como a dos identificadores.

### Alerta de taxa de falhas de entrega (desde 10/12/2026, migração `0068_delivery_alert_email.sql`)

Na verificação diária, o DocID mede os e-mails das últimas 24 horas de cada organização. Contam os que já têm resultado: `sent`, `delivered`, `bounced`, `complained` e `failed`. Quando há **5 falhas ou mais** e a taxa é **20% ou mais**, todos os administradores recebem um aviso (jobs/delivery-alerts.ts).

- "Falha" aqui é `failed`, `bounced` (devolvido) ou `complained` (marcado como spam).
- Volume pequeno não gera aviso: 4 falhas, mesmo a 100%, não chegam para o limiar.
- A dedupe `delivery-alert:<dia UTC>` garante um só aviso por organização e por dia.
- O e-mail diz quantos falharam, o total e a taxa, e pede para ver Configurações › E-mail.
- Preferência: `email_delivery_alert` (só aparece a administradores).

## 3. Modelo de dados (migração `0025_email_notifications.sql`)

**`tenant_email_settings`** (1 linha por tenant, PK = `tenant_id`): `provider` (`smtp` | `resend` | `sendgrid`), `from_email`, `from_name`, `reply_to`, `smtp_host`, `smtp_port`, `smtp_security` (`ssl` | `starttls` | `none`), `smtp_user`, `secret_encrypted`, `enabled`, `verified_at`, `last_test_at`, `last_test_error`, `updated_by`, datas.

**`email_logs`** (histórico e fila): `tenant_id`, `event_type`, `recipient_email`, `recipient_user_id`, `document_id`, `subject`, `template_data` (variáveis, nunca segredos nem links), `status` (`queued` | `sending` | `sent` | `failed` | `skipped`), `attempts`, `max_attempts`, `next_attempt_at`, `locked_until`, `provider`, `sender`, `message_id`, `last_error`, `dedupe_key`, `created_at`, `sent_at`.

## 4. Isolamento multi-tenant

1. **RLS com FORCE** nas duas tabelas (`tenant_id = app.current_tenant`).
2. O worker só vê a fila de todos os tenants dentro de `email_outbox_claim()` (SECURITY DEFINER), que liga e desliga o GUC `app.email_worker` na própria função. O processamento de cada e-mail corre em `withTenant(tenant_id do e-mail)`, por isso a configuração carregada é sempre a desse tenant.
3. **Encriptação ligada ao tenant:** AES-256-GCM com `EMAIL_SECRETS_KEY`, usando o `tenant_id` como dado autenticado (AAD). Um segredo copiado para a linha de outro tenant não desencripta.
4. A API nunca devolve o segredo, só `hasSecret: true/false`.

Verificado com PostgreSQL real (papel sem BYPASSRLS): com o contexto do tenant B, zero linhas do tenant A. O histórico, a configuração e o reenvio de B não vêem nem tocam em A.

## 5. Remetente e fallback

- Com configuração própria: `From: "<from_name>" <from_email>` pelo SMTP ou pela API do próprio tenant.
- Sem configuração e `EMAIL_FALLBACK_MODE=platform` (defeito): envia pelo `SMTP_*` da plataforma com `From: "<Organização> via DocID" <SMTP_FROM>`. O domínio é o da plataforma, por isso SPF e DKIM batem certo e o e-mail não cai no spam.
- `EMAIL_FALLBACK_MODE=block`: não envia e regista `skipped: NOT_CONFIGURED`.

## 6. Segurança

- **SSRF:** o host SMTP é escolhido pelo tenant. Só são aceites as portas 25, 465, 587 e 2525, e só endereços públicos (bloqueia 127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, IPv6 privado...). A ligação é feita ao IP já validado, com SNI para o nome original, o que evita DNS rebinding. `EMAIL_ALLOW_PRIVATE_SMTP=true` só em desenvolvimento.
- **Templates:** todas as variáveis passam por escape HTML, links só `http(s)` e assunto sem quebras de linha (evita injecção de cabeçalhos).
- **Links de assinatura:** token HMAC com etiqueta de domínio própria (`docid:email-signature-link:v1`), por isso um token de download não serve para assinar. Liga tenant, pedido e assinante; limite de 30 leituras e 20 submissões por minuto e IP. Cada submissão volta a confirmar a conta, o estado do pedido e a ordem dos assinantes.
- **Links de download:** token HMAC (`EMAIL_LINK_SECRET`, ou derivado do `JWT_SECRET`) que liga tenant, documento e destinatário, válido `EMAIL_LINK_TTL_HOURS` (72 h). O token é gerado só no envio e nunca é guardado na BD. Em `GET /email-links/download` o servidor volta a confirmar que o utilizador está activo e tem acesso (partilha revogada = link morto), regista `DOWNLOAD_EMAIL_LINK` na auditoria e aplica um limite de 30 pedidos/min por IP.
  - Limite assumido: quem tiver acesso à caixa de correio do destinatário consegue descarregar o ficheiro durante o prazo. Para documentos sensíveis, reduzir `EMAIL_LINK_TTL_HOURS`.
- No e-mail de partilha, o PDF do documento pode ir **em anexo**, se for PDF e não ultrapassar `EMAIL_ATTACHMENT_MAX_BYTES` (5 MB por defeito). O acesso por link assinado continua a ser revogável; o anexo é uma cópia estática e não substitui o link. Documentos que não sejam PDF ou que sejam demasiado grandes chegam só com o link.

## 7. Endpoints (só `ORG_ADMIN`, sempre do próprio tenant)

| Método | Rota | Função |
|---|---|---|
| GET | `/email/settings` | Configuração actual (sem segredo), modo de fallback |
| PUT | `/email/settings` | Guardar (o segredo é opcional; omitir mantém o actual; mudar de fornecedor exige um novo) |
| POST | `/email/settings/quick` | `{ "email", "password" }`: configuração rápida. Descobre o servidor, confirma o login, guarda e envia um teste ao administrador (5 tentativas / 10 min) |
| DELETE | `/email/settings` | Remover (volta ao fallback) |
| GET | `/email/suppressions` | Endereços bloqueados da organização |
| POST | `/email/suppressions` | `{ "email", "detail"? }` bloqueia um endereço à mão |
| DELETE | `/email/suppressions/:id` | Retira um endereço da lista |
| POST | `/email/domain-check` | `{ "domain"? }`: verifica SPF, DKIM e DMARC (10 pedidos / 10 min) |
| POST | `/email/settings/test` | `{ "to": "..." }` envia logo um e-mail de teste e marca `verified_at` se correr bem (5 testes / 10 min) |
| GET | `/email/logs?status=&eventType=&page=&limit=` | Histórico (sem `template_data`) |
| POST | `/email/logs/:id/retry` | Repor na fila um e-mail `failed`/`skipped` |
| POST | `/webhooks/email-events/resend` | Público, avisos de entrega do Resend (segredo partilhado) |
| POST | `/webhooks/email-events/sendgrid` | Público, avisos de entrega do SendGrid (segredo partilhado) |
| GET | `/email-links/unsubscribe?token=` | Público, página para cancelar a subscrição |
| POST | `/email-links/unsubscribe` | Público, cancela com um clique (RFC 8058) |
| GET | `/email-links/download?token=` | Público, link assinado dos e-mails |
| GET | `/email-links/sign?token=` | Público, formulário para assinar ou recusar um pedido |
| POST | `/email-links/sign` | Público, regista a assinatura escrita ou a recusa |
| GET | `/email-links/approval?token=` | Público, formulário para aprovar ou recusar um pedido |
| POST | `/email-links/approval` | Público, decide o pedido com observações |

Exemplo SMTP:
```json
PUT /email/settings
{ "provider": "smtp", "fromEmail": "notificacoes@empresaA.com", "fromName": "Empresa A",
  "smtpHost": "smtp.empresaA.com", "smtpPort": 587, "smtpSecurity": "starttls",
  "smtpUser": "notificacoes@empresaA.com", "secret": "<password>" }
```

### Configuração rápida (desde 27/11/2026)

No desktop, Configurações › E-mail pede só **e-mail + palavra-passe** e um botão "Ligar e testar". O resto fica em "Configuração manual (avançado)".

`services/email/smtp-autodetect.ts`:
1. Lê o MX do domínio. Google → `smtp.gmail.com:465` (SSL); Microsoft → `smtp.office365.com:587` (STARTTLS); Zoho → `smtp.zoho.com:465`.
2. Se o fornecedor não for conhecido (alojamento próprio, cPanel), experimenta por ordem `mail.<domínio>` e `smtp.<domínio>` (465 SSL, depois 587 STARTTLS) e o próprio MX.
3. Cada candidato passa pela protecção SSRF (`resolveSafeSmtpHost`) e é validado com um login real (`transporter.verify()`), sem enviar nada.
4. **Pára na primeira recusa de login** (`EAUTH`/535): o servidor certo respondeu e a palavra-passe está errada. Assim evita mais tentativas e bloqueios da conta. Para Google e Microsoft a resposta inclui a dica (palavra-passe de aplicação, envio autenticado activo).
5. Se funcionar, guarda como SMTP (remetente = o e-mail, nome = a organização, palavra-passe encriptada) e envia um e-mail de teste para o administrador. A configuração fica verificada.

As mensagens não incluem o nome do servidor, siglas nem números: o desktop troca textos "técnicos" por uma mensagem genérica (`mapError`).

### Fornecedores
- **Resend:** `{ "provider": "resend", "fromEmail": "notificacoes@empresaA.com", "secret": "re_..." }`. O domínio tem de estar verificado no painel da Resend (registos DNS SPF/DKIM).
- **SendGrid:** `{ "provider": "sendgrid", ..., "secret": "SG...." }`, com Domain Authentication feita no SendGrid.
- **Amazon SES:** usar `provider: "smtp"` com o endpoint SMTP da região (`email-smtp.<região>.amazonaws.com`, porta 587, `starttls`) e as credenciais SMTP do SES. O domínio tem de estar verificado no SES.
- Em todos os casos, carregar em "Testar" (`POST /email/settings/test`) depois de guardar.

## 8. Variáveis de ambiente

`EMAIL_SECRETS_KEY` (**obrigatória** para guardar credenciais: `openssl rand -base64 32`; guardar fora da BD), `EMAIL_PROVIDER_WEBHOOK_SECRET`, `EMAIL_UNSUBSCRIBE_TTL_DAYS`, `EMAIL_LINK_SECRET`, `EMAIL_LINK_TTL_HOURS`, `EMAIL_ATTACHMENT_MAX_BYTES` (tamanho máximo do PDF em anexo, 5 MB por defeito), `PUBLIC_API_URL`, `EMAIL_FALLBACK_MODE`, `EMAIL_NOTIFICATIONS_ENABLED`, `EMAIL_WORKER_ENABLED`, `EMAIL_WORKER_INTERVAL_MS`, `EMAIL_TIMEZONE`, `EMAIL_ALLOW_PRIVATE_SMTP` (só dev) e `SMTP_*` da plataforma. Ver `apps/api/.env.example`.

Perder a `EMAIL_SECRETS_KEY` não afecta mais nada, mas cada tenant tem de voltar a introduzir a password ou a chave de e-mail.

## 9. Ficheiros

- `src/db/migrations/0025_email_notifications.sql`, tabelas em `src/db/schema.ts` (o ficheiro `0022_email_notifications.sql` é uma cópia de referência fora do journal)
- `src/lib/secret-box.ts` (encriptação), `src/lib/signed-link.ts` (links), `src/lib/smtp-guard.ts` (SSRF)
- `src/services/email/templates.ts` (2 templates de documento, o aviso genérico `renderAttention` e o teste), `transport.ts` (SMTP/Resend/SendGrid), `tenant-email.service.ts` (config, fallback, fila, handlers)
- `src/jobs/email-worker.ts` (worker), `src/modules/email.module.ts` (endpoints)
- Gatilhos: `src/modules/approvals.module.ts`, `src/modules/documents.module.ts`, `src/modules/users.module.ts`, `src/modules/devices.module.ts`, `src/modules/identifiers.module.ts`, `src/services/auth.service.ts`

## 10. Testes

- `src/__tests__/email-notifications.test.ts`: 28 testes unitários (encriptação/AAD, links de download, de assinatura e de aprovação, SSRF, escape nos templates, aviso genérico, política de tentativas, preferências). Incluído no CI.
- `src/__tests__/email-domain-check.test.ts`: SPF, DMARC e DKIM com um resolver de DNS falso (inclui TXT em pedaços e domínio sem registos). Incluído no CI.
- `src/__tests__/email-provider-events.test.ts`: mapeamento dos eventos do Resend e do SendGrid, protecção do webhook (503 sem segredo, 401 com segredo errado, eventos ignorados) e actualização real na base, com bloqueio do endereço e `delivered` atrasado recusado. Incluído no CI.
- `src/__tests__/attention-emails.integration.test.ts`: com PostgreSQL real, destinatários de cada aviso (administradores, excepto o autor), preferências, aviso de password obrigatório e dedupe.
- `src/__tests__/phase3-4.integration.test.ts`: os fluxos de partilha, pedido de acesso e recusa correm com os novos avisos na mesma transacção.
- Teste ponta-a-ponta feito em 23/11/2026 com PostgreSQL 17 real, papel sem BYPASSRLS, e dois servidores SMTP de teste: **25/25 verificações**. Cobre a configuração e a encriptação na BD, o e-mail de teste pelo SMTP do tenant (com as credenciais dele), a partilha com e-mail e um link que descarrega, o link adulterado recusado, a partilha pendente sem e-mail, a aprovação com aprovador, data/hora e observações, os membros do sector a receber depois da aprovação, a ausência de duplicados, o 451 a voltar à fila, o 550 a ficar `failed`, o fallback da plataforma para o tenant sem configuração, e o isolamento entre tenants (histórico, configuração, reenvio e RLS directo na BD).

## 11. Próximos passos

1. ~~UI no desktop~~ — feito (`920f82c`): Configurações › E-mail com a configuração, botão "Testar" e histórico com "Reenviar".
2. Opção, por evento, de destinatários extra definidos pela organização (lista de interessados).
3. Métricas e alertas: número de `failed` por tenant e por dia.
4. Limpeza periódica de `email_logs` com mais de N meses (retenção).
5. Logótipo e cor da organização nos templates.
