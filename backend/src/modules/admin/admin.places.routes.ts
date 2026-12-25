import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../../utils/asyncHandler";
import { env } from "../../config/env";
import { HttpError, badRequest } from "../../utils/httpError";

// Admin dealer form: type a dealership name or address, pick a suggestion, and the name,
// address, map spot, phone and website fill in (client, 25 Dec: "a lot of the info I'm
// having to manually put in"). Uses Google Places (New) when GOOGLE_PLACES_API_KEY is set;
// without it this answers 501 and the admin falls back to the free Photon address search.
// Autocomplete + one Details call share a session token, which Google bills as one lookup.

export const adminPlacesRouter = Router();

const BASE = "https://places.googleapis.com/v1";

function key() {
  const k = env.googlePlacesApiKey;
  if (!k) throw new HttpError(501, "Google address search is not set up (GOOGLE_PLACES_API_KEY).");
  return k;
}

async function google(path: string, init: { method: "GET" | "POST"; fieldMask: string; body?: unknown }) {
  const r = await fetch(`${BASE}${path}`, {
    method: init.method,
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key(), "X-Goog-FieldMask": init.fieldMask },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) {
    const message = (data.error as { message?: string } | undefined)?.message ?? `Google answered ${r.status}`;
    throw new HttpError(502, `Address search failed: ${message}`);
  }
  return data;
}

adminPlacesRouter.get("/status", (_req, res) => {
  res.json({ google: Boolean(env.googlePlacesApiKey) });
});

const suggestSchema = z.object({
  q: z.string().trim().min(2).max(200),
  session: z.string().trim().min(8).max(64),
});

type Suggestion = {
  placePrediction?: {
    placeId: string;
    text?: { text: string };
    structuredFormat?: { mainText?: { text: string }; secondaryText?: { text: string } };
  };
};

adminPlacesRouter.get(
  "/suggest",
  asyncHandler(async (req, res) => {
    const q = suggestSchema.parse(req.query);
    const data = await google("/places:autocomplete", {
      method: "POST",
      fieldMask: "suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat",
      body: { input: q.q, sessionToken: q.session, includedRegionCodes: ["us", "ca"], languageCode: "en" },
    });
    const suggestions = ((data.suggestions as Suggestion[] | undefined) ?? [])
      .map((s) => s.placePrediction)
      .filter((p): p is NonNullable<Suggestion["placePrediction"]> => Boolean(p))
      .map((p) => ({
        placeId: p.placeId,
        main: p.structuredFormat?.mainText?.text ?? p.text?.text ?? "",
        secondary: p.structuredFormat?.secondaryText?.text ?? "",
      }));
    res.json(suggestions);
  })
);

type Component = { longText: string; shortText: string; types: string[] };

/** "2820 Harley Dr, Rapid City, SD 57702" — the style the imported dealers use. */
export function addressFrom(components: Component[] | undefined, fallback: string) {
  if (!components?.length) return fallback.replace(/, (USA|Canada)$/, "");
  const get = (type: string, short = false) => {
    const c = components.find((x) => x.types.includes(type));
    return c ? (short ? c.shortText : c.longText) : "";
  };
  const street = [get("street_number"), get("route", true)].filter(Boolean).join(" ");
  const city = get("locality") || get("postal_town") || get("sublocality") || get("administrative_area_level_2");
  const region = [get("administrative_area_level_1", true), get("postal_code")].filter(Boolean).join(" ");
  const country = get("country", true);
  const parts = [street, city, region, country && !["US", "CA"].includes(country) ? get("country") : ""].filter(Boolean);
  return parts.length >= 2 ? parts.join(", ") : fallback.replace(/, (USA|Canada)$/, "");
}

adminPlacesRouter.get(
  "/details/:placeId",
  asyncHandler(async (req, res) => {
    const placeId = String(req.params.placeId ?? "");
    if (!/^[A-Za-z0-9_-]{10,300}$/.test(placeId)) throw badRequest("Bad place id");
    const session = z.string().trim().max(64).optional().parse(req.query.session);
    const qs = session ? `?sessionToken=${encodeURIComponent(session)}` : "";
    const p = await google(`/places/${placeId}${qs}`, {
      method: "GET",
      fieldMask: "id,displayName,formattedAddress,addressComponents,location,nationalPhoneNumber,websiteUri,types",
    });
    const location = p.location as { latitude: number; longitude: number } | undefined;
    const types = (p.types as string[] | undefined) ?? [];
    const isBusiness = types.includes("establishment") || types.includes("point_of_interest");
    res.json({
      name: isBusiness ? ((p.displayName as { text?: string } | undefined)?.text ?? null) : null,
      address: addressFrom(p.addressComponents as Component[] | undefined, String(p.formattedAddress ?? "")),
      lat: location?.latitude ?? null,
      lng: location?.longitude ?? null,
      phone: (p.nationalPhoneNumber as string | undefined) ?? null,
      website: (p.websiteUri as string | undefined) ?? null,
    });
  })
);
