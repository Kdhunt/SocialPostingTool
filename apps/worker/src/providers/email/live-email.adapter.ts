import { randomUUID } from 'node:crypto';
import type { EmailSendRequest, ProviderSendResult } from '@ward-comms/domain';
import { appendEmailFooter } from '../communication-footer.js';
import {
  fetchProvider,
  isProviderFailure,
  LIVE_PROVIDER_TIMEOUT_MS,
  providerTimedOut,
  providerUnreachable,
  type LiveSendOptions,
} from '../live-provider-call.js';

export type EmailProviderKind = 'sendgrid' | 'resend' | 'smtp';

export interface SendGridEmailCredentials {
  provider: 'sendgrid';
  apiKey: string;
  fromAddress: string;
}

export interface ResendEmailCredentials {
  provider: 'resend';
  apiKey: string;
  fromAddress: string;
}

export interface SmtpEmailCredentials {
  provider: 'smtp';
  host: string;
  port: number;
  user: string;
  pass: string;
  fromAddress: string;
  secure?: boolean;
}

export type LiveEmailCredentials = SendGridEmailCredentials | ResendEmailCredentials | SmtpEmailCredentials;

export function parseLiveEmailCredentials(plaintext: string): LiveEmailCredentials {
  const parsed = JSON.parse(plaintext) as Partial<LiveEmailCredentials & { apiKey?: string; fromAddress?: string }>;
  if (parsed.provider === 'sendgrid') {
    if (!parsed.apiKey || !parsed.fromAddress) {
      throw new Error('SendGrid credentials must include apiKey and fromAddress.');
    }
    return { provider: 'sendgrid', apiKey: parsed.apiKey, fromAddress: parsed.fromAddress };
  }
  if (parsed.provider === 'resend') {
    if (!parsed.apiKey || !parsed.fromAddress) {
      throw new Error('Resend credentials must include apiKey and fromAddress.');
    }
    return { provider: 'resend', apiKey: parsed.apiKey, fromAddress: parsed.fromAddress };
  }
  if (parsed.provider === 'smtp') {
    const smtp = parsed as Partial<SmtpEmailCredentials>;
    if (!smtp.host || !smtp.port || !smtp.user || !smtp.pass || !smtp.fromAddress) {
      throw new Error('SMTP credentials must include host, port, user, pass, and fromAddress.');
    }
    return {
      provider: 'smtp',
      host: smtp.host,
      port: smtp.port,
      user: smtp.user,
      pass: smtp.pass,
      fromAddress: smtp.fromAddress,
      secure: smtp.secure ?? false,
    };
  }
  // Backward-compatible shape without explicit provider field.
  if (parsed.apiKey && parsed.fromAddress) {
    return { provider: 'sendgrid', apiKey: parsed.apiKey, fromAddress: parsed.fromAddress };
  }
  throw new Error('Email credentials must specify provider "sendgrid", "resend", or "smtp".');
}

/** One finalized email. `fromName` is shown as the sender's name in front of the credential's address. */
export interface LiveEmailMessage {
  toAddress: string;
  subject: string;
  body: string;
  fromName?: string;
}

/**
 * A display name safe to put in a From header: no line breaks or other control characters (header injection),
 * no quotes, backslashes or angle brackets (which would end the quoted name), and at most 70 characters.
 * Returns null when nothing usable is left.
 */
export function safeDisplayName(name: string | null | undefined): string | null {
  if (!name) return null;
  const cleaned = Array.from(name, (char) => {
    const code = char.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f || '"\\<>'.includes(char) ? ' ' : char;
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70)
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/** `"Maple Hollow Ward" <noreply@example.test>`, or just the address when there is no usable name. */
export function formatFromHeader(address: string, name: string | null | undefined): string {
  const display = safeDisplayName(name);
  return display ? `"${display}" <${address}>` : address;
}

export class LiveEmailProviderAdapter {
  constructor(private readonly options: LiveSendOptions = {}) {}

  async send(request: EmailSendRequest, credentials: LiveEmailCredentials): Promise<ProviderSendResult> {
    const body = appendEmailFooter(request.body);
    return sendLiveEmailMessage(
      { toAddress: request.toAddress, subject: request.subject, body },
      credentials,
      this.options,
    );
  }
}

/**
 * Send a finalized body (campaign adapters append the member footer first). Never throws: network failures
 * and timeouts come back as transient failures so the caller's retry policy handles them.
 */
export async function sendLiveEmailMessage(
  request: LiveEmailMessage,
  credentials: LiveEmailCredentials,
  options: LiveSendOptions = {},
): Promise<ProviderSendResult> {
  if (credentials.provider === 'sendgrid') {
    return sendViaSendGrid(request, credentials, request.body, options);
  }
  if (credentials.provider === 'resend') {
    return sendViaResend(request, credentials, request.body, options);
  }
  return sendViaSmtp(request, credentials, request.body, options);
}

async function sendViaSendGrid(
  request: LiveEmailMessage,
  credentials: SendGridEmailCredentials,
  body: string,
  options: LiveSendOptions,
): Promise<ProviderSendResult> {
  const fromName = safeDisplayName(request.fromName);
  const response = await fetchProvider('SendGrid', 'https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${credentials.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: request.toAddress }] }],
      from: fromName ? { email: credentials.fromAddress, name: fromName } : { email: credentials.fromAddress },
      subject: request.subject,
      content: [{ type: 'text/plain', value: body }],
    }),
  }, options);
  if (isProviderFailure(response)) {
    return response;
  }

  if (response.ok) {
    const messageId = response.headers.get('x-message-id') ?? `sendgrid-${randomUUID()}`;
    return { success: true, providerMessageId: messageId };
  }

  const status = response.status;
  const errorText = await response.text().catch(() => 'SendGrid request failed.');
  if (status === 401 || status === 403) {
    return { success: false, errorCode: 'unauthorized', errorMessage: 'SendGrid rejected the API key.' };
  }
  if (status === 400 || status === 422) {
    return { success: false, errorCode: 'invalid_recipient', errorMessage: errorText.slice(0, 500) };
  }
  if (status === 429) {
    return { success: false, errorCode: 'rate_limited', errorMessage: 'SendGrid rate limited the request.' };
  }
  return { success: false, errorCode: 'provider_unavailable', errorMessage: errorText.slice(0, 500) };
}

