import fs from "node:fs";
import fsp from "node:fs/promises";
import readline from "node:readline";

const AMENITY_MAP = {
  restaurant: { label: "餐廳", group: "restaurant" },
  food_court: { label: "美食街", group: "restaurant" },
  fast_food: { label: "小吃／速食", group: "fast_food" },
  cafe: { label: "咖啡廳", group: "cafe" },
  ice_cream: { label: "冰品甜點", group: "cafe" },
  bar: { label: "餐酒館", group: "bar" },
  pub: { label: "居酒屋／酒吧", group: "bar" },
  biergarten: { label: "餐酒館", group: "bar" },
  bakery: { label: "烘焙麵包", group: "drink_bakery" },
  beverages: { label: "飲料店", group: "drink_bakery" },
  coffee: { label: "咖啡專賣", group: "cafe" },
  tea: { label: "茶飲店", group: "drink_bakery" },
  pastry: { label: "甜點烘焙", group: "cafe" }
};

const CUISINE_ZH = {
  chinese: "中式", taiwanese: "台式", japanese: "日式", korean: "韓式",
  italian: "義式", american: "美式", thai: "泰式", vietnamese: "越式",
  indian: "印度", ramen: "拉麵", noodle: "麵食", noodles: "麵食",
  sushi: "壽司", burger: "漢堡", pizza: "披薩", coffee_shop: "咖啡",
  bubble_tea: "手搖飲", tea: "茶飲", breakfast: "早午餐", brunch: "早午餐",
  steak_house: "牛排", steakhouse: "牛排", seafood: "海鮮",
  hotpot: "火鍋", hot_pot: "火鍋", bbq: "燒烤", barbecue: "燒烤",
  vegetarian: "蔬食", vegan: "蔬食", dessert: "甜點", chicken: "炸雞",
  dumpling: "水餃", curry: "咖哩", bento: "便當", bakery: "烘焙",
  cafe: "咖啡廳", ice_cream: "冰品", izakaya: "居酒屋", pub: "酒吧", bar: "餐酒館"
};

const REGION_RULES = {
  north: (la, ln) => la >= 24.75 && la <= 25.35 && ln >= 121.25 && ln <= 122.05,
  taozhumiao: (la, ln) => la >= 24.28 && la <= 25.15 && ln >= 120.60 && ln <= 121.52,
  central: (la, ln) => la >= 23.62 && la <= 24.46 && ln >= 120.22 && ln <= 121.38,
  yunjiainan: (la, ln) => la >= 22.85 && la <= 23.86 && ln >= 119.95 && ln <= 121.05,
  kaoping: (la, ln) => la >= 21.85 && la <= 23.22 && ln >= 120.12 && ln <= 121.00,
  east_islands: (la, ln) =>
    (la >= 21.85 && la <= 24.98 && ln >= 120.92 && ln <= 122.05) ||
    (la >= 23.10 && la <= 23.85 && ln >= 119.20 && ln <= 119.80) ||
    (la >= 24.30 && la <= 24.58 && ln >= 118.15 && ln <= 118.55) ||
    (la >= 25.85 && la <= 26.45 && ln >= 119.80 && ln <= 120.60)
};

const CLOSED_NAME_RE = /(歇業|停業|倒閉|結束營業|已關門|已關閉|已搬遷|已拆除|暫停營業|永久關閉|permanently\s*closed|\bclosed\b|\bdefunct\b)/i;
const CLOSED_NOTE_RE = /(已歇業|永久歇業|已倒閉|已結束營業|已關門|已拆除|已搬遷|permanently\s*closed)/i;
const CLOSED_HOURS_RE = /^(off|closed|none|永久歇業|已歇業|歇業|停業)$/i;

