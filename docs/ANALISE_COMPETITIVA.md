# DocID — Análise competitiva, pontos fortes e evolução

> Análise feita a 8 de Dezembro de 2026 contra o código em `main` (app desktop 2.2.0),
> `docs/BACKLOG.md`, `docs/DESCRICAO_TECNICA.md` e `docs/pesquisa-mercado-docid.md`.
> Preços e funcionalidades dos concorrentes: páginas oficiais consultadas em Dezembro de 2026
> (lista em §10). Preços em USD por utilizador/mês, salvo indicação.

---

## 1. Método

1. Inventário do que o DocID faz **hoje no código**, não do que está planeado.
2. Comparação com 4 grupos: assinatura electrónica/CLM, ECM/DMS clássico,
   plataformas de conteúdo e suítes, e open source self-hosted.
3. Comparação separada com o mercado angolano (ERP/facturação certificados e GED locais),
   porque é onde estão os compradores reais.
4. Lista de lacunas com prioridade (P0/P1/P2/P3), esforço e se é "comprar" ou "construir".

---

## 2. O DocID hoje (inventário verificado)

| Área | O que existe | Onde |
|---|---|---|
| Identificador antes do documento | `PREFIXO-CATEGORIA-AAAA-MMDD-NNN`, sequência por organização e categoria, nunca recomeça | API + desktop |
| Numeração offline | Lotes reservados por computador (FAT, REC, NOT, NDB, GUE, ORD); números devolvidos só se a ordem cronológica o permitir | Rust + SQLite + API |
| Offline completo | Cache de leitura encriptada (AES-GCM), fila de uploads, fila de escritas com idempotência, downloads em cache, OCR local | Fases 3, 7–12 |
| Multi-organização | RLS do PostgreSQL em todas as tabelas com `tenant_id`; utilizador da BD sem `BYPASSRLS` | API |
| Acesso por sector | `ORG_ADMIN`, `SECTOR_SUPERVISOR`, `MEMBER`, roles custom; partilha entre sectores com aprovação; pedidos de acesso | API |
| Documentos | Versões, anexos múltiplos, tags, perfis (RH/contratos), pré-visualização, campos (outra parte, NIF, valor, validade) | desktop |
| Pesquisa | Dados + texto completo (extraído ou OCR), sem acentos, por prefixo | API |
| OCR | Tesseract 5 em WASM, português, no computador, também em segundo plano | desktop |
| IA | Categoria sugerida (Groq/openai-gpt-oss-120b), campos sugeridos verificados contra o texto, assistente com citações [1][2], resumo de documento | API |
| QR de autenticidade | COSE_Sign1 ES256 + base45 (padrão do certificado COVID UE), página pública `/v` instalável, verificação **sem rede**, revogação/substituição, detecção de chave roubada | API + landing |
| Integrações | API `/integrations/v1` com chaves `did_…`, idempotência `externalSystem+externalRef`, conector SuaFatura (webhook), avisos WhatsApp (pronto, desligado) | API |
| Captura | Pastas vigiadas, scanner TWAIN/SANE, impressoras, atualização automática assinada | desktop |
| Comercial | Planos em Kz (Essencial 3/100, Profissional 10/500, Empresarial 30/2.000), teste 14 dias/5 utilizadores, licença com modo só consulta, painel da provedora, checkout com validação manual | API + admin |
| Web e telemóvel | Build web responsiva em `app.docid.milvendas.ao` (só online, sem fila offline nem scanner) | desktop build |
| Operação | Backups diários encriptados no B2 com teste de reposição, watchdog, painel de estado, E2E no CI | infra |

**O que não existe (importante para a comparação):** assinatura electrónica de documentos,
retenção/legal hold, captura por e-mail ou WhatsApp **entrante**, app móvel nativa,
geração de documentos a partir de modelos, certificação ISO 27001/SOC 2, webhooks para o
cliente, séries fiscais da AGT, pagamento automático.

---

## 3. Concorrentes

### 3.1 Assinatura electrónica e CLM

