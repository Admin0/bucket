import { createTooltip } from '../script_tooltip.js';

let tooltipsInitialized = false; // Local state for this module
let searchedFeatureIds = new Set();

export const initializeTooltips = function (map) {
    if (tooltipsInitialized) return; // 중복 초기화 방지
    const tooltipEl = document.getElementById("tooltip");
    if (!tooltipEl) return;
    let hideTimer = null;

    function deferTooltipCleanup() {
        clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => {
            hideTimer = null;
            if (tooltipEl.classList.contains("on") || tooltipEl.classList.contains("route-maker")) return;

            tooltipEl.classList.remove("is-hiding", "generic", "fixedTop", "searched");
            tooltipEl.style.left = "";
            tooltipEl.style.top = "";
        }, 220);
    }

    // 1. 일반 'title' 속성 툴팁 처리
    document.body.addEventListener("mouseover", (e) => {
        const target = e.target.closest("[title]");

        if (target && !target.closest(".day-cell, .marker, [data-record-id]")) {
            clearTimeout(hideTimer);
            hideTimer = null;
            target.dataset.genericTooltip = target.title;
            target.removeAttribute("title");

            tooltipEl.innerHTML = `<div class="tooltip-comment">${target.dataset.genericTooltip}</div>`;
            tooltipEl.classList.remove("is-hiding");
            tooltipEl.classList.add("on", "generic");
        }
    }, { passive: true });

    document.body.addEventListener("mouseout", (e) => {
        const target = e.target.closest("[data-generic-tooltip]");
        if (!target) return;

        const relatedTarget = e.relatedTarget;
        if (relatedTarget && target.contains(relatedTarget)) return;

        target.title = target.dataset.genericTooltip;
        target.removeAttribute("data-generic-tooltip");

        if (tooltipEl.classList.contains("generic")) {
            tooltipEl.classList.remove("on");
            tooltipEl.classList.add("is-hiding");
            deferTooltipCleanup();
        }
    }, { passive: true });

    // 2. 툴팁 마우스 추적 기능 (position: fixed 전용)
    let ticked = false;
    const OFFSET_X = 10; // 마우스 커서 우측 여백
    const OFFSET_Y = 15; // 마우스 커서 하단 여백

    document.addEventListener("mousemove", (e) => {
        if (!tooltipEl.classList.contains("on")) return;

        if (!ticked) {
            window.requestAnimationFrame(() => {
                // fixed 레이아웃이므로 clientX, clientY 사용
                tooltipEl.style.left = `${e.clientX + OFFSET_X}px`;

                // 화면 상단 경계선 감지 (e.clientY 기준이므로 scrollY 계산이 필요 없음)
                const shouldFixTop = tooltip.offsetHeight > (e.clientY - 48);

                if (shouldFixTop) {
                    tooltip.classList.add("fixedTop");
                    tooltip.style.top = "";
                } else {
                    tooltipEl.classList.remove("fixedTop");
                    // 마우스 커서 살짝 아래에 위치하도록 여백(OFFSET_Y) 추가
                    tooltipEl.style.top = `${e.clientY + OFFSET_Y}px`;
                }
                ticked = false;
            });
            ticked = true;
        }
    });

    /* ----------------------------------------
     * ↑ same as original code / ↓ customed for earth
     * ---------------------------------------- */

    // create tooltip
    // activate tooltip

    let hoveredFeatureId = null;
    const highlightLayers = ["gpx-highlight-border", "gpx-highlight-main", "gpx-highlight-points-border", "gpx-highlight-points"];
    const layersToQuery = ["gpx-line-base", "gpx-line-base-certi"];
    const normalColors = { start: "#00ff80", end: "#005c45" };
    const certiColors = { start: "#ffd700", end: "#f57f17" };

    function getHoverGradient(feature) {
        const colors = map.routeColors?.[feature.properties.isOfficial ? "isOfficial" : "normal"] || (feature.properties.isOfficial ? certiColors : normalColors);
        const isSearched = searchedFeatureIds.has(feature.properties.id);
        return ["interpolate", ["linear"], ["line-progress"], 0, isSearched ? colors.searchStart || colors.start : colors.start, 1, isSearched ? colors.searchEnd || colors.end : colors.end];
    }

    function getPointStrokeColor(feature) {
        const colors = map.routeColors?.[feature.properties.isOfficial ? "isOfficial" : "normal"] || (feature.properties.isOfficial ? certiColors : normalColors);
        const isSearched = searchedFeatureIds.has(feature.properties.id);
        const startColor = isSearched ? colors.searchStart || colors.start : colors.start;
        const endColor = isSearched ? colors.searchEnd || colors.end : colors.end;
        return ["case", ["==", ["get", "point_type"], "start"], startColor, endColor];
    }

    function beginHideTooltip() {
        tooltipEl.classList.remove("on");
        tooltipEl.classList.add("is-hiding");
        deferTooltipCleanup();
    }

    function clearHighlightAndTooltip() {
        if (hoveredFeatureId !== null) {
            hoveredFeatureId = null;
            highlightLayers.forEach((layerId) => {
                if (map.getLayer(layerId)) {
                    map.setFilter(layerId, ["==", "id", ""]);
                }
            });
        }
        beginHideTooltip();
        map.getCanvas().style.cursor = "";
    }

    ["#route-search", "#gpx-list-container"].forEach((selector) => {
        document.querySelector(selector)?.addEventListener("mouseenter", beginHideTooltip);
    });

    function showFeatureTooltip(feature, e) {
        clearTimeout(hideTimer);
        hideTimer = null;
        const newHoveredId = feature.properties.id;
        if (hoveredFeatureId !== newHoveredId) {
            hoveredFeatureId = newHoveredId;
            const filter = ["==", ["get", "id"], hoveredFeatureId];
            highlightLayers.forEach((layerId) => map.setFilter(layerId, filter));
            map.setPaintProperty("gpx-highlight-main", "line-gradient", getHoverGradient(feature));
            map.setPaintProperty("gpx-highlight-points", "circle-stroke-color", getPointStrokeColor(feature));
        }

        map.getCanvas().style.cursor = "pointer";
        tooltipEl.classList.remove("is-hiding", "generic", "fixedTop");
        tooltipEl.classList.add("on");

        // createTooltip에 전달하기 전에 distance를 숫자로 변환합니다.
        const tooltipProps = { ...feature.properties };
        if (typeof tooltipProps.distance === 'string') {
            tooltipProps.distance = parseFloat(tooltipProps.distance);
        }
        createTooltip(tooltipProps, { showGpx: false }).show();
        if (window.matchMedia("only screen and (min-width: 1920px)").matches) {
            tooltipEl.style.left = `${e.point.x + 15}px`;
            tooltipEl.style.top = `${e.point.y - 40}px`;
        }
    }

    map.on("route-search-enter", (e) => {
        if (map.routeMakerActive) return;
        showFeatureTooltip(e.feature, { point: e.point });
        tooltipEl.classList.add("searched");
    });

    map.on("route-search-leave", clearHighlightAndTooltip);

    map.on("mousemove", (e) => {
        if (map.routeMakerActive) return;
        const features = map.queryRenderedFeatures(e.point, { layers: layersToQuery });

        if (features.length > 0) {
            showFeatureTooltip(features[0], e);
        } else {
            map.getCanvas().style.cursor = "";
        }

        if (tooltipEl.classList.contains("on")) {
            if (window.matchMedia("only screen and (min-width: 1920px)").matches) {
                // 1. 가로(Left) 위치 계산: 왼쪽 및 오른쪽 한계 설정
                const halfWidth = tooltipEl.offsetWidth / 2;
                const maxRight = window.innerWidth - halfWidth;
                const margin = 16;

                if (halfWidth > e.point.x - margin) {
                    // 1) 왼쪽 경계를 벗어날 때
                    tooltipEl.style.left = `calc(${halfWidth}px + 1em)`;
                } else if (e.point.x > maxRight - margin) {
                    // 2) 오른쪽 경계를 벗어날 때 (툴팁의 절반이 오른쪽에 걸칠 때)
                    tooltipEl.style.left = `calc(${maxRight}px - 1em)`;
                } else {
                    // 3) 정상 위치
                    tooltipEl.style.left = `${e.point.x}px`;
                }

                // 2. 세로(Top) 위치 계산: 위쪽 한계 설정 (기존 코드 유지)
                if (tooltipEl.offsetHeight > e.point.y - 16 * 3) {
                    tooltipEl.classList.add("fixedTop");
                    tooltipEl.style.top = ``;
                } else {
                    tooltipEl.classList.remove("fixedTop");
                    tooltipEl.style.top = `${e.point.y}px`;
                }
            }
        }
    });
    tooltipsInitialized = true;

    map.on("touchstart", (e) => {
        if (map.routeMakerActive) return;
        const features = map.queryRenderedFeatures(e.point, { layers: layersToQuery });
        if (features.length > 0) {
            // e.preventDefault();
            showFeatureTooltip(features[0], e);
        }
    });

    map.on("click", (e) => {
        if (map.routeMakerActive) return;
        const features = map.queryRenderedFeatures(e.point, { layers: layersToQuery });
        if (features.length === 0) {
            clearHighlightAndTooltip();
        }
    });

    map.on("mousedown", (e) => {
        if (map.routeMakerActive) return;
        tooltipEl.classList.remove("on");
    });

    map.on("mouseup", (e) => {
        if (map.routeMakerActive) return;
        if (hoveredFeatureId !== null) {
            tooltipEl.classList.add("on");
        }
    });
};


