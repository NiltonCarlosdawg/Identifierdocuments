# Versão web do DocID

Plano 2027, Fase 2. A versão web é a mesma interface da app desktop (`apps/desktop`), compilada com
`VITE_PLATFORM=web` e publicada em **https://app.docid.milvendas.ao** (decidido a 01/12/2026). Funciona só
online e fala com a mesma API (`https://didall.milvendas.ao`).

## O que muda em relação ao desktop

| Funcionalidade | Desktop | Web |
|---|---|---|
| Identificadores, documentos, aprovações, assistente, Verificar QR, administração | Sim | Sim |
| Anexar documentos | Fila no computador (funciona sem rede) | Envio direto (`FormData`), só com rede |
| Leitura de digitalizações (OCR) | Tesseract no computador | Tesseract no navegador (o mesmo `tesseract.js`) |
| Digitalizar (scanner), impressora | Sim | Não aparece; `/digitalizar` volta ao início |
| Pastas vigiadas | Sim | Não aparece; o OCR fica em Configurações → Leitura de digitalizações |
| Fila de sincronização, gerar identificadores sem rede | Sim | Não aparece |
| Endereço do servidor, atualizações da app (Configurações → Avançado) | Sim | Não aparece |
| Notificações do sistema operativo | Sim | Só as da app (sino) |

## Dispositivos e sessões (decidido a 01/12/2026)

A versão web **conta como dispositivo**. Um dispositivo web é **um navegador + o utilizador que entrou**:

- cada navegador guarda um id aleatório (`docid.webClientId`, em `shared/webDevice.ts`) e envia-o no login
  com um nome legível ("Chrome · Windows");
- a API regista o dispositivo (`kind = "web"`, migração 0046) ou reaproveita-o, e o token da sessão leva o
  id do dispositivo (claim `did`);
- no mesmo computador, a app desktop e o navegador são dispositivos diferentes; no mesmo navegador, duas
  pessoas são duas sessões (dois dispositivos);
- em Configurações → Dispositivos aparecem com um ícone de navegador e "Este navegador" no atual. Para um
  dispositivo web, "Terminar sessão" (= desativar) corta logo os tokens dessa sessão (middleware e
  `/auth/refresh`), sem tocar nas outras sessões da pessoa nem na app desktop;
- um novo login com palavra-passe no mesmo navegador reativa o dispositivo; os tokens antigos continuam sem
  valer (`devices.tokens_valid_after`).

A sessão continua guardada no navegador (`localStorage`), como na build de browser, com a CSP do
`.htaccess` a reduzir o risco de XSS.

## Ecrãs pequenos

- Abaixo de 1024 px o menu lateral passa a gaveta (☰ ou "Mais"), que fecha ao navegar, com Esc ou fora dela.
- No telemóvel (abaixo de 768 px): barra de baixo com Documentos, Identificadores, Verificar e Mais; o
  logotipo do cabeçalho leva ao início; a pesquisa abre por baixo do cabeçalho.
- As janelas abrem como folha a partir do fundo; os campos têm 16 px (o iPhone não amplia a página); os
  separadores deslizam na horizontal; as tabelas deslizam dentro do painel.
- Vale também para a app desktop numa janela estreita.

A escolha é feita na compilação (`shared/platform.ts`, `IS_WEB`) e não pelo Tauri em execução: a build
de browser usada nos testes e2e do desktop continua igual ao desktop.

## Compilar

```bash
cd apps/desktop
bun run build:web          # produção: API em https://didall.milvendas.ao → dist-web/
bun run build:web:local    # API local em http://127.0.0.1:3002
```

`build:web` usa `--base=/` (o desktop usa caminhos relativos, que partiam os endereços diretos como
`/utilizadores/123`) e copia `web/.htaccess` para `dist-web/`. O `.htaccess`:

- força HTTPS e manda todas as rotas da app para o `index.html`;
- aplica a mesma política de conteúdo (CSP) do desktop, mais as fontes, a API de produção e os
  workers do OCR e do PDF;
- define HSTS, `nosniff`, `Referrer-Policy` e `Permissions-Policy`;
- não guarda o `index.html` em cache e guarda os ficheiros com hash durante um ano.

## Testes

- `bun run test:e2e:web` (`playwright.web.config.ts`, `e2e/web-version.spec.ts`): login, menu sem as
  funções do computador, Configurações, "Este navegador" nos dispositivos, endereços diretos, pesquisa e o
  telemóvel (barra de baixo, gaveta, sem deslize horizontal).
- API: `web-devices.integration.test.ts` (registo, reaproveitamento, sessões distintas, terminar sessão). Construir antes com
  `bun run build:web`; a API de teste na porta 3002 (como no CI).
- O CI compila a versão web e corre este teste.

## Publicar (passos manuais, uma vez)

1. **cPanel → Domínios → criar `app.docid.milvendas.ao`**, com a raiz em
   `/mnt/homer2/milvendas/app.docid.milvendas.ao` (o caminho que o `deploy.yml` usa).
2. **Certificado SSL** para o subdomínio (AutoSSL do cPanel).
3. **API: autorizar a origem.** No `.env` de produção (cópia antes: `.env.bak-<data>`), acrescentar
   `WEB_APP_ORIGIN=https://app.docid.milvendas.ao` e reiniciar a API (`kill $(cat docid-api.pid)` e
   `/bin/bash run.sh`). Sem isto, o navegador bloqueia o login por CORS.
4. O próximo merge em `main` publica a versão web (passo "Deploy web version" do `deploy.yml`).
   Enquanto a pasta do passo 1 não existir, o passo só avisa e não falha.

## Estado

- Subdomínio `app.docid.milvendas.ao` criado no cPanel (com SSL) e `WEB_APP_ORIGIN` no `.env` de produção
  desde 01/12/2026. A origem só passa a ser aceite quando este código estiver em produção.
- Os planos ainda não limitam o número de dispositivos; se passarem a limitar, os dispositivos web contam.
