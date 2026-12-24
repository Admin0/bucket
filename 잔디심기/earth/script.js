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

                map.setCenter(currentLocation);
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

    function createFeature(record, coordinates, path) {
        // 페이스 계산 로직 추가
        const parts = record.record ? record.record.split(":").map(Number) : [0, 0, 0];
        let timeInSeconds = 0;
        if (parts.length === 3) {
            timeInSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
        } else if (parts.length === 2) {
            timeInSeconds = parts[0] * 60 + parts[1];
        }

        const distance = parseFloat(record.distance) || (record.course == "full" ? 42.195 : record.course == "half" ? 21.0975 : record.course == "10k" ? 10 : record.course == "5k" ? 5 : 0);
        const elevationInM = parseFloat(record.elevation) || 0;

        const pace = distance > 0 ? timeInSeconds / distance : Infinity;
        const elevation_pace = elevationInM > 0 ? timeInSeconds / (elevationInM / 60) : Infinity;

        const newFeature = {
            type: "Feature",
            properties: {
                ...record,
                pace,
                elevation_pace,
                distance,
                isOfficial: record.course !== undefined,
                searchText: [...Object.entries(record).filter(([key]) => key !== "geometry").map(([, value]) => value), path].filter(value => value != null).join(" ").toLocaleLowerCase(),
                id: featureIdCounter, path: path,
            },
            geometry: { type: "LineString", coordinates }
        };
        featureIdCounter++;
        return newFeature;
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
        features.forEach((lineFeature) => {
            allLineFeatures.push(lineFeature);
            const coords = lineFeature.geometry.coordinates;
            if (coords.length > 0) {
                const startPoint = { type: "Feature", properties: { ...lineFeature.properties, point_type: "start" }, geometry: { type: "Point", coordinates: coords[0] } };
                const endPoint = { type: "Feature", properties: { ...lineFeature.properties, point_type: "end" }, geometry: { type: "Point", coordinates: coords[coords.length - 1] } };
                allPointFeatures.push(startPoint, endPoint);
            }
        });
    }

    async function loadGpxData() {
        const googleSheetUrl = "https://docs.google.com/spreadsheets/d/e/2PACX-1vT90q_lKriPriF0lBgggvlbnHwJgbtLz-SrkUd8YsU-IBiFkmhzlDcHaLZ7BUvWZSZept-iBvMKVVAs/pub?gid=0&single=true&output=csv";
        const googleSheetUrl_4_earth = "https://docs.google.com/spreadsheets/d/e/2PACX-1vT90q_lKriPriF0lBgggvlbnHwJgbtLz-SrkUd8YsU-IBiFkmhzlDcHaLZ7BUvWZSZept-iBvMKVVAs/pub?gid=363853972&single=true&output=csv";
        let hermes_records = [];

        document.getElementById("progress-container").style.opacity = "1";
        updateProgress(0, 1); // Start progress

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
            const progressContainer = document.getElementById("progress-container");
            progressContainer.textContent = "Google Sheet에서 기록을 불러오는 데 실패했습니다.";
            return;
        }

        const totalRecords = hermes_records.length;
        let processedCount = 0;

        const featuresFromSheet = [];

        for (const record of hermes_records) {
            const suffix = record.over || record.type;
            const shortPath = `${record.date}${suffix ? `_${suffix}` : ""}`.trim();
            const coordinates = decodeCoordinates(record.geometry);
            if (coordinates.length > 0) {
                featuresFromSheet.push(createFeature(record, coordinates, shortPath));
            }
        }

        if (featuresFromSheet.length > 0) {
            processNewFeatures(featuresFromSheet);
            updateMapSources();
            processedCount += featuresFromSheet.length;
            updateProgress(processedCount, totalRecords);
        }

        updateProgress(totalRecords, totalRecords);
    }

    // --- Map Event Handlers ---
    map.on("style.load", () => {
        addSourcesAndLayers();
        updateMapSources();
    });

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
