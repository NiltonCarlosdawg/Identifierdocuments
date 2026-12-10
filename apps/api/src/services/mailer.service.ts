import nodemailer from "nodemailer";
import { logger } from "../lib/logger";

const SMTP_HOST = process.env.SMTP_HOST || "";
const SMTP_PORT = parseInt(process.env.SMTP_PORT || "587", 10);
const SMTP_USER = process.env.SMTP_USER || "";
const SMTP_PASS = process.env.SMTP_PASS || "";
const SMTP_FROM = process.env.SMTP_FROM || "DocID <no-reply@docid.local>";
const SMTP_SECURE = process.env.SMTP_SECURE === "true";
const IS_PROD = process.env.NODE_ENV === "production";

let transporter: nodemailer.Transporter | null = null;

function getTransporter(): nodemailer.Transporter | null {
  if (!SMTP_HOST) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_SECURE,
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
      connectionTimeout: 5000,
      socketTimeout: 5000,
    });
  }
  return transporter;
}

export function isSmtpConfigured(): boolean {
  return Boolean(SMTP_HOST);
}

export async function sendInviteEmail(to: string, fullName: string, orgName: string, password: string): Promise<boolean> {
  const t = getTransporter();
  const bodyText =
    `Olá ${fullName},\n\n` +
    `Foi convidado para a organização "${orgName}" no DocID.\n\n` +
    `Email: ${to}\n` +
    `Password temporária: ${password}\n\n` +
    `Altere a password no primeiro acesso (Perfil).\n`;
  if (!t) {
    logger.warn({ to }, "SMTP não configurado — convite não enviado por email.");
    // Nunca imprimir password em produção
    if (!IS_PROD) {
      logger.info(`Convite para ${to}: password temporária ${password}`);
    }
    return false;
  }
  await t.sendMail({
    from: SMTP_FROM,
    to,
    subject: `DocID — Convite para ${orgName}`,
    text: bodyText,
    html: `<p>Olá ${fullName},</p>` +
      `<p>Foi convidado para a organização <strong>${orgName}</strong> no DocID.</p>` +
      `<p>Email: <strong>${to}</strong><br/>Password temporária: <strong>${password}</strong></p>` +
      `<p>Altere a password no primeiro acesso (Perfil).</p>`,
  });
  return true;
}

/** Os pedidos vêm de um formulário público: tudo o que entra no HTML é escapado. */
function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export interface OrderNotification {
  id: string;
  tenantName: string;
  contactName?: string | null;
  planName: string;
  paymentMethod: string;
  phone: string | null;
  contactEmail: string | null;
  status: string;
}

export async function sendOrderReceivedEmail(toProvider: string, order: OrderNotification): Promise<boolean> {
  const t = getTransporter();
  const linhas = [
    `Pedido de subscrição recebido (${order.id}).`,
    `Organização: ${order.tenantName}`,
    `Contacto: ${order.contactName || "não indicado"}`,
    `Plano: ${order.planName}`,
    `Forma de pagamento: ${order.paymentMethod}`,
    `Telefone: ${order.phone || "não indicado"}`,
    `Email de contacto: ${order.contactEmail || "não indicado"}`,
    `Estado: ${order.status}`,
  ];
  const bodyText = `Olá,\n\n${linhas.join("\n")}\n`;
  if (!t) {
    logger.warn({ to: toProvider }, "SMTP não configurado — pedido não notificado por email.");
    if (!IS_PROD) logger.info(linhas.join(" | "));
    return false;
  }
  await t.sendMail({
    from: SMTP_FROM,
    to: toProvider,
    subject: `DocID — Novo pedido de subscrição: ${order.tenantName}`,
    text: bodyText,
    html: `<p>Olá,</p><p>Pedido de subscrição recebido (<strong>${esc(order.id)}</strong>).</p>` +
      `<p>Organização: <strong>${esc(order.tenantName)}</strong><br/>` +
      `Contacto: ${esc(order.contactName || "não indicado")}<br/>` +
      `Plano: <strong>${esc(order.planName)}</strong><br/>` +
      `Forma de pagamento: <strong>${esc(order.paymentMethod)}</strong><br/>` +
      `Telefone: ${esc(order.phone || "não indicado")}<br/>` +
      `Email de contacto: ${esc(order.contactEmail || "não indicado")}<br/>` +
      `Estado: <strong>${esc(order.status)}</strong></p>`,
  });
  return true;
}

