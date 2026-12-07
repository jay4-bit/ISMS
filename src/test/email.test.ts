// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ send: vi.fn(), client: vi.fn() }));
vi.mock('@aws-sdk/client-sesv2', () => ({
  SESv2Client: class { constructor(config: unknown) { mocks.client(config); } send = mocks.send; },
  SendEmailCommand: class { constructor(public input: unknown) {} },
}));
import { EmailConfigurationError, sendEmail, sendVerificationCode, sendPasswordResetCode, sendDeletionCode } from '@/lib/email';

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AWS_REGION', 'us-east-1');
  vi.stubEnv('SES_FROM_EMAIL', 'sender@example.com');
  vi.stubEnv('SES_REPLY_TO_EMAIL', 'support@example.com');
  vi.stubEnv('SES_CONFIGURATION_SET', 'events');
  mocks.send.mockResolvedValue({ MessageId: 'ses-message' });
});

describe('SES email service', () => {
  it('sends UTF-8 text and HTML with server-controlled addresses and configuration', async () => {
    await expect(sendEmail({ to: 'customer@example.com', subject: 'Order', text: 'Ready', html: '<p>Ready</p>' })).resolves.toBe('ses-message');
    expect(mocks.client).toHaveBeenCalledWith({ region: 'us-east-1', maxAttempts: 1 });
    expect(mocks.send.mock.calls[0][0].input).toEqual({
      FromEmailAddress: 'sender@example.com', Destination: { ToAddresses: ['customer@example.com'] },
      ReplyToAddresses: ['support@example.com'], ConfigurationSetName: 'events',
      Content: { Simple: { Subject: { Data: 'Order', Charset: 'UTF-8' }, Body: {
        Text: { Data: 'Ready', Charset: 'UTF-8' }, Html: { Data: '<p>Ready</p>', Charset: 'UTF-8' },
      } } },
    });
  });
  it('rejects missing configuration without contacting AWS', async () => {
    vi.stubEnv('AWS_REGION', '');
    await expect(sendEmail({ to: 'customer@example.com', subject: 'Order', text: 'Ready' })).rejects.toBeInstanceOf(EmailConfigurationError);
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('does not report success without an SES message ID', async () => {
    mocks.send.mockResolvedValue({});
    await expect(sendEmail({ to: 'customer@example.com', subject: 'Order', text: 'Ready' })).rejects.toThrow('message ID');
  });
  it('propagates SES failures', async () => {
    mocks.send.mockRejectedValue(new Error('MessageRejected'));
    await expect(sendEmail({ to: 'customer@example.com', subject: 'Order', text: 'Ready' })).rejects.toThrow('MessageRejected');
  });
  it.each([
    [sendVerificationCode, 'Verify your Inshop email'],
    [sendPasswordResetCode, 'Reset your Inshop password'],
    [sendDeletionCode, 'Confirm your Inshop shop deletion'],
  ])('sends an existing code flow through SES', async (sendCode, subject) => {
    await sendCode('customer@example.com', '123456', '<Name>');
    const simple = mocks.send.mock.calls[0][0].input.Content.Simple;
    expect(simple.Subject.Data).toBe(subject);
    expect(simple.Body.Text.Data).toContain('123456');
    expect(simple.Body.Text.Data).toContain('10 minutes');
    expect(simple.Body.Html).toBeUndefined();
  });
});