function normalizeName(name) {
  return String(name || "")
    .replace(/台/g, "臺")
    .replace(/[\s・\-—_()（）\[\]【】'".,!！?？]/g, "")
    .toLowerCase();
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function gridKey(lat, lng) {
  return `${Math.floor(lat * 1000)}_${Math.floor(lng * 1000)}`;
}

function addToGrid(grid, item) {
  const k = gridKey(item.la, item.ln);
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push(item);
}

function findMatchInGrid(grid, lat, lng, normName, maxMeters = 75) {
  if (!normName) return null;
  const gx = Math.floor(lat * 1000), gy = Math.floor(lng * 1000);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const cell = grid.get(`${gx + dx}_${gy + dy}`);
      if (!cell) continue;
      for (const cand of cell) {
        if (haversineMeters(lat, lng, cand.la, cand.ln) > maxMeters) continue;
        if (
          cand._norm === normName ||
          (normName.length >= 3 && cand._norm.length >= 3 && (cand._norm.includes(normName) || normName.includes(cand._norm)))
        ) {
          return cand;
        }
      }
    }
  }
  return null;
}

function isOsmClosed(tags, name) {
  if (
    tags.disused === "yes" || tags.abandoned === "yes" || tags.closed === "yes" ||
    tags.demolished === "yes" || tags.razed === "yes" || tags.removed === "yes" ||
    tags.vacant === "yes" || tags.construction === "yes" || Boolean(tags.end_date) ||
    /closed|non_operational/i.test(String(tags.operational_status || ""))
  ) return true;
  const hours = String(tags.opening_hours || "").trim();
  if (hours && CLOSED_HOURS_RE.test(hours)) return true;
  if (CLOSED_NAME_RE.test(name)) return true;
  const notes = `${tags.note || ""} ${tags.description || ""} ${tags.fixme || ""}`;
  if (notes.trim() && CLOSED_NOTE_RE.test(notes)) return true;
  return false;
}

function mapOvertureCategory(primaryCat, basicCat) {
  const raw = `${primaryCat || ""} ${basicCat || ""}`.toLowerCase();
  let group = "restaurant";
  let mainLabel = "餐廳";

  if (/(bar|pub|cocktail|izakaya|brewery|wine_bar|nightclub|beer)/.test(raw)) {
    group = "bar"; mainLabel = "餐酒／宵夜";
  } else if (/(coffee|cafe|dessert|ice_cream|gelato|pastry|cake|donut|shaved_ice)/.test(raw)) {
    group = "cafe"; mainLabel = "咖啡／甜點";
  } else if (/(bakery|bubble_tea|tea_house|tea_room|juice|smoothie|beverage|drink)/.test(raw)) {
    group = "drink_bakery"; mainLabel = "飲料／烘焙";
  } else if (/(fast_food|street_food|food_stand|food_truck|snack|burger|fried_chicken|sandwich|dumpling|breakfast|brunch|noodle)/.test(raw)) {
    group = "fast_food"; mainLabel = "小吃／速食";
  }

  const tags = [mainLabel];
  for (const [k, zh] of Object.entries(CUISINE_ZH)) {
    if (raw.includes(k) && !tags.includes(zh)) {
      tags.push(zh);
      if (tags.length >= 2) break;
    }
  }
  return { group, categories: tags };
}

function getCenterCoords(geom) {
  if (!geom || !geom.coordinates) return null;
  if (geom.type === "Point") return geom.coordinates;
  let ring = geom.type === "LineString" ? geom.coordinates
    : geom.type === "Polygon" ? geom.coordinates[0]
    : geom.type === "MultiPolygon" ? geom.coordinates[0]?.[0] : null;
  if (!Array.isArray(ring) || !ring.length) return null;
  let sLn = 0, sLa = 0, c = 0;
  for (const pt of ring) {
    if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) { sLn += pt[0]; sLa += pt[1]; c++; }
  }
  return c > 0 ? [sLn / c, sLa / c] : null;
}

