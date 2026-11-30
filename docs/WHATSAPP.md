# Avisos por WhatsApp

Estrutura pronta e **desligada** até haver credenciais da Meta. Sem `WHATSAPP_ENABLED=true`,
token e número, nada entra na fila, o worker não arranca e o perfil do desktop não mostra a
secção. Código: `apps/api/src/services/whatsapp.service.ts`, `jobs/whatsapp-worker.ts`,
`modules/whatsapp.module.ts`; migração 0043.

## O que faz

- **Perfil → WhatsApp** (desktop): a pessoa escreve o número (Angola por omissão: `923 456 789`),
  aceita receber avisos e confirma com um código de 6 algarismos enviado por WhatsApp (válido
  10 minutos, 5 tentativas, 3 pedidos por 10 minutos). Pode escolher quais avisos recebe e
  deixar de receber a qualquer momento.
- **Avisos** (além do e-mail, a quem confirmou o número):

  | Aviso | Quem recebe | Modelo |
  |---|---|---|
  | Documento a expirar (30 dias, 7 dias, expirou) | quem criou, quem carregou, supervisor do sector | `docid_documento_a_expirar` |
  | Aprovação pendente (partilha para fora do sector) | o supervisor | `docid_aprovacao_pendente` |
  | Licença a terminar / tolerância / só consulta | os administradores | `docid_licenca` |

- **"PARAR"** (ou STOP, SAIR, CANCELAR) em resposta a qualquer mensagem retira o
  consentimento em todas as contas com esse número.
- **Fila** `whatsapp_messages` (RLS por organização, como `email_logs`): o worker reclama lotes,
  envia, e falhas temporárias voltam à fila com espera exponencial (1 min, 5 min, 25 min…);
  erros definitivos da Meta (número inválido, modelo inexistente…) ficam `failed`.
- **Webhook** `https://didall.milvendas.ao/webhooks/whatsapp`: estados `sent → delivered → read`
  (nunca recuam) ou `failed`, e as respostas "PARAR". Assinatura `X-Hub-Signature-256`
  obrigatória.

## Activar (quando a conta for aprovada)

1. **Meta Business**: empresa verificada no Gestor de Negócios, app do tipo "Business" em
   developers.facebook.com com o produto **WhatsApp**, e o número do DocID registado (não pode
   estar a ser usado na app WhatsApp normal).
2. **Token permanente**: Definições do negócio → Utilizadores do sistema → novo utilizador
   de sistema (administrador) → gerar token para a app com as permissões
   `whatsapp_business_messaging` e `whatsapp_business_management`, **sem expiração**.
3. **Modelos de mensagem** (Gestor do WhatsApp → Modelos), língua **Português (Portugal)**
   (`pt_PT`), com estes nomes e textos (os `{{n}}` são parâmetros):

   | Nome | Categoria | Texto |
   |---|---|---|
   | `docid_codigo` | Autenticação (botão "Copiar código") | gerado pela Meta: "*{{1}}* é o seu código de verificação." |
   | `docid_documento_a_expirar` | Utilidade | Olá {{1}}, o documento {{2}} ({{3}}) {{4}}. Abra o DocID para o renovar ou actualizar a validade. |
   | `docid_aprovacao_pendente` | Utilidade | Olá {{1}}, {{2}} pede a sua aprovação para o documento {{3}}. Abra o DocID para decidir. |
   | `docid_licenca` | Utilidade | Olá {{1}}, a licença do DocID da {{2}} {{3}}. Contacte a Mil Vendas para renovar. |

   Exemplos para a revisão: {{4}} = "expira daqui a 7 dias (07/12/2026)"; {{3}} da licença =
   "termina a 08/12/2026". A aprovação demora de minutos a 1–2 dias.
4. **Webhook** (app → WhatsApp → Configuração): URL `https://didall.milvendas.ao/webhooks/whatsapp`,
   token de verificação = `WHATSAPP_VERIFY_TOKEN`; subscrever o campo `messages`.
5. **Servidor** (`.env` de produção; não passar os valores pela conversa, usar o método do
   ficheiro local):
   ```
   WHATSAPP_ENABLED=true
   WHATSAPP_TOKEN=<token permanente do utilizador de sistema>
   WHATSAPP_PHONE_NUMBER_ID=<Phone number ID, não o número>
   WHATSAPP_APP_SECRET=<App secret: Definições da app → Básico>
   WHATSAPP_VERIFY_TOKEN=<texto aleatório, igual ao do passo 4>
   # opcionais: WHATSAPP_API_VERSION=v21.0, WHATSAPP_TEMPLATE_LANGUAGE=pt_PT
   ```
   e reiniciar a API (`/bin/bash run.sh`).
6. **Testar**: no desktop, Perfil → WhatsApp → número → código; depois um aviso real (por
   exemplo, uma validade a 7 dias e esperar pela verificação das 08:00 UTC).

## Custos e regras da Meta

- A Meta cobra por mensagem de modelo entregue (preços por país e categoria; os de
  autenticação e utilidade são os mais baratos). Ver a tabela de preços da Meta antes de ligar.
- Só modelos aprovados; sem consentimento ou com muitas denúncias a Meta baixa a qualidade do
  número e pode limitá-lo. Por isso: consentimento explícito, código de confirmação e "PARAR".

## Testes

`apps/api/src/__tests__/whatsapp.test.ts`, contra uma Graph API falsa: números, código e
tentativas, só para quem confirmou, primeiro nome, sem duplicados, preferências, falhas
definitivas e temporárias, assinatura do webhook, estados que não recuam, "PARAR".
