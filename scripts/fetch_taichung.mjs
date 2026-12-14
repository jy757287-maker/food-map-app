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
  steak_house: "牛排", seafood: "海鮮", hotpot: "火鍋", hot_pot: "火鍋",
  bbq: "燒烤", vegetarian: "蔬食", dessert: "甜點", chicken: "炸雞",
  dumpling: "水餃", curry: "咖哩", bento: "便當"
};

// 全台灣 6 大生活圈（交界刻意重疊約 5 公里，跨縣市邊界零死角）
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

// 4 重歇業／停業／廢棄過濾器
const CLOSED_NAME_RE = /(歇業|停業|倒閉|結束營業|已關門|已關閉|已搬遷|已拆除|暫停營業|永久關閉|permanently\s*closed|\bclosed\b|\bdefunct\b)/i;
const CLOSED_NOTE_RE = /(已歇業|永久歇業|已倒閉|已結束營業|已關門|已拆除|已搬遷|permanently\s*closed)/i;
const CLOSED_HOURS_RE = /^(off|closed|none|永久歇業|已歇業|歇業|停業)$/i;

function isClosedOrDefunct(tags, name) {
  // 1. 檢查 OSM 生命週期與歇業標籤
  if (
    tags.disused === "yes" ||
    tags.abandoned === "yes" ||
    tags.closed === "yes" ||
    tags.demolished === "yes" ||
    tags.razed === "yes" ||
    tags.removed === "yes" ||
    tags.vacant === "yes" ||
    tags.construction === "yes" ||
    Boolean(tags.end_date) ||
    /closed|non_operational/i.test(String(tags.operational_status || ""))
  ) {
    return true;
  }

  // 2. 檢查營業時間是否直接標註停業
  const hours = String(tags.opening_hours || "").trim();
  if (hours && CLOSED_HOURS_RE.test(hours)) return true;

  // 3. 檢查店名是否含有歇業／停業／搬遷等字眼
  if (CLOSED_NAME_RE.test(name)) return true;

  // 4. 檢查志工備註欄是否標記已歇業
  const notes = `${tags.note || ""} ${tags.description || ""} ${tags.fixme || ""}`;
  if (notes.trim() && CLOSED_NOTE_RE.test(notes)) return true;

  return false;
}

function getCenterCoords(geom) {
  if (!geom || !geom.coordinates) return null;
  if (geom.type === "Point") return geom.coordinates;
  let ring = null;
  if (geom.type === "LineString") ring = geom.coordinates;
  else if (geom.type === "Polygon") ring = geom.coordinates[0];
  else if (geom.type === "MultiPolygon") ring = geom.coordinates[0]?.[0];
  if (!Array.isArray(ring) || ring.length === 0) return null;

  let sumLng = 0, sumLat = 0, count = 0;
  for (const pt of ring) {
    if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      sumLng += pt[0]; sumLat += pt[1]; count++;
    }
  }
  return count > 0 ? [sumLng / count, sumLat / count] : null;
}

async function main() {
  const inputPath = process.argv[2] || "/tmp/taiwan_food.geojsonseq";
  const rl = readline.createInterface({
    input: fs.createReadStream(inputPath, { encoding: "utf-8" }),
    crlfDelay: Infinity
  });

  const seenGlobal = new Set();
  const buckets = {
    north: [], taozhumiao: [], central: [],
    yunjiainan: [], kaoping: [], east_islands: []
  };
  let seq = 1;
  let totalUnique = 0;
  let skippedClosed = 0;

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

    // 執行歇業過濾
    if (isClosedOrDefunct(tags, name)) {
      skippedClosed++;
      continue;
    }

    const coords = getCenterCoords(feat.geometry);
    if (!coords) continue;

    const lng = Number(coords[0].toFixed(5));
    const lat = Number(coords[1].toFixed(5));
    if (lat < 21.8 || lat > 26.5 || lng < 118.1 || lng > 122.1) continue;

    const dedup = `${name}_${lat.toFixed(4)}_${lng.toFixed(4)}`;
    if (seenGlobal.has(dedup)) continue;
    seenGlobal.add(dedup);

    const ti = AMENITY_MAP[rawType];
    const cuisines = tags.cuisine
      ? String(tags.cuisine).split(";").map((c) => CUISINE_ZH[c.trim().toLowerCase()] || c.trim()).filter(Boolean).slice(0, 2)
      : [];

    const city = tags["addr:city"] || "";
    const dist = tags["addr:district"] || tags["addr:suburb"] || "";
    const street = tags["addr:street"] || "";
    const num = tags["addr:housenumber"] || "";
    const addr = tags["addr:full"] || `${city}${dist}${street}${num}`.trim();

    const idPrefix = tags["@type"] ? String(tags["@type"])[0] : "p";
    const idVal = tags["@id"] ? `${idPrefix}${tags["@id"]}` : `tw_${seq++}`;

    const item = {
      id: idVal,
      n: name,
      a: addr || `${lat}, ${lng}`,
      la: lat,
      ln: lng,
      g: ti.group,
      c: [ti.label, ...cuisines]
    };
    if (tags.opening_hours) item.h = String(tags.opening_hours).trim();

    let placed = false;
    for (const [key, checkFn] of Object.entries(REGION_RULES)) {
      if (checkFn(lat, lng)) {
        buckets[key].push(item);
        placed = true;
      }
    }
    if (placed) totalUnique++;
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
    JSON.stringify({ updated_at: updatedAt, total: totalUnique, filtered_closed: skippedClosed, counts }),
    "utf-8"
  );
  console.log(`🧹 已自動踢除 ${skippedClosed} 家標記歇業／停業／廢棄的店家！`);
  console.log(`✅ 全台灣打包完成！總計保留 ${totalUnique} 家有效餐飲店家！`);
}

main();