export const settingsTerraium = function (map, currentStyle, useFreeService) {
    const terrariumBtn = document.getElementById("terrarium-btn");
    if (!terrariumBtn) return;

    const storageKey = "earth.terrariumEnabled";
    let isTerrariumOn = localStorage.getItem(storageKey) === "true";

    const applyTerrarium = () => {
        terrariumBtn.classList.toggle("active", isTerrariumOn);
        if (useFreeService) {
            if (isTerrariumOn) {
                map.setTerrain({ source: "dem", exaggeration: 1.5 });
                map.setLayoutProperty("hillshade-layer", "visibility", "visible");
            } else {
                map.setTerrain(null);
                map.setLayoutProperty("hillshade-layer", "visibility", "none");
            }
        } else {
            if (isTerrariumOn) {
                map.setTerrain({ source: (currentStyle === "light" ? "terrain-rgb-v2" : "terrain-rgb"), exaggeration: 1.5 });
                map.setLayoutProperty("Hillshading", "visibility", "visible");
            } else {
                map.setTerrain(null);
                map.setLayoutProperty("Hillshading", "visibility", "none");
            }
        }
    };

    terrariumBtn.addEventListener("click", () => {
        isTerrariumOn = !isTerrariumOn;
        localStorage.setItem(storageKey, String(isTerrariumOn));
        applyTerrarium();
    });
    applyTerrarium();
}

