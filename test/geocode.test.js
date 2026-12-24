import assert from 'node:assert/strict';
import test from 'node:test';

// Ключи читаются при загрузке модуля.
process.env.DADATA_API_KEY = 'test-only';
process.env.DADATA_SECRET_KEY = '';
const { geocodeRussia, locateRussia } = await import('../src/geocode.js');

function mockServices(t, { dadata = [], nominatim }) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: new URL(url), body: options.body && JSON.parse(options.body) });
    return { ok: true, status: 200, json: async () => (url.includes('dadata') ? { suggestions: dadata } : nominatim) };
  });
  return calls;
}
const data = { geo_lat: '55.7494', geo_lon: '37.5371', city_with_type: 'г Москва', city_district_with_type: 'Пресненский р-н', country_iso_code: 'RU', house: '7' };
const place = { lat: 55.75, lon: 37.54, district: 'Пресненский р-н', city: 'г Москва' };

test('keeps the full address only for showing it', async (t) => {
  mockServices(t, { dadata: [{ value: 'г Москва, ул Секретная, д 7', data }] });

  assert.deepEqual(await geocodeRussia('Секретная 7'), { label: 'г Москва, ул Секретная, д 7', place });
});

test('a suggestion without coordinates is not a point at 0, 0', async (t) => {
  const calls = mockServices(t, { dadata: [{ value: 'Без точки', data: { ...data, geo_lat: null, geo_lon: null } }, { value: 'С точкой', data }] });

  assert.equal((await geocodeRussia('Секретная')).label, 'С точкой');
  assert.equal(calls.length, 1);
});

test('locates a point by coarse coordinates and stores them, not the nearest house', async (t) => {
  const calls = mockServices(t, { dadata: [{ value: 'дом рядом', data: { ...data, geo_lat: '55.7391' } }] });

  assert.deepEqual(await locateRussia({ latitude: 55.7494, longitude: 37.5371 }), { label: 'г Москва, Пресненский р-н', place });
  assert.deepEqual([calls.length, calls[0].body.lat, calls[0].body.lon], [1, 55.75, 37.54]);
});

test('falls back to Nominatim and refuses points outside Russia', async (t) => {
  const abroad = mockServices(t, { nominatim: { address: { city: 'Минск', country_code: 'by' } } });
  assert.equal(await locateRussia({ latitude: 53.9, longitude: 27.56 }), null);
  assert.equal(abroad[1].url.pathname, '/reverse');

  t.mock.restoreAll();
  mockServices(t, { nominatim: { error: 'Unable to geocode' } });
  assert.equal(await locateRussia({ latitude: 0, longitude: 0 }), null);
});
