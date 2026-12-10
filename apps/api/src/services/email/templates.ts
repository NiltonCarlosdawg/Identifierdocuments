/**
 * Templates de e-mail (HTML responsivo + texto simples).
 *
 * Regras:
 * - Todas as variáveis passam por `esc()`: o título de um documento ou o nome de um
 *   utilizador nunca podem injectar HTML no e-mail.
 * - Layout em tabelas com estilos inline (o que o Outlook, o Gmail e a app Mail suportam).
 * - Os templates são renderizados no momento do envio a partir de `template_data`,
 *   por isso uma correcção ao template aplica-se também aos e-mails ainda na fila.
 */

/** Marca da organização (0066), carregada pelo worker e injectada em cada e-mail. */
export interface EmailBranding {
  logoUrl?: string | null;
  accentColor?: string | null;
  footerNote?: string | null;
}

export interface DocumentApprovedData {
  tenantName: string;
  branding?: EmailBranding | null;
  recipientName: string;
  documentIdentifier: string;
  documentTitle: string;
  approverName: string;
  approvedAt: string; // ISO 8601
  notes?: string | null;
  link?: string | null;
}

export interface DocumentSharedData {
  tenantName: string;
  branding?: EmailBranding | null;
  recipientName: string;
  senderName: string;
  documentIdentifier: string;
  documentTitle: string;
  summary?: string | null;
  sectorName?: string | null; // preenchido quando a partilha foi com o sector do destinatário
  sharedAt: string; // ISO 8601
  link?: string | null;
  /** O PDF do documento segue em anexo a este e-mail. */
  attachment?: boolean;
}

export interface TestEmailData {
  tenantName: string;
  branding?: EmailBranding | null;
  sender: string;
}

/**
 * Aviso genérico de "acção que pede atenção" (pedido de aprovação, recusa, password
 * alterada, novo dispositivo...). Os handlers em tenant-email.service.ts montam estes
 * dados; aqui só há texto simples, por isso tudo passa por esc().
 */
