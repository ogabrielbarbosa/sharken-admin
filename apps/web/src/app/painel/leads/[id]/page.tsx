import { getLead } from '@lps/db';
import { notFound } from 'next/navigation';
import { Topbar } from '@/components/layout/topbar';
import { LeadDangerActions, LeadDossier } from '@/components/leads/lead-dossier';
import { authedDb } from '@/lib/auth';

/** Ficha do lead em tela cheia. O mesmo conteúdo abre em drawer pelo card da Pipeline. */
export default async function LeadPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ aviso?: string; acao?: string; responder?: string }> }) {
  const { id } = await params;
  const { aviso, acao, responder } = await searchParams;
  const lead = await getLead(await authedDb(), id);
  if (!lead) notFound();
  return (
    <>
      <Topbar crumbs={[{ label: 'Leads', href: '/painel/leads' }, { label: lead.name }]} actions={<LeadDangerActions lead={lead} />} />
      <LeadDossier id={id} here={`/painel/leads/${id}`} variant="page" acao={acao} responder={responder} aviso={aviso} />
    </>
  );
}