| Produto | Preço | Força | Fraqueza face ao DocID |
|---|---|---|---|
| **DocuSign** | $11 (5 envelopes) / $30 / $45 | Marca, 1.000+ integrações, validade eIDAS/ESIGN, auditoria com valor jurídico | Só assinatura; sem offline; caro por utilizador; nada de numeração |
| **Adobe Acrobat Sign** | $16,99–29,99 por licença (equipas) | Ecossistema PDF, OCR de scans, AI Assistant | Sem offline real; preço opaco no enterprise |
| **Dropbox Sign** | $15–25 | Simples, API boa, auditoria por assinante | Não é DMS |
| **PandaDoc** | $19–49 | Extração de 122 campos, deal rooms, API | Sem offline; foco em vendas |
| **Ironclad** | só orçamento | CLM completo, extração de obrigações | Enterprise, sem preço público |
| **Contractbook** | grátis (1 utilizador) | Contratos + assinatura num fluxo | Sem gestão documental geral |

### 3.2 ECM/DMS clássico

| Produto | Preço | Força | Fraqueza |
|---|---|---|---|
| **DocuWare** | $30–125+ (nuvem), on-prem disponível | IDP com classificação/extração, workflow drag-and-drop, 500+ integrações, híbrido | Preço e complexidade; UI datada; sem offline de campo |
| **M-Files** | $65/lugar | Metadados em vez de pastas, Aino AI, on-prem, ISO/SOC | Curva de aprendizagem; implementação paga à parte |
| **Laserfiche** | $73 (mín. 5) / $93 | Workflow maduro, OCR 100+ línguas, registos e retenção | Preço; sem offline de emissão |
| **OpenText** | orçamento | Governança de registos, FedRAMP, escala | Peso e custo de projeto |
| **Alfresco/Hyland** | comunidade grátis, enterprise orçamento | On-prem, CMIS, mobile offline (ver/editar) | Workflow custom pago; pouca presença em Angola |
| **LogicalDOC** | comunidade grátis / orçamento | On-prem simples, OCR zonal, assinatura no Enterprise | Ecossistema pequeno |
| **Revver** | $25/$67/$87 | OCR zonal, agentes de IA, WORM, conformidade | Sem on-prem; preço por utilizador |

### 3.3 Plataformas de conteúdo e suítes

| Produto | Preço | Força | Fraqueza |
|---|---|---|---|
| **SharePoint/Syntex** | $6–57 (M365) + Copilot ~$23,50 | ECM mais usado, Purview (retenção, legal hold, eDiscovery), Copilot | Complexidade e custo total; adoção falha sem formação |
| **Box** | $5–20 (mín. 3) | Box AI com citações, Box Sign, 1.500+ integrações, FedRAMP | Sem offline de emissão; add-ons de IA |
| **Google Workspace** | $7–35 | Gemini incluído, eSignature nativo, colaboração | Não é DMS; metadados e workflow fracos |
| **Zoho WorkDrive** | $3/$6/$11 | Preço, OCR com pesquisa, Zia | DMS pouco profundo; dados fora da região |
| **Bitrix24** | $49/5 utilizadores (flat) | Tudo-em-um, on-prem, assinatura simples | Nada é best-in-class; UI pesada |
| **Odoo Documents** | $24,90–37 (Documents grátis) | ERP + OCR de facturas + Odoo Sign | Exige adotar Odoo; setup |
| **ONLYOFFICE DocSpace** | grátis / $20 por admin | Edição Office, salas, on-prem | DMS básico; sem offline |

### 3.4 Open source self-hosted

| Produto | Preço | Força | Fraqueza |
|---|---|---|---|
| **Paperless-ngx** | grátis | OCR + ML local, workflows, REST API | Só self-host, sem multi-tenant, sem assinatura, sem suporte |
| **Nextcloud** | grátis / €71,29 por utilizador/ano | Sync maduro, offline, IA local | DMS por cima de ficheiros; workflows limitados |
| **Mayan EDMS** | grátis | Workflows por máquina de estados, retenção | UI e operação exigentes |
| **Alfresco CE** | grátis | ECM completo, CMIS | Instalação e upgrade penosos |

### 3.5 Angola (o mercado onde o DocID vende)

**ERP/facturação certificados pela AGT** (não são concorrentes diretos, são a montante):

