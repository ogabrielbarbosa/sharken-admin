import { zohoAuthorizeUrl, zohoCredentials } from '@lps/integrations';
import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { EMAIL_STATE_COOKIE, settingsEmailUrl } from '@/lib/email';

/** Começa a conexão da caixa do Zoho: o dono do workspace autoriza no Zoho e volta no callback. */
export async function GET() {
  const { isAdmin, workspace } = await getSession();
  if (!isAdmin && workspace.role !== 'owner') return NextResponse.redirect(settingsEmailUrl({ erro: 'Só o dono do workspace pode conectar o email.' }));
  if (!zohoCredentials()) return NextResponse.redirect(settingsEmailUrl({ erro: 'Falta configurar ZOHO_CLIENT_ID e ZOHO_CLIENT_SECRET no .env.' }));
  const state = randomBytes(24).toString('hex');
  (await cookies()).set(EMAIL_STATE_COOKIE, `${state}.${workspace.id}`, { path: '/api/oauth/zoho', maxAge: 600, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
  return NextResponse.redirect(zohoAuthorizeUrl(state));
}
