// What `encodeURIComponent` writes differently from `URLSearchParams`.
const DIFFERENT = /%20|[!'()~]/g;

/**
 * A query value written exactly as `URLSearchParams` writes it, so a file keeps the URL the browser has cached.
 * The grid builds two per tile on every render, which is why none is made through that object.
 */
export function formEncode(value: string): string {
  let encoded: string;
  try {
    encoded = encodeURIComponent(value);
  } catch {
    // Half a surrogate pair, which a Windows file name may hold.
    return new URLSearchParams({ v: value }).toString().slice(2);
  }
  return encoded.replace(DIFFERENT, (match) =>
    match === "%20" ? "+" : `%${match.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function mediaUrl(account: string, path: string, name: string, thumb?: 240 | 480, version?: string): string {
  const relative = path === "" ? name : `${path}/${name}`;
  let url = `/api/media?account=${formEncode(account)}&path=${formEncode(relative)}`;
  if (thumb) url += `&thumb=${thumb}`;
  if (version) url += `&v=${formEncode(version)}`;
  return url;
}
