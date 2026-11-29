import { PageSkeleton } from '@/components/layout/page-skeleton';

/** A tabela do batch carregando: algumas linhas em cinza. */
export default function Loading() {
  return (
    <PageSkeleton>
      <div className="space-y-2 rounded-card border border-border p-3">
        {Array.from({ length: 8 }, (_, i) => <span key={i} className="skeleton block h-12" />)}
      </div>
    </PageSkeleton>
  );
}
