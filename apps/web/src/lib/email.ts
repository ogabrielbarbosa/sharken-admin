import { getEnv } from '@lps/config';

/** Cookie com o state do OAuth do Zoho e o workspace que começou a conexão. */
export const EMAIL_STATE_COOKIE = 'zoho_oauth';

export function settingsEmailUrl(msg: { ok?: string; erro?: string }): string {
  const q = new URLSearchParams({ aba: 'email', ...(msg.ok ? { ok: msg.ok } : {}), ...(msg.erro ? { erro: msg.erro } : {}) });
  return `${getEnv().APP_URL.replace(/\/+$/, '')}/painel/configuracoes?${q}`;
}
