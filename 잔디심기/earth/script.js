// 잔디심기 earth script.js — 웹 워커 + 줌별 LOD 버전
// 원본에서 데이터 로딩 부분만 교체했습니다:
//  - CSV fetch/파싱/geometry 디코딩/feature 생성을 script_worker.js 웹 워커에서 수행
//  - 기본 표시는 단순화본(허용 오차 0.001도) feature를 청크 단위로 받아
//    updateData({ add })로 지도에 얹음 (전체 재인덱싱 없음)
//  - 줌 LOD_MIN_ZOOM 이상에서는 화면 bounds와 겹치는 경로만 워커에서 원본 좌표를
//    받아 updateData({ update })로 교체. 한 번 원본이 된 경로는 줌아웃/화면 이탈
//    시에도 그대로 두고, 원본 수가 LOD_MAX_ORIGINAL_FEATURES를 넘을 때만
//    화면 밖 원본부터 단순화본으로 되돌려 정리
//  - properties에 인코딩된 geometry 문자열 제외, feature에 top-level id 추가
//  - 워커 실패 시 메인 스레드 시간 슬라이싱 + 단순화본으로 폴백 (LOD는 비활성)
// 나머지(지도 초기화/레이어/툴팁/검색 등)는 원본 그대로입니다.

import * as maplibregl from 'https://unpkg.com/maplibre-gl@6.19.0/dist/maplibre-gl.mjs';
import { gpx } from './script_gpx.js';
import { initializeTooltips, settingsTerraium, settingsRouteDesign, settingsRouteSearch } from './script_sub.js';
import { RouteMakerControl } from './script_routemaker.js';

// 전역 'hermes' 객체 초기화
const hermes = { gpx, initializeTooltips, settingsTerraium, settingsRouteDesign, settingsRouteSearch };

const styleThemeFile = "style_theme.json";
const styleValueFile = "style_theme_values.json";
// free styles are powered by https://tiles.openfreemap.org/
const style_maptilerlight = "https://api.maptiler.com/maps/019d5607-c62e-736d-adde-04f8f879a22b/style.json?key=Bdy6sMAQwxQOz1O2ur6a";
const style_maptilerdark = "https://api.maptiler.com/maps/019c17e7-c33a-70d9-ac59-ac40754b0df4/style.json?key=Bdy6sMAQwxQOz1O2ur6a";
const freeServiceStorageKey = "earth.useFreeService";
const locationStorageKey = "earth.lastLocation";

async function loadThemedFreeStyle(theme) {
    const [styleResponse, valueResponse] = await Promise.all([
        fetch(styleThemeFile),
        fetch(styleValueFile)
    ]);
    if (!styleResponse.ok) throw new Error(`Could not load ${styleThemeFile}: ${styleResponse.status}`);
    if (!valueResponse.ok) throw new Error(`Could not load ${styleValueFile}: ${valueResponse.status}`);

    const [style, values] = await Promise.all([styleResponse.json(), valueResponse.json()]);
    if (!values || typeof values !== "object" || Array.isArray(values)) {
        throw new Error(`${styleValueFile} must contain a values object.`);
    }
    if (!values.system || typeof values.system !== "object" || Array.isArray(values.system)) {
        throw new Error(`No shared system values are defined in ${styleValueFile}.`);
    }
    const themeValues = values[theme];
    if (!themeValues || typeof themeValues !== "object" || Array.isArray(themeValues)) {
        throw new Error(`No values are defined for the "${theme}" theme.`);
    }
    const resolvedValues = { ...values.system, ...themeValues };

    function resolveTokens(value, tokenPath = new Set()) {
        if (
            typeof value === "string" &&
            value.startsWith("$") &&
            value !== "$type"
        ) {
            const token = value.slice(1);

            if (!Object.prototype.hasOwnProperty.call(resolvedValues, token)) {
                throw new Error(`Missing value token "${token}" in ${styleValueFile}.`);
            }

            if (tokenPath.has(token)) {
                throw new Error(`Circular value token "${token}" in ${styleValueFile}.`);
            }

            const nextTokenPath = new Set(tokenPath);
            nextTokenPath.add(token);

            return resolveTokens(resolvedValues[token], nextTokenPath);
        }

        if (Array.isArray(value)) {
            return value.map(item => resolveTokens(item, tokenPath));
        }

        if (value && typeof value === "object") {
            return Object.fromEntries(
                Object.entries(value).map(([key, nestedValue]) => [
                    key,
                    resolveTokens(nestedValue, tokenPath)
                ])
            );
        }

        return value;
    }

    const resolvedStyle = resolveTokens(style);
    const styleUrl = new URL(styleThemeFile, document.baseURI);
    resolvedStyle.sprite = resolvedStyle.sprite.map(sprite => ({
        ...sprite,
        url: new URL(sprite.url, styleUrl).href
    }));

    return { style: resolvedStyle, values: resolvedValues };
}

