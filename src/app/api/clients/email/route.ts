import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import { AUTH_COOKIE_NAME, verifyToken } from '@/lib/auth-server';
import { EmailConfigurationError, isEmailAddress, sendEmail } from '@/lib/email';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const session = token ? verifyToken(token) : null;
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.role !== 'OWNER' && !session.permissions.some(p => p.module === 'clients' && p.canWrite)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid email request' }, { status: 400 });
  }
  const { customerId, subject, text, html } = body as Record<string, unknown>;
  if (typeof customerId !== 'string' || !customerId.trim() || customerId.length > 128 ||
      typeof subject !== 'string' || !subject.trim() || subject.length > 200 || /[\r\n]/.test(subject) ||
      (text !== undefined && (typeof text !== 'string' || text.length > 100_000)) ||
      (html !== undefined && (typeof html !== 'string' || html.length > 100_000)) ||
      !(typeof text === 'string' && text.trim()) && !(typeof html === 'string' && html.trim())) {
    return NextResponse.json({ error: 'Provide customerId, a subject (up to 200 characters), and text or html (up to 100000 characters each)' }, { status: 400 });
  }

  try {
    // Resolve the destination from this shop's records, never from caller-provided addresses.
    const customer = await prisma.customer.findFirst({
      where: { id: customerId, shopId: session.shopId, isActive: true },
      select: { email: true },
    });
    if (!customer) return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
    const to = customer.email?.trim();
    if (!to || !isEmailAddress(to)) {
      return NextResponse.json({ error: 'Customer has no valid email address' }, { status: 400 });
    }
    const messageId = await sendEmail({
      to, subject: subject.trim(),
      text: typeof text === 'string' ? text : undefined,
      html: typeof html === 'string' ? html : undefined,
    });
    return NextResponse.json({ success: true, status: 'accepted', messageId }, { status: 202 });
  } catch (error) {
    // Do not expose provider messages, credentials, recipient addresses, or message contents.
    if (error instanceof EmailConfigurationError) {
      return NextResponse.json({ error: 'Email delivery is not configured' }, { status: 503 });
    }
    return NextResponse.json({ error: 'Unable to send customer email' }, { status: 502 });
  }
}
