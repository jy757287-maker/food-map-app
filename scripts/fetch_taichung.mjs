import fs from "node:fs/promises";

const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://lz4.overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter"
];

// 將全臺中切成 4 個區塊分批抓取，單次負擔小、成功率極高
const TAICHUNG_TILES = [
  { name: "市區南半（中/西/南/東/南屯/大里/烏日/霧峰）", bbox: "24.00,120.58,24.16,120.76" },
  { name: "市區北半（北/西屯/北屯/太平/潭子/大雅）", bbox: "24.16,120.58,24.25,120.76" },
  { name: "海線全區（清水/沙鹿/梧棲/龍井/大肚/大甲/外埔）", bbox: "24.15,120.48,24.42,120.66" },
  { name: "山線豐原（豐原/后里/神岡/石岡/東勢/新社）", bbox: "24.18,120.66,24.36,120.88" }
];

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchTile(tile) {
  const ql = `
    [out:json][timeout:45];
    (
      node["amenity"~"^(restaurant|cafe|fast_food|food_court|ice_cream|bar|pub|biergarten)$"]["name"](${tile.bbox});
      way["amenity"~"^(restaurant|cafe|fast_food|food_court|ice_cream|bar|pub|biergarten)$"]["name"](${tile.bbox});
      node["shop"~"^(bakery|beverages|coffee|tea|pastry)$"]["name"](${tile.bbox});
    );
    out center;
  `.trim();

  const body = "data=" + encodeURIComponent(ql);

  for (let round = 1; round <= 2; round++) {
    for (const url of ENDPOINTS) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 45000);
      try {
        console.log(`[抓取中] ${tile.name} (第${round}輪 -> ${new URL(url).hostname})`);
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            "User-Agent": "TaichungFoodMapBot/1.0 (GitHub Actions)"
          },
          body,
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (!res.ok) {
          console.warn(`  -> HTTP ${res.status}`);
          continue;
        }
        const json = await res.json();
        if (Array.isArray(json.elements)) {
          console.log(`  -> 成功取得 ${json.elements.length} 筆原始資料`);
          return json.elements;
        }
      } catch (err) {
        clearTimeout(timer);
        console.warn(`  -> 失敗：${err.message}`);
      }
      await sleep(1500);
    }
    await sleep(4000);
  }
  throw new Error(`區塊抓取失敗：${tile.name}`);
}

async function main() {
  const seenKey = new Set();
  const places = [];

  for (const tile of TAICHUNG_TILES) {
    try {
      const elements = await fetchTile(tile);
      for (const el of elements) {
        const tags = el.tags || {};
        const name = String(tags["name:zh-Hant"] || tags["name:zh"] || tags.name || "").trim();
        if (!name) continue;

        const lat = Number((el.lat ?? el.center?.lat)?.toFixed(5));
        const lng = Number((el.lon ?? el.center?.lon)?.toFixed(5));
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const dedup = `${name}_${lat.toFixed(4)}_${lng.toFixed(4)}`;
        if (seenKey.has(dedup)) continue;
        seenKey.add(dedup);

        const ti = AMENITY_MAP[tags.amenity || tags.shop || "restaurant"] || { label: "餐飲", group: "restaurant" };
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

        const item = {
          id: `${el.type[0]}${el.id}`,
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
    } catch (err) {
      console.error(err.message);
    }
    await sleep(3000);
  }

  // 防呆保護：如果抓太少表示伺服器異常，中止寫入以保留上一版完整資料
  if (places.length < 300) {
    console.error(`抓取數量過少（僅 ${places.length} 筆），放棄覆蓋以保留原檔案。`);
    process.exit(1);
  }

  const output = {
    updated_at: new Date().toISOString(),
    count: places.length,
    places
  };

  await fs.writeFile("taichung_all.json", JSON.stringify(output), "utf-8");
  console.log(`✅ 完成！已寫入 taichung_all.json，共 ${places.length} 家全臺中餐飲店家！`);
}

main();