export const settingsRouteDesign = function (map) {
    const widthStorageKey = "earth.routeLineWidth";
    const opacityStorageKey = "earth.routeLineOpacity";
    const lineWidthSlider = document.getElementById('line-width-slider');
    const lineOpacitySlider = document.getElementById('line-opacity-slider');

    const savedWidth = parseFloat(localStorage.getItem(widthStorageKey));
    const savedOpacity = parseFloat(localStorage.getItem(opacityStorageKey));
    if (Number.isFinite(savedWidth)) lineWidthSlider.value = String(savedWidth);
    if (Number.isFinite(savedOpacity)) lineOpacitySlider.value = String(savedOpacity);

    const applyRouteWidth = (width) => {
        const scale = width;
        map.routeWidthScale = scale;
        map.routeWidth = ["interpolate", ["linear"], ["zoom"], 4, 10 * scale, 11, 4 * scale, 13, 1.5 * scale];
        if (map.getLayer('gpx-line-base')) map.setPaintProperty('gpx-line-base', 'line-width', map.routeWidth);
        if (map.getLayer('gpx-line-base-certi')) map.setPaintProperty('gpx-line-base-certi', 'line-width', map.routeWidth);
    };

    const applyRouteOpacity = (opacity) => {
        const scale = opacity;
        const clamp = value => Math.min(1, Number((value * scale).toFixed(3)));
        map.routeOpacityScale = scale;
        map.routeOpacity = {
            normal: ["interpolate", ["linear"], ["zoom"], 7, clamp(0.75), 10, clamp(0.25)],
            isOfficial: ["interpolate", ["linear"], ["zoom"], 7, clamp(0.75), 10, clamp(0.33)]
        };
        if (map.getLayer('gpx-line-base')) map.setPaintProperty('gpx-line-base', 'line-opacity', map.routeOpacity.normal);
        if (map.getLayer('gpx-line-base-certi')) map.setPaintProperty('gpx-line-base-certi', 'line-opacity', map.routeOpacity.isOfficial);
    };

    lineWidthSlider.addEventListener('input', (e) => {
        const width = Math.round(parseFloat(e.currentTarget.value) * 10) / 10;
        localStorage.setItem(widthStorageKey, String(width));
        applyRouteWidth(width);
        map.fire("route-width-change", { scale });
    });

    lineOpacitySlider.addEventListener('input', (e) => {
        const opacity = parseFloat(e.currentTarget.value);
        localStorage.setItem(opacityStorageKey, String(opacity));
        applyRouteOpacity(opacity);
        map.fire("route-opacity-change", { scale: opacity });
        document.getElementById('route-search-input')?.dispatchEvent(new Event('input', { bubbles: true }));
    });

    applyRouteWidth(parseFloat(lineWidthSlider.value));
    applyRouteOpacity(parseFloat(lineOpacitySlider.value));
    map.fire("route-width-change", { scale: map.routeWidthScale });
    map.fire("route-opacity-change", { scale: map.routeOpacityScale });
}