| Produto | Preço | Nota |
|---|---|---|
| **Primavera/Cegid** | Plus 728 USD/semestre; Advanced 1.125 USD/ano | Certificado FE/4/AGT/2025; on-prem ou nuvem; GED incluído |
| **PHC/Cegid** | sob consulta; Vendus POS 44.444 Kz/3 meses | Certificado FE/43/AGT/2025 |
| **SAP + parceiros (Crimson)** | Crimson 240 USD/ano + licença SAP | Certificado FE/42/AGT/2025; QR de autenticidade AGT |
| **Sage X3 + Sevways** | pacotes anuais | Certificado na lista AGT |
| **Ryakeza (Noera 360, PerCurSis)** | sob consulta | Certificado; SAF-T; QR de pagamento |
| **Negomil** | desde 2.500 Kz/mês (2 utilizadores) + 12.500 Kz de instalação | Certificado FE/9/AGT/2025; contingência offline |
| **Kacennu** | sob consulta | Desktop **100% offline** (SQLite), submete à AGT quando volta a rede |
| **SOS ERP** | desde 4.900 Kz/mês | POS sem internet; assinatura JWS/RSA-256 |
| **INVGEST, SIGESC, UniFactura, SIGOFacturas, AFROGEST, KwanzaGest, Vero, FaturaAO** | 3.000–15.000 Kz/mês típico | Todos na lista AGT |

**GED/DMS locais (concorrentes diretos):**

| Produto | Preço | Força | Fraqueza |
|---|---|---|---|
| **FORTY-DOCS + Auditoria 360º** | proposta; faturação em Kz | Nuvem privada/LAN, auditoria de acessos, discurso anti-divisas | Sem offline de emissão, sem QR público, sem IA |
| **Seal Angola — Sendys v2** | proposta | GED + BPM + OCR + workflow, empresa estabelecida | Preço e projeto de implementação |
| **Gestdoc — Doc.Visão** | proposta | Arquivo físico + digital, workflow | Produto fechado, sem offline |
| **Mardata/ClipOne, DocuGenius, Compti, Arquivo.ao, REISSWOLF** | proposta | Serviço + software, arquivo físico | Sem numeração, sem verificação pública |
| **Muthus-PEA** | proposta | Legal tech: geração de documentos e assinaturas para advogados | Nicho jurídico |
| **SIGD (MINFIN/SETIC-FP)** | não comercial | Sistema do Estado, classificação automática e assinatura qualificada planeadas | Só administração pública |

**Leitura disto:** em Angola o dinheiro está em facturação certificada (AGT) e em projetos de
GED com serviço. O DocID não é software de facturação certificado e não deve tentar sê-lo.
O espaço dele é **arquivo governado + rastreabilidade + QR verificável + offline**, ligado aos
ERPs certificados por API (o que já faz com SuaFatura, e pode fazer com Primavera/PHC).

---

## 4. Matriz de avaliação (0–5)

| Critério | DocID | DocuWare | M-Files | SharePoint | Paperless-ngx | FORTY-DOCS |
|---|---|---|---|---|---|---|
| Offline de utilização | **5** | 2 | 2 | 3 | 1 | 2 |
| Offline de **emissão** (numeração) | **5** | 1 | 1 | 1 | 0 | 1 |
| Preço para PME angolana | **5** | 1 | 1 | 2 | 5 | 4 |
| Acesso por sector com aprovação | **4** | 3 | 3 | 3 | 1 | 3 |
| Verificação pública por QR | **5** | 0 | 0 | 0 | 0 | 0 |
| Pesquisa no conteúdo | 4 | 5 | 5 | 4 | 4 | 3 |
| Workflow / aprovações | 3 | 5 | 4 | 5 | 2 | 4 |
| Assinatura electrónica | **0** | 3 | 3 | 3 | 0 | 2 |
| Retenção / legal hold | **0** | 4 | 5 | 5 | 2 | 3 |
| Extração de campos por IA | 3 | 5 | 5 | 5 | 2 | 2 |
| Assistente com citações | 3 | 4 | 4 | 5 | 2 | 1 |
| App móvel nativa | 1 | 4 | 4 | 5 | 2 | 2 |
| Integrações / API | 3 | 5 | 5 | 5 | 4 | 3 |
| Certificações (ISO/SOC) | 1 | 4 | 5 | 5 | 0 | 2 |
| Marca e confiança | 1 | 4 | 4 | 5 | 3 | 2 |

---

## 5. Pontos fortes

