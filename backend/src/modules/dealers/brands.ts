// Map marker colour per motorcycle brand, from the client's marker sheet
// (Dan-D_Dealer_Map_Markers.zip, marker_colors.csv, Dec 2026). Apps draw the pin
// in `color` with `code` / the HD mark in `text`.

export type DealerBrand = { slug: string; name: string; code: string; color: string; text: string };

export const DEALER_BRANDS: DealerBrand[] = [
  { slug: "harley_davidson", name: "Harley-Davidson", code: "HD", color: "#F97316", text: "#151515" },
  { slug: "kawasaki", name: "Kawasaki", code: "KAW", color: "#8BD341", text: "#151515" },
  { slug: "honda", name: "Honda", code: "HON", color: "#E5252A", text: "#151515" },
  { slug: "suzuki", name: "Suzuki", code: "SUZ", color: "#1769E0", text: "#FFFFFF" },
  { slug: "indian", name: "Indian", code: "IND", color: "#800020", text: "#FFFFFF" },
  { slug: "yamaha", name: "Yamaha", code: "YAM", color: "#6542C5", text: "#FFFFFF" },
  { slug: "bmw_motorrad", name: "BMW Motorrad", code: "BMW", color: "#38BDF8", text: "#151515" },
  { slug: "ducati", name: "Ducati", code: "DUC", color: "#B91C1C", text: "#FFFFFF" },
  { slug: "triumph", name: "Triumph", code: "TRI", color: "#343A40", text: "#FFFFFF" },
  { slug: "ktm", name: "KTM", code: "KTM", color: "#FFB000", text: "#151515" },
  { slug: "husqvarna", name: "Husqvarna", code: "HUS", color: "#142B60", text: "#FFFFFF" },
  { slug: "gasgas", name: "GasGas", code: "GAS", color: "#FF625F", text: "#151515" },
  { slug: "aprilia", name: "Aprilia", code: "APR", color: "#D81B82", text: "#FFFFFF" },
  { slug: "moto_guzzi", name: "Moto Guzzi", code: "MG", color: "#176B45", text: "#FFFFFF" },
  { slug: "mv_agusta", name: "MV Agusta", code: "MV", color: "#BFC5CD", text: "#151515" },
  { slug: "benelli", name: "Benelli", code: "BEN", color: "#829523", text: "#151515" },
  { slug: "beta", name: "Beta", code: "BET", color: "#AC255B", text: "#FFFFFF" },
  { slug: "royal_enfield", name: "Royal Enfield", code: "RE", color: "#C89B32", text: "#151515" },
  { slug: "can_am", name: "Can-Am", code: "CAN", color: "#F5DF25", text: "#151515" },
  { slug: "ural", name: "Ural", code: "URL", color: "#535E36", text: "#FFFFFF" },
  { slug: "vespa", name: "Vespa", code: "VES", color: "#74D9B6", text: "#151515" },
  { slug: "kymco", name: "KYMCO", code: "KYM", color: "#008D94", text: "#151515" },
  { slug: "sym", name: "SYM", code: "SYM", color: "#23C7D9", text: "#151515" },
  { slug: "buell", name: "Buell", code: "BUL", color: "#54728F", text: "#FFFFFF" },
  { slug: "arch_motorcycle", name: "ARCH Motorcycle", code: "ARC", color: "#191919", text: "#FFFFFF" },
  { slug: "janus_motorcycles", name: "Janus Motorcycles", code: "JAN", color: "#D8B78A", text: "#151515" },
  { slug: "boss_hoss", name: "Boss Hoss", code: "BH", color: "#74452C", text: "#FFFFFF" },
  { slug: "curtiss_motorcycles", name: "Curtiss Motorcycles", code: "CUR", color: "#AE7045", text: "#151515" },
  { slug: "rokon", name: "Rokon", code: "ROK", color: "#254D34", text: "#FFFFFF" },
  { slug: "mtt", name: "MTT", code: "MTT", color: "#657079", text: "#FFFFFF" },
  { slug: "cfmoto", name: "CFMOTO", code: "CFM", color: "#00A9B9", text: "#151515" },
  { slug: "zero_motorcycles", name: "Zero Motorcycles", code: "ZER", color: "#C6F432", text: "#151515" },
  { slug: "livewire", name: "LiveWire", code: "LW", color: "#B9A0F5", text: "#151515" },
  { slug: "polaris_slingshot", name: "Polaris Slingshot", code: "SLG", color: "#4138A1", text: "#FFFFFF" },
  { slug: "moto_morini", name: "Moto Morini", code: "MM", color: "#CB8795", text: "#151515" },
  { slug: "kove", name: "Kove", code: "KOV", color: "#C65D30", text: "#151515" },
  { slug: "multi_brand", name: "Multi-brand dealer", code: "MULTI", color: "#777D88", text: "#151515" },
];

export const DEFAULT_BRAND = "harley_davidson";

const bySlug = new Map(DEALER_BRANDS.map((b) => [b.slug, b]));

export const BRAND_SLUGS = DEALER_BRANDS.map((b) => b.slug) as [string, ...string[]];

/** The brand of a dealer row; unknown or empty values fall back to Harley-Davidson. */
export function brandOf(slug: string | null | undefined): DealerBrand {
  return bySlug.get(slug ?? "") ?? bySlug.get(DEFAULT_BRAND)!;
}

/** Adds the marker colour fields the apps draw pins with. */
export function withBrand<T extends { brand?: string | null }>(d: T) {
  const b = brandOf(d.brand);
  return { ...d, brand: b.slug, brandName: b.name, brandCode: b.code, brandColor: b.color, brandTextColor: b.text };
}
