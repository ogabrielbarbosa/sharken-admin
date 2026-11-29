import { createAdminClient } from '@lps/db';
import { countsAsClick } from '@lps/domain';
import { NextResponse } from 'next/server';

/**
 * Link rastreado da página ou do vídeo enviado ao lead: conta a abertura e leva ao destino.
 * Público (quem clica é o lead). Link sem envio, clique de robô ou no primeiro minuto não conta, mas o redirecionamento acontece igual.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse('Link inválido.', { status: 404 });
  const db = createAdminClient();
  const { data } = await db.from('material_links').select('url, sent_at').eq('id', id).maybeSingle();
  const link = data as { url: string; sent_at: string | null } | null;
  if (!link) return new NextResponse('Link não encontrado.', { status: 404 });
  const count = !!link.sent_at && countsAsClick({ sentAt: new Date(link.sent_at), now: new Date(), userAgent: request.headers.get('user-agent') });
  // HEAD e pré-visualizações também chegam aqui; só GET conta.
  if (count && request.method === 'GET') await db.rpc('material_link_click', { p_link: id, p_count: true });
  if (!/^https?:\/\//i.test(link.url)) return new NextResponse('Link inválido.', { status: 404 });
  return NextResponse.redirect(link.url, 302);
}
