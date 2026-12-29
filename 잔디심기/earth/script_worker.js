// 잔디심기 earth script_worker.js — 웹 워커
// CSV fetch/파싱/geometry 디코딩/feature 생성을 수행하고
// 단순화본 feature를 청크 단위로 메인(script.js)에 postMessage로 보냅니다.
// 원본은 인코딩된 geometry 문자열로 보관하다가, 줌인 시 화면과 겹치는
// 경로만 디코딩해 LOD 교체용으로 돌려줍니다.
// earth/ 폴더에서 script.js와 같은 위치에 두세요.

let featureIdCounter = 0;

// 좌표 단순화 허용 오차 (도 단위). 0.001 ≈ 100m — 극단적 실험값.
// 끊김이 사라지면 0.0002(≈20m), 0.00005(≈5m) 등으로 줄여가며 조절하세요.
const SIMPLIFY_TOLERANCE = 0.0002;

// LOD 원본 전송 청크 제한 (한 메시지에 너무 많은 점을 실으면 메인에서
// 구조화 복제/인덱싱이 한 번에 몰릴 수 있음)
const LOD_CHUNK_MAX_FEATURES = 8;
const LOD_CHUNK_MAX_POINTS = 20000;

// feature id -> { encoded, bbox }  (원본 좌표 배열 대신 인코딩 문자열 보관)
const originalStore = new Map();
let latestLodRequestId = 0;

// Douglas-Peucker (반복 구현, 재귀 깊이 문제 없음)
function simplifyCoordinates(coords, tolerance) {
    if (coords.length <= 2) return coords;
    const keep = new Uint8Array(coords.length);
    keep[0] = keep[coords.length - 1] = 1;
    const stack = [[0, coords.length - 1]];
    while (stack.length) {
        const [start, end] = stack.pop();
        const [x1, y1] = coords[start];
        const [x2, y2] = coords[end];
        const dx = x2 - x1, dy = y2 - y1;
        const lenSq = dx * dx + dy * dy;
        let maxDist = 0, maxIndex = -1;
        for (let i = start + 1; i < end; i++) {
            const [x, y] = coords[i];
            let dist;
            if (lenSq === 0) {
                dist = Math.hypot(x - x1, y - y1);
            } else {
                // 점-선분 거리
                let t = ((x - x1) * dx + (y - y1) * dy) / lenSq;
                t = Math.max(0, Math.min(1, t));
                dist = Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
            }
            if (dist > maxDist) { maxDist = dist; maxIndex = i; }
        }
        if (maxDist > tolerance && maxIndex > 0) {
            keep[maxIndex] = 1;
            stack.push([start, maxIndex], [maxIndex, end]);
        }
    }
    return coords.filter((_, i) => keep[i]);
}

function computeBbox(coords) {
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    for (const [lng, lat] of coords) {
        if (lng < west) west = lng;
        if (lng > east) east = lng;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
    }
    // 단순화로 bbox가 원본보다 최대 허용 오차만큼 줄어들 수 있어 그만큼 패딩
    const pad = SIMPLIFY_TOLERANCE;
    return [west - pad, south - pad, east + pad, north + pad];
}

function bboxIntersectsBounds(bbox, bounds) {
    let [west, south, east, north] = bounds;
    if (bbox[3] < south || bbox[1] > north) return false;
    if (east < west) east += 360; // 날짜변경선을 넘는 bounds 정규화
    if (east - west >= 360) return true;
    // 날짜변경선/월드 복제 구간에서도 겹치도록 경도를 ±360 이동해 비교
    for (const shift of [-360, 0, 360]) {
        if (bbox[2] >= west + shift && bbox[0] <= east + shift) return true;
    }
    return false;
}

function decodeCoordinates(encoded) {
    if (!encoded) return [];
    let coordinates = [],
        index = 0,
        len = encoded.length,
        lat = 0,
        lon = 0;
    while (index < len) {
        let b,
            shift = 0,
            result = 0;
        do {
            b = encoded.charCodeAt(index++) - 63;
            result |= (b & 0x1f) << shift;
            shift += 5;
        } while (b >= 0x20);
        const dlat = result & 1 ? ~(result >> 1) : result >> 1;
        lat += dlat;
        shift = 0;
        result = 0;
        do {
            b = encoded.charCodeAt(index++) - 63;
            result |= (b & 0x1f) << shift;
            shift += 5;
        } while (b >= 0x20);
        const dlon = result & 1 ? ~(result >> 1) : result >> 1;
        lon += dlon;
        coordinates.push([lon / 1e6, lat / 1e6]);
    }
    return coordinates;
}

