# Assinatura dos instaladores (Windows e macOS)

O workflow *Build & Release* já está preparado para assinar os instaladores. Só falta comprar os
certificados e guardar os segredos no GitHub (Settings → Secrets and variables → Actions). Até
lá, os instaladores continuam a sair sem assinatura, como hoje.

| | Windows (Authenticode) | macOS (Developer ID + notarização) |
|---|---|---|
| Para que serve | O SmartScreen deixa de mostrar "Editor desconhecido" e os antivírus confiam mais no ficheiro | O macOS deixa abrir a app sem a bloquear (Gatekeeper) |
| O que comprar | Certificado de assinatura de código OV de uma autoridade certificadora, com assinatura na nuvem | Apple Developer Program, conta de organização |
| Custo indicativo | ~200–500 USD por ano, conforme o fornecedor (confirme o preço actual) | 99 USD por ano |
| Segredos no GitHub | `WINDOWS_SIGN_SCRIPT` | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` |

## Windows

### O que comprar

Desde Junho de 2023, a chave privada dos certificados de assinatura de código novos tem de ficar
em hardware certificado: um token USB ou um HSM na nuvem. Já não se recebe um ficheiro `.pfx` para
guardar num segredo. Para o CI assinar sozinho, escolha um fornecedor com **assinatura na nuvem**
e uma ferramenta de linha de comandos para Windows, por exemplo:

- SSL.com (eSigner);
- Certum (SimplySign);
- DigiCert (KeyLocker);
- Azure Trusted Signing (mais barato, mas confirme primeiro se aceita empresas registadas em Angola).

Um certificado **OV** chega. A reputação no SmartScreen ganha-se com o número de downloads de
ficheiros assinados com o mesmo certificado. Segundo a Microsoft, desde 2024 nem os certificados
EV recebem essa reputação logo à partida. A validação da empresa pede os documentos da Verano Labs
e demora de alguns dias a algumas semanas.

### Ligar ao CI

Crie o segredo **`WINDOWS_SIGN_SCRIPT`** com um script PowerShell que assine o ficheiro recebido
em `$args[0]`. O workflow guarda-o num ficheiro temporário e o Tauri chama-o para cada binário (a
app e os dois instaladores). Depois do build, o passo *Check Authenticode signature* recusa
publicar um `.exe` que não tenha assinatura válida.

Estrutura do script. Os nomes da ferramenta e dos parâmetros vêm da documentação do fornecedor
escolhido:

```powershell
$ErrorActionPreference = "Stop"
$file = $args[0]

# 1. Na primeira chamada, descarrega a ferramenta do fornecedor para a pasta temporária do runner.
$tool = Join-Path $env:RUNNER_TEMP "signtool-fornecedor"
if (-not (Test-Path $tool)) {
  # Invoke-WebRequest <URL da ferramenta> -OutFile ... ; Expand-Archive ...
}

# 2. Assina, com carimbo temporal (sem ele, a assinatura deixa de valer quando o certificado expirar).
# & "$tool\<ferramenta>.exe" sign <credenciais da conta> <ficheiro: $file> <servidor de carimbo temporal>

if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

As credenciais da conta do fornecedor (utilizador, palavra-passe, segredo TOTP) ficam dentro do
próprio segredo. O GitHub nunca as mostra nos logs.

### Testar

1. Corra o workflow *Build & Release* à mão (Actions → Build & Release → Run workflow), com a
   opção **"Só compilar os instaladores"** marcada. Assim ele não cria release nem publica nada.
2. No job `build (windows-latest, …)`, o passo *Check Authenticode signature* tem de mostrar
   `Valid` e o nome da empresa para cada `.exe`.
3. Descarregue o artefacto `docid-windows-latest` e veja as propriedades do `.exe` → Assinaturas
   digitais.

## macOS

O build de macOS já gera o `.app` e o `.dmg`, mas ainda não são distribuídos.

1. Inscreva a Verano Labs no [Apple Developer Program](https://developer.apple.com/programs/)
   como **organização**. A Apple pede o número D-U-N-S da empresa, que é gratuito e se pede à Dun
   & Bradstreet.
2. Em Certificates, IDs & Profiles, crie um certificado **Developer ID Application**. Instale-o
   num Mac e exporte-o do Acesso a Porta-chaves como `.p12`, com uma palavra-passe.
3. Crie no GitHub os segredos:
   - `APPLE_CERTIFICATE`: o `.p12` em base64 (`base64 -i certificado.p12 | pbcopy`);
   - `APPLE_CERTIFICATE_PASSWORD`: a palavra-passe do `.p12`;
   - `APPLE_SIGNING_IDENTITY`: o nome do certificado, por exemplo `Developer ID Application: Verano Labs (ABCDE12345)`;
   - `APPLE_ID`, `APPLE_PASSWORD` e `APPLE_TEAM_ID`, para a notarização. O `APPLE_PASSWORD` é uma
     palavra-passe específica da app, criada em account.apple.com, e não a palavra-passe da conta.
4. Corra o workflow à mão com "Só compilar os instaladores" marcado e confirme no log do job de
   macOS que a assinatura e a notarização correram.
5. Com o `.dmg` assinado, falta pô-lo no site: o job `publish` só envia os instaladores de
   Windows e Linux. É uma alteração pequena ao `build.yml` e à landing.

## Onde está no código

- `.github/workflows/build.yml`:
  - passos *Prepare Windows code signing* (gera `src-tauri/tauri.signing.json` com o
    `bundle.windows.signCommand`) e *Check Authenticode signature*, nos jobs `build` e
    `build-windows-offline`;
  - passo *Prepare Apple signing*, que só define as variáveis `APPLE_*` quando existem.
- A assinatura do auto-update (`TAURI_SIGNING_PRIVATE_KEY`, ficheiros `.sig`) é outra coisa e
  continua igual: prova ao próprio DocID que a actualização veio de nós.