async function loadOverture(ndjsonPath) {
  const openList = [];
  const closedGrid = new Map();
  let closedCount = 0;

  if (!ndjsonPath || !fs.existsSync(ndjsonPath)) {
    console.log("⚠️ 找不到 Overture 檔案，本次僅使用 OSM 資料。");
    return { openList, closedGrid, closedCount };
  }

  const rl = readline.createInterface({ input: fs.createReadStream(ndjsonPath, { encoding: "utf-8" }), crlfDelay: Infinity });
  let seq = 1;

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }

    const lat = Number(Number(row.lat).toFixed(5));
    const lng = Number(Number(row.lng).toFixed(5));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 21.8 || lat > 26.5 || lng < 118.1 || lng > 122.1) continue;

    let zhName = "";
    if (row.common_names) {
      try {
        const cm = typeof row.common_names === "string" ? JSON.parse(row.common_names) : row.common_names;
        if (cm && typeof cm === "object") zhName = cm["zh-Hant"] || cm["zh-TW"] || cm["zh"] || "";
      } catch {}
    }
    const name = String(zhName || row.primary_name || "").trim();
    if (!name) continue;

    const norm = normalizeName(name);
    const status = String(row.operating_status || "open").toLowerCase();
    const conf = Number(row.confidence ?? 0);

    // 收集已歇業或信心度為 0 的黑名單，用來交叉清洗 OSM
    if (status === "permanently_closed" || conf <= 0.05 || CLOSED_NAME_RE.test(name)) {
      addToGrid(closedGrid, { la: lat, ln: lng, _norm: norm });
      closedCount++;
      continue;
    }

    // 只收錄營業中且高信心度（>= 0.75）的 Overture 店家
    if (status !== "open" || conf < 0.75) continue;

    let addr = "";
    if (row.addresses_json) {
      try {
        const arr = typeof row.addresses_json === "string" ? JSON.parse(row.addresses_json) : row.addresses_json;
        if (Array.isArray(arr) && arr[0]) {
          addr = String(arr[0].freeform || `${arr[0].region || ""}${arr[0].locality || ""}`).trim();
        }
      } catch {}
    }

    const cat = mapOvertureCategory(row.primary_cat, row.basic_category);
    openList.push({
      id: `ov_${String(row.id || seq++).slice(0, 12)}`,
      n: name,
      a: addr || `${lat}, ${lng}`,
      la: lat,
      ln: lng,
      g: cat.group,
      c: cat.categories,
      _norm: norm,
      _conf: conf
    });
  }

  console.log(`📦 Overture 解析完成：高信心活店 ${openList.length} 家｜歇業黑名單 ${closedCount} 家`);
  return { openList, closedGrid, closedCount };
}