export const settingsRouteSearch = function (map, getFeatures, setSearchResults) {
    const search = document.getElementById("route-search");
    const input = document.getElementById("route-search-input");
    const filter = document.getElementById("route-search-filter");
    if (!search || !input) return;

    const queryParams = new URLSearchParams(window.location.search);
    const rawQuery = window.location.search.slice(1);
    const initialQuery = rawQuery && !rawQuery.includes("=")
        ? Array.from(queryParams.keys()).join(" ")
        : (queryParams.get("search") ?? queryParams.get("q"));
    if (initialQuery !== null) input.value = initialQuery;

    function setSearchRouteColors(ids = []) {
        const matchingIds = ["literal", ids];
        const scale = map.routeOpacityScale ?? 1;
        const clamp = value => Math.min(1, Number((value * scale).toFixed(3)));
        const normalOpacity = [
            "interpolate",
            ["linear"],
            ["zoom"],
            7,
            ["case", ["in", ["get", "id"], matchingIds], clamp(0.9), clamp(0.75)],
            10,
            ["case", ["in", ["get", "id"], matchingIds], clamp(0.75), clamp(0.25)]
        ];

        const isOfficialOpacity = [
            "interpolate",
            ["linear"],
            ["zoom"],
            7,
            ["case", ["in", ["get", "id"], matchingIds], clamp(0.9), clamp(0.75)],
            10,
            ["case", ["in", ["get", "id"], matchingIds], clamp(0.75), clamp(0.33)]
        ];

        if (map.getLayer("gpx-line-base")) {
            map.setPaintProperty("gpx-line-base", "line-color", ["case", ["in", ["get", "id"], matchingIds], "#ff1744", map.routeColors.normal.base]);
            map.setPaintProperty('gpx-line-base', 'line-opacity', normalOpacity);
            map.setLayoutProperty("gpx-line-base", "line-sort-key", ["case", ["in", ["get", "id"], matchingIds], 1, 0]);
        }
        if (map.getLayer("gpx-line-base-certi")) {
            map.setPaintProperty("gpx-line-base-certi", "line-color", ["case", ["in", ["get", "id"], matchingIds], "#ff1744", map.routeColors.isOfficial.base]);
            map.setPaintProperty('gpx-line-base-certi', 'line-opacity', isOfficialOpacity);
            map.setLayoutProperty("gpx-line-base-certi", "line-sort-key", ["case", ["in", ["get", "id"], matchingIds], 1, 0]);
        }
    }

    const updateSearch = () => {
        const query = input.value.trim().toLocaleLowerCase();
        const tokens = query
            .replace(/([&,])/g, " $1 ")
            .replace(/\b(AND|OR|NOT)\b/gi, " $1 ")
            .split(/\s+/)
            .filter(Boolean);
        const includedGroups = [[]];
        const excludedTerms = [];
        let negateNext = false;

        tokens.forEach(token => {
            const operator = token.toUpperCase();
            if (operator === "OR" || token === ",") {
                if (includedGroups.at(-1).length > 0) includedGroups.push([]);
                negateNext = false;
                return;
            }
            if (operator === "AND" || token === "&") return;
            if (operator === "NOT") {
                negateNext = true;
                return;
            }

            if (token.startsWith("-")) {
                const term = token.slice(1);
                if (term) excludedTerms.push(term);
            } else if (negateNext) {
                excludedTerms.push(token);
            } else {
                includedGroups.at(-1).push(token);
            }
            negateNext = false;
        });
        const validIncludedGroups = includedGroups.filter(group => group.length > 0);
        const matchingIds = query
            ? getFeatures()
                .filter(feature => {
                    const searchText = feature.properties.searchText || "";
                    const isExcluded = excludedTerms.some(term => searchText.includes(term));
                    const isIncluded = validIncludedGroups.length === 0 || validIncludedGroups.some(group => group.every(term => searchText.includes(term)));
                    return !isExcluded && isIncluded;
                })
                .map(feature => feature.properties.id)
            : [];
        searchedFeatureIds = new Set(matchingIds);
        const matchingFeatures = query ? getFeatures().filter(feature => matchingIds.includes(feature.properties.id)) : [];

        setSearchRouteColors(matchingIds);
        setSearchResults?.(matchingFeatures);

        // search.classList.toggle("on", query.length > 0);
    };

    input.addEventListener("input", updateSearch);
    filter?.addEventListener("click", (e) => {
        const item = e.target.closest(".item[data-filter]");
        if (!item) return;

        const topLevelItem = item.parentElement?.parentElement === filter.querySelector("ol")
            ? item
            : null;
        if (topLevelItem && window.matchMedia("(max-width: 600px)").matches) {
            const listItem = topLevelItem.parentElement;
            const wasActive = listItem?.classList.contains("active");
            if (wasActive) {
                filter.querySelectorAll("ol > li").forEach((candidate) => {
                    candidate.classList.remove("active");
                });
                input.value = item.dataset.filter;
                input.dispatchEvent(new Event("input", { bubbles: true }));
                return;
            }
            filter.querySelectorAll("ol > li").forEach((candidate) => {
                if (candidate !== listItem) candidate.classList.remove("active");
            });
            listItem?.classList.add("active");
            return;
        }

        filter.querySelectorAll("ol > li").forEach((listItem) => {
            listItem.classList.remove("active");
        });
        input.value = item.dataset.filter;
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    updateSearch();
    return updateSearch;
};