export interface SubscriptionActiveInfo {
  tenantName: string;
  planName: string;
  expiresAt: Date;
}

export async function sendSubscriptionActiveEmail(to: string, info: SubscriptionActiveInfo): Promise<boolean> {
  const t = getTransporter();
  const fim = info.expiresAt.toISOString().slice(0, 10);
  const bodyText = `Olá,\n\nA sua subscrição no DocID foi concluída.\n\n` +
    `Organização: ${info.tenantName}\n` +
    `Plano: ${info.planName}\n` +
    `Válida até: ${fim}\n`;
  if (!t) {
    logger.warn({ to }, "SMTP não configurado — subscrição concluída não notificada por email.");
    if (!IS_PROD) logger.info(`Subscrição concluída para ${to}: ${info.planName} até ${fim}`);
    return false;
  }
  await t.sendMail({
    from: SMTP_FROM,
    to,
    subject: "DocID — Subscrição concluída",
    text: bodyText,
    html: `<p>Olá,</p><p>A sua <strong>subscrição concluída</strong> no DocID está ativa.</p>` +
      `<p>Organização: <strong>${esc(info.tenantName)}</strong><br/>` +
      `Plano: <strong>${esc(info.planName)}</strong><br/>` +
      `Válida até: <strong>${fim}</strong></p>`,
  });
  return true;
}

export interface OrderRejectedInfo {
  tenantName: string;
  planName: string;
  reason: string;
}

export async function sendOrderRejectedEmail(to: string, info: OrderRejectedInfo): Promise<boolean> {
  const t = getTransporter();
  const bodyText = `Olá,\n\nO seu pedido de subscrição no DocID foi rejeitado.\n\n` +
    `Organização: ${info.tenantName}\n` +
    `Plano: ${info.planName}\n` +
    `Motivo: ${info.reason}\n\n` +
    `Pode submeter um novo pedido pelo checkout.\n`;
  if (!t) {
    logger.warn({ to }, "SMTP não configurado — rejeição não notificada por email.");
    if (!IS_PROD) logger.info(`Pedido rejeitado para ${to}: ${info.reason}`);
    return false;
  }
  await t.sendMail({
    from: SMTP_FROM,
    to,
    subject: "DocID — Pedido de subscrição rejeitado",
    text: bodyText,
    html: `<p>Olá,</p><p>O seu pedido de subscrição no DocID foi rejeitado.</p>` +
      `<p>Organização: <strong>${esc(info.tenantName)}</strong><br/>` +
      `Plano: <strong>${esc(info.planName)}</strong><br/>` +
      `Motivo: <strong>${esc(info.reason)}</strong></p>` +
      `<p>Pode submeter um novo pedido pelo checkout.</p>`,
  });
  return true;
}

const datePT = (d: Date) => new Intl.DateTimeFormat("pt-PT", {
  timeZone: "UTC", day: "numeric", month: "long", year: "numeric",
}).format(d);

export interface ProviderExpiryAlertInfo {
  tenantId: string;
  tenantName: string;
  contactEmail: string | null;
}

export async function sendProviderExpiryAlertEmail(to: string, info: ProviderExpiryAlertInfo): Promise<boolean> {
  const t = getTransporter();
  const data = datePT(new Date());
  const bodyText = `Olá,\n\nA licença da organização "${info.tenantName}" no DocID terminou (${data}). Entra agora nos dias de tolerância.\n\n` +
    `ID da organização: ${info.tenantId}\n` +
    `Email de contacto: ${info.contactEmail || "não indicado"}\n`;
  if (!t || !to) {
    logger.warn({ to: to || "(não configurado)" }, "SMTP/provedora sem configuração — alerta de expiração não enviado.");
    if (!IS_PROD) logger.info(`Alerta à provedora: licença de ${info.tenantName} terminou (${info.tenantId}) — contacto ${info.contactEmail || "não indicado"}`);
    return false;
  }
  await t.sendMail({
    from: SMTP_FROM,
    to,
    subject: `DocID — Licença terminou: ${info.tenantName}`,
    text: bodyText,
    html: `<p>Olá,</p><p>A licença da organização <strong>${esc(info.tenantName)}</strong> no DocID terminou (<strong>${data}</strong>). Entra agora nos dias de tolerância.</p>` +
      `<p>ID da organização: <strong>${info.tenantId}</strong><br/>` +
      `Email de contacto: ${esc(info.contactEmail || "não indicado")}</p>`,
  });
  return true;
}