async function loadOsm(geojsonPath, overtureClosedGrid) {
  const osmList = [];
  const osmGrid = new Map();
  let skippedOsmClosed = 0;
  let skippedByBlacklist = 0;
  let seq = 1;

  if (!geojsonPath || !fs.existsSync(geojsonPath)) return { osmList, osmGrid, skippedOsmClosed, skippedByBlacklist };

  const rl = readline.createInterface({ input: fs.createReadStream(geojsonPath, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const rawLine of rl) {
    const line = rawLine.replace(/^\u001e/, "").trim();
    if (!line) continue;
    let feat;
    try { feat = JSON.parse(line); } catch { continue; }
    const tags = feat?.properties;
    if (!tags) continue;

    const rawType = tags.amenity || tags.shop;
    if (!rawType || !AMENITY_MAP[rawType]) continue;

    const name = String(tags["name:zh-Hant"] || tags["name:zh"] || tags.name || "").trim();
    if (!name) continue;

    if (isOsmClosed(tags, name)) { skippedOsmClosed++; continue; }

    const coords = getCenterCoords(feat.geometry);
    if (!coords) continue;
    const lng = Number(coords[0].toFixed(5)), lat = Number(coords[1].toFixed(5));
    if (lat < 21.8 || lat > 26.5 || lng < 118.1 || lng > 122.1) continue;

    const norm = normalizeName(name);
    // 交叉過濾：若 Overture 已標記為永久歇業，直接把 OSM 這筆也踢掉！
    if (findMatchInGrid(overtureClosedGrid, lat, lng, norm, 75)) {
      skippedByBlacklist++;
      continue;
    }

    const ti = AMENITY_MAP[rawType];
    const cuisines = tags.cuisine
      ? String(tags.cuisine).split(";").map((c) => CUISINE_ZH[c.trim().toLowerCase()] || c.trim()).filter(Boolean).slice(0, 2)
      : [];
    const addr = tags["addr:full"] || `${tags["addr:city"] || ""}${tags["addr:district"] || tags["addr:suburb"] || ""}${tags["addr:street"] || ""}${tags["addr:housenumber"] || ""}`.trim();
    const idPrefix = tags["@type"] ? String(tags["@type"])[0] : "p";

    const item = {
      id: tags["@id"] ? `${idPrefix}${tags["@id"]}` : `osm_${seq++}`,
      n: name,
      a: addr || `${lat}, ${lng}`,
      la: lat,
      ln: lng,
      g: ti.group,
      c: [ti.label, ...cuisines],
      h: tags.opening_hours ? String(tags.opening_hours).trim() : "",
      _norm: norm,
      _merged: false
    };
    osmList.push(item);
    addToGrid(osmGrid, item);
  }

  console.log(`🗺️ OSM 解析完成：有效 ${osmList.length} 家｜OSM自濾歇業 ${skippedOsmClosed} 家｜Overture黑名單交叉踢除 ${skippedByBlacklist} 家`);
  return { osmList, osmGrid, skippedOsmClosed, skippedByBlacklist };
}

async function main() {
  const osmPath = process.argv[2] || "/tmp/taiwan_food.geojsonseq";
  const ovPath = process.argv[3] || "/tmp/overture_tw.ndjson";

  const { openList: ovOpen, closedGrid: ovClosedGrid, closedCount: ovClosedCount } = await loadOverture(ovPath);
  const { osmList, osmGrid, skippedOsmClosed, skippedByBlacklist } = await loadOsm(osmPath, ovClosedGrid);

  const buckets = { north: [], taozhumiao: [], central: [], yunjiainan: [], kaoping: [], east_islands: [] };
  const finalGrid = new Map();
  let totalUnique = 0;
  let mergedCount = 0;

  const pushFinal = (raw) => {
    if (findMatchInGrid(finalGrid, raw.la, raw.ln, raw._norm, 65)) return;
    addToGrid(finalGrid, { la: raw.la, ln: raw.ln, _norm: raw._norm });

    const out = { id: raw.id, n: raw.n, a: raw.a, la: raw.la, ln: raw.ln, g: raw.g, c: raw.c };
    if (raw.h) out.h = raw.h;

    let placed = false;
    for (const [key, checkFn] of Object.entries(REGION_RULES)) {
      if (checkFn(out.la, out.ln)) { buckets[key].push(out); placed = true; }
    }
    if (placed) totalUnique++;
  };

  // 1. 先放入高信心度 Overture 活店，並從 OSM 補上營業時間與更完整的中文地址
  ovOpen.sort((a, b) => b._conf - a._conf);
  for (const ov of ovOpen) {
    const osmHit = findMatchInGrid(osmGrid, ov.la, ov.ln, ov._norm, 75);
    if (osmHit) {
      osmHit._merged = true;
      mergedCount++;
      if (osmHit.h) ov.h = osmHit.h;
      if (/[路街段巷號]/.test(osmHit.a) && !/[路街段巷號]/.test(ov.a)) ov.a = osmHit.a;
      if (/[\u4e00-\u9fa5]/.test(osmHit.n) && !/[\u4e00-\u9fa5]/.test(ov.n)) ov.n = osmHit.n;
    }
    pushFinal(ov);
  }

  // 2. 補上尚未被 Overture 收錄的最新 OSM 店家（保留每週新開店優勢）
  for (const osm of osmList) {
    if (!osm._merged) pushFinal(osm);
  }

  if (totalUnique < 5000) {
    console.error(`總筆數異常（僅 ${totalUnique} 筆），放棄寫入。`);
    process.exit(1);
  }

  await fsp.mkdir("data", { recursive: true });
  const updatedAt = new Date().toISOString();
  const counts = {};

  for (const [key, list] of Object.entries(buckets)) {
    counts[key] = list.length;
    await fsp.writeFile(
      `data/${key}.json`,
      JSON.stringify({ updated_at: updatedAt, region: key, count: list.length, places: list }),
      "utf-8"
    );
    console.log(`  -> data/${key}.json: ${list.length} 家`);
  }

  await fsp.writeFile(
    "data/meta.json",
    JSON.stringify({
      updated_at: updatedAt,
      total: totalUnique,
      sources: ovOpen.length > 0 ? "Overture Maps + OpenStreetMap" : "OpenStreetMap",
      merged_verified: mergedCount,
      filtered_closed: skippedOsmClosed + skippedByBlacklist + ovClosedCount,
      counts
    }),
    "utf-8"
  );
  console.log(`✅ 雙資料庫融合完成！總計 ${totalUnique} 家（其中 ${mergedCount} 家雙重驗證並補齊營業時間）！`);
}

main();