1. **Numeração offline sem duplicados.** Nenhum dos concorrentes globais tem lotes reservados
   por computador com ordem cronológica garantida. Kacennu e SOS ERP têm contingência offline
   para facturação, mas não gestão documental por sector.
2. **Offline de ponta a ponta.** Ler (cache AES-GCM), escrever (fila idempotente), anexar,
   descarregar e emitir continuam a funcionar sem rede. Nenhum DMS global oferece isto.
3. **QR público verificável, inclusive sem rede.** Padrão COSE/base45 do certificado UE,
   revogação, substituto, hash do ficheiro calculado no telemóvel. É a funcionalidade mais
   defensável do produto e nenhum GED angolano a comunica.
4. **Isolamento multi-organização sério.** RLS aplicado, testes com utilizador sem `BYPASSRLS`,
   auditoria imutável, 52 falhas corrigidas em auditoria. Isto vende a bancos e seguradoras.
5. **Sectores como entidade de primeira classe.** Supervisor, membros, visibilidade por omissão,
   partilha externa com aprovação e pedido de acesso. Concorrentes fazem grupos, não sectores.
6. **Preço em Kwanzas, com planos baratos e teste de 14 dias.** Primavera e PHC vendem em USD;
   DocuWare custa 30–125 USD/utilizador. É a vantagem comercial mais imediata.
7. **Captura nativa de gabinete.** Scanner TWAIN/SANE, impressoras, pastas vigiadas. Muitos
   concorrentes só aceitam upload pelo navegador.
8. **OCR no computador, em português, sem sair da organização.** Bom argumento de privacidade
   e funciona em ligações más.
9. **IA contida e auditável.** O assistente só vê documentos que a pessoa pode abrir, cita as
   fontes, retira citações inventadas e não guarda a pergunta. É mais prudente que a maioria.
10. **Operação a sério para o tamanho da equipa.** Backups encriptados no B2 com teste mensal de
    reposição, watchdog, painel de estado, E2E contra API real, releases assinados e verificados
    de hora a hora.

---

## 6. Pontos fracos

### 6.1 Produto

| Lacuna | Impacto | Nota |
|---|---|---|
| **Sem assinatura electrónica** | Alto. É o pedido nº 1 em contratos; obriga o cliente a usar DocuSign/PandaDoc ao lado | Nenhum código de assinatura no desktop |
| **Sem retenção nem legal hold** | Alto para banca, seguradoras e advocacia (AML exige 10 anos) | Só auditoria e backup |
| **Sem app móvel nativa** | Alto. 80% dos utilizadores querem ver documentos no telemóvel | Existe build web responsiva, sem fila offline nem câmara com recorte |
| **Sem captura por e-mail** | Médio-alto. As facturas chegam por e-mail; hoje é upload manual | Paperless, Mayan, ABBYY e DocuWare já fazem |
| **Sem workflow configurável** | Médio. Aprovações só para partilha entre sectores; não há "aprovar factura", prazos, escalonamento | DocuWare/Laserfiche vendem isto |
| **Sem geração de documentos** | Médio. Contratos e propostas continuam a nascer no Word | Templafy, Ironclad, Contractbook |
| **Extração de campos limitada** | Médio. NIF/valor/validade por regras + IA; sem tabelas de linhas de factura, sem confiança por campo nem caixa no documento | Azure Document Intelligence e Box Extract marcam o nível |
| **Assistente raso** | Médio. 8 documentos, excerto de 700 caracteres, citação [1] sem ligação à página | Box/Copilot citam página e passagem |
| **OCR só em português** | Baixo-médio | Laserfiche faz 100+ línguas |
| **Sem relatórios** | Médio. Não há "documentos por sector/mês", "tempo médio de aprovação", exportação para Excel | Compradores pedem no primeiro mês |
| **Sem webhooks para o cliente** | Médio. Integração é só de entrada; o ERP não sabe quando um documento é aprovado | Box/PandaDoc têm subscrições de eventos |

### 6.2 Conformidade (o risco maior)

1. **Não é software de facturação certificado pela AGT.** O Decreto Presidencial 71/25
   (em vigor desde 22/09/2025, revogou o 292/18) exige software validado, séries geradas pela
   AGT (Decreto Executivo 683/25), transmissão em tempo real e bloqueio de novas facturas após
   60 dias sem comunicação. O DocID **não** faz nada disto.
