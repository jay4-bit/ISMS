// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { generateToken } from '@/lib/auth-server';
import { proxy } from '@/proxy';
const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), sendEmail: vi.fn() }));
vi.mock('@/lib/db', () => ({ default: { customer: { findFirst: mocks.findFirst } } }));
vi.mock('@/lib/email', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/email')>(), sendEmail: mocks.sendEmail,
}));
import { POST } from '@/app/api/clients/email/route';
import { EmailConfigurationError } from '@/lib/email';

function request(body: unknown = { customerId: 'customer-1', subject: 'Order', text: 'Ready' }, role = 'OWNER', withCookie = true) {
  const token = generateToken('user-1', 'shop-1', role, role === 'MANAGER' ? [
    { module: 'clients', canRead: true, canWrite: true, canDelete: false },
  ] : []);
  return new NextRequest('http://localhost/api/clients/email', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-shop-id': 'attacker-shop',
      ...(withCookie ? { cookie: `isms_session=${token}` } : {}) }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findFirst.mockResolvedValue({ email: 'saved@example.com' });
  mocks.sendEmail.mockResolvedValue('message-1');
});

describe('customer email API', () => {
  it('requires authentication and Clients write permission in both proxy and handler', async () => {
    for (const req of [request(undefined, 'OWNER', false), request(undefined, 'CASHIER')]) {
      const expected = req.cookies.has('isms_session') ? 403 : 401;
      expect(proxy(req).status).toBe(expected);
      expect((await POST(req)).status).toBe(expected);
    }
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
  it('uses the signed shop and saved customer address, ignoring injected destination/sender', async () => {
    const req = request({ customerId: 'customer-1', subject: 'Order', html: '<p>Ready</p>', to: 'other@example.com', from: 'fake@example.com' }, 'MANAGER');
    expect(proxy(req).status).toBe(200);
    const response = await POST(req);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ success: true, status: 'accepted', messageId: 'message-1' });
    expect(mocks.findFirst).toHaveBeenCalledWith({ where: { id: 'customer-1', shopId: 'shop-1', isActive: true }, select: { email: true } });
    expect(mocks.sendEmail).toHaveBeenCalledWith({ to: 'saved@example.com', subject: 'Order', html: '<p>Ready</p>', text: undefined });
  });
  it('returns 404 for an inactive, unknown, or other-shop customer without sending', async () => {
    mocks.findFirst.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(404);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
  it.each([null, '', 'bad@example.com,other@example.com'])('rejects unusable saved customer email %s', async email => {
    mocks.findFirst.mockResolvedValue({ email });
    expect((await POST(request())).status).toBe(400);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
  it.each([null, [], {}, { customerId: 'c', subject: 'Order' },
    { customerId: 'c', subject: 'Order\nBcc: injected', text: 'Ready' },
    { customerId: 'c', subject: 'Order', text: 123 },
    { customerId: 'c', subject: 'Order', text: 'a'.repeat(100001) },
  ])('rejects invalid request bodies', async body => {
    expect((await POST(request(body))).status).toBe(400);
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });
  it('rejects malformed JSON', async () => {
    const req = request();
    vi.spyOn(req, 'json').mockRejectedValue(new SyntaxError());
    expect((await POST(req)).status).toBe(400);
  });
  it('returns 503 for missing SES configuration', async () => {
    mocks.sendEmail.mockRejectedValue(new EmailConfigurationError('secret config'));
    expect((await POST(request())).status).toBe(503);
  });
  it('does not expose provider errors or claim success on failure', async () => {
    mocks.sendEmail.mockRejectedValue(new Error('sensitive provider detail'));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'Unable to send customer email' });
  });
});
