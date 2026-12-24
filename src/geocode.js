import { fetchJsonWithTimeout } from './http.js';
import { userAgent } from './config.js';

const dadataApiKey = process.env.DADATA_API_KEY || '';
const dadataSecretKey = process.env.DADATA_SECRET_KEY || '';

let lastNominatimCall = 0;

async function fetchJson(url, options = {}) {
  return fetchJsonWithTimeout(url, {
    ...options,
    headers: {
      'user-agent': userAgent,
      accept: 'application/json',
      ...(options.headers || {}),
    },
  });
}

function buildNominatimQueries(query) {
  const trimmed = query.trim().replace(/\s+/g, ' ');
  const normalized = trimmed
    .replace(/(^|\s)(город|г[.]?)(?=\s)/giu, ' ')
    .replace(/(^|\s)(улица|ул[.]?)(?=\s)/giu, ' ')
    .replace(/(^|\s)(дом|д[.]?)(?=\s)/giu, ' ')
    .replace(/(^|\s)(корпус|корп[.]?)(?=\s)/giu, ' к ')
    .replace(/\s+/g, ' ')
    .trim();
  const cityMatch = trimmed.match(/\b(?:город\s+|г[.]?\s*)?([А-ЯЁ][а-яё-]+)\b/u);
  const streetMatch = trimmed.match(/(?:улица|ул[.]?)\s+([А-ЯЁA-Z0-9][\p{L}0-9 .-]*)/iu)
    || trimmed.match(/([А-ЯЁA-Z0-9][\p{L}0-9 .-]+?)\s+(?:улица|ул[.]?)/iu);
  const city = trimmed.toLowerCase().includes('москва') ? 'Москва' : cityMatch?.[1];
  const street = streetMatch?.[1]
    ?.replace(/\s+(?:дом|д[.]?|корпус|корп[.]?)\s+.*$/iu, '')
    .trim();

  return [...new Set([
    trimmed,
    normalized,
    city && street ? `${street} улица, ${city}` : null,
    city && street ? `${city}, ${street} улица` : null,
  ].filter(Boolean))];
}

async function fetchNominatim(path, query) {
  const waitMs = 1100 - (Date.now() - lastNominatimCall);
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  lastNominatimCall = Date.now();

  const params = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', ...query });
  return fetchJson(`https://nominatim.openstreetmap.org/${path}?${params}`);
}

const unknownDistrict = 'район не определён';
const unknownCity = 'город не определён';

// Для погоды точнее не нужно, а дом по таким координатам уже не найти.
const roundCoordinate = (value) => Math.round(value * 100) / 100;

/**
 * Ответ геокодера: label показываем человеку и нигде не храним, place уходит в хранилище.
 */
function geocoded(label, lat, lon, district, city) {
  return { label, place: { lat: roundCoordinate(lat), lon: roundCoordinate(lon), district, city } };
}

function dadataPlace(data) {
  return {
    district: data.city_district_with_type
      || data.settlement_with_type
      || data.area_with_type
      || data.city_with_type
      || data.region_with_type
      || unknownDistrict,
    city: data.city_with_type || data.settlement_with_type || data.region_with_type || unknownCity,
  };
}

function dadataAddress(input, suggestion) {
  const data = suggestion?.data || suggestion;
  if (!data) return null;
  // Number(null) — это 0, а не «нет координат».
  const lat = parseFloat(data.geo_lat);
  const lon = parseFloat(data.geo_lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { district, city } = dadataPlace(data);
  return geocoded(suggestion.value || suggestion.result || input, lat, lon, district, city);
}

function nominatimPlace(address = {}) {
  return {
    district: address.city_district || address.suburb || address.borough || address.county
      || address.city || address.town || address.village || unknownDistrict,
    city: address.city || address.town || address.village || address.municipality || address.state || unknownCity,
  };
}

async function fetchDaData(url, payload, useSecret = false) {
  const headers = {
    authorization: `Token ${dadataApiKey}`,
    'content-type': 'application/json',
    accept: 'application/json',
  };
  if (useSecret) headers['x-secret'] = dadataSecretKey;
  return fetchJsonWithTimeout(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
}

async function geocodeDaData(query) {
  if (!dadataApiKey) return null;

  const suggested = await fetchDaData('https://suggestions.dadata.ru/suggestions/api/4_1/rs/suggest/address', {
    query,
    count: 5,
    locations: [{ country_iso_code: 'RU' }],
  });
  for (const suggestion of suggested.suggestions || []) {
    const found = dadataAddress(query, suggestion);
    if (found) return found;
  }

  if (!dadataSecretKey) return null;
  const cleaned = await fetchDaData('https://cleaner.dadata.ru/api/v1/clean/address', [query], true);
  return dadataAddress(query, cleaned?.[0]);
}

export async function geocodeRussia(query) {
  try {
    const dadataResult = await geocodeDaData(query);
    if (dadataResult) return dadataResult;
  } catch (error) {
    console.error('DaData failed:', error.message);
  }

  for (const candidate of buildNominatimQueries(query)) {
    const [item] = await fetchNominatim('search', { q: candidate, countrycodes: 'ru', limit: '1' });
    if (!item) continue;
    const { district, city } = nominatimPlace(item.address);
    return geocoded(item.display_name, Number(item.lat), Number(item.lon), district, city);
  }
  return null;
}

async function locateDaData(lat, lon) {
  if (!dadataApiKey) return null;
  // Радиус с запасом на округление: по умолчанию DaData ищет в 100 м.
  const found = await fetchDaData('https://suggestions.dadata.ru/suggestions/api/4_1/rs/geolocate/address', {
    lat, lon, radius_meters: 1000, count: 1,
  });
  const data = found.suggestions?.[0]?.data;
  return data?.country_iso_code === 'RU' ? dadataPlace(data) : null;
}

async function locateNominatim(lat, lon) {
  const { address } = await fetchNominatim('reverse', { lat, lon, zoom: '16' });
  return address?.country_code === 'ru' ? nominatimPlace(address) : null;
}

// Район и город по геопозиции. Геокодерам, как и в хранилище, уходят округлённые координаты.
export async function locateRussia({ latitude, longitude }) {
  const lat = roundCoordinate(latitude);
  const lon = roundCoordinate(longitude);
  let place = null;
  try {
    place = await locateDaData(lat, lon);
  } catch (error) {
    console.error('DaData failed:', error.message);
  }
  place ||= await locateNominatim(lat, lon);
  if (!place) return null;
  const { district, city } = place;
  return geocoded([...new Set([city, district])].join(', '), lat, lon, district, city);
}
