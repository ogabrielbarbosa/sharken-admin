import { secretMatches } from '@lps/config';
import { createAdminClient, getWorkspaceEmail, saveWorkspaceEmail } from '@lps/db';
import { connectZohoMailbox, revokeZohoToken } from '@lps/integrations';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { EMAIL_STATE_COOKIE, settingsEmailUrl } from '@/lib/email';

/** Volta do Zoho: confere o state, troca o código pelos tokens e grava a caixa do workspace. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const jar = await cookies();
  const [state, workspaceId] = (jar.get(EMAIL_STATE_COOKIE)?.value ?? '').split('.');
  jar.delete({ name: EMAIL_STATE_COOKIE, path: '/api/oauth/zoho' });
  if (url.searchParams.get('error')) return NextResponse.redirect(settingsEmailUrl({ erro: 'A conexão foi cancelada no Zoho.' }));
  if (!secretMatches(url.searchParams.get('state'), state)) return NextResponse.redirect(settingsEmailUrl({ erro: 'A conexão expirou. Tente de novo.' }));

  const { user, isAdmin, workspace } = await getSession();
  // O workspace é o de quando a conexão começou, e quem volta precisa ser dono dele.
  if (workspace.id !== workspaceId || (!isAdmin && workspace.role !== 'owner')) return NextResponse.redirect(settingsEmailUrl({ erro: 'Troque para o workspace certo e conecte de novo.' }));
  const code = url.searchParams.get('code');
  if (!code) return NextResponse.redirect(settingsEmailUrl({ erro: 'O Zoho não devolveu a autorização.' }));
  try {
    const mailbox = await connectZohoMailbox({ code, accountsServer: url.searchParams.get('accounts-server') });
    if (!mailbox.inbox_folder_id || !mailbox.sent_folder_id) throw new Error('Não achei as pastas Entrada e Enviados nessa caixa.');
    const db = createAdminClient();
    const previous = await getWorkspaceEmail(db, workspace.id);
    await saveWorkspaceEmail(db, { workspace_id: workspace.id, provider: 'zoho', connected_by: user.id, ...mailbox });
    if (previous && previous.refresh_token !== mailbox.refresh_token) await revokeZohoToken(previous);
    return NextResponse.redirect(settingsEmailUrl({ ok: `Email conectado: ${mailbox.email_address}. Os emails dos leads dos últimos 30 dias aparecem em alguns minutos.` }));
  } catch (err) {
    return NextResponse.redirect(settingsEmailUrl({ erro: (err as Error).message }));
  }
}
