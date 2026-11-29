import { createAdminClient } from '@lps/db';
import { countsAsClick } from '@lps/domain';
import { NextResponse } from 'next/server';

/**
 * Link rastreado de um email enviado pelo painel: conta o clique e leva ao destino.
 * Público (quem clica é o lead). Clique de robô ou no primeiro minuto não conta, mas o redirecionamento acontece igual.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse('Link inválido.', { status: 404 });
  const db = createAdminClient();
  const { data } = await db.from('email_links').select('url, emails (at)').eq('id', id).maybeSingle();
  const link = data as { url: string; emails: { at: string } | null } | null;
  if (!link) return new NextResponse('Link não encontrado.', { status: 404 });
  const count = !!link.emails && countsAsClick({ sentAt: new Date(link.emails.at), now: new Date(), userAgent: request.headers.get('user-agent') });
  // HEAD e pré-visualizações também chegam aqui; só GET conta.
  if (count && request.method === 'GET') await db.rpc('email_link_click', { p_link: id, p_count: true });
  if (!/^https?:\/\//i.test(link.url)) return new NextResponse('Link inválido.', { status: 404 });
  return NextResponse.redirect(link.url, 302);
}