2. **A expressão "numeração fiscal válida" no README e no site é uma alegação perigosa.**
   A numeração do DocID é consistente e cronológica, mas não é uma série da AGT. Deve passar a
   "numeração sequencial e cronológica, com contingência offline, para arquivo e controlo
   interno", e o DocID deve apresentar-se como arquivo a jusante do software certificado.
3. **Falta a verificação do QR da AGT.** O QR do DocID prova origem e integridade do arquivo;
   não substitui o código digital da AGT. Um cliente pode confundir os dois.
4. **Lei 22/11 (dados pessoais)**: notificação à APD e regras de transferência internacional não
   estão tratadas no produto (nem no site). Com clientes de saúde e RH, isto é uma pergunta de
   due diligence.
5. **Sem ISO 27001/SOC 2.** Banca, seguradoras e multinacionais pedem; os GED locais também não
   têm, mas quem tem SharePoint não muda sem isso.
6. ~~**Alegações desactualizadas nos documentos**~~ — **corrigido a 08/12/2026**: `README.md`, site,
   FAQ, termos da app e `DESCRICAO_TECNICA.md` passaram a dizer que o DocID não é software
   certificado pela AGT e que o 71/25 revogou o 292/18; a versão passou a 2.2.0 em todos os
   documentos actuais.

### 6.3 Comercial

| Lacuna | Impacto |
|---|---|
| Pagamento Multicaixa manual | Fricção no fecho; o cliente espera ativação imediata |
| Instalador Windows sem Authenticode | SmartScreen assusta; perde-se a instalação no primeiro minuto |
| macOS não distribuído | Perde escritórios que só usam Mac |
| Sem plano gratuito real (1 utilizador, 10 identificadores/mês) | Não gera boca-a-boca; os concorrentes usam free como aquisição |
| Sem teste guiado/onboarding assistido no produto | A taxa de ativação depende de formação humana |
| Sem casos de estudo nem números de ROI | Vende-se contra Primavera/PHC, que têm referências |

### 6.4 Técnico

- Servidor único (cPanel/CloudLinux) e PostgreSQL 13: sem réplica, sem região alternativa.
- Dependência de Groq/OpenAI-compatível: sem plano B se o fornecedor falhar.
- `SuaFatura` **não foi possível confirmar publicamente** (sem site nem certificado AGT
  visível). O conector é bom, mas a parceria precisa de prova pública antes de ser argumento.
- Sem testes de carga em produção com dezenas de organizações.
- Sem observabilidade por organização (só por serviço).

---

## 7. O que implementar (ordem recomendada)

### P0 — fechar o que impede vender (próximos 2–3 meses)

| # | Item | Porquê | Como |
|---|---|---|---|
| 1 | **Corrigir as alegações fiscais** (README, site, proposta, FAQ) e escrever uma nota de posicionamento: "arquivo e rastreabilidade a jusante do software certificado" | Evita alegação falsa e pergunta sem resposta em due diligence | Texto + revisão por contabilista |
| 2 | ~~**Assinatura electrónica simples/avançada no documento**~~ — **feito a 08/12/2026** (assinar por ordem, nome escrito/desenho, IP/hora/hash, certificado PDF; `docs/ASSINATURA_ELECTRONICA.md`) | É o pedido nº 1; sem isto perde-se contrato para DocuSign | Falta assinatura de pessoas de fora por link público |
| 3 | ~~**Retenção e legal hold por categoria**~~ — **feito a 08/12/2026** (políticas, revisão de eliminação, bloqueios; `docs/RETENCAO.md`) | AML 10 anos, fiscal 5 anos; requisito de banca e advocacia | Auditoria já existe e regista tudo |
| 4 | ~~**Assinatura Authenticode + .dmg macOS**~~ — **CI pronto a 09/12/2026** (workflow já assina quando o segredo `WINDOWS_SIGN_SCRIPT` existe; macOS publica .dmg quando `APPLE_CERTIFICATE` existe) | SmartScreen mata a conversão | Falta comprar os certificados e guardar os segredos no GitHub |
| 5 | ~~**Pagamento Multicaixa automático**~~ — **feito a 09/12/2026** (webhook `POST /payments/webhook` com segredo; `docs/PAGAMENTOS.md`) | Fecho imediato, menos suporte | Falta ligar o fornecedor de pagamentos e configurar `PAYMENT_WEBHOOK_SECRET` + `PAYMENT_SYSTEM_PROVIDER_ID` |
| 6 | **Verificar o QR da AGT no leitor** e distinguir claramente "autenticidade DocID" de "código AGT" | Transparência e confiança | Ler o QR AGT num campo separado do `/v` |