class EarthControl {
    constructor(useFreeService) {
        this.useFreeService = useFreeService;
    }

    onAdd(map) {
        this.map = map;
        this.container = document.createElement("div");
        this.container.id = "controls";
        this.container.className = "maplibregl-ctrl maplibregl-ctrl-group";
        this.container.innerHTML = `
            <button id="terrarium-btn" class="material-symbols-outlined" title="지형">deployed_code</button>
            <button id="route-btn" class="material-symbols-outlined" title="경로">route</button>
            <button id="free-service-btn" class="material-symbols-outlined" title="무료 지도 서비스 사용">public</button>
            <div id="route-detail">
                <div class="inner_wrap maplibregl-ctrl-group">
                    <div class="route-detail" title="굵기"><input type="range" id="line-width-slider" min="0.2" max="1.8" value="1" step="0.2"><span class="material-symbols-outlined">line_weight</span></div>
                    <div class="route-detail" title="투명도"><input type="range" id="line-opacity-slider" min="0.2" max="1.8" value="1" step="0.2"><span class="material-symbols-outlined">opacity</span></div>
                </div>
            </div>`;

        this.container.querySelector("#route-btn").addEventListener("click", () => {
            const detail = this.container.querySelector("#route-detail");
            const routeButton = this.container.querySelector("#route-btn");
            const isOpen = detail.classList.toggle("on");
            routeButton.classList.toggle("active", isOpen);
        });

        const freeServiceBtn = this.container.querySelector("#free-service-btn");
        const updateFreeServiceButton = () => {
            const enabled = this.useFreeService;
            freeServiceBtn.classList.toggle("active", enabled);
            freeServiceBtn.title = enabled ? "무료 지도 서비스 사용 중" : "MapTiler 지도 서비스 사용 중";
        };
        freeServiceBtn.addEventListener("click", () => {
            this.useFreeService = !this.useFreeService;
            localStorage.setItem(freeServiceStorageKey, String(this.useFreeService));
            location.reload();
        });
        updateFreeServiceButton();

        return this.container;
    }

    onRemove() {
        this.container?.parentNode?.removeChild(this.container);
        this.map = undefined;
    }
}

