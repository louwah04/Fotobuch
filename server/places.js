import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const GEO_DIR = path.join(dir, 'data', 'geonames');

let grid = null;
let cities = null;

let regionDisplay = null;
const countryNameCache = new Map();
function germanCountry(code) {
  if (!code) return null;
  if (countryNameCache.has(code)) return countryNameCache.get(code);
  let name = code;
  try { if (!regionDisplay) regionDisplay = new Intl.DisplayNames(['de'], { type: 'region' }); name = regionDisplay.of(code) || code; } catch { name = code; }
  countryNameCache.set(code, name);
  return name;
}

// Common German exonyms that GeoNames lists under the local/English name as primary name.
const DE_CITY_NAMES = {
  'Lisbon|PT': 'Lissabon', 'Munich|DE': 'München', 'Vienna|AT': 'Wien', 'Prague|CZ': 'Prag',
  'Venice|IT': 'Venedig', 'Florence|IT': 'Florenz', 'Milan|IT': 'Mailand', 'Rome|IT': 'Rom',
  'Naples|IT': 'Neapel', 'Genoa|IT': 'Genua', 'Turin|IT': 'Turin', 'Zurich|CH': 'Zürich',
  'Geneva|CH': 'Genf', 'Brussels|BE': 'Brüssel', 'Copenhagen|DK': 'Kopenhagen', 'Warsaw|PL': 'Warschau',
  'Athens|GR': 'Athen', 'Moscow|RU': 'Moskau', 'Bucharest|RO': 'Bukarest', 'Belgrade|RS': 'Belgrad',
  'Antwerp|BE': 'Antwerpen', 'Bruges|BE': 'Brügge', 'Ghent|BE': 'Gent', 'Gothenburg|SE': 'Göteborg',
  'The Hague|NL': 'Den Haag', 'Seville|ES': 'Sevilla', 'Sarajevo|BA': 'Sarajevo', 'Rijeka|HR': 'Rijeka',
  'Bratislava|SK': 'Bratislava', 'Ljubljana|SI': 'Ljubljana', 'Cairo|EG': 'Kairo', 'Beijing|CN': 'Peking',
  'Saint Petersburg|RU': 'Sankt Petersburg', 'Nuremberg|DE': 'Nürnberg', 'Cologne|DE': 'Köln',
  'Hanover|DE': 'Hannover', 'Muenster|DE': 'Münster', 'Aachen|DE': 'Aachen', 'Constance|DE': 'Konstanz',
  'Lucern|CH': 'Luzern', 'Lucerne|CH': 'Luzern', 'Marseilles|FR': 'Marseille', 'Lyons|FR': 'Lyon',
  'Rheims|FR': 'Reims', 'Strasbourg|FR': 'Straßburg', 'Coimbra|PT': 'Coimbra', 'Oporto|PT': 'Porto',
};

// Travel regions that are not cities in cities1000. Queryable like places, stored with their centre coordinates.
const REGIONS = [
  { names: ['Schwarzwald'], city: 'Schwarzwald', country: 'Deutschland', country_code: 'DE', lat: 48.0, lon: 8.15, population: 100000 },
  { names: ['Allgäu'], city: 'Allgäu', country: 'Deutschland', country_code: 'DE', lat: 47.6, lon: 10.2, population: 100000 },
  { names: ['Bodensee'], city: 'Bodensee', country: 'Deutschland', country_code: 'DE', lat: 47.65, lon: 9.3, population: 100000 },
  { names: ['Bayerischer Wald'], city: 'Bayerischer Wald', country: 'Deutschland', country_code: 'DE', lat: 48.9, lon: 13.4, population: 100000 },
  { names: ['Gardasee', 'Lago di Garda'], city: 'Gardasee', country: 'Italien', country_code: 'IT', lat: 45.6, lon: 10.68, population: 100000 },
  { names: ['Dolomiten', 'Dolomiti'], city: 'Dolomiten', country: 'Italien', country_code: 'IT', lat: 46.5, lon: 11.9, population: 100000 },
  { names: ['Toskana', 'Tuscany'], city: 'Toskana', country: 'Italien', country_code: 'IT', lat: 43.4, lon: 11.2, population: 100000 },
  { names: ['Provence'], city: 'Provence', country: 'Frankreich', country_code: 'FR', lat: 43.9, lon: 5.9, population: 100000 },
  { names: ['Istrien', 'Istria'], city: 'Istrien', country: 'Kroatien', country_code: 'HR', lat: 45.2, lon: 13.9, population: 100000 },
  { names: ['Ostsee'], city: 'Ostsee', country: 'Deutschland', country_code: 'DE', lat: 54.2, lon: 11.5, population: 100000 },
  { names: ['Nordsee'], city: 'Nordsee', country: 'Deutschland', country_code: 'DE', lat: 54.5, lon: 7.5, population: 100000 },
];

