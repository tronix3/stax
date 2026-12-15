export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.toString();
  } catch {
    return url.trim();
  }
}

export function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function exactUrlKey(url: string): string {
  return url;
}

const trackingKeys = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "fbclid", "gclid", "msclkid"]);
const sensitiveKey = /sig(?:nature)?$|token|auth|credential|expire|api[-_]?key|session|policy|key[-_]?pair[-_]?id|^x-(?:amz|goog)-/i;

export function duplicateUrlKeys(stored: string) {
  const exact = exactUrlKey(stored);
  const raw = /^(https?):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(exact);
  if (!raw || /[\u0000-\u001f\u007f]/.test(exact)) return null;
  let parsed: URL;
  try { parsed = new URL(exact); } catch { return null; }
  if (!parsed.hostname || parsed.username || parsed.password || raw[2]!.includes("@")) return null;
  const path = raw[3]!;
  // Preserve the original query order, encoding, empty delimiters and fragments.
  const query = raw[4] ?? "";
  const hash = raw[5] ?? "";
  const parts = query ? query.slice(1).split("&") : [];
  const names = parts.map(part => part.split("=", 1)[0]!);
  // Ambiguous query names, escaped hosts, and backslashes get exact matching only.
  if (names.some(name => /[%+]/.test(name) || sensitiveKey.test(name)) || /[%\\]/.test(raw[2]!) || path.includes("\\")) return { exact };
  const origin = `${parsed.protocol}//${parsed.host}`;
  const base = `${origin}${path}${query}${hash}`;
  const remaining = parts.filter((_, index) => !trackingKeys.has(names[index]!));
  const stripped = parts.length !== remaining.length;
  const normalized = stripped ? `${origin}${path}${remaining.length ? `?${remaining.join("&")}` : ""}${hash}` : base;
  return { exact, base, normalized, stripped,
    scheme: `//${parsed.host}${path}${query}${hash}`,
    slash: `${origin}${path.endsWith("/") ? path.slice(0, -1) : path}${query}${hash}` };
}

export function getDomain(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}
