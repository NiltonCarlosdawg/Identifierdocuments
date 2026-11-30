# QR de autenticidade

Plano 2027, Fase 1. Desenho técnico completo: documento "DocID — QR de autenticidade: desenho
técnico" (29/11/2026). Este ficheiro descreve o que está no código e como operar as chaves.

## Formato

```
texto do QR = "DID1:" + base45( zlib( COSE_Sign1( CBOR(campos) ) ) )
endereço    = <QR_VERIFY_BASE_URL>#<texto do QR, com "%" → "%25" e espaço → "%20">
```

O desenho é o do certificado digital COVID da UE: assinatura COSE_Sign1 com ES256 (ECDSA P-256),
chave identificada pelo `kid` (os 8 primeiros bytes do SHA-256 da chave pública), compressão zlib
e base45. Os dados vão depois do `#`, por isso não chegam ao servidor nos pedidos da página.

| Chave CBOR | Campo |
|---|---|
| 1 | Identificador (`VL-FAT-2026-1129-007`) |
| 2 | 8 primeiros bytes do UUID da organização |
| 3 | Nome da organização |
| 4 | Categoria |
| 5 | Data de emissão do documento (dias desde 1970) |
| 6 | Momento em que o QR foi emitido (segundos desde 1970) |
| 7 | Título visível (opcional, por categoria) |

Tamanho medido: 247 caracteres de dados sem título. A biblioteca do desktop (`qrcode`) usa o modo
de bytes no endereço e o alfanumérico nos dados: o QR fica na versão 10 (57 × 57 módulos) e lê-se
numa imagem de 120 px (cerca de 2,5 cm a baixa resolução).

## Emitir (semana 2)

- `POST /identifiers/:identifier/qr` devolve o QR do identificador e emite-o na primeira vez. Quem
  pode ver o identificador pode obter o QR (mesmas regras de `GET /identifiers/:identifier`).
  Um identificador cancelado ou revogado é recusado (409), e sem chave a resposta é 503 `QR_DISABLED`.
- `POST /identifiers/:identifier/qr/reissue` só para o administrador: cria outro QR. O anterior
  continua válido, porque pode já estar impresso.
- Cada QR fica em `identifier_qr_issues` (migração 0038), com o SHA-256 da assinatura, e a
  auditoria regista `QR_ISSUED` ou `QR_REISSUED`.
- Desktop: secção "QR de autenticidade" nos detalhes do identificador e no painel do documento,
  com Imprimir etiqueta (3 cm), PNG, SVG, Copiar ligação e Reemitir (administrador). A imagem é
  desenhada no desktop, por isso a API não tem dependências novas. Um identificador emitido sem
  rede recebe o QR quando a app volta a ter rede: a chave nunca sai do servidor.

Código: `src/lib/base45.ts`, `src/lib/cbor.ts`, `src/lib/cose.ts` (sem dependências externas),
`src/services/qr.service.ts`. Testes: `qr-primitives.test.ts` (RFC 9285 e um QR real da UE, cuja
assinatura verifica com o certificado oficial de teste; vector em
`src/__tests__/fixtures/dgc/`, Apache 2.0) e `qr-service.test.ts`.

## Chaves

Uma chave da plataforma assina todos os QR. A privada fica só no servidor, num ficheiro
encriptado; as públicas ficam na tabela `signing_keys` e em `GET /public/keys`, que os
verificadores guardam para verificar sem rede.

| Variável no `.env` | Para quê |
|---|---|
| `QR_SIGNING_KEY_FILE` | Ficheiro da chave privada (por omissão `./keys/qr-signing.pem`, modo 600) |
| `QR_SIGNING_KEY_PASSPHRASE` | Palavra-passe que encripta esse ficheiro (20+ caracteres) |
| `QR_VERIFY_BASE_URL` | Endereço da página de verificação que o QR leva. **Não pode mudar depois do primeiro QR impresso.** |

A chave privada vai também nas cópias de segurança encriptadas: o `scripts/backup.sh` inclui a
pasta `keys/` e o `.env` com a palavra-passe.

### Criar a primeira chave

