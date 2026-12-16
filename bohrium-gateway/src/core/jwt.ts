export type JwtObject = Record<string, unknown>;

function decodeBase64Url(seg: string): Buffer | null {
  if (!seg || seg.length % 4 === 1) return null;
  let normalized = seg.replace(/-/g, '+').replace(/_/g, '/');
  while (normalized.length % 4 !== 0) normalized += '=';
  try {
    return Buffer.from(normalized, 'base64');
  } catch {
    return null;
  }
}

export function jwtPayload(token: string): JwtObject | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const raw = decodeBase64Url(parts[1]);
  if (!raw || raw.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(raw.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as JwtObject)
      : null;
  } catch {
    return null;
  }
}

export function jwtIdentity(token: string): JwtObject | null {
  const payload = jwtPayload(token);
  const identity = payload?.identity;
  return identity && typeof identity === 'object' && !Array.isArray(identity)
    ? (identity as JwtObject)
    : null;
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

export function identityUid(token: string): string {
  return asText(jwtIdentity(token)?.userId);
}

export function identityOrgId(token: string): string {
  return asText(jwtIdentity(token)?.orgId);
}

export function identityBizUserId(token: string): string {
  return asText(jwtIdentity(token)?.bizUserId);
}

export function tokenExpiresAt(token: string): number {
  const exp = jwtPayload(token)?.exp;
  if (typeof exp === 'number' && Number.isFinite(exp) && exp > 0) return exp * 1000;
  if (typeof exp === 'string' && /^\d+$/.test(exp)) return Number(exp) * 1000;
  return 0;
}

export function isValidBohriumToken(token: string): boolean {
  const raw = token.trim();
  if (raw.length < 40 || raw.split('.').length !== 3) return false;
  return jwtPayload(raw) !== null;
}

export function isExpiredToken(token: string, now = Date.now()): boolean {
  const exp = tokenExpiresAt(token);
  return exp > 0 && exp <= now;
}
