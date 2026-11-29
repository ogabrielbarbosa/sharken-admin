import type { ReactNode } from 'react';

/** A página do batch entra com um leve fade e sobe. */
export default function BatchTemplate({ children }: { children: ReactNode }) {
  return <div className="animate-page-in">{children}</div>;
}
