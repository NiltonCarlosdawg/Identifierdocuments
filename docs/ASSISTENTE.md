# Assistente: perguntas sobre os documentos

Desktop → **Assistente**. A pessoa pergunta ("Que contratos com a Sonangol expiram em 2027?") e
recebe uma resposta curta que cita os documentos de onde veio, com link para cada um.

`POST /assistant/ask { question }` (3 a 500 caracteres, 10 por minuto por pessoa; permitido com
a licença em só consulta, porque é uma leitura). Código: `apps/api/src/services/assistant.service.ts`.

## Como responde

1. **Procura no servidor** (sempre): as palavras da pergunta, sem acentos, sem palavras vazias
   e no singular ("contratos" → "contrato", "declarações" → "declaração"), nos dados do
   documento (identificador, tipo, outra parte, NIF, "Emitido para", ficheiro; contam a dobrar)
   e no texto completo (extraído ou do OCR, por prefixo). Perguntas sobre prazos ("expira",
   "validade", "vence", "renova", "prazo") trazem também os documentos com validade. Ficam os
   8 mais relevantes; nos empates, a validade mais próxima e depois o mais recente.
2. **Permissões**: só documentos que a pessoa pode abrir (as regras da lista de documentos);
   documentos anulados ficam de fora. O que ela não pode ver nunca chega à IA nem à resposta.
3. **IA** (Groq, `KAMBA_AI_*`), só se a organização o permitir (Configurações → Organização →
   Assistente de IA, a mesma opção das sugestões dos campos). Recebe os dados e um excerto de
   700 caracteres de cada documento, e a data de hoje. Responde só com esses documentos e cita-os
   como [1], [2]; citações a documentos que não foram enviados são retiradas
   (`cleanCitations`). Se os documentos não chegarem, diz que não sabe.
4. **Sem IA** (ou se a IA falhar): a resposta é a lista dos documentos encontrados, com o aviso
   de que o assistente de IA está desligado.

## Conversa, períodos e resumos (02/12/2026)

- **Conversa.** A app guarda as últimas voltas (até 3) e envia-as com a pergunta seguinte, com os
  documentos citados na última resposta (`history`, `contextDocumentIds`). Uma pergunta de
  seguimento sem palavras próprias ("e desses, quais expiram este ano?") fica nesses documentos;
  uma pergunta sem relação não os traz. O servidor continua a não guardar perguntas. A IA recebe
  as voltas anteriores (só o texto).
- **Períodos.** "Este mês", "próximo mês", "esta semana", "próxima semana", "este ano", "próximo
  ano", "em 2027", "nos próximos N dias/semanas/meses" e "já expirados" filtram pela validade,
  mesmo sem IA (até 15 documentos), e a app mostra o período entendido (`expiryPeriod`).
- **Pré-filtro no SQL.** Só sobem para a classificação os documentos visíveis que correspondem a
  uma palavra (nos dados ou no texto), ao período ou à conversa; antes vinham todos os da
  organização.
- **Resumo de um documento.** Painel do documento → **Resumir** (`POST /assistant/summarize`): só
  com a IA ligada na organização e com as permissões de descarregar o documento; envia até 8 000
  caracteres do texto e devolve um resumo, pontos e "atenção" (prazos, valores). Auditoria
  `ASSISTANT_SUMMARY` (sem o texto). Sem texto (digitalização sem OCR) ou sem IA, diz porquê.

## Privacidade

- Auditoria `ASSISTANT_QUERY`: quem perguntou, os identificadores consultados e se foram à IA.
  **A pergunta não fica guardada** (pode ter dados pessoais).
- O pedido nunca vai para a fila sem rede do desktop (`NEVER_QUEUE`).

## Testes

- `apps/api/src/__tests__/assistant.test.ts`: um contrato confidencial de outro sector, que
  responde à pergunta, não chega à IA nem ao membro (o administrador vê-o); procura pelo texto e
  por prazos; citações inventadas retiradas; a auditoria sem a pergunta.
- `e2e/assistant.spec.ts`: perguntar (IA desligada), sem resultados, abrir a fonte.
- Com a IA real e documentos fictícios: respostas certas em menos de 1 s, e "não há informação"
  quando os documentos não chegam.
