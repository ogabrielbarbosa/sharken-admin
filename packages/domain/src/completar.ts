export type AssetKind = 'link' | 'arquivo' | 'texto';
export type AssetStatus = 'extraindo' | 'pronto' | 'erro';

export type LeadAsset = {
  id: string;
  created_at: string;
  lead_id: string;
  kind: AssetKind;
  label: string | null;
  url: string | null;
  storage_path: string | null;
  mime_type: string | null;
  body: string | null;
  extracted_text: string | null;
  extracted_images: string[];
  status: AssetStatus;
  error: string | null;
};

/** Aceita "instagram.com/x" sem esquema. Devolve null se não for uma URL http(s). */
export function normalizeLinkUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.includes('.') ? url.toString() : null;
  } catch {
    return null;
  }
}
