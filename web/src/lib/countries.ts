// Countries where VPS hosts are common, for the node form. Any ISO code still works.

export const COUNTRIES: [string, string][] = [
  ["AE", "United Arab Emirates"], ["AM", "Armenia"], ["AT", "Austria"], ["AU", "Australia"], ["BE", "Belgium"],
  ["BG", "Bulgaria"], ["BH", "Bahrain"], ["BR", "Brazil"], ["CA", "Canada"], ["CH", "Switzerland"],
  ["CY", "Cyprus"], ["CZ", "Czechia"], ["DE", "Germany"], ["DK", "Denmark"], ["EE", "Estonia"],
  ["ES", "Spain"], ["FI", "Finland"], ["FR", "France"], ["GB", "United Kingdom"], ["GE", "Georgia"],
  ["GR", "Greece"], ["HK", "Hong Kong"], ["HU", "Hungary"], ["IE", "Ireland"], ["IL", "Israel"],
  ["IN", "India"], ["IQ", "Iraq"], ["IR", "Iran"], ["IS", "Iceland"], ["IT", "Italy"],
  ["JP", "Japan"], ["KR", "South Korea"], ["KZ", "Kazakhstan"], ["LT", "Lithuania"], ["LU", "Luxembourg"],
  ["LV", "Latvia"], ["MD", "Moldova"], ["MY", "Malaysia"], ["NL", "Netherlands"], ["NO", "Norway"],
  ["OM", "Oman"], ["PL", "Poland"], ["PT", "Portugal"], ["QA", "Qatar"], ["RO", "Romania"],
  ["RS", "Serbia"], ["RU", "Russia"], ["SA", "Saudi Arabia"], ["SE", "Sweden"], ["SG", "Singapore"],
  ["SK", "Slovakia"], ["TR", "Türkiye"], ["TW", "Taiwan"], ["UA", "Ukraine"], ["US", "United States"],
  ["ZA", "South Africa"],
];

/** The flag emoji for a two-letter code. */
export function flag(cc: string | null | undefined): string {
  if (!cc || !/^[A-Za-z]{2}$/.test(cc)) return "";
  return String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}

export function countryName(cc: string | null | undefined): string {
  return COUNTRIES.find(([c]) => c === cc?.toUpperCase())?.[1] ?? cc ?? "";
}
