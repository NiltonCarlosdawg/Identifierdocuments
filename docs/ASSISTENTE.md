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
