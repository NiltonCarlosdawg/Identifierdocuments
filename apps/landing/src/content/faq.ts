/**
 * Perguntas frequentes da landing. Fonte única: o componente Faq mostra-as e o
 * vite.config.ts gera a partir delas o JSON-LD (FAQPage) do index.html, que é o que o
 * Google lê. Antes havia uma cópia à mão no index.html, que ficou desactualizada.
 */
export type FaqItem = { q: string; a: string };

export const FAQ: FaqItem[] = [
  {
    q: "O que é o DocID?",
    a: "É um software de gestão documental para empresas angolanas. Cada documento (contrato, factura, proposta, declaração, acta) recebe um identificador único, fica visível só para o sector certo, passa por aprovação quando sai do sector e deixa registado quem o emitiu, aprovou, abriu e descarregou. Cada documento pode ainda levar um QR que qualquer pessoa verifica no telemóvel.",
  },
  {
    q: "O que é um identificador DocID?",
    a: "Um código único com o prefixo da organização, a categoria, a data de emissão e um número de série. Por exemplo, VL-PROP-2026-1118-001: organização VL, categoria Proposta Comercial, emitido a 18 de Novembro de 2026, número 1 da série. A numeração nunca recomeça nem se repete.",
  },
  {
    q: "Como se verifica se um documento é verdadeiro?",
    a: "Lendo o QR do documento com a câmara do telemóvel. Abre a página docid.milvendas.ao/v, que mostra se o documento é válido, revogado ou substituído, quem o emitiu, o tipo e a data, sem instalar nada e sem mostrar o conteúdo. Quem recebeu o ficheiro pode também confirmar que é igual ao original registado. O QR é assinado digitalmente com a mesma tecnologia do certificado digital COVID da União Europeia.",
  },
  {
    q: "Preciso de internet para usar o DocID?",
    a: "Só para entrar pela primeira vez e para sincronizar. Sem rede, a aplicação continua a gerar identificadores (incluindo a numeração sequencial dos documentos fiscais), anexar e consultar documentos; quando a ligação volta envia tudo sozinha, sem números duplicados entre computadores. A página de verificação do QR, instalada no telemóvel, também funciona sem internet.",
  },
  {
    q: "O DocID substitui o software de facturação certificado pela AGT?",
    a: "Não. As facturas têm de ser emitidas por software validado pela AGT (Decreto Presidencial 71/25, que revogou o Decreto 292/18). O DocID guarda e controla esses documentos depois de emitidos: dá-lhes um identificador próprio, acesso por sector, auditoria e QR de autenticidade. A numeração do DocID é sequencial e cronológica e funciona sem internet, mas não é uma série da AGT nem substitui o código digital da AGT.",
  },
  {
    q: "Onde ficam os dados da minha empresa e estão seguros?",
    a: "Na base de dados do DocID, com cada registo separado por organização e regras de acesso na própria base de dados. Todas as noites é feita uma cópia de segurança encriptada, guardada fora do servidor, e todos os meses uma cópia é reposta para confirmar que funciona.",
  },
  {
    q: "O DocID usa inteligência artificial com os meus documentos?",
    a: "A IA sugere a categoria de um documento a partir de um excerto do texto, e a pessoa confirma. O assistente que preenche os campos e responde a perguntas só lê o texto dos documentos se o administrador da organização o permitir, e só usa os documentos que cada pessoa pode abrir. A leitura de digitalizações (OCR) é feita no próprio computador, sem enviar ficheiros para fora.",
  },
  {
    q: "Quantas pessoas podem usar e quanto custa?",
    a: "Depende do plano: 3, 10 ou 30 utilizadores, com preços em Kwanzas (veja a tabela de planos nesta página). O período de teste gratuito de 14 dias permite até 5 utilizadores.",
  },
  {
    q: "Funciona em Windows, Linux ou Mac?",
    a: "Em Windows 10 e 11 (64 bits) há o instalador normal e um instalador completo para instalar sem internet. Em Linux há um pacote .deb para Ubuntu 22.04 e compatíveis (64 bits). A versão para macOS está em preparação e será publicada na mesma página.",
  },
  {
    q: "Como actualizo a aplicação?",
    a: "A aplicação verifica actualizações ao arrancar, instala a versão mais recente e mostra o que mudou. Também pode descarregar o instalador por cima da versão antiga: os dados ficam no servidor e a sessão mantém-se.",
  },
  {
    q: "O DocID permite assinar documentos electronicamente?",
    a: "Sim. Membros da organização assinam documentos e o certificado PDF comprova quem assinou e quando. Os documentos podem ainda levar um QR de autenticidade verificável por qualquer pessoa.",
  },
  {
    q: "Posso integrar o DocID com outros sistemas?",
    a: "Sim. O DocID envia notificações por webhook quando um documento muda de estado, e pode capturar documentos enviados por e-mail para uma caixa dedicada. Integra com ERP, faturação e automatizações como o n8n.",
  },
  {
    q: "Como funciona a retenção de documentos?",
    a: "O administrador define prazos de retenção por categoria. Documentos sob legal hold não podem ser apagados até o processo terminar, e a auditoria regista todas as alterações.",
  },
  {
    q: "O DocID gera relatórios?",
    a: "Sim. Administradores exportam um CSV por mês com os documentos e identificadores emitidos, para conferência e auditoria.",
  },
];