async function sendViaResend(
  request: LiveEmailMessage,
  credentials: ResendEmailCredentials,
  body: string,
  options: LiveSendOptions,
): Promise<ProviderSendResult> {
  const response = await fetchProvider('Resend', 'https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${credentials.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: formatFromHeader(credentials.fromAddress, request.fromName),
      to: [request.toAddress],
      subject: request.subject,
      text: body,
    }),
  }, options);
  if (isProviderFailure(response)) {
    return response;
  }

  const payload = (await response.json().catch(() => ({}))) as {
    id?: string;
    message?: string;
    name?: string;
  };

  if (response.ok && payload.id) {
    return { success: true, providerMessageId: payload.id };
  }

  const status = response.status;
  const errorText = payload.message ?? payload.name ?? 'Resend request failed.';
  if (status === 401 || status === 403) {
    return { success: false, errorCode: 'unauthorized', errorMessage: 'Resend rejected the API key.' };
  }
  if (status === 400 || status === 422) {
    return { success: false, errorCode: 'invalid_recipient', errorMessage: errorText.slice(0, 500) };
  }
  if (status === 429) {
    return { success: false, errorCode: 'rate_limited', errorMessage: 'Resend rate limited the request.' };
  }
  return { success: false, errorCode: 'provider_unavailable', errorMessage: errorText.slice(0, 500) };
}

async function sendViaSmtp(
  request: LiveEmailMessage,
  credentials: SmtpEmailCredentials,
  body: string,
  options: LiveSendOptions,
): Promise<ProviderSendResult> {
  const timeoutMs = options.timeoutMs ?? LIVE_PROVIDER_TIMEOUT_MS;
  try {
    const nodemailer = await import('nodemailer');
    const transport = nodemailer.createTransport({
      host: credentials.host,
      port: credentials.port,
      secure: credentials.secure ?? false,
      auth: { user: credentials.user, pass: credentials.pass },
      // nodemailer's defaults are 2 minutes to connect and 10 minutes of socket idle.
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    });
    const info = await transport.sendMail({
      from: formatFromHeader(credentials.fromAddress, request.fromName),
      to: request.toAddress,
      subject: request.subject,
      text: body,
    });
    return { success: true, providerMessageId: info.messageId ?? `smtp-${randomUUID()}` };
  } catch (error) {
    return classifySmtpError(error, timeoutMs);
  }
}

/**
 * Maps a nodemailer error by its code and SMTP reply code. A 4xx reply (for example greylisting) is temporary,
 * so it stays retryable even when it is about the recipient.
 */
function classifySmtpError(error: unknown, timeoutMs: number): ProviderSendResult {
  const details = error as { code?: unknown; responseCode?: unknown; message?: unknown } | null;
  const code = typeof details?.code === 'string' ? details.code : '';
  const responseCode = typeof details?.responseCode === 'number' ? details.responseCode : null;
  const message = typeof details?.message === 'string' ? details.message.slice(0, 500) : 'SMTP send failed.';
  const temporary = responseCode !== null && responseCode >= 400 && responseCode < 500;

  if (code === 'EAUTH') {
    return { success: false, errorCode: 'unauthorized', errorMessage: 'The SMTP server rejected the username or password.' };
  }
  if (code === 'EENVELOPE' || (code === '' && /recipient/i.test(message))) {
    return temporary
      ? { success: false, errorCode: 'provider_unavailable', errorMessage: message }
      : { success: false, errorCode: 'invalid_recipient', errorMessage: message };
  }
  if (code === 'ETIMEDOUT' || /timeout/i.test(message)) {
    return providerTimedOut('The SMTP server', timeoutMs);
  }
  if (code === 'ECONNECTION' || code === 'ESOCKET' || code === 'EDNS' || code === 'ECONNREFUSED') {
    return providerUnreachable('The SMTP server', error, timeoutMs);
  }
  return { success: false, errorCode: 'provider_unavailable', errorMessage: message };
}