// Self-executing async function to correctly set up the map style before initialization
(async () => {
    let currentStyle = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    const savedFreeService = localStorage.getItem(freeServiceStorageKey);
    const useFreeService = savedFreeService === null ? true : savedFreeService === "true";

    // Load the selected style before creating the map.
    let initialStyleUrl;
    let themeValues;
    if (useFreeService) {
        const themedStyle = await loadThemedFreeStyle(currentStyle);
        initialStyleUrl = themedStyle.style;
        themeValues = themedStyle.values;
    } else {
        initialStyleUrl = currentStyle === "light" ? style_maptilerlight : style_maptilerdark;
    }
    if (useFreeService) {
        const demSource = new mlcontour.DemSource({ url: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", encoding: "terrarium", worker: true, cacheSize: 100, timeoutMs: 10_000 });
        demSource.setupMaplibre(maplibregl);
    }
    const mountainSpriteUrl = new URL("./map-sprites/sprite", new URL(styleThemeFile, document.baseURI)).href;
    const map = new maplibregl.Map({
        container: "map",
        style: initialStyleUrl,
        transformRequest: (url) => ({ url: url.startsWith(`${mountainSpriteUrl}@2x.`) ? url.replace("@2x.", ".") : url }),
        center: localStorage.getItem(locationStorageKey) ? JSON.parse(localStorage.getItem(locationStorageKey)) : [127.024792, 37.504295],
        zoom: 12,
        maxZoom: 20,
        minZoom: 3,
        maxPitch: 85
    })
        .addControl(new EarthControl(useFreeService), 'bottom-right')
        .addControl(new maplibregl.NavigationControl({ visualizePitch: true, showZoom: true, showCompass: true }), 'bottom-right')
        .addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, showUserHeading: true }), 'bottom-right')
        .addControl(new RouteMakerControl(), 'bottom-right');

    // 저장된 위치를 먼저 적용한 후 GPS 위치로 업데이트
    function initializeMapLocation() {
        if (!navigator.geolocation) return;

        navigator.geolocation.getCurrentPosition(
            ({ coords }) => {
                const currentLocation = [
                    coords.longitude,
                    coords.latitude
                ];

                localStorage.setItem(
                    locationStorageKey,
                    JSON.stringify(currentLocation)
                );

                // 뿅 이동 대신 스르륵: 거리가 멀면 flyTo 곡선이 자연스럽고,
                // 가까우면 easeTo가 덜 어지러움
                const from = map.getCenter();
                const distKm = Math.hypot(
                    (currentLocation[0] - from.lng) * 88, // 위도 37도 부근 경도 1도 ≈ 88km
                    (currentLocation[1] - from.lat) * 111
                );
                if (distKm > 100) {
                    map.flyTo({ center: currentLocation, zoom: Math.max(map.getZoom(), 12), speed: 1.2, curve: 1.4, essential: true });
                } else if (distKm > 0.05) {
                    map.easeTo({ center: currentLocation, duration: 1200, essential: true });
                }
            },
            error => {
                console.warn("현재 위치를 가져오지 못했습니다:", error);
            },
            {
                enableHighAccuracy: true,
                maximumAge: 0,
                timeout: 10000
            }
        );
    }

    let freeStyleFallbackStarted = false;
    map.on("error", ({ error }) => {
        if (useFreeService || freeStyleFallbackStarted) return;

        const errorMessage = error?.message || String(error);
        const failedUrl = error?.url || error?.response?.url || "";
        const isForbidden = error?.status === 403 || error?.response?.status === 403 || /\b403\b/.test(errorMessage);
        const isMapTilerStyleError = failedUrl.includes("api.maptiler.com/maps/")
            || errorMessage.includes("api.maptiler.com/maps/")
            || String(initialStyleUrl).includes("api.maptiler.com/maps/");

        if (!isForbidden || !isMapTilerStyleError) return;

        freeStyleFallbackStarted = true;
        localStorage.setItem(freeServiceStorageKey, "true");
        location.reload();
    });

    // --- Global State ---
    let allLineFeatures = [],
        allPointFeatures = [];
    let featureIdCounter = 0;
    let updateRouteSearch = () => { };

    // --- LOD 설정 ---
    const LOD_MIN_ZOOM = 12; // 이 줌 이상에서 화면 안 경로를 원본 좌표로 교체
    const LOD_DEBOUNCE_MS = 120; // moveend/zoomend 연속 발생 시 합쳐서 요청
    const LOD_APPLY_BUDGET_MS = 8; // 프레임당 교체 적용 예산
    const LOD_APPLY_MAX_FEATURES = 8; // updateData 한 번에 교체할 최대 feature 수
    const LOD_APPLY_MAX_POINTS = 20000; // updateData 한 번에 교체할 최대 좌표 수
    const LOD_MAX_ORIGINAL_FEATURES = Infinity; // 단순화로 되돌리지 않음 (실험) // 원본 좌표로 유지할 최대 경로 수 (초과 시 화면 밖부터 정리)
    const FALLBACK_SIMPLIFY_TOLERANCE = 0.0002; // 워커의 SIMPLIFY_TOLERANCE와 동일하게 유지

    const lineFeatureById = new Map(); // id -> 단순화본 feature (properties/복원용)
    const detailedFeatureIds = new Set(); // 현재 원본 좌표로 교체된 feature id (삽입 순서 = 오래된 순, 정리 시 앞부터)
    let gpxWorker = null;
    let lodWorkerReady = false;
    let lodRequestSeq = 0;
    let lodDebounceTimer = null;
    let lodApplyQueue = Promise.resolve();

    // --- Utility Functions ---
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

    // Douglas-Peucker (워커 실패 폴백에서 단순화본을 만들기 위함)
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

    // --- Map & Data Setup ---
    function addSourcesAndLayers() {
        if (!map.getSource("gpx-lines-source")) map.addSource("gpx-lines-source", { type: "geojson", data: { type: "FeatureCollection", features: [] }, lineMetrics: true });
        if (!map.getSource("gpx-points-source")) map.addSource("gpx-points-source", { type: "geojson", data: { type: "FeatureCollection", features: [] } });

        // const layerinsertBefore = useFreeService ? "label-address-housenumber" : "Country border";
        const layerinsertBefore = useFreeService ? "boundary_state" : "Country border";
        // console.log("Layer insert before:", map.getStyle().layers);
        const lineLayout = { "line-join": "round", "line-cap": "round" };
        const normalColors = { start: "#00ff80", end: "#004D40", searchStart: "#F98D00", searchEnd: "#ff1744", border: "rgba(255, 255, 255, 1)", base: "#00b264" };
        const certiColors = { start: "#ffd700", end: "#F98D00", searchStart: "#F98D00", searchEnd: "#ff1744", border: "rgba(255, 255, 255, 1)", base: "#FAAB0C" };

        map.routeWidth = ["interpolate", ["linear"], ["zoom"], 4, 10, 11, 4, 13, 1.5];
        map.routeOpacity = { normal: ["interpolate", ["linear"], ["zoom"], 7, 0.75, 10, 0.25], isOfficial: ["interpolate", ["linear"], ["zoom"], 7, 0.75, 10, 0.33] };
        map.routeColors = { normal: normalColors, isOfficial: certiColors };

        const highlightFilter = ["==", ["get", "id"], -1];

        const layers = [
            {
                id: "gpx-line-base",
                type: "line",
                source: "gpx-lines-source",
                layout: lineLayout,
                filter: ["!", ["==", ["get", "isOfficial"], true]],
                paint: {
                    "line-color": normalColors.base,
                    "line-width": map.routeWidth,
                    "line-opacity": map.routeOpacity.normal
                }
            },
            {
                id: "gpx-line-base-certi",
                type: "line",
                source: "gpx-lines-source",
                layout: lineLayout,
                filter: ["==", ["get", "isOfficial"], true],
                paint: {
                    "line-color": certiColors.base,
                    "line-width": map.routeWidth,
                    "line-opacity": map.routeOpacity.isOfficial
                }
            },
            {
                id: "gpx-highlight-border",
                type: "line",
                source: "gpx-lines-source",
                layout: lineLayout,
                filter: highlightFilter,
                paint: { "line-color": ["case", ["==", ["get", "isOfficial"], true], certiColors.border, normalColors.border], "line-width": ["interpolate", ["linear"], ["zoom"], 5, 6, 12, 8] }
            },
            {
                id: "gpx-highlight-points-border",
                type: "circle",
                source: "gpx-points-source",
                filter: highlightFilter,
                paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 6, 16, 10], "circle-color": "#fff" }
            },
            {
                id: "gpx-highlight-main",
                type: "line",
                source: "gpx-lines-source",
                layout: lineLayout,
                filter: highlightFilter,
                paint: { "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 16, 5], "line-gradient": ["interpolate", ["linear"], ["line-progress"], 0, normalColors.start, 1, normalColors.end] }
            },
            {
                id: "gpx-highlight-points",
                type: "circle",
                source: "gpx-points-source",
                filter: highlightFilter,
                paint: {
                    "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 2, 16, 3],
                    "circle-color": "#fff",
                    "circle-stroke-color": [
                        "case",
                        ["==", ["get", "isOfficial"], true],
                        ["case", ["==", ["get", "point_type"], "start"], certiColors.start, certiColors.end],
                        ["case", ["==", ["get", "point_type"], "start"], normalColors.start, normalColors.end]
                    ],
                    "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 16, 5]
                }
            }
        ];

        layers.forEach((layer) => {
            if (!map.getLayer(layer.id)) map.addLayer(layer, layerinsertBefore);
        });
    }

    function updateProgress(p, t) {
        const bar = document.getElementById("progress-bar"),
            counter = document.getElementById("gpx-counter"),
            cont = document.getElementById("progress-container"),
            pct = t > 0 ? (p / t) * 100 : 0;
        bar.style.width = `${pct}%`;
        // counter.textContent = `${Math.round(pct)}%`;
        if (p >= t && t > 0) setTimeout(() => (cont.style.opacity = "0"), 1500);
    }

    function updateMapSources() {
        if (map.getSource("gpx-lines-source")) map.getSource("gpx-lines-source").setData({ type: "FeatureCollection", features: allLineFeatures });
        if (map.getSource("gpx-points-source")) map.getSource("gpx-points-source").setData({ type: "FeatureCollection", features: allPointFeatures });
        updateRouteSearch();
    }

    function processNewFeatures(features) {
        const pointFeatures = [];

        features.forEach((lineFeature) => {
            allLineFeatures.push(lineFeature);
            lineFeatureById.set(lineFeature.id, lineFeature);

            const coords = lineFeature.geometry.coordinates;

            if (coords.length > 0) {
                const startPoint = { type: "Feature", id: `start-${lineFeature.id}`, properties: { ...lineFeature.properties, point_type: "start" }, geometry: { type: "Point", coordinates: coords[0] } };

                const endPoint = { type: "Feature", id: `end-${lineFeature.id}`, properties: { ...lineFeature.properties, point_type: "end" }, geometry: { type: "Point", coordinates: coords[coords.length - 1] } };

                allPointFeatures.push(startPoint, endPoint);
                pointFeatures.push(startPoint, endPoint);
            }
        });

        return pointFeatures;
    }

    // 새 청크만 지도 소스에 추가 (전체 재인덱싱 없음)
    function appendFeaturesToMap(lineFeatures, pointFeatures) {
        const lineSource = map.getSource("gpx-lines-source");
        const pointSource = map.getSource("gpx-points-source");

        if (lineSource && typeof lineSource.updateData === "function") {
            if (lineFeatures.length > 0) lineSource.updateData({ add: lineFeatures });
            if (pointSource && pointFeatures.length > 0) pointSource.updateData({ add: pointFeatures });
        } else {
            // updateData를 못 쓰면 기존 방식(전체 setData)으로 폴백
            // (allLineFeatures는 단순화본이므로 원본 교체 상태도 초기화)
            detailedFeatureIds.clear();
            updateMapSources();
        }
    }