function createFeature(record, coordinates, path) {
    const parts = record.record ? record.record.split(":").map(Number) : [0, 0, 0];

    let timeInSeconds = 0;

    if (parts.length === 3) {
        timeInSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
    } else if (parts.length === 2) {
        timeInSeconds = parts[0] * 60 + parts[1];
    }

    const distance = parseFloat(record.distance) || (record.course == "full" ? 42.195 : record.course == "half" ? 21.0975 : record.course == "10k" ? 10 :
        record.course == "5k" ? 5 : 0);

    const elevationInM = parseFloat(record.elevation) || 0;

    const pace = distance > 0 ? timeInSeconds / distance : Infinity;

    const elevation_pace = elevationInM > 0 ? timeInSeconds / (elevationInM / 60) : Infinity;

    // 인코딩된 geometry 문자열과 undefined 값은 properties에 넣지 않음
    // (좌표 자체는 아래 geometry.coordinates에 그대로 들어갑니다)
    const recordProps = Object.fromEntries(
        Object.entries(record).filter(([key, value]) => key !== "geometry" && value !== undefined)
    );

    const featureId = featureIdCounter;
    featureIdCounter++;

    return {
        type: "Feature",
        id: featureId,
        properties: {
            ...recordProps,
            pace,
            elevation_pace,
            distance,
            isOfficial: record.course !== undefined,
            searchText: [...Object.entries(record).filter(([key]) => key !== "geometry").map(([, value]) => value), path].filter(value => value != null).join(" ").toLocaleLowerCase(),
            id: featureId,
            path: path,
        },
        geometry: { type: "LineString", coordinates }
    };
}

function parseCsv(csvText) {
    const rows = csvText.trim().split("\n");
    const headers = rows.shift().trim().split(",").map(h => h.trim());
    return rows.map(row => {
        if (!row || !row.trim()) return null;
        const values = row.split(",");
        const obj = {};
        headers.forEach((header, i) => {
            let value = (values[i] || "").trim();
            if (value.startsWith('"') && value.endsWith('"')) {
                value = value.slice(1, -1).replace(/""/g, '"');
            }
            obj[header] = value || undefined;
        });
        return obj;
    }).filter(r => r && r.date);
}

async function handleLoad(urls) {
    const responses = await Promise.all(urls.map(url => fetch(url)));
    const csvTexts = await Promise.all(responses.map(res => {
        if (!res.ok) throw new Error("HTTP error! status: " + res.status);
        return res.text();
    }));

    const records = [];
    csvTexts.forEach(csvText => records.push(...parseCsv(csvText)));

    originalStore.clear();
    featureIdCounter = 0;

    const total = records.length;
    const CHUNK = 40;
    let features = [];
    let totalBefore = 0, totalAfter = 0;

    for (let i = 0; i < total; i++) {
        const record = records[i];
        const suffix = record.over || record.type;
        const shortPath = (record.date + (suffix ? "_" + suffix : "")).trim();
        const rawCoordinates = decodeCoordinates(record.geometry);
        const coordinates = simplifyCoordinates(rawCoordinates, SIMPLIFY_TOLERANCE);
        totalBefore += rawCoordinates.length;
        totalAfter += coordinates.length;
        if (coordinates.length > 0) {
            const feature = createFeature(record, coordinates, shortPath);
            // LOD용 원본은 인코딩 문자열 + 단순화본 기준 bbox만 보관
            originalStore.set(feature.id, {
                encoded: record.geometry,
                bbox: computeBbox(coordinates),
            });
            features.push(feature);
        }
        if (features.length >= CHUNK || i === total - 1) {
            self.postMessage({ type: "chunk", features, processed: i + 1, total });
            features = [];
        }
    }
    self.postMessage({ type: "done", total, totalBefore, totalAfter, tolerance: SIMPLIFY_TOLERANCE });
}