### P1 — paridade com o mercado (3–6 meses)

| # | Item | Porquê | Como |
|---|---|---|---|
| 7 | **App móvel** (leitura, câmara com recorte, notificações, aprovar) | O utilizador vive no telemóvel | Reutilizar a build web + PWA + ML Kit/Vision para recorte; ou Tauri mobile |
| 8 | ~~**Captura por e-mail**~~ — **feito a 08/12/2026** (caixa com segredo, regras remetente/assunto, anexos como documentos; `docs/EMAIL_CAPTURE.md`) | As facturas chegam por e-mail | Falta a ligação IMAP directa (hoje é webhook do fornecedor) |
| 9 | ~~**WhatsApp entrante**~~ — **feito a 08/12/2026** (número verificado, descarga da Graph API, identificador novo; `docs/WHATSAPP_ENTRANTE.md`) | O mercado angolano envia documentos por WhatsApp | Falta responder com o identificador (precisa de modelo aprovado) |
| 10 | ~~**Extração de campos com confiança**~~ — **feito a 08/12/2026** (rótulos, confiança e linha de origem; `docs/CAMPOS_DOCUMENTO.md`) | Diferenciador face a GED locais | Falta a caixa/coordenadas (precisa de posições do OCR) |
| 11 | ~~**Workflow configurável**~~ — **feito a 09/12/2026** (etapas por papel ou pessoa, aprovar/recusar com motivo, ecrã próprio, escalonamento por prazo; `docs/FLUXOS.md`) | Sai do "só partilha" | Feito |
| 12 | ~~**Webhooks para clientes**~~ — **feito a 09/12/2026** (HMAC, reentrega, ecrã; `docs/WEBHOOKS.md`) | O ERP passa a confiar no DocID | Faltam os conectores Primavera/PHC/Odoo |
| 13 | ~~**Relatórios e exportação**~~ — **feito a 09/12/2026** (mês, sector, categoria, CSV; `docs/RELATORIOS.md`) | Pedido no primeiro mês de qualquer cliente | Falta o tempo de aprovação e o Excel nativo |
| 14 | ~~**Assistente com citações à página e histórico**~~ — **feito a 09/12/2026** (página por excerto, histórico por pessoa; `docs/ASSISTENTE.md`) | Paridade com Box/Copilot | Falta página em documentos lidos antes (sem marcas) |

### P2 — diferenciação e escala (6–12 meses)

| # | Item | Porquê |
|---|---|---|
| 15 | **Certificação ISO 27001** (ou SOC 2 Type I primeiro) | Abre banca, seguros e multinacionais |
| 16 | **Notificação à APD + página de subprocessadores e política de retenção** | Due diligence de dados pessoais |
| 17 | **Séries com o software certificado do cliente** (ler o número AGT do PDF e guardá-lo como referência) | Liga o arquivo à factura legal sem o DocID virar software fiscal |
| 18 | **Plano gratuito real** (1 utilizador, 20 identificadores, 1 sector) | Aquisição e boca-a-boca |
| 19 | **Geração de documentos** (modelos com campos do identificador, proposta→contrato) | Fecha o ciclo antes do Word |
| 20 | **OCR multilingue** (inglês, francês, mandarim para importadores) | Clientes com fornecedores estrangeiros |
| 21 | **Rede de verificação pública** (widget "Verificar documento DocID" para sites de clientes) | Transforma o QR em marca |
| 22 | **Réplica de leitura e região secundária** | Continuidade e SLA vendável |

### P3 — explorar

- Assinatura qualificada via futuro prestador ICP-AO (quando existir comercialmente).
- Pesquisa semântica local (embeddings no desktop) para funcionar sem rede.
- Modo "auditor externo" (acesso temporário, só leitura, com prazo).
- Integração com Sage/PHC via ficheiro SAF-T para arquivo automático mensal.

