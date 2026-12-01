# Modelos por setor de atividade

Plano 2027, Fase 2. Uma organização pode ativar um ou mais setores de atividade. Cada setor acrescenta
categorias de documentos próprias e sugere departamentos. As 42 categorias gerais continuam sempre disponíveis.

- **Onde se escolhe:** no registo da organização ("Setor de atividade", opcional; cria logo os departamentos)
  ou em Configurações → Organização → Setor de atividade (administradores; os departamentos que faltam
  são criados se a opção estiver marcada, sem repetir os que já existem por código ou nome).
- **Onde vive:** categorias na migração `0047_industry_templates.sql` (`categories.industry`); setores da
  organização em `organizations.industries`; departamentos sugeridos em `apps/api/src/lib/industries.ts`.
- **Regras:** `GET /categories` mostra as gerais e as dos setores ativos; gerar um identificador online numa
  categoria de um setor não ativo é recusado (a sincronização offline não é bloqueada, porque esses
  identificadores já foram emitidos). O classificador de IA recebe as categorias do setor da organização.
  Desativar um setor esconde as categorias para novos identificadores; os já emitidos ficam como estão.
- **Visibilidade:** documentos clínicos e peças processuais são "só o setor" por omissão.

> **A validar.** Esta lista é um ponto de partida. Deve ser revista por alguém de cada área, como as
> categorias fiscais com o contabilista. Corrige-se numa migração nova (nome, visibilidade), sem mudar código.

## Construção

Departamentos sugeridos: Direção de Obra (OBR), Compras e Logística (CMP), Segurança no Trabalho (SEG), Financeiro (FIN), Recursos Humanos (RH), Jurídico (JUR).

| Código | Categoria | Visibilidade por omissão |
|---|---|---|
| AMD | Auto de Medição | Toda a organização |
| LOB | Licença de Obra / Alvará | Toda a organização |
| CEM | Contrato de Empreitada | Toda a organização |
| CSE | Contrato de Subempreitada | Toda a organização |
| DOB | Diário de Obra | Toda a organização |
| PSS | Plano de Segurança e Saúde | Toda a organização |
| OSV | Ordem de Serviço de Obra | Toda a organização |
| ENS | Relatório de Ensaio de Materiais | Toda a organização |
| ARP | Auto de Receção Provisória | Toda a organização |
| ARD | Auto de Receção Definitiva | Toda a organização |

## Saúde

Departamentos sugeridos: Direção Clínica (DCL), Receção e Atendimento (REC), Enfermagem (ENF), Laboratório (LAB), Farmácia (FAR), Financeiro (FIN), Recursos Humanos (RH).

| Código | Categoria | Visibilidade por omissão |
|---|---|---|
| PCL | Processo Clínico | Só o setor |
| CIN | Consentimento Informado | Só o setor |
| RCM | Receita Médica | Só o setor |
| REX | Requisição de Exames | Só o setor |
| RLE | Resultado de Exame | Só o setor |
| ATM | Atestado Médico | Só o setor |
| ROP | Relatório Operatório | Só o setor |
| TRS | Termo de Responsabilidade da Seguradora | Toda a organização |
| LSA | Licença Sanitária | Toda a organização |
| ALS | Alvará da Unidade de Saúde | Toda a organização |

## Ensino

Departamentos sugeridos: Direção (DIR), Secretaria Escolar (SEC), Pedagógico (PED), Financeiro (FIN), Recursos Humanos (RH).

| Código | Categoria | Visibilidade por omissão |
|---|---|---|
| MAT | Ficha de Matrícula | Toda a organização |
| PAL | Processo do Aluno | Só o setor |
| PAU | Pauta de Avaliação | Toda a organização |
| BOL | Boletim de Notas | Só o setor |
| CHA | Certificado de Habilitações | Toda a organização |
| DFR | Declaração de Frequência | Toda a organização |
| TRA | Guia de Transferência de Aluno | Toda a organização |
| CPE | Contrato de Prestação de Serviços Educativos | Toda a organização |
| LFE | Licença de Funcionamento do Estabelecimento | Toda a organização |

## Advocacia

Departamentos sugeridos: Contencioso (CON), Consultoria (CNS), Secretariado (SCR), Financeiro (FIN).

| Código | Categoria | Visibilidade por omissão |
|---|---|---|
| PJU | Processo Judicial | Só o setor |
| PEI | Petição Inicial | Só o setor |
| CTS | Contestação | Só o setor |
| RQJ | Requerimento Judicial | Só o setor |
| SEN | Sentença / Acórdão | Só o setor |
| NJU | Citação / Notificação Judicial | Só o setor |
| PCJ | Parecer Jurídico | Só o setor |
| HON | Contrato de Honorários | Toda a organização |
| SUB | Substabelecimento | Toda a organização |
| CRT | Certidão de Registo (Comercial / Predial) | Toda a organização |
