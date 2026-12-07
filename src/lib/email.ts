import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

export class EmailConfigurationError extends Error {}

export interface EmailMessage {
  to: string;
  subject: string;
  text?: string;
  html?: string;
}

export function isEmailAddress(value: string): boolean {
  return value.length <= 254 && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value);
}

let client: SESv2Client | undefined;
let clientRegion: string | undefined;

export async function sendEmail({ to, subject, text, html }: EmailMessage): Promise<string> {
  const region = process.env.AWS_REGION?.trim();
  const from = process.env.SES_FROM_EMAIL?.trim();
  const replyTo = process.env.SES_REPLY_TO_EMAIL?.trim();
  if (!region || !from || !isEmailAddress(from) || (replyTo && !isEmailAddress(replyTo))) {
    throw new EmailConfigurationError('Configure AWS_REGION, SES_FROM_EMAIL, and a valid optional SES_REPLY_TO_EMAIL');
  }
  if (!isEmailAddress(to) || !subject.trim() || /[\r\n]/.test(subject) || (!text?.trim() && !html?.trim())) {
    throw new Error('A valid recipient, subject, and email body are required');
  }
  if (!client || clientRegion !== region) {
    // Use the SDK credential chain (environment, shared config, or an IAM role).
    // Avoid automatic retries of an operation that can send duplicate emails.
    client = new SESv2Client({ region, maxAttempts: 1 });
    clientRegion = region;
  }
  const result = await client.send(new SendEmailCommand({
    FromEmailAddress: from,
    Destination: { ToAddresses: [to] },
    ReplyToAddresses: replyTo ? [replyTo] : undefined,
    ConfigurationSetName: process.env.SES_CONFIGURATION_SET?.trim() || undefined,
    Content: {
      Simple: {
        Subject: { Data: subject, Charset: 'UTF-8' },
        Body: {
          Text: text ? { Data: text, Charset: 'UTF-8' } : undefined,
          Html: html ? { Data: html, Charset: 'UTF-8' } : undefined,
        },
      },
    },
  }));
  if (!result.MessageId) throw new Error('SES did not return a message ID');
  return result.MessageId;
}

export async function sendVerificationCode(email: string, code: string, userName: string): Promise<void> {
  await sendEmail({
    to: email,
    subject: 'Verify your Inshop email',
    text: `Hello ${userName},\n\nYour Inshop verification code is ${code}. It expires in 10 minutes.\n\nIf you did not request this code, you can ignore this email.`,
  });
}

export async function sendPasswordResetCode(email: string, code: string, userName: string): Promise<void> {
  await sendEmail({
    to: email,
    subject: 'Reset your Inshop password',
    text: `Hello ${userName},\n\nYour Inshop password reset code is ${code}. It expires in 10 minutes.\n\nIf you did not request a password reset, you can ignore this email.`,
  });
}

export async function sendDeletionCode(email: string, code: string, shopName: string): Promise<void> {
  await sendEmail({
    to: email,
    subject: 'Confirm your Inshop shop deletion',
    text: `A deletion request was made for ${shopName}.\n\nYour confirmation code is ${code}. It expires in 10 minutes.\n\nIf you did not request this deletion, do not share or use this code.`,
  });
}
