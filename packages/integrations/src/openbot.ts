import { createHmac } from 'node:crypto';

/**
 * Webhook de saída para o OpenBot (agente de IA externo). Assinatura: HMAC-SHA256 com OPENBOT_WEBHOOK_SECRET de
 * `<timestamp>.<delivery-id>.<corpo>`, sobre os bytes exatos enviados. O segredo nunca vai para log.
 */
export function signOpenBot(secret: string, timestamp: string, deliveryId: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${deliveryId}.${body}`).digest('hex')}`;
}

/** Começa com letra ou dígito; depois letras, dígitos, `.`, `_`, `:` ou `-`; até 256. */
export const OPENBOT_DELIVERY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

/** Esperas entre os reenvios quando o OpenBot está fora (503 ou falha de rede): 30 s, 2 min, 10 min, 30 min, 2 h. */
export const OPENBOT_RETRY_MINUTES = [0.5, 2, 10, 30, 120] as const;

export type OpenBotOutcome = 'ok' | 'reenviar' | 'descartar' | 'parar';

/** 202 aceito e 200 duplicado: ok. 503, 5xx, 429 e rede: reenviar. 404: rotina apagada, parar. 400/401/413: bug, não reenviar. */
export function openBotOutcome(status: number): OpenBotOutcome {
  if (status === 200 || status === 202) return 'ok';
  if (status === 404) return 'parar';
  if (status === 0 || status === 429 || status >= 500) return 'reenviar';
  return 'descartar';
}

export async function postOpenBot(
  config: { url: string; secret: string },
  deliveryId: string,
  body: string,
  now: Date = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<{ status: number; error?: string }> {
  if (!OPENBOT_DELIVERY_ID.test(deliveryId)) throw new Error(`delivery-id inválido: ${deliveryId}`);
  // Timestamp e assinatura novos a cada tentativa.
  const timestamp = Math.floor(now.getTime() / 1000).toString();
  try {
    const res = await fetcher(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-openbot-timestamp': timestamp,
        'x-openbot-delivery-id': deliveryId,
        'x-openbot-signature': signOpenBot(config.secret, timestamp, deliveryId, body),
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    return { status: res.status };
  } catch (err) {
    return { status: 0, error: (err as Error).message };
  }
}
