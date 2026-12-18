import { createHmac } from 'node:crypto';

/**
 * Webhooks de saída (Configurações › Webhooks). Assinatura: HMAC-SHA256 com o segredo do webhook de
 * `<timestamp>.<delivery-id>.<corpo>`, sobre os bytes exatos enviados. Os cabeçalhos vão como `x-sharken-*` e,
 * iguais, como `x-openbot-*` (o formato que o OpenBot confere). O segredo nunca vai para log.
 */
export function signWebhook(secret: string, timestamp: string, deliveryId: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${deliveryId}.${body}`).digest('hex')}`;
}

/** Começa com letra ou dígito; depois letras, dígitos, `.`, `_`, `:` ou `-`; até 256. */
export const WEBHOOK_DELIVERY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

/** Esperas entre os reenvios quando o destino está fora (5xx, 429 ou falha de rede): 30 s, 2 min, 10 min, 30 min, 2 h. */
export const WEBHOOK_RETRY_MINUTES = [0.5, 2, 10, 30, 120] as const;

export type WebhookOutcome = 'ok' | 'reenviar' | 'descartar' | 'parar';

/** 2xx: ok. 5xx, 408, 429 e rede: reenviar. 404: o destino não existe mais, parar. Outros 4xx (400/401/413): não reenviar. */
export function webhookOutcome(status: number): WebhookOutcome {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 404) return 'parar';
  if (status === 0 || status === 408 || status === 429 || status >= 500) return 'reenviar';
  return 'descartar';
}

export async function postWebhook(
  config: { url: string; secret: string },
  deliveryId: string,
  body: string,
  now: Date = new Date(),
  fetcher: typeof fetch = fetch,
): Promise<{ status: number; error?: string }> {
  if (!WEBHOOK_DELIVERY_ID.test(deliveryId)) throw new Error(`delivery-id inválido: ${deliveryId}`);
  // Timestamp e assinatura novos a cada tentativa.
  const timestamp = Math.floor(now.getTime() / 1000).toString();
  const signature = signWebhook(config.secret, timestamp, deliveryId, body);
  try {
    const res = await fetcher(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Sharken-Webhook/1',
        'x-sharken-timestamp': timestamp,
        'x-sharken-delivery-id': deliveryId,
        'x-sharken-signature': signature,
        'x-openbot-timestamp': timestamp,
        'x-openbot-delivery-id': deliveryId,
        'x-openbot-signature': signature,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    return { status: res.status };
  } catch (err) {
    return { status: 0, error: (err as Error).message };
  }
}
