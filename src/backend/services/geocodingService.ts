const NOMINATIM_BASE_URL = 'https://nominatim.openstreetmap.org';
const NOMINATIM_USER_AGENT = 'CivicSenseAI/1.0 (civic-grievance-portal; openstreetmap-nominatim-client)';
const MIN_REQUEST_INTERVAL_MS = 1100;
const REQUEST_TIMEOUT_MS = 4500;
const FORWARD_CACHE_TTL_MS = 15 * 60 * 1000;
const REVERSE_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 400;

export interface GeocodingSuggestion {
  placeId: string;
  displayName: string;
  shortAddress: string;
  latitude: number;
  longitude: number;
  type: string;
}

export interface ForwardGeocodeResult {
  available: boolean;
  degraded: boolean;
  cached: boolean;
  suggestions: GeocodingSuggestion[];
  message?: string;
}

export interface ReverseGeocodeResult {
  available: boolean;
  degraded: boolean;
  cached: boolean;
  formattedAddress: string | null;
  shortAddress: string | null;
  road?: string;
  locality?: string;
  city?: string;
  postcode?: string;
  message?: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const forwardCache = new Map<string, CacheEntry<ForwardGeocodeResult>>();
const reverseCache = new Map<string, CacheEntry<ReverseGeocodeResult>>();

let throttleChain: Promise<void> = Promise.resolve();
let lastOutboundTimestamp = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function scheduleNominatimCall<T>(fn: () => Promise<T>): Promise<T> {
  const run = async () => {
    const elapsed = Date.now() - lastOutboundTimestamp;
    if (elapsed < MIN_REQUEST_INTERVAL_MS) {
      await sleep(MIN_REQUEST_INTERVAL_MS - elapsed);
    }
    lastOutboundTimestamp = Date.now();
    return fn();
  };

  const resultPromise = throttleChain.then(run, run);
  throttleChain = resultPromise.then(
    () => undefined,
    () => undefined
  );
  return resultPromise;
}

function getCached<T>(cache: Map<string, CacheEntry<T>>, key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  value: T,
  ttlMs: number
): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

interface NominatimAddressParts {
  house_number?: string;
  road?: string;
  pedestrian?: string;
  footway?: string;
  neighbourhood?: string;
  suburb?: string;
  quarter?: string;
  city_district?: string;
  city?: string;
  town?: string;
  village?: string;
  state_district?: string;
  state?: string;
  postcode?: string;
}

interface NominatimItem {
  place_id?: number | string;
  lat?: string;
  lon?: string;
  display_name?: string;
  type?: string;
  address?: NominatimAddressParts;
}

function formatShortAddress(
  addr: NominatimAddressParts | undefined,
  fallbackDisplay: string
): string {
  if (!addr) return fallbackDisplay.slice(0, 240);
  const street = [addr.house_number, addr.road || addr.pedestrian || addr.footway]
    .filter(Boolean)
    .join(' ')
    .trim();
  const area = addr.neighbourhood || addr.suburb || addr.quarter || addr.city_district || '';
  const city = addr.city || addr.town || addr.village || addr.state_district || '';
  const parts = [street, area, city, addr.postcode].filter(Boolean);
  if (parts.length === 0) return fallbackDisplay.slice(0, 240);
  return Array.from(new Set(parts)).join(', ').slice(0, 240);
}

async function fetchNominatimJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': NOMINATIM_USER_AGENT,
        Accept: 'application/json',
        'Accept-Language': 'en',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Nominatim responded with HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function searchAddressWithNominatim(
  rawQuery: string,
  bias?: { lat?: number; lng?: number }
): Promise<ForwardGeocodeResult> {
  const query = rawQuery.trim();
  if (query.length < 3) {
    return {
      available: true,
      degraded: false,
      cached: false,
      suggestions: [],
    };
  }

  const hasBias =
    bias &&
    typeof bias.lat === 'number' &&
    typeof bias.lng === 'number' &&
    Number.isFinite(bias.lat) &&
    Number.isFinite(bias.lng);
  const biasKey = hasBias ? `${bias!.lat!.toFixed(2)},${bias!.lng!.toFixed(2)}` : 'global';
  const cacheKey = `${query.toLowerCase()}|${biasKey}`;

  const cached = getCached(forwardCache, cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const params = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    addressdetails: '1',
    limit: '6',
  });
  if (hasBias) {
    const dLng = 0.25;
    const dLat = 0.25;
    params.set(
      'viewbox',
      `${(bias!.lng! - dLng).toFixed(4)},${(bias!.lat! + dLat).toFixed(4)},${(bias!.lng! + dLng).toFixed(4)},${(bias!.lat! - dLat).toFixed(4)}`
    );
  }

