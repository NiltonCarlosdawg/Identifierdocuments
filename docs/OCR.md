# OCR dos documentos digitalizados

O texto dos PDF digitalizados e das imagens é lido **no desktop**, em português e sem rede
(Tesseract 5 em WebAssembly, `tesseract.js`). Os ficheiros nunca saem da organização para o OCR.
O servidor (cPanel) não faz OCR: não tem CPU nem memória para isso.

## O que fica guardado

`document_versions` (migração 0040):

| Coluna | |
|---|---|
| `content_text` | texto completo, até 100 000 caracteres |
| `text_source` | `extracted` (a API leu: PDF com texto, DOCX, TXT), `ocr` (o desktop leu), `none` (digitalizado à espera de OCR), `NULL` (enviado antes da 0040) |
| `ocr_claimed_at` | um computador está a ler o ficheiro (reserva de 15 minutos) |
| `content_tsv` | gerada: palavras em minúsculas e sem acentos, com índice GIN, para a pesquisa |

- Ao receber um ficheiro, a API extrai o texto (`extractDocumentText`). Menos de 30 caracteres
  visíveis num PDF ou numa imagem → `none`. Os anexos também ficam com texto.
- No arranque, a API preenche os ficheiros antigos (`backfillVersionText`, 200 por organização de
  cada vez): extrai o texto ou marca-os para OCR.
- O `unaccent` não está instalado no PostgreSQL do cPanel: `content_tsv` tira os acentos com
  `translate`, que é IMMUTABLE e pode ir numa coluna gerada.

## Desktop

- `src/shared/ocr.ts`: um worker para a app inteira, desligado ao fim de um minuto sem uso. Num
  PDF usa o texto das páginas que o têm e faz OCR das outras (até 15 páginas, a ~220 ppp).
- Os ficheiros do Tesseract (worker, motor com e sem SIMD, modelo `por` best_int de 1,4 MB) vêm
  dentro da app: `ocr-assets.ts` serve-os em `/ocr/` e copia-os para `dist/ocr/`. A CSP tem
  `'wasm-unsafe-eval'` (compilar WebAssembly; não permite `eval` de JavaScript).
- **Ao anexar** um digitalizado, o OCR alimenta a sugestão de categoria (antes, um scan não tinha
  texto e a IA não sugeria nada).
- **Em segundo plano** (`infrastructure/ocr/ocrSweeper.ts`): de 5 em 5 minutos, ao voltar a rede e
  logo depois de um envio, reserva até 3 documentos (`POST /documents/ocr/claim`), descarrega,
  lê e devolve o texto (`PUT /documents/ocr/:versionId`). Um de cada vez; ficheiros acima de
  25 MB ficam de fora. O texto lido ao anexar fica em memória (por SHA-256) e não é lido duas vezes.
- Configurações → Pastas Vigiadas → "Ler o texto dos documentos digitalizados (OCR)": ligado por
  omissão, por computador.
- Estes pedidos nunca vão para a fila sem rede (`NEVER_QUEUE` em `HttpApiClient`), tal como
  `POST /public/verify`.

## Regras da API

- Reservar: só documentos que o utilizador pode abrir (as regras da lista de documentos), e cada
  um só para um computador (a condição repete-se no `UPDATE`).
- Guardar: só quem pode abrir o documento, nunca por cima de texto `extracted` (409), auditado
  (`OCR_TEXT`). Se o identificador aparecer no texto lido, fica o excerto em `extracted_text`.
  Texto vazio = o OCR não encontrou nada; não volta a ser pedido.

## Pesquisa

`GET /documents?q=` procura cada palavra nos dados do documento (nome, identificador, pessoa…)
**ou** no texto, por prefixo ("factur" encontra "facturação"), sem acentos. Todas as palavras têm
de aparecer. A resposta marca `matchedInText` e a lista mostra "no texto".

## Testes

- `apps/api/src/__tests__/document-text.test.ts`: reservar, permissões, guardar, pesquisa, backfill.
- `e2e/ocr.spec.ts`: um PNG com texto desenhado, enviado sem texto, é lido pela app e encontrado
  na pesquisa (o Tesseract corre de verdade no Chromium).