// --- 웹 워커: CSV fetch/파싱/디코딩/feature 생성은 script_worker.js에서 수행 ---

    // LOD 교체 적용: updates = [{ id, coordinates, detailed }]
    // 한 번에 몰리지 않게 feature/좌표 수와 시간 예산으로 나눠 updateData 호출.
    // allLineFeatures의 단순화본과 properties는 건드리지 않고 소스의 geometry만 교체하므로
    // 검색/툴팁이 참조하는 id·properties는 그대로 유지됩니다.
    function queueLodGeometryUpdates(updates, requestId) {
        if (updates.length === 0) return;
        lodApplyQueue = lodApplyQueue.then(async () => {
            const nextFrame = () => new Promise(r => requestAnimationFrame(r));
            let index = 0;
            while (index < updates.length) {
                if (requestId !== lodRequestSeq) return; // 더 새 요청이 있으면 남은 교체 중단
                const sliceStart = performance.now();
                while (index < updates.length && performance.now() - sliceStart < LOD_APPLY_BUDGET_MS) {
                    const batch = [];
                    let batchPoints = 0;
                    while (index < updates.length
                        && batch.length < LOD_APPLY_MAX_FEATURES
                        && (batch.length === 0 || batchPoints + updates[index].coordinates.length <= LOD_APPLY_MAX_POINTS)) {
                        const update = updates[index++];
                        if (update.detailed === detailedFeatureIds.has(update.id)) {
                            // 이미 원하는 상태. 원본이면 최근에 본 것으로 순서를 뒤로 옮겨 정리 대상에서 늦춤
                            if (update.detailed) { detailedFeatureIds.delete(update.id); detailedFeatureIds.add(update.id); }
                            continue;
                        }
                        batch.push(update);
                        batchPoints += update.coordinates.length;
                    }
                    if (batch.length === 0) continue;
                    const lineSource = map.getSource("gpx-lines-source");
                    if (!lineSource || typeof lineSource.updateData !== "function") return;
                    lineSource.updateData({
                        update: batch.map(update => ({
                            id: update.id,
                            newGeometry: { type: "LineString", coordinates: update.coordinates },
                        })),
                    });
                    batch.forEach(update => {
                        detailedFeatureIds.delete(update.id); // 재삽입으로 최신 순서 유지
                        if (update.detailed) detailedFeatureIds.add(update.id);
                    });
                }
                if (index < updates.length) await nextFrame();
            }
        }).catch(error => console.error("LOD 교체 적용 실패:", error));
    }

    function requestLodUpdate() {
        if (!lodWorkerReady || !gpxWorker) return;
        const bounds = map.getBounds();
        const requestId = ++lodRequestSeq;
        gpxWorker.postMessage({
            type: "lod",
            requestId,
            zoom: map.getZoom(),
            minZoom: LOD_MIN_ZOOM,
            bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()],
            detailedIds: [...detailedFeatureIds],
        });
    }

    function scheduleLodUpdate() {
        if (lodDebounceTimer) clearTimeout(lodDebounceTimer);
        lodDebounceTimer = setTimeout(() => {
            lodDebounceTimer = null;
            requestLodUpdate();
        }, LOD_DEBOUNCE_MS);
    }

    function handleLodMessage(data) {
        if (data.requestId !== lodRequestSeq) return; // 오래된 요청 응답 무시
        if (data.type === "lod-plan") {
            // 줌아웃/화면 이탈만으로는 복원하지 않음. 이번에 새로 원본이 될 경로까지
            // 합쳐 상한을 넘을 때만, 화면 밖 원본을 오래된 순으로 정리.
            const visible = new Set(data.visibleIds || data.desiredIds);
            const newDetailedCount = data.desiredIds.filter(id => !detailedFeatureIds.has(id)).length;
            let excess = detailedFeatureIds.size + newDetailedCount - LOD_MAX_ORIGINAL_FEATURES;
            if (excess > 0) {
                const reverts = [];
                for (const id of detailedFeatureIds) { // 삽입 순서 = 오래된 순
                    if (excess <= 0) break;
                    if (visible.has(id)) continue; // 화면 안 원본은 정리하지 않음
                    const coordinates = lineFeatureById.get(id)?.geometry.coordinates;
                    if (!coordinates) continue;
                    reverts.push({ id, coordinates, detailed: false });
                    excess--;
                }
                // 화면 안 원본만으로 상한을 넘는 경우엔 그대로 둠 (다음 이동 때 정리)
                queueLodGeometryUpdates(reverts, data.requestId);
            }
        } else if (data.type === "lod-chunk") {
            queueLodGeometryUpdates(
                data.updates.map(update => ({ id: update.id, coordinates: update.coordinates, detailed: true })),
                data.requestId
            );
        } else if (data.type === "lod-error") {
            console.error("LOD 원본 요청 실패:", data.message);
        }
    }

    async function loadGpxData() {
        const googleSheetUrl = "https://docs.google.com/spreadsheets/d/e/2PACX-1vT90q_lKriPriF0lBgggvlbnHwJgbtLz-SrkUd8YsU-IBiFkmhzlDcHaLZ7BUvWZSZept-iBvMKVVAs/pub?gid=0&single=true&output=csv";
        const googleSheetUrl_4_earth = "https://docs.google.com/spreadsheets/d/e/2PACX-1vT90q_lKriPriF0lBgggvlbnHwJgbtLz-SrkUd8YsU-IBiFkmhzlDcHaLZ7BUvWZSZept-iBvMKVVAs/pub?gid=363853972&single=true&output=csv";

        document.getElementById("progress-container").style.opacity = "1";
        updateProgress(0, 1); // Start progress

        let receivedFeatures = 0;
        try {
            await new Promise((resolve, reject) => {
                let loadSettled = false;
                try {
                    // script.js와 같은 폴더의 script_worker.js
                    // LOD 원본 보관/요청을 위해 로딩 후에도 종료하지 않음
                    gpxWorker = new Worker(new URL("./script_worker.js", import.meta.url));
                } catch (error) {
                    reject(error);
                    return;
                }
                gpxWorker.onmessage = (event) => {
                    const data = event.data;
                    if (data.type === "chunk") {
                        if (data.features.length > 0) {
                            receivedFeatures += data.features.length;
                            const pointFeatures = processNewFeatures(data.features);
                            appendFeaturesToMap(data.features, pointFeatures);
                        }
                        updateProgress(data.processed, data.total);
                    } else if (data.type === "done") {
                        console.log(`[earth] 좌표 단순화: ${data.totalBefore}점 -> ${data.totalAfter}점 (허용 오차 ${data.tolerance}도)`);
                        loadSettled = true;
                        lodWorkerReady = true;
                        resolve(data.total);
                    } else if (data.type === "error") {
                        if (!loadSettled) reject(new Error(data.message));
                    } else if (data.type.startsWith("lod-")) {
                        handleLodMessage(data);
                    }
                };
                gpxWorker.onerror = (event) => {
                    lodWorkerReady = false;
                    if (!loadSettled) reject(new Error(event.message || "Worker error"));
                    else console.error("웹 워커 오류 (LOD 비활성, 단순화본 유지):", event.message || event);
                };
                gpxWorker.postMessage({ type: "load", urls: [googleSheetUrl, googleSheetUrl_4_earth] });
            });
        } catch (error) {
            console.error("웹 워커 로딩 실패:", error);
            lodWorkerReady = false;
            if (gpxWorker) { gpxWorker.terminate(); gpxWorker = null; }
            if (receivedFeatures > 0) {
                // 이미 일부 경로가 지도에 올라간 상태라 폴백하면 중복됨 -> 여기서 마무리
                updateRouteSearch();
                return;
            }
            // 워커를 못 쓰는 환경(파일 누락 등)에서는 메인 스레드 시간 슬라이싱으로 폴백
            await loadGpxDataFallback();
            return;
        }

        updateRouteSearch(); // 검색 목록은 다 불러온 뒤 한 번만 갱신
        requestLodUpdate(); // 초기 줌이 기준 이상이면 화면 안 경로를 원본으로
    }

    // 워커 실패 시 폴백: 메인 스레드에서 시간 슬라이싱으로 처리
    async function loadGpxDataFallback() {
        const googleSheetUrl = "https://docs.google.com/spreadsheets/d/e/2PACX-1vT90q_lKriPriF0lBgggvlbnHwJgbtLz-SrkUd8YsU-IBiFkmhzlDcHaLZ7BUvWZSZept-iBvMKVVAs/pub?gid=0&single=true&output=csv";
        const googleSheetUrl_4_earth = "https://docs.google.com/spreadsheets/d/e/2PACX-1vT90q_lKriPriF0lBgggvlbnHwJgbtLz-SrkUd8YsU-IBiFkmhzlDcHaLZ7BUvWZSZept-iBvMKVVAs/pub?gid=363853972&single=true&output=csv";
        let hermes_records = [];

        document.getElementById("progress-container").style.opacity = "1";
        updateProgress(0, 1);

        try {
            const responses = await Promise.all([
                fetch(googleSheetUrl),
                fetch(googleSheetUrl_4_earth)
            ]);
            const csvTexts = await Promise.all(responses.map(res => {
                if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
                return res.text();
            }));

            csvTexts.forEach(csvText => {
                const rows = csvText.trim().split('\n');
                const headers = rows.shift().trim().split(',').map(h => h.trim());
                const records = rows.map(row => {
                    if (!row || !row.trim()) return null;
                    const values = row.split(',');
                    const obj = {};
                    headers.forEach((header, i) => {
                        let value = (values[i] || '').trim();
                        if (value.startsWith('"') && value.endsWith('"')) {
                            value = value.slice(1, -1).replace(/""/g, '"');
                        }
                        obj[header] = value || undefined;
                    });
                    return obj;
                }).filter(r => r && r.date);
                hermes_records.push(...records);
            });
        } catch (error) {
            console.error("Google Sheet에서 기록을 불러오지 못했습니다:", error);
            document.getElementById("progress-container").textContent =
                "Google Sheet에서 기록을 불러오는 데 실패했습니다.";
            return;
        }

        const totalRecords = hermes_records.length;
        const BUDGET_MS = 8; // 프레임당 처리 예산 (16ms 프레임의 절반)
        const nextFrame = () => new Promise(r => requestAnimationFrame(r));

        let i = 0;
        while (i < totalRecords) {
            const sliceStart = performance.now();
            const features = [];
            while (i < totalRecords && performance.now() - sliceStart < BUDGET_MS) {
                const record = hermes_records[i++];
                const suffix = record.over || record.type;
                const shortPath = `${record.date}${suffix ? `_${suffix}` : ""}`.trim();
                const coordinates = simplifyCoordinates(
                    decodeCoordinates(record.geometry),
                    FALLBACK_SIMPLIFY_TOLERANCE
                );
                if (coordinates.length > 0) {
                    features.push(createFeature(record, coordinates, shortPath));
                }
            }
            if (features.length > 0) {
                const pointFeatures = processNewFeatures(features);
                appendFeaturesToMap(features, pointFeatures);
            }
            updateProgress(i, totalRecords);
            await nextFrame();
        }

        updateRouteSearch(); // 검색 목록은 다 불러온 뒤 한 번만 갱신
        updateProgress(totalRecords, totalRecords);
    }

    // --- Map Event Handlers ---
    map.on("style.load", () => {
        addSourcesAndLayers();
        updateMapSources(); // allLineFeatures(단순화본)로 소스 복원
        detailedFeatureIds.clear();
        scheduleLodUpdate();
    });

    map.on("moveend", scheduleLodUpdate);
    map.on("zoomend", scheduleLodUpdate);

    hermes.key = function () {
        // 키를 눌렀을 때 실행
        window.addEventListener('keydown', (event) => {
            if (event.key === 'Alt') {
                event.preventDefault();
                document.body.classList.add('alt');
            }
        });

        // 키를 떼었을 때 실행
        window.addEventListener('keyup', (event) => {
            if (event.key === 'Alt') {
                document.body.classList.remove('alt');
            }
        });
    }

    map.on("load", () => {
        map.setProjection({ type: "globe" });
        initializeMapLocation();
        if (useFreeService) {
            map.getCanvas().style.backgroundColor = themeValues.sky;
            map.setSky({
                "sky-color": themeValues.sky,
                "sky-horizon-blend": 0.3,
                "horizon-color": "#87CEEB",
            });
        }

        loadGpxData();
        if (hermes && typeof hermes.gpx?.init === "function") hermes.gpx.init(map);

        hermes.initializeTooltips(map);
        hermes.settingsTerraium(map, currentStyle, useFreeService);
        hermes.settingsRouteDesign(map);
        updateRouteSearch = hermes.settingsRouteSearch(map, () => allLineFeatures, hermes.gpx.setSearchResults);
        hermes.key();

    });

    // map.on("click", (e) => {
    //     const features = map.queryRenderedFeatures(e.point, {});
    //     console.log(features.map(f => f.properties));
    // });

    // map.on("zoom", () => console.log(map.getZoom().toFixed(1)));
})();
