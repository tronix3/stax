export function getChrome(): typeof chrome | null {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (typeof chrome === "undefined") return null;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (!chrome?.runtime?.id) return null;
  return chrome;
}