function fold(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss');
}
function foldUe(s) {
  return fold(String(s || '').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue'));
}
function displayName(c) {
  return DE_CITY_NAMES[`${c.name}|${c.countryCode}`] || c.name;
}

function loadCities() {
  if (grid) return grid;
  grid = new Map();
  cities = [];
  const file = path.join(GEO_DIR, 'cities1000.txt');
  if (!fs.existsSync(file)) return grid;
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  for (const line of text.split('\n')) {
    if (!line) continue;
    const c = line.split('\t');
    const lat = parseFloat(c[4]);
    const lon = parseFloat(c[5]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const countryCode = c[8];
    const display = displayName({ name: c[1], countryCode });
    const population = Number(c[14]) || 0;
    // Full alternate-name list only for larger towns; keeps search fast while still resolving endonyms
    // like Firenze, Roma or Lisboa for well-known places.
    const altNames = population >= 20000 ? [...new Set([c[1], c[2], ...(c[3] || '').split(',')].filter(Boolean))] : null;
    const city = {
      name: c[1], display,
      n0: fold(c[1]), n1: foldUe(c[1]), a0: fold(c[2] || c[1]), a1: foldUe(c[2] || c[1]), d0: fold(display), d1: foldUe(display),
      aliases: altNames ? altNames.map(fold) : null, aliasesUe: altNames ? altNames.map(foldUe) : null,
      lat, lon, countryCode, country: germanCountry(countryCode), population, id: c[0],
    };
    const cell = `${Math.floor(lat)},${Math.floor(lon)}`;
    if (!grid.has(cell)) grid.set(cell, []);
    grid.get(cell).push(city);
    cities.push(city);
  }
  return grid;
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (v) => (v * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function warmPlaces() { loadCities(); }

export function placeFor(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { city: null, country: null };
  loadCities();
  const la = Math.floor(lat);
  const lo = Math.floor(lon);
  let best = null;
  let bestScore = Infinity;
  for (let radius = 0; radius <= 3 && !best; radius++) {
    for (let i = -radius; i <= radius; i++) {
      for (let j = -radius; j <= radius; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== radius) continue;
        const list = grid.get(`${la + i},${lo + j}`);
        if (!list) continue;
        for (const c of list) {
          const d = distanceKm(lat, lon, c.lat, c.lon);
          if (d > 300) continue;
          // Favor towns/cities close to the coordinate, with a mild bonus for population.
          const score = d - Math.min(18, Math.log10(c.population + 1) * 3);
          if (score < bestScore) { bestScore = score; best = c; }
        }
      }
    }
  }
  if (!best) return { city: null, country: null };
  return { city: best.display, country: best.country || null };
}

export function searchPlaces(query, limit = 8) {
  loadCities();
  const q0 = fold(query);
  const q1 = foldUe(query);
  if (q0.length < 2) return [];
  const matches = [];
  for (const c of cities) {
    let tier = 9;
    if (c.n0 === q0 || c.n1 === q1 || c.d0 === q0 || c.d1 === q1 || c.a0 === q0 || c.a1 === q1) tier = 0;
    else if (c.aliases && (c.aliases.includes(q0) || c.aliasesUe.includes(q1))) tier = 1;
    else if (c.n0.startsWith(q0) || c.n1.startsWith(q1) || c.d0.startsWith(q0) || c.d1.startsWith(q1)) tier = 2;
    else if (c.aliases && (c.aliases.some((a) => a.startsWith(q0)) || c.aliasesUe.some((a) => a.startsWith(q1)))) tier = 3;
    else if (c.n0.includes(q0) || c.n1.includes(q1) || c.d0.includes(q0) || c.d1.includes(q1)) tier = 4;
    else if (c.aliases && (c.aliases.some((a) => a.includes(q0)) || c.aliasesUe.some((a) => a.includes(q1)))) tier = 5;
    if (tier < 9) matches.push({ c, tier });
  }
  matches.sort((a, b) => a.tier - b.tier || b.c.population - a.c.population);
  const out = [];
  for (const r of REGIONS) {
    const hit = r.names.some((n) => { const f0 = fold(n), f1 = foldUe(n); return f0.startsWith(q0) || f1.startsWith(q1) || f0.includes(q0) || f1.includes(q1); });
    if (!hit) continue;
    // A region only wins when no city matches its name exactly.
    if (matches.some((m) => m.tier === 0)) continue;
    out.push({ city: r.city, country: r.country, country_code: r.country_code, lat: r.lat, lon: r.lon, population: r.population, region: true });
  }
  for (const m of matches) {
    const c = m.c;
    out.push({ city: c.display, country: c.country, country_code: c.countryCode, lat: c.lat, lon: c.lon, population: c.population });
    if (out.length >= Math.max(limit, 8)) break;
  }
  return out.slice(0, Math.max(limit, 8));
}