async function handleLod(data) {
    const { requestId, zoom, minZoom, bounds, detailedIds } = data;
    latestLodRequestId = requestId;

    // visibleIds: 줌과 무관하게 현재 화면과 겹치는 경로 (메인의 상한 정리 판단용)
    // desiredIds: 줌 기준 이상일 때 원본으로 교체할 경로
    const visibleIds = [];
    for (const [id, entry] of originalStore) {
        if (bboxIntersectsBounds(entry.bbox, bounds)) visibleIds.push(id);
    }
    const desiredIds = zoom >= minZoom ? visibleIds : [];
    // 메인이 상한 초과 시 화면 밖 원본부터 정리할 수 있게 계획부터 전송
    self.postMessage({ type: "lod-plan", requestId, desiredIds, visibleIds });

    const alreadyDetailed = new Set(detailedIds || []);
    let updates = [];
    let updatePoints = 0;

    const flush = () => {
        if (updates.length === 0) return;
        self.postMessage({ type: "lod-chunk", requestId, updates });
        updates = [];
        updatePoints = 0;
    };

    for (const id of desiredIds) {
        if (requestId !== latestLodRequestId) return; // 더 새 요청이 오면 중단
        if (alreadyDetailed.has(id)) continue;
        const entry = originalStore.get(id);
        if (!entry) continue;
        const coordinates = decodeCoordinates(entry.encoded);
        if (coordinates.length === 0) continue;
        updates.push({ id, coordinates });
        updatePoints += coordinates.length;
        if (updates.length >= LOD_CHUNK_MAX_FEATURES || updatePoints >= LOD_CHUNK_MAX_POINTS) {
            flush();
            // 새 LOD 요청 메시지를 받을 수 있게 워커 이벤트 루프에 양보
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }
    if (requestId !== latestLodRequestId) return;
    flush();
    self.postMessage({ type: "lod-done", requestId, desiredCount: desiredIds.length });
}

self.onmessage = async (event) => {
    const data = event.data || {};
        if (data.type === "gpx") {
            const coordinates = gpxToCoordinates(data.gpxText);
            self.postMessage({ type: "gpx-done", encodedCoordinates: encodeCoordinates(coordinates), path: data.path });
            return;
        }
    try {
        if (data.type === "lod") {
            await handleLod(data);
        } else {
            // 기존 메시지 형식 { urls }도 load로 취급
            await handleLoad(data.urls);
        }
    } catch (error) {
        const message = String(error && error.message || error);
        if (data.type === "lod") {
            self.postMessage({ type: "lod-error", requestId: data.requestId, message });
        } else {
            self.postMessage({ type: "error", message });
        }
    }
};

// ---- gpx-worker.js 병합: GPX 텍스트 -> 인코딩 좌표 ----
// 메인에서 { type: "gpx", gpxText, path } 로 보내면
// { type: "gpx-done", encodedCoordinates, path } 로 답합니다.
function gpxToCoordinates(gpxText) {
    const coordinates = [];
    const regex = /<trkpt\s+lat="([^"]+)"\s+lon="([^"]+)"/g;
    let match;
    while ((match = regex.exec(gpxText)) !== null) {
        const lat = parseFloat(match[1]);
        const lon = parseFloat(match[2]);
        if (!isNaN(lat) && !isNaN(lon)) coordinates.push([lon, lat]);
    }
    return coordinates;
}
function encodeCoordinates(coordinates) {
    if (!coordinates || coordinates.length === 0) return "";
    let encoded = "", lastLat = 0, lastLon = 0;
    function encodeValue(value) {
        value = value < 0 ? ~(value << 1) : value << 1;
        while (value >= 0x20) {
            encoded += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
            value >>= 5;
        }
        encoded += String.fromCharCode(value + 63);
    }
    for (const [lonDeg, latDeg] of coordinates) {
        const lat = Math.round(latDeg * 1e6);
        const lon = Math.round(lonDeg * 1e6);
        encodeValue(lat - lastLat);
        encodeValue(lon - lastLon);
        lastLat = lat; lastLon = lon;
    }
    return encoded;
}