  try {
    const items = await scheduleNominatimCall(() =>
      fetchNominatimJson<NominatimItem[]>(`${NOMINATIM_BASE_URL}/search?${params.toString()}`)
    );

    const suggestions: GeocodingSuggestion[] = (Array.isArray(items) ? items : [])
      .map((item) => {
        const lat = Number(item.lat);
        const lng = Number(item.lon);
        const display = String(item.display_name || '').trim();
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || !display) return null;
        return {
          placeId: String(item.place_id || `${lat},${lng}`),
          displayName: display.slice(0, 260),
          shortAddress: formatShortAddress(item.address, display),
          latitude: Number(lat.toFixed(6)),
          longitude: Number(lng.toFixed(6)),
          type: String(item.type || 'location'),
        };
      })
      .filter((x): x is GeocodingSuggestion => Boolean(x));

    const result: ForwardGeocodeResult = {
      available: true,
      degraded: false,
      cached: false,
      suggestions,
    };
    setCached(forwardCache, cacheKey, result, FORWARD_CACHE_TTL_MS);
    return result;
  } catch {
    return {
      available: false,
      degraded: true,
      cached: false,
      suggestions: [],
      message:
        'Address search service is temporarily unavailable. You can still type the address manually or click directly on the map.',
    };
  }
}

export async function reverseGeocodeWithNominatim(
  lat: number,
  lng: number
): Promise<ReverseGeocodeResult> {
  // Round to ~1.1 meter grid (5 decimals) for cache hits without losing street accuracy
  const cacheKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const cached = getCached(reverseCache, cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const params = new URLSearchParams({
    lat: lat.toFixed(6),
    lon: lng.toFixed(6),
    format: 'jsonv2',
    addressdetails: '1',
    zoom: '18',
  });

  try {
    const item = await scheduleNominatimCall(() =>
      fetchNominatimJson<NominatimItem>(`${NOMINATIM_BASE_URL}/reverse?${params.toString()}`)
    );
    const display = String(item?.display_name || '').trim();
    if (!display) {
      return {
        available: true,
        degraded: false,
        cached: false,
        formattedAddress: null,
        shortAddress: null,
        message: 'No street address matched these coordinates. Please type the locality manually.',
      };
    }

    const addr = item.address;
    const shortAddress = formatShortAddress(addr, display);
    const result: ReverseGeocodeResult = {
      available: true,
      degraded: false,
      cached: false,
      formattedAddress: shortAddress || display.slice(0, 260),
      shortAddress,
      road: addr?.road || addr?.pedestrian || addr?.footway,
      locality: addr?.neighbourhood || addr?.suburb || addr?.quarter || addr?.city_district,
      city: addr?.city || addr?.town || addr?.village,
      postcode: addr?.postcode,
    };
    setCached(reverseCache, cacheKey, result, REVERSE_CACHE_TTL_MS);
    return result;
  } catch {
    return {
      available: false,
      degraded: true,
      cached: false,
      formattedAddress: null,
      shortAddress: null,
      message:
        'Reverse address lookup is temporarily unavailable. Your pinned coordinates are preserved; please verify or enter the street address manually.',
    };
  }
}