export interface AttentionData {
  tenantName: string;
  branding?: EmailBranding | null;
  recipientName: string;
  /** Título no corpo do e-mail. */
  title: string;
  subject: string;
  /** Etiqueta curta acima do título (ex.: "Aprovação pendente"). */
  badge?: string | null;
  tone?: "info" | "warning" | "danger" | "success";
  /** Parágrafos de introdução (texto simples). */
  intro: string[];
  rows?: Array<[string, string]>;
  /** Citação destacada, ex.: o motivo de uma recusa. */
  note?: { label: string; text: string } | null;
  /** O que o destinatário deve fazer a seguir. */
  action?: string | null;
  /** Data do evento (ISO 8601), mostrada como "Data e hora". */
  at?: string | null;
  /** Para documentos: o worker gera um link de download assinado no envio. */
  withLink?: boolean;
  /** `sign`: formulário de assinatura; `approval`: aprovar/recusar; `download` (defeito): documento. */
  linkKind?: "sign" | "approval" | "download";
  /** Pedido de assinatura, usado para gerar o link do e-mail. */
  requestId?: string | null;
  /** Pedido de aprovação, usado para gerar o link do e-mail. */
  approvalId?: string | null;
  link?: string | null;
  linkLabel?: string | null;
  /** Texto pequeno debaixo do botão (defeito: aviso do link pessoal). */
  linkNote?: string | null;
  /** Mês do relatório (AAAA-MM), usado pelo worker para gerar o PDF. */
  month?: string | null;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Só aceitamos links http(s); qualquer outra coisa (ex.: javascript:) é descartada. */
function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Remove quebras de linha do assunto (evita injecção de cabeçalhos) e limita o tamanho. */
function cleanSubject(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim().slice(0, 200);
}

export function formatDateTime(iso: string, timeZone = process.env.EMAIL_TIMEZONE || "Africa/Luanda", lang: string = "pt"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const locale = lang === "en" ? "en-GB" : "pt-PT";
  const parts = new Intl.DateTimeFormat(locale, {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return lang === "en"
    ? `${get("day")}/${get("month")}/${get("year")} at ${get("hour")}:${get("minute")}`
    : `${get("day")}/${get("month")}/${get("year")} às ${get("hour")}h${get("minute")}`;
}

const COLORS = {
  bg: "#f3f4f6",
  card: "#ffffff",
  text: "#1f2937",
  muted: "#6b7280",
  border: "#e5e7eb",
  primary: "#1d4ed8",
  success: "#047857",
  successBg: "#ecfdf5",
};

const TONES: Record<NonNullable<AttentionData["tone"]>, { fg: string; bg: string }> = {
  info: { fg: "#1d4ed8", bg: "#eff6ff" },
  warning: { fg: "#b45309", bg: "#fffbeb" },
  danger: { fg: "#b91c1c", bg: "#fef2f2" },
  success: { fg: COLORS.success, bg: COLORS.successBg },
};

function row(label: string, value: string): string {
  return `<tr>
    <td style="padding:8px 0;color:${COLORS.muted};font-size:14px;width:38%;vertical-align:top;">${esc(label)}</td>
    <td style="padding:8px 0;color:${COLORS.text};font-size:14px;font-weight:600;vertical-align:top;">${value}</td>
  </tr>`;
}

/** Cor principal da marca; qualquer valor fora de #RRGGBB cai na cor do DocID. */
export function accentOf(branding?: EmailBranding | null): string {
  return branding?.accentColor && /^#[0-9a-fA-F]{6}$/.test(branding.accentColor) ? branding.accentColor : COLORS.primary;
}

function button(url: string, label: string, accent = COLORS.primary): string {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0 8px;">
    <tr><td style="border-radius:6px;background:${esc(accent)};">
      <a href="${esc(url)}" target="_blank" rel="noopener"
         style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px;">${esc(label)}</a>
    </td></tr>
  </table>`;
}

function layout(opts: {
  preheader: string; tenantName: string; badge?: string; tone?: { fg: string; bg: string }; title: string; body: string;
  branding?: EmailBranding | null;
  lang?: string;
}): string {
  const tone = opts.tone ?? { fg: COLORS.success, bg: COLORS.successBg };
  const lang = opts.lang ?? "pt";
  const logo = safeUrl(opts.branding?.logoUrl);
  const badge = opts.badge
    ? `<div style="display:inline-block;padding:4px 10px;border-radius:999px;background:${tone.bg};color:${tone.fg};font-size:12px;font-weight:700;letter-spacing:.3px;text-transform:uppercase;margin-bottom:12px;">${esc(opts.badge)}</div>`
    : "";
  return `<!doctype html>
<html lang="${lang === "en" ? "en" : "pt"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<title>${esc(opts.title)}</title>
<style>
  @media (max-width:620px){ .container{width:100% !important;} .px{padding-left:20px !important;padding-right:20px !important;} }
</style>
</head>
<body style="margin:0;padding:0;background:${COLORS.bg};font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(opts.preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${COLORS.bg};">
  <tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" class="container" width="600" cellspacing="0" cellpadding="0" border="0" style="width:600px;max-width:600px;">
      ${logo ? `<tr><td class="px" style="padding:0 32px 12px;"><img src="${esc(logo)}" alt="${esc(opts.tenantName)}" height="32" style="height:32px;max-width:180px;display:block;border:0;"></td></tr>` : ""}
      <tr><td class="px" style="padding:0 32px 16px;color:${COLORS.muted};font-size:13px;font-weight:600;">${esc(opts.tenantName)}</td></tr>
      <tr><td class="px" style="background:${COLORS.card};border:1px solid ${COLORS.border};border-radius:10px;padding:32px;">
        ${badge}
        <h1 style="margin:0 0 16px;font-size:20px;line-height:1.35;color:${COLORS.text};">${esc(opts.title)}</h1>
        ${opts.body}
      </td></tr>
      <tr><td class="px" style="padding:16px 32px;color:${COLORS.muted};font-size:12px;line-height:1.5;">
        ${lang === "en" ? "Automatic message sent by " + esc(opts.tenantName) + " via DocID. You do not need to reply to this email." : "Mensagem automática enviada por " + esc(opts.tenantName) + " através do DocID. Não responda a este e-mail se não for necessário."}
        ${opts.branding?.footerNote ? `<div style="margin-top:6px;color:${COLORS.text};">${esc(opts.branding.footerNote)}</div>` : ""}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

export function renderDocumentApproved(d: DocumentApprovedData, lang: string = "pt"): RenderedEmail {
  const when = formatDateTime(d.approvedAt, undefined, lang);
  const link = safeUrl(d.link);
  const accent = accentOf(d.branding);
  const en = lang === "en";
  const subject = cleanSubject(en ? `Document approved: ${d.documentIdentifier} — ${d.documentTitle}` : `Documento aprovado: ${d.documentIdentifier} — ${d.documentTitle}`);
  const notes = d.notes?.trim()
    ? `<div style="margin-top:16px;padding:12px 14px;border-left:3px solid ${COLORS.border};color:${COLORS.text};font-size:14px;line-height:1.5;">
         <div style="color:${COLORS.muted};font-size:12px;margin-bottom:4px;">${en ? "Notes from" : "Observações de"} ${esc(d.approverName)}</div>${esc(d.notes.trim())}
       </div>`
    : "";
  const body = `
    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${COLORS.text};">${en ? "Hello" : "Olá"} ${esc(d.recipientName)},</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${COLORS.text};">${en ? "The document" : "O documento"} <strong>${esc(d.documentTitle)}</strong> ${en ? "was approved." : "foi aprovado."}</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid ${COLORS.border};border-bottom:1px solid ${COLORS.border};margin:8px 0;">
      ${row(en ? "Identifier" : "Identificador", esc(d.documentIdentifier))}
      ${row(en ? "Document" : "Documento", esc(d.documentTitle))}
      ${row(en ? "Approved by" : "Aprovado por", esc(d.approverName))}
      ${row(en ? "Date and time" : "Data e hora", esc(when))}
    </table>
    ${notes}
    ${link ? button(link, en ? "View document" : "Ver documento", accent) : ""}
    ${link ? `<p style="margin:8px 0 0;font-size:12px;color:${COLORS.muted};">${en ? "The link is personal and expires. You can also open the document in the DocID app." : "O link é pessoal e expira. Também pode abrir o documento na aplicação DocID."}</p>` : ""}`;
  const text = [
    `${en ? "Hello" : "Olá"} ${d.recipientName},`,
    ``,
    `${en ? "The document" : "O documento"} "${d.documentTitle}" ${en ? "was approved." : "foi aprovado."}`,
    ``,
    `${en ? "Identifier" : "Identificador"}: ${d.documentIdentifier}`,
    `${en ? "Approved by" : "Aprovado por"}: ${d.approverName}`,
    `${en ? "Date and time" : "Data e hora"}: ${when}`,
    d.notes?.trim() ? `${en ? "Notes" : "Observações"}: ${d.notes.trim()}` : null,
    link ? `\n${en ? "View document" : "Ver documento"}: ${link}` : null,
    ``,
    `— ${d.tenantName} (DocID)`,
  ].filter((l) => l !== null).join("\n");
  return {
    subject,
    text,
    html: layout({ preheader: en ? `${d.approverName} approved ${d.documentIdentifier}.` : `${d.approverName} aprovou ${d.documentIdentifier}.`, tenantName: d.tenantName, badge: en ? "Approved" : "Aprovado", title: en ? "Document approved" : "Documento aprovado", body, branding: d.branding, lang }),
  };
}

export function renderDocumentShared(d: DocumentSharedData, lang: string = "pt"): RenderedEmail {
  const when = formatDateTime(d.sharedAt, undefined, lang);
  const link = safeUrl(d.link);
  const accent = accentOf(d.branding);
  const en = lang === "en";
  const subject = cleanSubject(en ? `${d.senderName} sent you a document: ${d.documentTitle}` : `${d.senderName} enviou-lhe um documento: ${d.documentTitle}`);
  const target = d.sectorName ? (en ? ` with sector <strong>${esc(d.sectorName)}</strong>` : ` com o sector <strong>${esc(d.sectorName)}</strong>`) : (en ? " with you" : " consigo");
  const summary = d.summary?.trim()
    ? `<p style="margin:16px 0 0;font-size:14px;line-height:1.6;color:${COLORS.text};"><span style="color:${COLORS.muted};">${en ? "Summary" : "Resumo"}:</span> ${esc(d.summary.trim())}</p>`
    : "";
  const body = `
    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${COLORS.text};">${en ? "Hello" : "Olá"} ${esc(d.recipientName)},</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${COLORS.text};"><strong>${esc(d.senderName)}</strong> ${en ? "shared a document" : "partilhou um documento"}${target}.</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid ${COLORS.border};border-bottom:1px solid ${COLORS.border};margin:8px 0;">
      ${row(en ? "Document" : "Documento", esc(d.documentTitle))}
      ${row(en ? "Identifier" : "Identificador", esc(d.documentIdentifier))}
      ${row(en ? "Sent by" : "Enviado por", esc(d.senderName))}
      ${row(en ? "Date and time" : "Data e hora", esc(when))}
    </table>
    ${summary}
    ${d.attachment ? `<p style="margin:16px 0 0;font-size:14px;line-height:1.6;color:${COLORS.text};"><span style="color:${COLORS.muted};">${en ? "Attachment" : "Anexo"}:</span> ${en ? "the document is attached to this email (PDF)." : "o documento segue em anexo a este e-mail (PDF)."}</p>` : ""}
    ${link ? button(link, en ? "Open document" : "Abrir documento", accent) : ""}
    ${link ? `<p style="margin:8px 0 0;font-size:12px;color:${COLORS.muted};">${en ? "The link is personal, expires and only works while you have access to the document." : "O link é pessoal, expira e só funciona enquanto tiver acesso ao documento."}</p>` : `<p style="margin:16px 0 0;font-size:14px;color:${COLORS.muted};">${en ? "Open the DocID app to view the document." : "Abra a aplicação DocID para consultar o documento."}</p>`}`;
  const text = [
    `${en ? "Hello" : "Olá"} ${d.recipientName},`,
    ``,
    `${d.senderName} ${en ? "shared a document" : "partilhou um documento"}${d.sectorName ? (en ? ` with sector ${d.sectorName}` : ` com o sector ${d.sectorName}`) : (en ? " with you" : " consigo")}.`,
    ``,
    `${en ? "Document" : "Documento"}: ${d.documentTitle}`,
    `${en ? "Identifier" : "Identificador"}: ${d.documentIdentifier}`,
    `${en ? "Sent by" : "Enviado por"}: ${d.senderName}`,
    `${en ? "Date and time" : "Data e hora"}: ${when}`,
    d.summary?.trim() ? `${en ? "Summary" : "Resumo"}: ${d.summary.trim()}` : null,
    d.attachment ? `${en ? "Attachment" : "Anexo"}: ${en ? "the document is attached to this email (PDF)." : "o documento segue em anexo a este e-mail (PDF)."}` : null,
    link ? `\n${en ? "Open document" : "Abrir documento"}: ${link}` : `\n${en ? "Open the DocID app to view the document." : "Abra a aplicação DocID para consultar o documento."}`,
    ``,
    `— ${d.tenantName} (DocID)`,
  ].filter((l) => l !== null).join("\n");
  return {
    subject,
    text,
    html: layout({ preheader: en ? `${d.senderName} sent you ${d.documentIdentifier}.` : `${d.senderName} enviou-lhe ${d.documentIdentifier}.`, tenantName: d.tenantName, title: en ? "You received a document" : "Recebeu um documento", body, branding: d.branding, lang }),
  };
}

export function renderTestEmail(d: TestEmailData, lang: string = "pt"): RenderedEmail {
  const en = lang === "en";
  const body = `<p style="margin:0;font-size:15px;line-height:1.6;color:${COLORS.text};">${en ? "This is a test email. If you received it, sending from" : "Este é um e-mail de teste. Se o recebeu, o envio a partir de"} <strong>${esc(d.sender)}</strong> ${en ? "is working." : "está a funcionar."}</p>`;
  return {
    subject: cleanSubject(en ? `Sending test — ${d.tenantName}` : `Teste de envio — ${d.tenantName}`),
    text: `${en ? "This is a test email. If you received it, sending from" : "Este é um e-mail de teste. Se o recebeu, o envio a partir de"} ${d.sender} ${en ? "is working." : "está a funcionar."}\n\n— ${d.tenantName} (DocID)`,
    html: layout({ preheader: en ? "Email configuration test." : "Teste de configuração de e-mail.", tenantName: d.tenantName, title: en ? "Email configuration OK" : "Configuração de e-mail OK", body, branding: d.branding, lang }),
  };
}

export function renderAttention(d: AttentionData, lang: string = "pt"): RenderedEmail {
  const en = lang === "en";
  const link = safeUrl(d.link);
  const tone = TONES[d.tone ?? "info"] ?? TONES.info;
  const rows = [...(d.rows ?? [])];
  if (d.at) rows.push([en ? "Date and time" : "Data e hora", formatDateTime(d.at, undefined, lang)]);
  const p = (t: string) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${COLORS.text};">${esc(t)}</p>`;
  const table = rows.length
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid ${COLORS.border};border-bottom:1px solid ${COLORS.border};margin:8px 0;">
      ${rows.map(([k, v]) => row(k, esc(v))).join("")}
    </table>`
    : "";
  const note = d.note?.text?.trim()
    ? `<div style="margin-top:16px;padding:12px 14px;border-left:3px solid ${tone.fg};color:${COLORS.text};font-size:14px;line-height:1.5;">
         <div style="color:${COLORS.muted};font-size:12px;margin-bottom:4px;">${esc(d.note.label)}</div>${esc(d.note.text.trim())}
       </div>`
    : "";
  const action = d.action ? `<p style="margin:16px 0 0;font-size:14px;line-height:1.6;color:${COLORS.text};">${esc(d.action)}</p>` : "";
  const body = `
    ${p(`${en ? "Hello" : "Olá"} ${d.recipientName},`)}
    ${d.intro.map(p).join("")}
    ${table}
    ${note}
    ${action}
    ${link ? button(link, d.linkLabel || (en ? "Open document" : "Abrir documento"), accentOf(d.branding)) : ""}
    ${link ? `<p style="margin:8px 0 0;font-size:12px;color:${COLORS.muted};">${esc(d.linkNote || (en ? "The link is personal, expires and only works while you have access to the document." : "O link é pessoal, expira e só funciona enquanto tiver acesso ao documento."))}</p>` : ""}`;
  const text = [
    `${en ? "Hello" : "Olá"} ${d.recipientName},`,
    ``,
    ...d.intro.flatMap((t) => [t, ``]),
    ...rows.map(([k, v]) => `${k}: ${v}`),
    d.note?.text?.trim() ? `\n${d.note.label}: ${d.note.text.trim()}` : null,
    d.action ? `\n${d.action}` : null,
    link ? `\n${d.linkLabel || (en ? "Open document" : "Abrir documento")}: ${link}` : null,
    ``,
    `— ${d.tenantName} (DocID)`,
  ].filter((l) => l !== null).join("\n");
  return {
    subject: cleanSubject(d.subject),
    text,
    html: layout({ preheader: d.intro[0] ?? d.title, tenantName: d.tenantName, badge: d.badge ?? undefined, tone, title: d.title, body, branding: d.branding, lang }),
  };
}

export function renderEmail(eventType: string, data: Record<string, unknown>, lang: string = "pt"): RenderedEmail {
  switch (eventType) {
    case "document_approved": return renderDocumentApproved(data as unknown as DocumentApprovedData, lang);
    case "document_shared": return renderDocumentShared(data as unknown as DocumentSharedData, lang);
    case "test": return renderTestEmail(data as unknown as TestEmailData, lang);
    case "approval_requested":
    case "access_requested":
    case "document_rejected":
    case "password_changed":
    case "role_granted":
    case "device_registered":
    case "identifier_cancelled":
    case "license_alert":
    case "document_expiring":
    case "signature_requested":
    case "signature_completed":
    case "signature_declined":
    case "daily_digest":
    case "delivery_alert":
    case "report_ready":
    case "document_commented":
      return renderAttention(data as unknown as AttentionData, lang);
    default: throw new Error(`Template desconhecido: ${eventType}`);
  }
}
