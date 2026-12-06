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
      sumLng += pt[0];
      sumLat += pt[1];
      count++;
    }
  }
  return count > 0 ? [sumLng / count, sumLat / count] : null;
}

async function main() {
  const inputPath = process.argv[2] || "/tmp/taichung_food.geojsonseq";
  const rl = readline.createInterface({
    input: fs.createReadStream(inputPath, { encoding: "utf-8" }),
    crlfDelay: Infinity
  });

  const seen = new Set();
  const places = [];
  let seq = 1;

  for await (const rawLine of rl) {
    const line = rawLine.replace(/^\u001e/, "").trim();
    if (!line) continue;

    let feat;
    try {
      feat = JSON.parse(line);
    } catch {
      continue;
    }

    const tags = feat?.properties;
    if (!tags) continue;

    const rawType = tags.amenity || tags.shop;
    if (!rawType || !AMENITY_MAP[rawType]) continue;

    const name = String(tags["name:zh-Hant"] || tags["name:zh"] || tags.name || "").trim();
    if (!name) continue;

    const coords = getCenterCoords(feat.geometry);
    if (!coords) continue;

    const lng = Number(coords[0].toFixed(5));
    const lat = Number(coords[1].toFixed(5));
    if (lat < 24.0 || lat > 24.42 || lng < 120.48 || lng > 120.88) continue;

    const dedup = `${name}_${lat.toFixed(4)}_${lng.toFixed(4)}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);

    const ti = AMENITY_MAP[rawType];
    const cuisines = tags.cuisine
      ? String(tags.cuisine)
          .split(";")
          .map((c) => CUISINE_ZH[c.trim().toLowerCase()] || c.trim())
          .filter(Boolean)
          .slice(0, 2)
      : [];

    const city = tags["addr:city"] || "臺中市";
    const dist = tags["addr:district"] || tags["addr:suburb"] || "";
    const street = tags["addr:street"] || "";
    const num = tags["addr:housenumber"] || "";
    const addr = tags["addr:full"] || `${city}${dist}${street}${num}`.trim();

    const idPrefix = tags["@type"] ? String(tags["@type"])[0] : "p";
    const idVal = tags["@id"] ? `${idPrefix}${tags["@id"]}` : `tc_${seq++}`;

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

    places.push(item);
  }

  if (places.length < 300) {
    console.error(`解析筆數異常（僅 ${places.length} 筆），中止寫入。`);
    process.exit(1);
  }

  const output = {
    updated_at: new Date().toISOString(),
    count: places.length,
    places
  };

  await fsp.writeFile("taichung_all.json", JSON.stringify(output), "utf-8");
  console.log(`✅ 成功產生 taichung_all.json，共收錄全臺中 ${places.length} 家美食！`);
}

main();
