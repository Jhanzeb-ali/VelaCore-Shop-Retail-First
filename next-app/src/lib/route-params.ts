export type RawSearchParams = Record<string, string | string[] | undefined>;

export function firstSearchParam(
  sp: RawSearchParams | undefined,
  key: string
): string {
  const val = sp?.[key];
  if (Array.isArray(val)) return val[0] ?? '';
  return val ?? '';
}

export function parseNumericRouteId(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
