// The tab shows the institution's logo and name. The institution is remembered on this browser so the tab is right
// even before the student signs in. Nothing is shown until an institution is known.
const KEY = 'astra-brand';
export interface Brand { name: string; logoUrl: string | null }

export function applyBranding(brand: Brand | null | undefined) {
  if (!brand?.name) return;
  document.title = brand.name;
  if (brand.logoUrl) {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.removeAttribute('type');
    link.href = brand.logoUrl;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify({ name: brand.name, logoUrl: brand.logoUrl ?? null }));
  } catch {
    /* storage may be off; the tab still shows it for this visit */
  }
}

export function loadBranding() {
  try {
    applyBranding(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    /* ignore a damaged value */
  }
}

/** Reads the institution out of a launch token so the tab is right while the student is still being signed in. */
export function brandFromLaunchToken(token: string): Brand | null {
  try {
    const part = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const org = JSON.parse(decodeURIComponent(escape(atob(part)))).org;
    return org?.name ? { name: org.name, logoUrl: org.logoUrl ?? null } : null;
  } catch {
    return null;
  }
}