```bash
cd /mnt/homer2/milvendas/didall.milvendas.ao
set -a; . ./.env; set +a
node scripts/qr-keygen.mjs
bash run.sh   # ou "Reiniciar API" no painel: a API publica a chave em signing_keys ao arrancar
```

### Rodar (uma vez por ano)

```bash
node scripts/qr-keygen.mjs --rotate   # guarda a actual como .retired-<data> e cria outra
```

Ao arrancar, a API publica a nova e marca as anteriores como reformadas: deixam de assinar, mas
continuam a verificar os QR já impressos. Nunca se apagam linhas de `signing_keys`.

### Chave comprometida

1. Marcar a chave: `UPDATE signing_keys SET compromised_at = now(), compromised_note = '<o que aconteceu>' WHERE kid = '<kid>';`
2. Rodar a chave (acima) e reiniciar a API.
3. Com rede, um QR dessa chave só aparece como "válido, reemitir recomendado" se o SHA-256 da sua
   assinatura estiver registado na base de dados (semana 2); os outros aparecem como assinatura
   inválida. Sem rede, os verificadores mostram "não confirmado: chave comprometida".
4. Reemitir os QR afectados a partir do desktop (semana 2) e avisar as organizações.

A data que vai dentro do QR não serve para separar os verdadeiros dos falsos: quem tiver a chave
também a pode falsificar. É o registo na base de dados que decide.

## Verificar (semana 3)

- Página pública `docid.milvendas.ao/v` (site, `apps/landing/v/index.html` e `src/verify/`). Lê o
  QR do endereço, pergunta o estado à API e deixa comparar um ficheiro: o SHA-256 é calculado no
  navegador e o ficheiro nunca é enviado. Volta a verificar quando o fragmento muda (outro QR
  lido com a página aberta).
- **O endereço codifica o "%" e o espaço do base45** (`qrUrl`). Em bruto, o navegador trocava o
  espaço por "%20" e deixava o "%", e a página não conseguia recuperar o texto. Encontrado no
  teste de ponta a ponta; `qr-service.test.ts` simula o navegador.
- `POST /public/verify` `{ qr, fileSha256? }`: sem autenticação, 30 por minuto por IP. Exige o QR
  assinado inteiro (nunca só o identificador), e o QR tem de estar em `identifier_qr_issues`: uma
  assinatura válida fora do registo (chave roubada) é inválida. Responde só o estado, a
  organização, o tipo, as datas e a versão; nunca ficheiros, utilizadores ou sectores.
- Estados: `valid`, `no_document`, `superseded`, `revoked` (também os cancelados), `invalid`.
- `GET /public/revocations`: SHA-256 dos identificadores revogados com QR, para verificar sem rede.
- Lê com o GUC `app.qr_verify` (políticas só de leitura da migração 0039). Cada verificação conta
  em `qr_verification_counts`, por documento e por dia, sem IP.
- `document_versions.sha256` passa a ser gravado em cada envio; os ficheiros anteriores são
  calculados no arranque da API (`backfillVersionHashes`).
- `POST /identifiers/:identifier/revoke` `{ reason, reasonPublic? }` e
  `POST /identifiers/:identifier/supersede` `{ by }`: só o administrador, auditados (`REVOKE`,
  `SUPERSEDE`), a revogação avisa os outros administradores por e-mail e é permitida mesmo com a
  licença em só consulta. No desktop: Revogar e Indicar substituto na secção do QR.

## Desktop: carimbo e verificação sem rede (semana 4)

- **Carimbo opcional nos PDF** (Documentos → Anexar, "Carimbar o QR de autenticidade nos PDF",
  desligado por omissão). Só no documento principal: o QR (2,5 cm) vai para o canto inferior
  direito da página 1, com o identificador e "Verificar em docid.milvendas.ao/v", sobre um fundo
  branco (`shared/pdfStamp.ts`, pdf-lib). O ficheiro registado, e o SHA-256 que a página compara,
  é o PDF carimbado. Precisa de rede: o QR é assinado no servidor. No desktop o PDF é lido pelo
  comando nativo `read_local_document` (PDF, PNG ou JPEG confirmados pelos primeiros bytes, até 50 MB).