export async function sendResetPasswordEmail(to: string, token: string): Promise<void> {
  const t = getTransporter();
  if (!t) {
    logger.warn({ to }, "SMTP não configurado — reset não enviado por email.");
    if (!IS_PROD) {
      logger.info(`Reset token para ${to}: ${token}`);
    }
    return;
  }
  await t.sendMail({
    from: SMTP_FROM,
    to,
    subject: "DocID — Repor password",
    text: `Recebemos um pedido para repor a password da sua conta DocID.\n\n` +
      `O seu código de redefinição é:\n\n${token}\n\n` +
      `Este código expira em 15 minutos e só pode ser usado uma vez.\n\n` +
      `Se não foi você que pediu, ignore este email.`,
    html: `<p>Recebemos um pedido para repor a password da sua conta DocID.</p>` +
      `<p>O seu código de redefinição é:</p>` +
      `<p style="font-size:20px;font-weight:bold;letter-spacing:2px">${token}</p>` +
      `<p>Este código expira em <strong>15 minutos</strong> e só pode ser usado uma vez.</p>` +
      `<p>Se não foi você que pediu, ignore este email.</p>`,
  });
}

export async function sendLoginCodeEmail(to: string, code: string): Promise<void> {
  const t = getTransporter();
  if (!t) {
    logger.warn({ to }, "SMTP não configurado — código de entrada não enviado por email.");
    if (!IS_PROD) logger.info(`Código de entrada para ${to}: ${code}`);
    return;
  }
  await t.sendMail({
    from: SMTP_FROM,
    to,
    subject: "DocID — Código para entrar",
    text: `O seu código para entrar no DocID é:\n\n${code}\n\n` +
      `Este código expira em 10 minutos e só pode ser usado uma vez.\n\n` +
      `Se não foi você que pediu, ignore este email.`,
    html: `<p>O seu código para entrar no DocID é:</p>` +
      `<p style="font-size:20px;font-weight:bold;letter-spacing:2px">${code}</p>` +
      `<p>Este código expira em <strong>10 minutos</strong> e só pode ser usado uma vez.</p>` +
      `<p>Se não foi você que pediu, ignore este email.</p>`,
  });
}

export async function sendCaptureConfirmationEmail(to: string, identifier: string): Promise<void> {
  const t = getTransporter();
  const bodyText = `Recebemos o seu e-mail e registámos o documento ${identifier}.\n\n` +
    `Pode consultá-lo na aplicação DocID.\n`;
  if (!t) {
    logger.warn({ to }, "SMTP não configurado — confirmação de captura não enviada.");
    if (process.env.NODE_ENV !== "production") logger.info(`Captura confirmada para ${to}: ${identifier}`);
    return;
  }
  await t.sendMail({
    from: SMTP_FROM,
    to,
    subject: `DocID — Documento recebido: ${identifier}`,
    text: bodyText,
    html: `<p>Recebemos o seu e-mail e registámos o documento <strong>${identifier}</strong>.</p><p>Pode consultá-lo na aplicação DocID.</p>`,
  });
}

export async function sendEmailMfaCode(to: string, code: string): Promise<void> {
  const t = getTransporter();
  if (!t) {
    logger.warn({ to }, "SMTP não configurado — código de verificação não enviado por email.");
    if (!IS_PROD) logger.info(`Código de verificação para ${to}: ${code}`);
    return;
  }
  await t.sendMail({
    from: SMTP_FROM,
    to,
    subject: "DocID — Código de verificação",
    text: `O seu código de verificação do DocID é:\n\n${code}\n\n` +
      `Este código expira em 10 minutos e só pode ser usado uma vez.\n\n` +
      `Se não foi você que pediu, ignore este email.`,
    html: `<p>O seu código de verificação do DocID é:</p>` +
      `<p style="font-size:20px;font-weight:bold;letter-spacing:2px">${code}</p>` +
      `<p>Este código expira em <strong>10 minutos</strong> e só pode ser usado uma vez.</p>` +
      `<p>Se não foi você que pediu, ignore este email.</p>`,
  });
}
