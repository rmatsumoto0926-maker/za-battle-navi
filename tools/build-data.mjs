// PokéAPI の公開CSVから、Z-A（ミアレ図鑑＋DLC図鑑）に出てくるポケモン・技・タイプ相性を
// まとめて ../data.js を作るスクリプト。  使い方:  node tools/build-data.mjs
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cacheDir = join(here, '.cache');
const BASE = 'https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/';

const VG_ZA = 30;            // legends-za
const DEX = { 34: 'ミアレ', 35: 'DLC' }; // lumiose-city / hyperspace
const JA = 1, EN = 9;        // ja-Hrkt / en

async function csv(name, filter) {
  mkdirSync(cacheDir, { recursive: true });
  const file = join(cacheDir, name + '.csv');
  let text;
  if (existsSync(file)) text = readFileSync(file, 'utf8');
  else {
    const res = await fetch(BASE + name + '.csv');
    if (!res.ok) throw new Error(name + ': ' + res.status);
    text = await res.text();
    if (filter) {
      const lines = text.split('\n');
      text = [lines[0], ...lines.slice(1).filter(filter)].join('\n');
    }
    writeFileSync(file, text);
  }
  const [head, ...rows] = text.trim().split(/\r?\n/);
  const keys = head.split(',');
  return rows.map(r => {
    // 名前に , が入る行（"..."）にも対応
    const out = []; let cur = '', q = false;
    for (const ch of r) {
      if (ch === '"') q = !q;
      else if (ch === ',' && !q) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return Object.fromEntries(keys.map((k, i) => [k, out[i] ?? '']));
  });
}

const [pokemon, ptypes, pstats, spNames, forms, formNames, dexNums, moves, moveNames, efficacy, learn] =
  await Promise.all([
    csv('pokemon'), csv('pokemon_types'), csv('pokemon_stats'), csv('pokemon_species_names'),
    csv('pokemon_forms'), csv('pokemon_form_names'), csv('pokemon_dex_numbers'),
    csv('moves'), csv('move_names'), csv('type_efficacy'),
    csv('pokemon_moves', l => l.split(',')[1] === String(VG_ZA)),
  ]);

// --- 図鑑番号
const dexOf = new Map(); // species -> {dex, no}
for (const d of dexNums) {
  if (!DEX[d.pokedex_id]) continue;
  const prev = dexOf.get(d.species_id);
  if (!prev || d.pokedex_id === '34') dexOf.set(d.species_id, { dex: DEX[d.pokedex_id], no: +d.pokedex_number });
}

// --- 名前
const spJa = new Map(), spEn = new Map();
for (const n of spNames) {
  if (+n.local_language_id === JA) spJa.set(n.pokemon_species_id, n.name);
  if (+n.local_language_id === EN) spEn.set(n.pokemon_species_id, n.name);
}
const formOfPokemon = new Map(); // pokemon_id -> form row (デフォルトのフォルム)
for (const f of forms) if (f.is_default === '1') formOfPokemon.set(f.pokemon_id, f);
const fnJa = new Map(), fnEn = new Map();
for (const n of formNames) {
  if (+n.local_language_id === JA) fnJa.set(n.pokemon_form_id, n);
  if (+n.local_language_id === EN) fnEn.set(n.pokemon_form_id, n);
}

// --- タイプ・種族値
const typesOf = new Map();
for (const t of ptypes) {
  if (!typesOf.has(t.pokemon_id)) typesOf.set(t.pokemon_id, []);
  typesOf.get(t.pokemon_id)[+t.slot - 1] = +t.type_id;
}
const statsOf = new Map();
for (const s of pstats) {
  if (!statsOf.has(s.pokemon_id)) statsOf.set(s.pokemon_id, []);
  statsOf.get(s.pokemon_id)[+s.stat_id - 1] = +s.base_stat;
}

// --- Z-A で覚える技
const learnOf = new Map();
for (const l of learn) {
  if (!learnOf.has(l.pokemon_id)) learnOf.set(l.pokemon_id, new Set());
  learnOf.get(l.pokemon_id).add(+l.move_id);
}

// --- 収録するポケモン: 図鑑にいる種族の通常フォルム + メガシンカ + タイプが違う別フォルム
const defaultTypes = new Map();
for (const p of pokemon) if (p.is_default === '1') defaultTypes.set(p.species_id, (typesOf.get(p.id) || []).join('/'));

const list = [];
for (const p of pokemon) {
  const dex = dexOf.get(p.species_id);
  if (!dex) continue;
  const f = formOfPokemon.get(p.id);
  const isMega = f?.is_mega === '1' || /-mega/.test(p.identifier);
  const types = typesOf.get(p.id);
  if (!types) continue;
  if (p.is_default !== '1' && !isMega) {
    if (!learnOf.has(p.id)) continue;
    if (types.join('/') === defaultTypes.get(p.species_id)) continue;
  }
  if (/-gmax|-totem|-starter|-cap/.test(p.identifier)) continue;

  let ja = spJa.get(p.species_id), en = spEn.get(p.species_id);
  if (p.is_default !== '1') {
    const fj = f && fnJa.get(f.id), fe = f && fnEn.get(f.id);
    if (isMega) {
      const suf = (p.identifier.match(/-mega-([xyz])$/) || [])[1];
      ja = fj?.pokemon_name || ('メガ' + ja + (suf ? suf.toUpperCase() : ''));
      en = fe?.pokemon_name || ('Mega ' + en + (suf ? ' ' + suf.toUpperCase() : ''));
    } else {
      const fn = fj?.form_name;
      ja = fj?.pokemon_name || (fn ? (fn.includes(ja) ? fn : `${ja}（${fn}）`) : ja);
      en = fe?.pokemon_name || (fe?.form_name ? `${en} (${fe.form_name})` : en);
    }
  }
  const st = statsOf.get(p.id) || [];
  // 覚える技: 自分のデータが無いとき（メガ等）は通常フォルムのものを使う
  const baseId = pokemon.find(q => q.species_id === p.species_id && q.is_default === '1')?.id;
  const ls = learnOf.get(p.id) || learnOf.get(baseId);
  list.push({
    id: +p.id, sp: +p.species_id, ja, en, t: types, mega: isMega ? 1 : 0,
    dex: dex.dex, no: dex.no,
    s: [st[0], st[1], st[2], st[3], st[4], st[5]],
    l: ls ? [...ls].sort((a, b) => a - b) : null,
  });
}
list.sort((a, b) => (a.dex === b.dex ? 0 : a.dex === 'ミアレ' ? -1 : 1) || a.no - b.no || a.mega - b.mega || a.id - b.id);

// --- 技（Z-A に出てくるもの）
const used = new Set(); for (const p of list) for (const m of p.l || []) used.add(m);
const mvJa = new Map(), mvEn = new Map();
for (const n of moveNames) {
  if (+n.local_language_id === JA) mvJa.set(n.move_id, n.name);
  if (+n.local_language_id === EN) mvEn.set(n.move_id, n.name);
}
const moveList = moves.filter(m => used.has(+m.id)).map(m => ({
  id: +m.id, ja: mvJa.get(m.id) || m.identifier, en: mvEn.get(m.id) || m.identifier,
  t: +m.type_id, c: +m.damage_class_id, // 1変化 2物理 3特殊
  p: m.power ? +m.power : 0,
}));

// --- 相性表 eff[攻撃タイプ-1][防御タイプ-1]
const eff = Array.from({ length: 18 }, () => Array(18).fill(1));
for (const e of efficacy) {
  const a = +e.damage_type_id, d = +e.target_type_id;
  if (a <= 18 && d <= 18) eff[a - 1][d - 1] = +e.damage_factor / 100;
}

const data = { built: new Date().toISOString().slice(0, 10), pokemon: list, moves: moveList, eff };
const out = join(here, '..', 'data.js');
writeFileSync(out, '// 自動生成: node tools/build-data.mjs （元データ: PokéAPI）\nwindow.ZA_DATA=' + JSON.stringify(data) + ';\n');
console.log(`ポケモン ${list.length} / 技 ${moveList.length} / 覚える技データなし ${list.filter(p => !p.l).length}`);
console.log('書き出し:', out);