- **Verificar QR** (menu lateral): colar a ligação ou o texto, ou escolher uma imagem ou um PDF
  (jsQR; o PDF é desenhado pelo pdf.js a 3× e 5×). A assinatura confere-se sempre no aparelho
  (`packages/qr-verify`, WebCrypto, sem dependências); com rede junta o estado actual de
  `POST /public/verify`. As chaves e os revogados ficam guardados no aparelho e actualizam-se no
  arranque e antes de cada verificação.
- Sem rede: "Assinatura válida (sem rede)" com a data da lista de revogados; substituições e a
  versão actual só com rede. Chave comprometida ou desconhecida: pede rede.
- `packages/qr-verify` é o mesmo código do verificador no telemóvel (semana 6, abaixo).
  `qr-offline-interop.test.ts` confirma que aceita os QR que a API emite e recusa os mesmos casos.

## Reforço (semana 5)

- **Falhas contadas** por dia e motivo em `qr_verify_failures` (migração 0045): `malformed`,
  `bad_signature`, `unknown_key`, `not_registered`, `identifier_mismatch`
  (`services/qr-security.service.ts`).
- **Chave roubada**: um QR com assinatura válida de uma chave nossa que não está em
  `identifier_qr_issues` só pode vir de quem tem a chave privada. Alerta **urgente** imediato
  (no máximo um por hora e por chave), com o `kid` e o identificador que o QR diz ter. Seguir
  "Chave comprometida" acima.
- **Tentativas de falsificação**: ao chegar a `QR_FORGERY_ALERT_THRESHOLD` assinaturas inválidas
  num dia (50 por omissão), um alerta.
- Os alertas da API são ficheiros em `MONITOR_DIR/api-alerts/` que o `scripts/monitor.sh` entrega
  pelos canais da monitorização (Telegram, ntfy, e-mail) na volta seguinte; em manutenção
  ficam à espera.
- **Sem rede**, o verificador avisa quando a lista de revogados guardada tem mais de 7 dias
  (`revocationsStale` em `packages/qr-verify`): um documento revogado depois disso pareceria
  válido.
- **CSP completa** em `/v/` (`apps/landing/public/v/.htaccess`): só scripts do site, só fala com
  `didall.milvendas.ao`, `Referrer-Policy: no-referrer`. Testada no Chromium sem violações.

## Telemóvel, sem rede (semana 6)

A página `docid.milvendas.ao/v` passa a ser uma aplicação web instalável (PWA):

- **Ler o QR na página**: "Ler QR com a câmara" (BarcodeDetector no Android/Chrome, jsQR nos
  outros, incluindo o iPhone). A imagem da câmara não sai do aparelho. A página tem
  `Permissions-Policy: camera=(self)`; o resto do site continua sem câmara.
- **Sem rede depois da primeira visita**: o service worker `/v-sw.js` (gerado no build por
  `apps/landing/verify-pwa.ts`, com a lista exacta dos ficheiros) guarda a página. Está na raiz
  com âmbito `/v` para apanhar o endereço impresso no QR (`/v#…`, sem barra); um âmbito `/v/`
  não o apanhava sem rede.
- **Verificação**: com rede, `POST /public/verify` como antes. Sem rede (ou a API não responde),
  a assinatura confere-se no telemóvel com as chaves e a lista de revogados guardadas
  (`src/verify/offline.ts`, actualizadas sempre que a página abre com rede), com aviso se a lista
  tiver mais de 7 dias. Sem rede não se vê a substituição nem a versão actual.
- **Instalar**: botão "Instalar no telemóvel" no Android (quando o Chrome o oferece); no iPhone,
  Partilhar → Adicionar ao ecrã principal. Manifesto em `/v/manifest.webmanifest`.
- Teste: `e2e/landing-verify-offline.spec.ts` (com rede, sem rede pelo endereço exacto do QR,
  QR alterado sem rede, manifesto e service worker).

## Activar em produção

1. Gerar `QR_SIGNING_KEY_PASSPHRASE` no `.env` do servidor (20+ caracteres).
2. `node scripts/qr-keygen.mjs` e reiniciar a API.
3. Confirmar: `GET /public/keys` devolve a chave; um QR emitido no desktop abre
   `docid.milvendas.ao/v` com "Documento válido".