---

## 8. Posicionamento em uma frase por grupo

| Contra | Frase |
|---|---|
| DocuSign / Adobe Sign | "Eles assinam. Nós guardamos, numeramos, isolamos por sector e provamos a autenticidade — mesmo sem internet — por uma fração do preço." |
| DocuWare / M-Files / Laserfiche | "Mesmas garantias de rastreabilidade, preço em Kwanzas e trabalho real sem rede, sem projeto de seis meses." |
| SharePoint / Google / Box | "Não precisa de mudar de suíte. O DocID é a camada de controlo documental angolana por cima do que já tem." |
| Paperless-ngx / Nextcloud | "Open source não tem suporte, não tem sectores, não tem QR verificável nem numeração offline." |
| Primavera / PHC / SAP / Ryakeza | "Não substituímos o seu facturador certificado. Arquivamos o que ele emite, com prova de autenticidade e acesso controlado." |
| FORTY-DOCS / Sendys / Gestdoc | "Eles arquivam na LAN. Nós arquivamos na LAN **e** emitimos numeração sem rede, com QR que o cliente final verifica no telemóvel." |

---

## 9. Riscos a vigiar

1. **AGT acelerar a obrigação de facturação electrónica (fase 2 em 01/01/2027).** Aumenta a
   procura de arquivo, mas também a confusão entre "software certificado" e "sistema de arquivo".
   Resolver com mensagem clara e parceria com um fabricante certificado.
2. **Um GED local copiar o QR público.** A defesa é a chave de assinatura, o registo de
   emissões e a verificação sem rede — não o QR em si.
3. **Entrada da Microsoft/Google com preço agressivo em Angola.** A defesa é offline, sectores,
   preço em Kz e suporte local.
4. **Concentração de fornecedor de IA.** Ter uma alternativa testada (modelo local pequeno para
   classificação, que já é possível no desktop).
5. **Dependência de uma só máquina de produção.** Réplica e região secundária antes de clientes
   grandes.

---

## 10. Fontes principais

- Preços e funcionalidades: docusign.com/pricing · adobe.com/acrobat/business/pricing-plans ·
  start.docuware.com/faq/docuware-pricing · m-files.com/en/pricing · laserfiche.com/products/pricing ·
  box.com/pricing · dropbox.com/business/pricing · zoho.com/workdrive · bitrix24.com/prices ·
  odoo.com/pricing · onlyoffice.com/docspace-prices · paperless-ngx.com · nextcloud.com/pricing ·
  mayan-edms.com · logicaldoc.com · efilecabinet.com/pricing · pandadoc.com/pricing ·
  dropbox.com/sign · ironcladapp.com · contractbook.com/pricing
- Angola: primaverabss.com/ao · cegid.com/ao · ryakeza.com · hardsoftst.com (Negomil) ·
  kacennu.ao · soserp.vip · invgest.ao · sisgesc.net · unifactura.unicontas.com ·
  fortysolutions.it.ao · sealangola.co.ao · gestdoc.co.ao · mardata.ao · reisswolf.co.ao ·
  compti.co.ao · arquivo.ao · setic.minfin.gov.ao (SIGD)
- Regulação: Decreto Presidencial 71/25 e Decreto Executivo 683/25 (AGT) ·
  Decreto Legislativo Presidencial 14/26 (assinaturas electrónicas e ICP-AO) ·
  Lei 23/11 art. 28 · Lei 22/11 (dados pessoais) · Lei 9/26 (cibersegurança) ·
  apd.ao · lista de software certificado da AGT
- Tendências: developer.box.com/ai/rag · learn.microsoft.com (Document Intelligence, Purview
  retention/legal hold, Copilot citations) · m-files.com (Aino) · start.docuware.com (7.12 IDP)
- Interno: `README.md`, `docs/BACKLOG.md`, `docs/DESCRICAO_TECNICA.md`,
  `docs/pesquisa-mercado-docid.md`, `docs/QR_AUTENTICIDADE.md`, `docs/INTEGRACOES.md`,
  `docs/OCR.md`, `docs/ASSISTENTE.md`, `docs/LICENCAS.md`, `docs/VERSAO_WEB.md`,
  `apps/landing/src/content/faq.ts`
