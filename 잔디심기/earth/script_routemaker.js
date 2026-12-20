const ROUTER_URL = "https://valhalla1.openstreetmap.de/route";
const HEIGHT_URL = "https://valhalla1.openstreetmap.de/height";
const MAX_WAYPOINTS = 20;
const MAX_CONCURRENT_ROUTE_REQUESTS = 3;
const MAX_ELEVATION_SAMPLES = 500;
const ELEVATION_SAMPLE_DISTANCE = 50;
const ROUTE_COLOR = "#fc5200";
const LINE_SOURCE_ID = "route-maker-line-source";
const GRADIENT_SOURCE_ID = "route-maker-gradient-source";
const HOVER_SOURCE_ID = "route-maker-hover-source";
const DRAG_PREVIEW_SOURCE_ID = "route-maker-drag-preview-source";
const WAYPOINT_SOURCE_ID = "route-maker-waypoint-source";
const DISTANCE_SOURCE_ID = "route-maker-distance-source";
const LINE_BORDER_LAYER_ID = "route-maker-line-border";
const LINE_LAYER_ID = "route-maker-line";
const GRADIENT_LAYER_ID = "route-maker-gradient-line";
const HOVER_LINE_LAYER_ID = "route-maker-hover-line";
const DRAG_PREVIEW_LAYER_ID = "route-maker-drag-preview-line";
const WAYPOINT_LAYER_ID = "route-maker-waypoints";
const VIA_WAYPOINT_LAYER_ID = "route-maker-via-waypoints";
const DISTANCE_LAYER_ID = "route-maker-distance-markers";
const DISTANCE_MARKER_IMAGE_ID = "route-maker-distance-marker";
const VIA_MARKER_IMAGE_ID = "route-maker-via-marker";
const WAYPOINT_BORDER_LAYER_ID = "route-maker-waypoint-border";

function decodePolyline6(encoded) {
    if (typeof encoded !== "string" || encoded.length === 0) {
        throw new Error("라우터가 유효한 경로 선을 반환하지 않았습니다.");
    }

    let index = 0;
    let latitude = 0;
    let longitude = 0;
    const coordinates = [];

    const decodeValue = () => {
        let result = 0;
        let shift = 0;
        let byte;

        do {
            if (index >= encoded.length) {
                throw new Error("라우터 경로 데이터가 손상되었습니다.");
            }
            byte = encoded.charCodeAt(index++) - 63;
            result |= (byte & 0x1f) << shift;
            shift += 5;
        } while (byte >= 0x20);

        return result & 1 ? ~(result >> 1) : result >> 1;
    };

    while (index < encoded.length) {
        latitude += decodeValue();
        longitude += decodeValue();
        coordinates.push([longitude / 1e6, latitude / 1e6]);
    }

    return coordinates;
}

function formatDuration(seconds) {
    const totalMinutes = Math.round(seconds / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    if (hours === 0) return `${minutes}분`;
    return minutes === 0 ? `${hours}시간` : `${hours}시간 ${minutes}분`;
}

function distanceMeters(start, end) {
    const radians = value => value * Math.PI / 180;
    const latitudeDelta = radians(end[1] - start[1]);
    const longitudeDelta = radians(end[0] - start[0]);
    const startLatitude = radians(start[1]);
    const endLatitude = radians(end[1]);
    const haversine = Math.sin(latitudeDelta / 2) ** 2
        + Math.cos(startLatitude) * Math.cos(endLatitude) * Math.sin(longitudeDelta / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function getCoordinatesLength(coordinates) {
    let length = 0;
    for (let index = 1; index < coordinates.length; index++) {
        length += distanceMeters(coordinates[index - 1], coordinates[index]);
    }
    return length;
}

function coordinateAtDistance(coordinates, targetDistance) {
    let traversedDistance = 0;
    for (let index = 1; index < coordinates.length; index++) {
        const start = coordinates[index - 1];
        const end = coordinates[index];
        const segmentLength = distanceMeters(start, end);
        if (traversedDistance + segmentLength >= targetDistance) {
            const progress = segmentLength === 0
                ? 0
                : (targetDistance - traversedDistance) / segmentLength;
            return [
                start[0] + (end[0] - start[0]) * progress,
                start[1] + (end[1] - start[1]) * progress
            ];
        }
        traversedDistance += segmentLength;
    }
    return coordinates[coordinates.length - 1];
}

function sampleCoordinatesByDistance(coordinates) {
    if (coordinates.length < 2) return coordinates;

    const cumulativeDistances = [0];
    for (let index = 1; index < coordinates.length; index++) {
        cumulativeDistances.push(
            cumulativeDistances[index - 1] + distanceMeters(coordinates[index - 1], coordinates[index])
        );
    }

    const totalDistance = cumulativeDistances[cumulativeDistances.length - 1];
    if (totalDistance === 0) return [coordinates[0], coordinates[coordinates.length - 1]];

    const sampleCount = Math.min(
        MAX_ELEVATION_SAMPLES,
        Math.max(2, Math.ceil(totalDistance / ELEVATION_SAMPLE_DISTANCE) + 1)
    );
    const samples = [];
    let segmentIndex = 1;

    for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex++) {
        const targetDistance = totalDistance * sampleIndex / (sampleCount - 1);
        while (
            segmentIndex < cumulativeDistances.length - 1
            && cumulativeDistances[segmentIndex] < targetDistance
        ) {
            segmentIndex++;
        }

        const segmentStartDistance = cumulativeDistances[segmentIndex - 1];
        const segmentLength = cumulativeDistances[segmentIndex] - segmentStartDistance;
        const segmentProgress = segmentLength === 0
            ? 0
            : (targetDistance - segmentStartDistance) / segmentLength;
        const start = coordinates[segmentIndex - 1];
        const end = coordinates[segmentIndex];
        samples.push([
            start[0] + (end[0] - start[0]) * segmentProgress,
            start[1] + (end[1] - start[1]) * segmentProgress
        ]);
    }

    return samples;
}

function escapeXml(value) {
    return value.replace(/[<>&"']/g, character => ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        "\"": "&quot;",
        "'": "&apos;"
    })[character]);
}

export class RouteMakerControl {
    constructor() {
        this.map = null;
        this.container = null;
        this.waypoints = [];
        this.routeCoordinates = [];
        this.routeLegs = [];
        this.routeLegKeys = [];
        this.routeLegMetrics = [];
        this.routeLegModes = [];
        this.routeMetrics = null;
        this.undoStack = [];
        this.redoStack = [];
        this.profile = "pedestrian";
        this.requestController = null;
        this.active = false;
        this.dragState = null;
        this.pendingLineDrag = null;
        this.dragPanWasEnabled = null;
        this.suppressNextMapClick = false;
        this.touchTapState = null;
        this.hoveredLegIndex = null;
        this.resultsContainer = null;
        this.resultsPanelWasOpen = null;
        this.contextMenu = null;
        this.contextMenuContext = null;
        this.routeTooltipHideTimer = null;
        this.routeTooltipContent = null;

        this.handleMapClick = this.handleMapClick.bind(this);
        this.handleMapContextMenu = this.handleMapContextMenu.bind(this);
        this.handleMapMouseDown = this.handleMapMouseDown.bind(this);
        this.handleMapMouseMove = this.handleMapMouseMove.bind(this);
        this.handleMapMouseUp = this.handleMapMouseUp.bind(this);
        this.handleMapMouseOut = this.handleMapMouseOut.bind(this);
        this.handleMapTouchStart = this.handleMapTouchStart.bind(this);
        this.handleMapTouchMove = this.handleMapTouchMove.bind(this);
        this.handleMapTouchEnd = this.handleMapTouchEnd.bind(this);
        this.handleKeyDown = this.handleKeyDown.bind(this);
        this.handleStyleLoad = this.handleStyleLoad.bind(this);
        this.handleControlClick = this.handleControlClick.bind(this);
        this.handleContextMenuClick = this.handleContextMenuClick.bind(this);
        this.handleProfileChange = this.handleProfileChange.bind(this);
    }

    onAdd(map) {
        this.map = map;
        this.container = document.createElement("div");
        this.container.className = "maplibregl-ctrl maplibregl-ctrl-group route-maker-control";
        this.container.innerHTML = `
            <button type="button" class="route-maker-toggle" data-action="toggle" title="경로 만들기 (Q)" aria-label="경로 만들기" aria-keyshortcuts="Q">
                <span class="material-symbols-outlined">edit_location_alt</span>
            </button>
            <div class="maplibregl-ctrl-group route-maker-mobile-actions" aria-label="경로 만들기 동작">
                <button type="button" data-action="clear" disabled title="초기화" aria-label="초기화"><span class="material-symbols-outlined">delete</span></button>
                <button type="button" data-action="undo" disabled title="이전" aria-label="이전"><span class="material-symbols-outlined">undo</span></button>
                <button type="button" data-action="redo" disabled title="복원" aria-label="복원"><span class="material-symbols-outlined">redo</span></button>
                <button type="button" data-action="export" disabled title="GPX 저장" aria-label="GPX 저장"><span class="material-symbols-outlined">download</span></button>
            </div>`;
        this.panel = document.createElement("ul");
        this.panel.className = "route-maker-panel";
        this.panel.hidden = true;
        this.panel.innerHTML = `
                <li class="route-maker-header list-heading">
                    <span>경로 만들기</span>
                    <label class="route-maker-profile">
                        <select data-role="profile">
                            <option value="pedestrian">걷기 / 러닝</option>
                            <option value="bicycle">자전거</option>
                        </select>
                    </label>
                    <span class="route-maker-powered">Powered by Valhalla</span>
                </li>
                <li class="route-maker-body">
                    <p class="route-maker-summary" data-role="summary" aria-live="polite"></p>
                    <p class="route-maker-status" data-role="status" role="status" aria-live="polite">지도를 클릭해 시작점을 추가하세요.</p>
                    <div class="route-maker-actions">
                        <button type="button" data-action="clear" disabled>초기화</button>
                        <button type="button" data-action="undo" disabled>이전</button>
                        <button type="button" data-action="redo" disabled>복원</button>
                        <button type="button" data-action="export" disabled><span class="material-symbols-outlined" aria-hidden="true">download</span> GPX 저장</button>
                    </div>
                </li>`;

        this.toggleButton = this.container.querySelector('[data-action="toggle"]');
        this.profileSelect = this.panel.querySelector('[data-role="profile"]');
        this.summaryElement = this.panel.querySelector('[data-role="summary"]');
        this.statusElement = this.panel.querySelector('[data-role="status"]');
        this.undoButton = this.panel.querySelector('[data-action="undo"]');
        this.redoButton = this.panel.querySelector('[data-action="redo"]');
        this.clearButton = this.panel.querySelector('[data-action="clear"]');
        this.exportButton = this.panel.querySelector('[data-action="export"]');
        this.mobileUndoButton = this.container.querySelector('.route-maker-mobile-actions [data-action="undo"]');
        this.mobileRedoButton = this.container.querySelector('.route-maker-mobile-actions [data-action="redo"]');
        this.mobileClearButton = this.container.querySelector('.route-maker-mobile-actions [data-action="clear"]');
        this.mobileExportButton = this.container.querySelector('.route-maker-mobile-actions [data-action="export"]');
        this.resultsContainer = document.getElementById("gpx-list-container");
        this.resultsContainer.insertBefore(this.panel, this.resultsContainer.querySelector("ul"));

        this.contextMenu = document.createElement("div");
        this.contextMenu.className = "route-maker-context-menu";
        this.contextMenu.hidden = true;
        this.contextMenu.setAttribute("role", "menu");
        this.map.getContainer().appendChild(this.contextMenu);

        this.container.addEventListener("click", this.handleControlClick);
        this.panel.addEventListener("click", this.handleControlClick);
        this.contextMenu.addEventListener("click", this.handleContextMenuClick);
        this.profileSelect.addEventListener("change", this.handleProfileChange);
        this.map.on("click", this.handleMapClick);
        this.map.on("contextmenu", this.handleMapContextMenu);
        this.map.on("mousedown", this.handleMapMouseDown);
        this.map.on("mousemove", this.handleMapMouseMove);
        this.map.on("mouseup", this.handleMapMouseUp);
        this.map.on("mouseout", this.handleMapMouseOut);
        this.map.on("touchstart", this.handleMapTouchStart);
        this.map.on("touchmove", this.handleMapTouchMove);
        this.map.on("touchend", this.handleMapTouchEnd);
        this.map.on("style.load", this.handleStyleLoad);
        window.addEventListener("keydown", this.handleKeyDown);

        this.hoverTooltip = document.getElementById("tooltip");

        if (this.map.isStyleLoaded()) this.ensureLayers();
        this.updateView();
        window.requestAnimationFrame(() => {
            const parent = this.container?.parentElement;
            const attribution = Array.from(parent?.children || [])
                .find(child => child.classList.contains("maplibregl-ctrl-attrib"));
            if (parent && attribution) parent.insertBefore(this.container, attribution);
        });
        return this.container;
    }

    onRemove() {
        this.abortRouteRequest();
        this.clearRouteHover(true);
        this.map?.off("click", this.handleMapClick);
        this.map?.off("contextmenu", this.handleMapContextMenu);
        this.map?.off("mousedown", this.handleMapMouseDown);
        this.map?.off("mousemove", this.handleMapMouseMove);
        this.map?.off("mouseup", this.handleMapMouseUp);
        this.map?.off("mouseout", this.handleMapMouseOut);
        this.map?.off("touchstart", this.handleMapTouchStart);
        this.map?.off("touchmove", this.handleMapTouchMove);
        this.map?.off("touchend", this.handleMapTouchEnd);
        this.map?.off("style.load", this.handleStyleLoad);
        window.removeEventListener("keydown", this.handleKeyDown);
        this.container?.removeEventListener("click", this.handleControlClick);
        this.panel?.removeEventListener("click", this.handleControlClick);
        this.contextMenu?.removeEventListener("click", this.handleContextMenuClick);
        this.profileSelect?.removeEventListener("change", this.handleProfileChange);
        this.resultsContainer?.classList.remove("route-maker-open");
        if (this.resultsContainer && this.resultsPanelWasOpen === false) {
            this.resultsContainer.classList.remove("on");
        }

        if (this.map) {
            this.map.routeMakerActive = false;
            this.map.getContainer().classList.remove("route-maker-active");
            this.restoreDragPan();
            this.map.getCanvas().style.cursor = "";
            [
                DISTANCE_LAYER_ID,
                VIA_WAYPOINT_LAYER_ID,
                WAYPOINT_LAYER_ID,
                WAYPOINT_BORDER_LAYER_ID,
                HOVER_LINE_LAYER_ID,
                DRAG_PREVIEW_LAYER_ID,
                GRADIENT_LAYER_ID,
                LINE_LAYER_ID,
                LINE_BORDER_LAYER_ID
            ].forEach(id => {
                if (this.map.getLayer(id)) this.map.removeLayer(id);
            });
            [
                DISTANCE_SOURCE_ID,
                WAYPOINT_SOURCE_ID,
                DRAG_PREVIEW_SOURCE_ID,
                HOVER_SOURCE_ID,
                GRADIENT_SOURCE_ID,
                LINE_SOURCE_ID
            ].forEach(id => {
                if (this.map.getSource(id)) this.map.removeSource(id);
            });
            if (this.map.hasImage(DISTANCE_MARKER_IMAGE_ID)) {
                this.map.removeImage(DISTANCE_MARKER_IMAGE_ID);
            }
            if (this.map.hasImage(VIA_MARKER_IMAGE_ID)) {
                this.map.removeImage(VIA_MARKER_IMAGE_ID);
            }
        }

        this.container?.remove();
        this.panel?.remove();
        this.contextMenu?.remove();
        this.map = null;
    }

    handleKeyDown(event) {
        if (event.key === "Escape" && this.contextMenu && !this.contextMenu.hidden) {
            this.hideContextMenu();
            return;
        }
        if (
            event.repeat
            || event.altKey
            || (!event.ctrlKey && !event.metaKey
                && event.code !== "KeyQ"
                && event.key.toLowerCase() !== "q")
        ) {
            return;
        }

        const target = event.target;
        if (
            target instanceof HTMLElement
            && (target.isContentEditable || target.matches("input, textarea, select"))
        ) {
            return;
        }

        const isModifier = event.ctrlKey || event.metaKey;
        if (isModifier) {
            if (!this.active) return;
            if (event.code === "KeyZ") {
                event.preventDefault();
                this.undo();
            } else if (event.code === "KeyR") {
                event.preventDefault();
                this.redo();
            } else if (event.code === "KeyS") {
                event.preventDefault();
                this.exportGpx();
            }
            return;
        }

        if (this.active && (event.key === "Delete" || event.key === "Escape")) {
            event.preventDefault();
            this.clearRoute();
            return;
        }

        if (!this.active) return;
        event.preventDefault();
        this.setActive(!this.active);
    }

    handleControlClick(event) {
        const action = event.target.closest("[data-action]")?.dataset.action;
        if (!action) return;

        if (action === "toggle") {
            this.setActive(!this.active);
        } else if (action === "undo") {
            this.undo();
        } else if (action === "redo") {
            this.redo();
        } else if (action === "clear") {
            this.clearRoute();
        } else if (action === "export") {
            this.exportGpx();
        }
    }

    handleProfileChange() {
        if (this.profile === this.profileSelect.value) return;
        this.pushHistory();
        this.profile = this.profileSelect.value;
        if (this.waypoints.length >= 2) {
            this.calculateRoute();
        }
    }

    handleMapClick(event) {
        this.hideContextMenu();
        if (this.suppressNextMapClick) {
            this.suppressNextMapClick = false;
            return;
        }
        if (!this.active) return;

        if (this.waypoints.length >= MAX_WAYPOINTS) {
            this.setStatus(`경유지는 최대 ${MAX_WAYPOINTS}개까지 추가할 수 있습니다.`, true);
            return;
        }

        this.pushHistory();
        if (this.waypoints.length > 0) {
            this.routeLegs.push(null);
            this.routeLegKeys.push(null);
            this.routeLegMetrics.push(null);
            this.routeLegModes.push("route");
        }
        this.waypoints.push([
            Number(event.lngLat.lng.toFixed(6)),
            Number(event.lngLat.lat.toFixed(6))
        ]);
        this.updateWaypoints();

        if (this.waypoints.length < 2) {
            this.setStatus("도착점을 추가하려면 지도를 한 번 더 클릭하세요.");
            return;
        }

        this.calculateRoute();
    }

    handleMapMouseDown(event) {
        if (
            !this.active
            || (event.originalEvent?.button !== undefined && event.originalEvent.button !== 0)
        ) return;

        const point = { x: event.point.x, y: event.point.y };
        const nearestWaypoint = this.getWaypointAtPoint(point);
        const waypointIndex = Number(nearestWaypoint?.properties?.index);

        if (Number.isInteger(waypointIndex) && waypointIndex >= 0 && waypointIndex < this.waypoints.length) {
            this.clearRouteHover();
            const previewLegIndexes = [];
            if (waypointIndex > 0) previewLegIndexes.push(waypointIndex - 1);
            if (waypointIndex < this.waypoints.length - 1) previewLegIndexes.push(waypointIndex);
            this.dragState = { waypointIndex, startPoint: point, moved: false, previewLegIndexes };
            this.suppressNextMapClick = true;
            this.disableDragPan();
            this.map.getCanvas().style.cursor = "grabbing";
            return;
        }

        const nearest = this.findNearestRoutePoint(event.point);
        if (!nearest) return;

        this.clearRouteHover();
        this.pendingLineDrag = { startPoint: point, nearest };
        this.suppressNextMapClick = true;
        this.disableDragPan();
        this.map.getCanvas().style.cursor = "grabbing";
    }

    handleMapMouseMove(event) {
        if (!this.dragState && !this.pendingLineDrag) {
            if (this.getWaypointAtPoint(event.point)) {
                this.clearRouteHover();
                this.map.getCanvas().style.cursor = "pointer";
                return;
            }
            this.updateRouteHover(event);
            return;
        }
        if (!this.active) {
            this.updateRouteHover(event);
            return;
        }
        this.clearRouteHover();

        if (this.pendingLineDrag && !this.dragState) {
            const deltaX = event.point.x - this.pendingLineDrag.startPoint.x;
            const deltaY = event.point.y - this.pendingLineDrag.startPoint.y;
            if (Math.hypot(deltaX, deltaY) < 4) return;

            const waypointIndex = Math.min(
                this.pendingLineDrag.nearest.legIndex + 1,
                this.waypoints.length - 1
            );
            if (waypointIndex < 1) return;
            if (this.waypoints.length >= MAX_WAYPOINTS) {
                this.setStatus(`경유지는 최대 ${MAX_WAYPOINTS}개까지 추가할 수 있습니다.`, true);
                return;
            }

            this.abortRouteRequest();
            this.pushHistory();
            const originalLegIndex = this.pendingLineDrag.nearest.legIndex;
            const retainedRouteLeg = this.routeLegs[originalLegIndex];
            const retainedMode = this.routeLegModes[originalLegIndex] || "route";
            this.waypoints.splice(waypointIndex, 0, this.pendingLineDrag.nearest.coordinates);
            this.routeLegs.splice(waypointIndex - 1, 1, null, null);
            this.routeLegKeys.splice(waypointIndex - 1, 1, null, null);
            this.routeLegMetrics.splice(waypointIndex - 1, 1, null, null);
            this.routeLegModes.splice(waypointIndex - 1, 1, retainedMode, retainedMode);
            this.dragState = {
                waypointIndex,
                startPoint: this.pendingLineDrag.startPoint,
                moved: false,
                isInsertingWaypoint: true,
                retainedRouteLeg,
                previewLegIndexes: [waypointIndex - 1, waypointIndex]
            };
            this.pendingLineDrag = null;
            this.updateSources();
        }

        if (!this.dragState) return;

        const deltaX = event.point.x - this.dragState.startPoint.x;
        const deltaY = event.point.y - this.dragState.startPoint.y;
        if (!this.dragState.moved && Math.hypot(deltaX, deltaY) < 3) return;

        if (!this.dragState.moved) {
            this.abortRouteRequest();
            if (!this.dragState.isInsertingWaypoint) this.pushHistory();
            this.routeMetrics = null;
            this.renderSummary();
        }
        this.dragState.moved = true;
        this.waypoints[this.dragState.waypointIndex] = [
            Number(event.lngLat.lng.toFixed(6)),
            Number(event.lngLat.lat.toFixed(6))
        ];
        this.updateWaypoints();
        this.updateDraggedWaypointPreview();
        this.setStatus("경유지 이동 중...");
        this.map.getCanvas().style.cursor = "grabbing";
    }

    updateDraggedWaypointPreview() {
        const source = this.map?.getSource(DRAG_PREVIEW_SOURCE_ID);
        if (source) source.setData(this.getDragPreviewData());
    }

    getDragPreviewData() {
        const features = (this.dragState?.previewLegIndexes || [])
            .map(legIndex => {
                const start = this.waypoints[legIndex];
                const end = this.waypoints[legIndex + 1];
                if (!start || !end) return null;
                return {
                    type: "Feature",
                    properties: { legIndex },
                    geometry: { type: "LineString", coordinates: [start, end] }
                };
            })
            .filter(feature => feature !== null);
        return { type: "FeatureCollection", features };
    }

    updateRouteHover(event) {
        const hasRouteGeometry = this.routeLegs.some(
            coordinates => Array.isArray(coordinates) && coordinates.length >= 2
        );
        if (!hasRouteGeometry || !this.map.getLayer(HOVER_LINE_LAYER_ID)) {
            this.clearRouteHover();
            return;
        }

        const features = this.map.queryRenderedFeatures(event.point, {
            layers: [LINE_BORDER_LAYER_ID]
        });
        const legIndex = Number(features[0]?.properties?.legIndex);
        const nearest = Number.isInteger(legIndex)
            ? this.findNearestRoutePoint(event.point, legIndex)
            : null;
        if (!nearest) {
            this.clearRouteHover();
            return;
        }

        window.clearTimeout(this.routeTooltipHideTimer);
        this.routeTooltipHideTimer = null;
        if (this.hoveredLegIndex !== legIndex) {
            this.hoveredLegIndex = legIndex;
            this.map.getSource(HOVER_SOURCE_ID)?.setData({
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: this.routeLegs[legIndex] }
            });
        }

        const distanceBeforeLeg = this.routeLegs
            .slice(0, legIndex)
            .reduce((distance, leg) => distance + getCoordinatesLength(leg), 0);
        const distanceFromStart = distanceBeforeLeg + nearest.distanceAlongLeg;
        const tooltipComment = document.createElement("div");
        tooltipComment.className = "tooltip-comment";
        tooltipComment.textContent = `${(distanceFromStart / 1000).toFixed(2)} km`;
        this.routeTooltipContent = tooltipComment;
        this.hoverTooltip?.replaceChildren(tooltipComment);
        this.hoverTooltip?.classList.remove("is-hiding");
        this.hoverTooltip?.classList.add("on", "generic", "route-maker");
        this.map.getCanvas().style.cursor = "pointer";
    }

    clearRouteHover(immediate = false) {
        if (this.hoveredLegIndex !== null) {
            this.hoveredLegIndex = null;
            this.map?.getSource(HOVER_SOURCE_ID)?.setData({
                type: "FeatureCollection",
                features: []
            });
        }
        if (this.hoverTooltip?.classList.contains("route-maker")) {
            this.hoverTooltip.classList.remove("on");
            if (immediate) {
                this.finishRouteTooltipHide();
            } else if (this.routeTooltipHideTimer === null) {
                const tooltipContent = this.routeTooltipContent;
                this.routeTooltipHideTimer = window.setTimeout(() => {
                    this.routeTooltipHideTimer = null;
                    if (this.hoveredLegIndex !== null) return;
                    if (tooltipContent && !this.hoverTooltip?.contains(tooltipContent)) {
                        this.hoverTooltip?.classList.remove("route-maker");
                        this.routeTooltipContent = null;
                        return;
                    }
                    this.finishRouteTooltipHide();
                }, 220);
            }
        }
        if (this.map?.getCanvas().style.cursor === "pointer") {
            this.map.getCanvas().style.cursor = this.active ? "crosshair" : "";
        }
    }

    finishRouteTooltipHide() {
        window.clearTimeout(this.routeTooltipHideTimer);
        this.routeTooltipHideTimer = null;
        if (!this.hoverTooltip) return;
        this.hoverTooltip.classList.remove("generic", "fixedTop", "route-maker", "is-hiding");
        this.hoverTooltip.style.left = "";
        this.hoverTooltip.style.top = "";
        this.hoverTooltip.replaceChildren();
        this.routeTooltipContent = null;
    }

    handleMapMouseUp() {
        if (!this.dragState && !this.pendingLineDrag) return;

        const shouldRecalculate = Boolean(this.dragState?.moved);
        this.dragState = null;
        this.pendingLineDrag = null;
        this.map.getSource(DRAG_PREVIEW_SOURCE_ID)?.setData({
            type: "FeatureCollection",
            features: []
        });
        this.restoreDragPan();
        this.map.getCanvas().style.cursor = this.active ? "crosshair" : "";

        if (shouldRecalculate) this.calculateRoute();
        window.setTimeout(() => {
            this.suppressNextMapClick = false;
        }, 0);
    }

    handleMapMouseOut() {
        this.clearRouteHover();
    }

    handleMapTouchStart(event) {
        if (!this.active) return;
        this.touchTapState = {
            startPoint: { x: event.point.x, y: event.point.y }
        };
        this.handleMapMouseDown(event);
        if (this.dragState || this.pendingLineDrag) {
            event.originalEvent?.preventDefault();
        }
    }

    handleMapTouchMove(event) {
        if (!this.active) return;
        if (this.touchTapState) {
            const deltaX = event.point.x - this.touchTapState.startPoint.x;
            const deltaY = event.point.y - this.touchTapState.startPoint.y;
            if (Math.hypot(deltaX, deltaY) > 8) {
                this.touchTapState = null;
            }
        }
        this.handleMapMouseMove(event);
        if (this.dragState || this.pendingLineDrag) {
            event.originalEvent?.preventDefault();
        }
    }

    handleMapTouchEnd(event) {
        if (!this.active) return;
        const shouldCreatePoint = Boolean(
            this.touchTapState
            && !this.dragState
            && !this.pendingLineDrag
        );
        const tapPoint = this.touchTapState?.startPoint;
        this.touchTapState = null;
        this.handleMapMouseUp();
        if (shouldCreatePoint && tapPoint) {
            const lngLat = this.map.unproject([tapPoint.x, tapPoint.y]);
            this.handleMapClick({ lngLat });
            this.suppressNextMapClick = true;
            window.setTimeout(() => {
                this.suppressNextMapClick = false;
            }, 0);
        }
        event.originalEvent?.preventDefault();
    }

    handleMapContextMenu(event) {
        if (!this.active) return;

        const waypoint = this.getWaypointAtPoint(event.point);
        const waypointIndex = Number(waypoint?.properties?.index);
        if (
            Number.isInteger(waypointIndex)
            && waypointIndex >= 0
            && waypointIndex < this.waypoints.length
        ) {
            event.originalEvent?.preventDefault();
            const label = waypointIndex === 0
                ? "시작점 삭제"
                : waypointIndex === this.waypoints.length - 1
                    ? "도착점 삭제"
                    : "경유지 삭제";
            this.showContextMenu(event.point, {
                type: "waypoint",
                index: waypointIndex
            }, [{
                action: "delete-waypoint",
                icon: "delete",
                label
            }]);
            return;
        }

        const nearest = this.findNearestRoutePoint(event.point);
        if (!nearest) {
            this.hideContextMenu();
            return;
        }

        event.originalEvent?.preventDefault();
        const mode = this.routeLegModes[nearest.legIndex] || "route";
        const modeAction = mode === "route"
            ? {
                action: "set-leg-mode",
                mode: "straight",
                icon: "straight",
                label: "직선으로 전환"
            }
            : {
                action: "set-leg-mode",
                mode: "route",
                icon: "route",
                label: "경로로 전환"
            };
        this.showContextMenu(event.point, {
            type: "leg",
            index: nearest.legIndex
        }, [modeAction]);
    }

    showContextMenu(point, context, actions) {
        this.contextMenuContext = context;
        this.contextMenu.replaceChildren(...actions.map(({ action, mode, icon, label, disabled }) => {
            const button = document.createElement("button");
            button.type = "button";
            button.setAttribute("role", "menuitem");
            button.dataset.menuAction = action;
            if (mode) button.dataset.mode = mode;
            button.disabled = Boolean(disabled);
            button.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">${icon}</span><span>${label}</span>`;
            return button;
        }));
        this.contextMenu.hidden = false;

        const mapBounds = this.map.getContainer().getBoundingClientRect();
        const menuWidth = this.contextMenu.offsetWidth;
        const menuHeight = this.contextMenu.offsetHeight;
        this.contextMenu.style.left = `${Math.max(8, Math.min(point.x, mapBounds.width - menuWidth - 8))}px`;
        this.contextMenu.style.top = `${Math.max(8, Math.min(point.y, mapBounds.height - menuHeight - 8))}px`;
    }

    hideContextMenu() {
        if (!this.contextMenu) return;
        this.contextMenu.hidden = true;
        this.contextMenuContext = null;
    }

    handleContextMenuClick(event) {
        const button = event.target.closest("[data-menu-action]");
        if (!button || button.disabled || !this.contextMenuContext) return;

        const context = this.contextMenuContext;
        const { menuAction, mode } = button.dataset;
        this.hideContextMenu();
        if (menuAction === "delete-waypoint" && context.type === "waypoint") {
            this.removeWaypointAt(context.index);
        } else if (menuAction === "set-leg-mode" && context.type === "leg") {
            this.setRouteLegMode(context.index, mode);
        }
    }

    removeWaypointAt(waypointIndex) {
        if (waypointIndex < 0 || waypointIndex >= this.waypoints.length) return;

        this.pushHistory();
        this.abortRouteRequest();
        this.clearRouteHover();
        this.waypoints.splice(waypointIndex, 1);
        if (waypointIndex === 0) {
            this.routeLegs.shift();
            this.routeLegKeys.shift();
            this.routeLegMetrics.shift();
            this.routeLegModes.shift();
        } else if (waypointIndex === this.routeLegs.length) {
            this.routeLegs.pop();
            this.routeLegKeys.pop();
            this.routeLegMetrics.pop();
            this.routeLegModes.pop();
        } else {
            this.routeLegs.splice(waypointIndex - 1, 2, null);
            this.routeLegKeys.splice(waypointIndex - 1, 2, null);
            this.routeLegMetrics.splice(waypointIndex - 1, 2, null);
            this.routeLegModes.splice(waypointIndex - 1, 2, "route");
        }
        this.routeMetrics = null;
        this.updateSources();

        if (this.waypoints.length >= 2) {
            this.calculateRoute();
        } else {
            this.renderSummary();
            this.setStatus(
                this.waypoints.length === 1
                    ? "도착점을 추가하려면 지도를 한 번 더 클릭하세요."
                    : "지도를 클릭해 시작점을 추가하세요."
            );
        }
    }

    setRouteLegMode(legIndex, mode) {
        if (
            legIndex < 0
            || legIndex >= this.routeLegModes.length
            || (mode !== "route" && mode !== "straight")
            || this.routeLegModes[legIndex] === mode
        ) {
            return;
        }

        this.pushHistory();
        this.abortRouteRequest();
        this.clearRouteHover();
        this.routeLegModes[legIndex] = mode;
        this.routeMetrics = null;
        if (mode === "straight") {
            const start = this.waypoints[legIndex];
            const end = this.waypoints[legIndex + 1];
            this.routeLegs[legIndex] = [start, end];
            this.routeLegKeys[legIndex] = this.getRouteLegKey(legIndex);
            this.routeLegMetrics[legIndex] = {
                distance: distanceMeters(start, end) / 1000,
                duration: null,
                ascent: null,
                fallback: false
            };
        } else {
            this.routeLegKeys[legIndex] = null;
        }
        this.updateRouteLine();
        this.updateView();
        this.calculateRoute();
    }

    getWaypointAtPoint(point) {
        const waypointLayers = [
            WAYPOINT_LAYER_ID,
            WAYPOINT_BORDER_LAYER_ID,
            VIA_WAYPOINT_LAYER_ID
        ]
            .filter(layerId => this.map.getLayer(layerId));
        if (waypointLayers.length === 0) return null;
        const features = this.map.queryRenderedFeatures([
            [point.x - 12, point.y - 12],
            [point.x + 12, point.y + 12]
        ], { layers: waypointLayers });
        return features
            .map(feature => {
                const projected = this.map.project(feature.geometry.coordinates);
                return {
                    feature,
                    distance: Math.hypot(projected.x - point.x, projected.y - point.y)
                };
            })
            .sort((left, right) => left.distance - right.distance)[0]?.feature || null;
    }

    findNearestRoutePoint(point, legIndexFilter = null) {
        if (!this.routeLegs.length || !this.map.getLayer(LINE_BORDER_LAYER_ID)) return null;
        const renderedLines = this.map.queryRenderedFeatures(point, { layers: [LINE_BORDER_LAYER_ID] });
        if (renderedLines.length === 0) return null;

        let closest = null;
        this.routeLegs.forEach((leg, legIndex) => {
            if (!Array.isArray(leg) || (legIndexFilter !== null && legIndex !== legIndexFilter)) return;
            let distanceAlongLeg = 0;
            for (let index = 1; index < leg.length; index++) {
                const start = this.map.project(leg[index - 1]);
                const end = this.map.project(leg[index]);
                const segmentLength = distanceMeters(leg[index - 1], leg[index]);
                const segmentX = end.x - start.x;
                const segmentY = end.y - start.y;
                const segmentLengthSquared = segmentX * segmentX + segmentY * segmentY;
                const progress = segmentLengthSquared === 0
                    ? 0
                    : Math.max(0, Math.min(1, (
                        (point.x - start.x) * segmentX + (point.y - start.y) * segmentY
                    ) / segmentLengthSquared));
                const x = start.x + segmentX * progress;
                const y = start.y + segmentY * progress;
                const distance = Math.hypot(point.x - x, point.y - y);

                if (!closest || distance < closest.distance) {
                    const coordinate = this.map.unproject([x, y]);
                    closest = {
                        legIndex,
                        distance,
                        coordinates: [
                            Number(coordinate.lng.toFixed(6)),
                            Number(coordinate.lat.toFixed(6))
                        ],
                        distanceAlongLeg: distanceAlongLeg + segmentLength * progress
                    };
                }
                distanceAlongLeg += segmentLength;
            }
        });

        return closest && closest.distance <= 12 ? closest : null;
    }

    disableDragPan() {
        if (!this.map?.dragPan || this.dragPanWasEnabled !== null) return;
        this.dragPanWasEnabled = this.map.dragPan.isEnabled();
        this.map.dragPan.disable();
    }

    restoreDragPan() {
        if (this.dragPanWasEnabled === null || !this.map?.dragPan) return;
        if (this.dragPanWasEnabled) this.map.dragPan.enable();
        this.dragPanWasEnabled = null;
    }

    handleStyleLoad() {
        this.ensureLayers();
    }

    setActive(active) {
        if (active && !this.active) this.map.fire("route-search-leave");
        this.clearRouteHover();

        if (!active && (this.dragState || this.pendingLineDrag)) this.handleMapMouseUp();

        if (active && !this.active) {
            this.resultsPanelWasOpen = this.resultsContainer.classList.contains("on");
            this.resultsContainer.classList.add("route-maker-open");
            this.resultsContainer.classList.remove("on");
        } else if (!active && this.active) {
            this.resultsContainer.classList.remove("route-maker-open");
            if (this.resultsPanelWasOpen) {
                this.resultsContainer.classList.add("on");
            } else {
                this.resultsContainer.classList.remove("on");
            }
            this.resultsPanelWasOpen = null;
        }
        if (!active) this.hideContextMenu();

        this.active = active;
        this.map.routeMakerActive = active;
        this.map.getContainer().classList.toggle("route-maker-active", active);
        this.panel.hidden = !active;
        this.toggleButton.classList.toggle("active", active);
        this.toggleButton.setAttribute("aria-pressed", String(active));
        this.toggleButton.title = active ? "경로 만들기 종료 (Q)" : "경로 만들기 (Q)";
        this.map.getCanvas().style.cursor = active ? "crosshair" : "";

        if (active && this.waypoints.length === 0) {
            this.setStatus("지도를 클릭해 시작점을 추가하세요.");
        }
    }

    setStatus(message, isError = false) {
        this.statusElement.textContent = message;
        this.statusElement.classList.toggle("error", isError);
    }

    updateView() {
        const canUndo = this.undoStack.length > 0;
        const canRedo = this.redoStack.length > 0;
        const canClear = this.waypoints.length > 0;
        const canExport = this.isRouteCurrent();
        this.undoButton.disabled = !canUndo;
        this.redoButton.disabled = !canRedo;
        this.clearButton.disabled = !canClear;
        this.exportButton.disabled = !canExport;
        this.mobileUndoButton.disabled = !canUndo;
        this.mobileRedoButton.disabled = !canRedo;
        this.mobileClearButton.disabled = !canClear;
        this.mobileExportButton.disabled = !canExport;
    }

    updateWaypoints() {
        this.updateView();
        const waypointSource = this.map?.getSource(WAYPOINT_SOURCE_ID);
        if (waypointSource) waypointSource.setData(this.getWaypointData());
    }

    clearRoute() {
        if (this.waypoints.length === 0) return;
        this.pushHistory();
        this.abortRouteRequest();
        this.clearRouteHover();
        this.waypoints = [];
        this.routeCoordinates = [];
        this.routeLegs = [];
        this.routeLegKeys = [];
        this.routeLegMetrics = [];
        this.routeLegModes = [];
        this.routeMetrics = null;
        this.renderSummary();
        this.setStatus("지도를 클릭해 시작점을 추가하세요.");
        this.updateSources();
    }

    pushHistory() {
        this.undoStack.push(this.captureSnapshot());
        if (this.undoStack.length > 50) this.undoStack.shift();
        this.redoStack = [];
        this.updateView();
    }

    undo() {
        if (this.undoStack.length === 0) return;
        this.redoStack.push(this.captureSnapshot());
        this.restoreSnapshot(this.undoStack.pop());
    }

    redo() {
        if (this.redoStack.length === 0) return;
        this.undoStack.push(this.captureSnapshot());
        this.restoreSnapshot(this.redoStack.pop());
    }

    captureSnapshot() {
        return {
            waypoints: this.waypoints.map(point => [...point]),
            routeLegs: this.routeLegs.map(leg => (
                Array.isArray(leg) ? leg.map(point => [...point]) : null
            )),
            routeLegKeys: [...this.routeLegKeys],
            routeLegMetrics: this.routeLegMetrics.map(metric => (
                metric ? { ...metric } : null
            )),
            routeLegModes: [...this.routeLegModes],
            routeMetrics: this.routeMetrics ? { ...this.routeMetrics } : null,
            profile: this.profile
        };
    }

    restoreSnapshot(snapshot) {
        this.abortRouteRequest();
        this.clearRouteHover();
        this.hideContextMenu();
        this.waypoints = snapshot.waypoints.map(point => [...point]);
        this.routeLegs = snapshot.routeLegs.map(leg => (
            Array.isArray(leg) ? leg.map(point => [...point]) : null
        ));
        this.routeLegKeys = [...snapshot.routeLegKeys];
        this.routeLegMetrics = snapshot.routeLegMetrics.map(metric => (
            metric ? { ...metric } : null
        ));
        this.routeLegModes = [...snapshot.routeLegModes];
        this.routeMetrics = snapshot.routeMetrics ? { ...snapshot.routeMetrics } : null;
        this.profile = snapshot.profile;
        this.profileSelect.value = this.profile;
        this.updateSources();

        if (this.waypoints.length >= 2) {
            this.calculateRoute();
        } else {
            this.renderSummary();
            this.setStatus(
                this.waypoints.length === 1
                    ? "도착점을 추가하려면 지도를 한 번 더 클릭하세요."
                    : "지도를 클릭해 시작점을 추가하세요."
            );
        }
    }

    async calculateRoute() {
        this.abortRouteRequest();
        this.clearRouteHover();
        this.rebuildRouteCoordinates();
        this.updateView();

        if (this.waypoints.length < 2) {
            this.routeMetrics = null;
            this.renderSummary();
            this.setStatus(
                this.waypoints.length === 1
                    ? "도착점을 추가하려면 지도를 한 번 더 클릭하세요."
                    : "지도를 클릭해 시작점을 추가하세요."
            );
            return;
        }

        const staleLegIndexes = this.getStaleRouteLegIndexes();
        staleLegIndexes.forEach(legIndex => {
            const start = this.waypoints[legIndex];
            const end = this.waypoints[legIndex + 1];
            this.routeLegs[legIndex] = [start, end];
            const isStraight = this.routeLegModes[legIndex] === "straight";
            if (isStraight) this.routeLegKeys[legIndex] = this.getRouteLegKey(legIndex);
            this.routeLegMetrics[legIndex] = {
                distance: distanceMeters(start, end) / 1000,
                duration: null,
                ascent: null,
                fallback: !isStraight
            };
        });
        if (staleLegIndexes.length > 0) this.updateRouteLine();

        const routeRequestLegIndexes = staleLegIndexes.filter(
            legIndex => this.routeLegModes[legIndex] !== "straight"
        );
        const controller = new AbortController();
        this.requestController = controller;
        this.routeMetrics = null;
        this.renderSummary();
        this.setStatus(
            routeRequestLegIndexes.length > 0
                ? `경로 ${routeRequestLegIndexes.length}개 구간을 업데이트하는 중...`
                : "경로 고도를 계산하는 중..."
        );

        try {
            const locations = this.waypoints.map(([lon, lat]) => ({ lat, lon, type: "break" }));
            let nextLegIndex = 0;
            const routeWorker = async () => {
                while (nextLegIndex < routeRequestLegIndexes.length) {
                    const legIndex = routeRequestLegIndexes[nextLegIndex++];
                    const legKey = this.getRouteLegKey(legIndex);

                    try {
                        const data = await this.fetchRouteSegment(
                            [locations[legIndex], locations[legIndex + 1]],
                            controller.signal
                        );
                        if (this.requestController !== controller) return;

                        const legs = data.trip?.legs;
                        if (!Array.isArray(legs) || legs.length !== 1) {
                            throw new Error("라우터가 경로 구간을 올바르게 반환하지 않았습니다.");
                        }
                        const coordinates = decodePolyline6(legs[0].shape);
                        if (coordinates.length < 2) {
                            throw new Error("라우터가 경로 좌표를 충분히 반환하지 않았습니다.");
                        }

                        const summary = data.trip.summary || {};
                        this.routeLegs[legIndex] = coordinates;
                        this.routeLegKeys[legIndex] = legKey;
                        this.routeLegMetrics[legIndex] = {
                            distance: Number.isFinite(summary.length) ? summary.length : null,
                            duration: Number.isFinite(summary.time) ? summary.time : null,
                            ascent: null,
                            fallback: false
                        };
                        this.updateRouteLine();
                        this.updateView();
                    } catch (error) {
                        if (error.name === "AbortError" || this.requestController !== controller) return;
                        const start = this.waypoints[legIndex];
                        const end = this.waypoints[legIndex + 1];
                        this.routeLegs[legIndex] = [start, end];
                        this.routeLegKeys[legIndex] = legKey;
                        this.routeLegMetrics[legIndex] = {
                            distance: distanceMeters(start, end) / 1000,
                            duration: null,
                            ascent: null,
                            fallback: true
                        };
                        console.warn(
                            `Route segment ${legIndex + 1} failed; using a straight line instead:`,
                            error
                        );
                        this.updateRouteLine();
                        this.updateView();
                    }
                }
            };

            const workerCount = Math.min(MAX_CONCURRENT_ROUTE_REQUESTS, routeRequestLegIndexes.length);
            await Promise.all(Array.from({ length: workerCount }, () => routeWorker()));
            if (this.requestController !== controller) return;

            if (!this.isRouteCurrent()) {
                throw new Error("모든 경로 구간이 준비되지 않았습니다.");
            }

            this.updateRouteMetricsFromLegs();
            const ascentLegIndexes = this.routeLegMetrics
                .slice(0, this.waypoints.length - 1)
                .map((metric, index) => Number.isFinite(metric?.ascent) ? null : index)
                .filter(index => index !== null);
            if (ascentLegIndexes.length === 0) {
                this.setStatus(`경로를 만들었습니다.${this.getStraightLineNotice()}`);
                return;
            }

            this.setStatus(
                `경로를 만들었습니다. 변경 구간의 상승 고도를 계산하는 중...${this.getStraightLineNotice()}`
            );
            try {
                await this.fetchAscentForLegs(ascentLegIndexes, controller.signal);
                if (this.requestController !== controller) return;
                this.updateRouteMetricsFromLegs();
                this.setStatus(`경로를 만들었습니다.${this.getStraightLineNotice()}`);
            } catch (error) {
                if (error.name === "AbortError" || this.requestController !== controller) return;
                this.updateRouteMetricsFromLegs();
                console.error("상승 고도 조회에 실패했습니다:", error);
                this.setStatus(
                    `경로는 만들었지만 상승 고도 조회에 실패했습니다: ${error.message}${this.getStraightLineNotice()}`,
                    true
                );
            }
        } catch (error) {
            if (error.name === "AbortError" || this.requestController !== controller) return;
            console.error("경로 계산에 실패했습니다:", error);
            this.setStatus(`경로 계산 실패: ${error.message}`, true);
        } finally {
            if (this.requestController === controller) {
                this.requestController = null;
                this.updateView();
            }
        }
    }

    getRouteLegKey(legIndex) {
        const start = this.waypoints[legIndex];
        const end = this.waypoints[legIndex + 1];
        return `${this.profile}:${start[0]},${start[1]}:${end[0]},${end[1]}`;
    }

    getStraightLineNotice() {
        const count = this.routeLegMetrics
            .slice(0, this.waypoints.length - 1)
            .filter(metric => metric?.fallback).length;
        return count > 0 ? ` 직선으로 대체한 구간: ${count}개.` : "";
    }

    getStaleRouteLegIndexes() {
        return this.waypoints.slice(0, -1)
            .map((_, index) => index)
            .filter(index => (
                !Array.isArray(this.routeLegs[index])
                || this.routeLegKeys[index] !== this.getRouteLegKey(index)
            ));
    }

    isRouteCurrent() {
        return this.waypoints.length >= 2
            && this.routeLegs.length === this.waypoints.length - 1
            && this.waypoints.slice(0, -1).every((_, index) => (
                Array.isArray(this.routeLegs[index])
                && this.routeLegKeys[index] === this.getRouteLegKey(index)
            ));
    }

    updateRouteMetricsFromLegs() {
        const metrics = this.routeLegMetrics.slice(0, this.waypoints.length - 1);
        const hasDistance = metrics.length > 0
            && metrics.every(metric => Number.isFinite(metric?.distance));
        const hasDuration = metrics.length > 0
            && metrics.every(metric => Number.isFinite(metric?.duration));
        const hasAscent = metrics.length > 0
            && metrics.every(metric => Number.isFinite(metric?.ascent));

        this.routeMetrics = {
            distance: hasDistance
                ? metrics.reduce((total, metric) => total + metric.distance, 0)
                : null,
            duration: hasDuration
                ? metrics.reduce((total, metric) => total + metric.duration, 0)
                : null,
            ascent: hasAscent
                ? metrics.reduce((total, metric) => total + metric.ascent, 0)
                : null
        };
        this.renderSummary();
    }

    async fetchRouteSegment(locations, signal) {
        const request = {
            locations,
            costing: this.profile,
            units: "kilometers",
            shape_format: "polyline6"
        };
        const requestUrl = new URL(ROUTER_URL);
        requestUrl.searchParams.set("json", JSON.stringify(request));

        const response = await fetch(requestUrl, { signal });
        const responseText = await response.text();
        if (!response.ok) {
            throw new Error(`라우팅 서버 오류 (${response.status}): ${responseText.slice(0, 180)}`);
        }

        let data;
        try {
            data = JSON.parse(responseText);
        } catch {
            throw new Error("라우팅 서버 응답을 읽을 수 없습니다.");
        }
        if (data.error) {
            const message = typeof data.error === "string"
                ? data.error
                : data.error.message || JSON.stringify(data.error);
            throw new Error(message);
        }
        return data;
    }

    async fetchAscentForLegs(legIndexes, signal) {
        const allLegs = this.routeLegs.map((_, index) => index);
        const needsFullProfile = legIndexes.length === allLegs.length
            && legIndexes.every((index, position) => index === allLegs[position]);

        if (needsFullProfile) {
            const ascents = await this.fetchAscentByLegs(signal);
            if (signal.aborted) return;
            ascents.forEach((ascent, index) => {
                this.routeLegMetrics[index].ascent = ascent;
            });
            return;
        }

        let nextIndex = 0;
        const failures = [];
        const worker = async () => {
            while (nextIndex < legIndexes.length && !signal.aborted) {
                const legIndex = legIndexes[nextIndex++];
                try {
                    const ascent = await this.fetchAscent(this.routeLegs[legIndex], signal);
                    if (signal.aborted) return;
                    this.routeLegMetrics[legIndex].ascent = ascent;
                } catch (error) {
                    if (error.name === "AbortError" || signal.aborted) return;
                    failures.push({ legIndex, error });
                }
            }
        };
        const workerCount = Math.min(MAX_CONCURRENT_ROUTE_REQUESTS, legIndexes.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        if (signal.aborted) return;
        if (failures.length > 0) {
            const failedLegs = failures.map(({ legIndex }) => legIndex + 1).join(", ");
            throw new Error(`구간 ${failedLegs}의 고도 조회 실패: ${failures[0].error.message}`);
        }
    }

    async fetchAscentByLegs(signal) {
        const heightProfile = await this.fetchHeightProfile(this.routeCoordinates, signal);
        const legBoundaries = [];
        let distance = 0;
        this.routeLegs.forEach(leg => {
            for (let index = 1; index < leg.length; index++) {
                distance += distanceMeters(leg[index - 1], leg[index]);
            }
            legBoundaries.push(distance);
        });

        const ascents = this.routeLegs.map(() => 0);
        for (let index = 1; index < heightProfile.length; index++) {
            const elevationChange = heightProfile[index][1] - heightProfile[index - 1][1];
            if (elevationChange <= 2) continue;

            const midpoint = (heightProfile[index][0] + heightProfile[index - 1][0]) / 2;
            const legIndex = legBoundaries.findIndex(boundary => midpoint <= boundary);
            ascents[legIndex < 0 ? ascents.length - 1 : legIndex] += elevationChange;
        }
        return ascents;
    }

    async fetchHeightProfile(coordinates, signal) {
        if (coordinates.length < 2) throw new Error("고도를 계산할 경로가 없습니다.");
        const shape = sampleCoordinatesByDistance(coordinates).map(([lon, lat]) => ({ lat, lon }));
        const response = await fetch(HEIGHT_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ shape, range: true }),
            signal
        });
        if (!response.ok) throw new Error(`고도 서버 오류 (${response.status})`);

        const data = await response.json();
        if (data.error) {
            const message = typeof data.error === "string"
                ? data.error
                : data.error.message || JSON.stringify(data.error);
            throw new Error(message);
        }
        if (!Array.isArray(data.range_height) || data.range_height.length < 2) {
            throw new Error("고도 정보를 찾을 수 없습니다.");
        }

        return data.range_height.map(point => {
            if (
                !Array.isArray(point)
                || point.length < 2
                || point[0] == null
                || point[1] == null
            ) {
                throw new Error("고도 정보가 올바르지 않습니다.");
            }
            const distance = Number(point[0]);
            const elevation = Number(point[1]);
            if (!Number.isFinite(distance) || !Number.isFinite(elevation)) {
                throw new Error("고도 정보가 올바르지 않습니다.");
            }
            return [distance, elevation];
        });
    }

    async fetchAscent(coordinates, signal) {
        const heightProfile = await this.fetchHeightProfile(coordinates, signal);
        let ascent = 0;
        for (let index = 1; index < heightProfile.length; index++) {
            const elevationChange = heightProfile[index][1] - heightProfile[index - 1][1];
            if (elevationChange > 2) ascent += elevationChange;
        }
        return ascent;
    }

    renderSummary() {
        if (!this.routeMetrics) {
            this.summaryElement.textContent = "";
            return;
        }

        const parts = [];
        if (Number.isFinite(this.routeMetrics.distance)) {
            parts.push(`${this.routeMetrics.distance.toFixed(2)} km`);
        }
        if (Number.isFinite(this.routeMetrics.duration)) {
            parts.push(`약 ${formatDuration(this.routeMetrics.duration)}`);
        }
        if (Number.isFinite(this.routeMetrics.ascent)) {
            parts.push(`상승 고도 ${Math.round(this.routeMetrics.ascent)} m`);
        }
        this.summaryElement.textContent = parts.join(" · ");
    }

    abortRouteRequest() {
        this.requestController?.abort();
        this.requestController = null;
    }

    ensureDistanceMarkerImage() {
        if (this.map.hasImage(DISTANCE_MARKER_IMAGE_ID)) return;
        const canvas = document.createElement("canvas");
        canvas.width = 48;
        canvas.height = 36;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("거리 표시 아이콘을 만들 수 없습니다.");

        context.fillStyle = "#ffffff";
        context.strokeStyle = "#333333";
        context.lineWidth = 3;
        context.fillRect(2, 2, canvas.width - 4, canvas.height - 4);
        context.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
        this.map.addImage(
            DISTANCE_MARKER_IMAGE_ID,
            context.getImageData(0, 0, canvas.width, canvas.height),
            { pixelRatio: 2 }
        );
    }

    ensureViaWaypointImage() {
        if (this.map.hasImage(VIA_MARKER_IMAGE_ID)) return;
        const canvas = document.createElement("canvas");
        canvas.width = 40;
        canvas.height = 40;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("경유지 표시 아이콘을 만들 수 없습니다.");

        context.translate(canvas.width / 2, canvas.height / 2);
        context.rotate(Math.PI / 4);
        context.fillStyle = "#ffffff";
        context.fillRect(-13, -13, 26, 26);
        context.fillStyle = ROUTE_COLOR;
        context.fillRect(-9, -9, 18, 18);
        this.map.addImage(
            VIA_MARKER_IMAGE_ID,
            context.getImageData(0, 0, canvas.width, canvas.height),
            { pixelRatio: 2 }
        );
    }

    getMapTextFont() {
        const textFonts = this.map.getStyle()?.layers
            ?.filter(layer => (
                layer.type === "symbol"
                && Array.isArray(layer.layout?.["text-font"])
                && layer.layout["text-font"].every(font => typeof font === "string")
            ))
            .map(layer => layer.layout["text-font"]);
        return textFonts?.find(fonts => fonts.some(font => /Regular/i.test(font)))
            || textFonts?.[0]
            || ["Open Sans Regular"];
    }

    getDistanceMarkerData() {
        const legCount = this.waypoints.length - 1;
        if (
            legCount < 1
            || this.routeLegs.slice(0, legCount).some(leg => !Array.isArray(leg) || leg.length < 2)
        ) {
            return { type: "FeatureCollection", features: [] };
        }

        const features = [];
        let traversedDistance = 0;
        let nextMarkerDistance = 1000;
        this.routeLegs.slice(0, legCount).forEach(leg => {
            const legLength = getCoordinatesLength(leg);
            while (nextMarkerDistance <= traversedDistance + legLength) {
                const coordinates = coordinateAtDistance(leg, nextMarkerDistance - traversedDistance);
                features.push({
                    type: "Feature",
                    properties: { label: String(nextMarkerDistance / 1000) },
                    geometry: { type: "Point", coordinates }
                });
                nextMarkerDistance += 1000;
            }
            traversedDistance += legLength;
        });

        return { type: "FeatureCollection", features };
    }

    ensureLayers() {
        if (!this.map) return;

        this.ensureDistanceMarkerImage();
        this.ensureViaWaypointImage();
        if (!this.map.getSource(LINE_SOURCE_ID)) {
            this.map.addSource(LINE_SOURCE_ID, {
                type: "geojson",
                data: this.getLineData()
            });
        }
        if (!this.map.getSource(GRADIENT_SOURCE_ID)) {
            this.map.addSource(GRADIENT_SOURCE_ID, {
                type: "geojson",
                data: this.getGradientRouteData(),
                lineMetrics: true
            });
        }
        if (!this.map.getSource(HOVER_SOURCE_ID)) {
            this.map.addSource(HOVER_SOURCE_ID, {
                type: "geojson",
                data: { type: "FeatureCollection", features: [] }
            });
        }
        if (!this.map.getSource(DRAG_PREVIEW_SOURCE_ID)) {
            this.map.addSource(DRAG_PREVIEW_SOURCE_ID, {
                type: "geojson",
                data: { type: "FeatureCollection", features: [] }
            });
        }
        if (!this.map.getSource(WAYPOINT_SOURCE_ID)) {
            this.map.addSource(WAYPOINT_SOURCE_ID, {
                type: "geojson",
                data: this.getWaypointData()
            });
        }
        if (!this.map.getSource(DISTANCE_SOURCE_ID)) {
            this.map.addSource(DISTANCE_SOURCE_ID, {
                type: "geojson",
                data: this.getDistanceMarkerData()
            });
        }
        if (!this.map.getLayer(LINE_BORDER_LAYER_ID)) {
            this.map.addLayer({
                id: LINE_BORDER_LAYER_ID,
                type: "line",
                source: LINE_SOURCE_ID,
                layout: { "line-join": "round", "line-cap": "round" },
                paint: {
                    "line-color": "#ffffff",
                    "line-width": ["interpolate", ["linear"], ["zoom"], 5, 6, 12, 8],
                    "line-opacity": 1
                }
            });
        }
        if (!this.map.getLayer(WAYPOINT_BORDER_LAYER_ID)) {
            this.map.addLayer({
                id: WAYPOINT_BORDER_LAYER_ID,
                type: "circle",
                source: WAYPOINT_SOURCE_ID,
                filter: ["!=", ["get", "kind"], "via"],
                paint: {
                    "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 6, 16, 10],
                    "circle-color": "#ffffff"
                }
            });
        }
        if (!this.map.getLayer(LINE_LAYER_ID)) {
            this.map.addLayer({
                id: LINE_LAYER_ID,
                type: "line",
                source: LINE_SOURCE_ID,
                layout: { "line-join": "round", "line-cap": "round" },
                paint: {
                    "line-color": ROUTE_COLOR,
                    "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 16, 5],
                    "line-opacity": 1
                }
            });
        }
        if (!this.map.getLayer(GRADIENT_LAYER_ID)) {
            this.map.addLayer({
                id: GRADIENT_LAYER_ID,
                type: "line",
                source: GRADIENT_SOURCE_ID,
                layout: { "line-join": "round", "line-cap": "round" },
                paint: {
                    "line-gradient": [
                        "interpolate",
                        ["linear"],
                        ["line-progress"],
                        0, "#F98D00",
                        0.5, ROUTE_COLOR,
                        1, "#ff1744"
                    ],
                    "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 16, 5]
                }
            });
        }
        if (!this.map.getLayer(HOVER_LINE_LAYER_ID)) {
            this.map.addLayer({
                id: HOVER_LINE_LAYER_ID,
                type: "line",
                source: HOVER_SOURCE_ID,
                layout: { "line-join": "round", "line-cap": "round" },
                paint: {
                    "line-color": "#ff1744",
                    "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 16, 5]
                }
            });
        }
        if (!this.map.getLayer(DRAG_PREVIEW_LAYER_ID)) {
            this.map.addLayer({
                id: DRAG_PREVIEW_LAYER_ID,
                type: "line",
                source: DRAG_PREVIEW_SOURCE_ID,
                paint: {
                    "line-color": ROUTE_COLOR,
                    "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 16, 5],
                    "line-opacity": 0.55,
                    "line-dasharray": [1, 1]
                }
            });
        }
        if (!this.map.getLayer(DISTANCE_LAYER_ID)) {
            this.map.addLayer({
                id: DISTANCE_LAYER_ID,
                type: "symbol",
                source: DISTANCE_SOURCE_ID,
                layout: {
                    "icon-image": DISTANCE_MARKER_IMAGE_ID,
                    "icon-text-fit": "both",
                    "icon-text-fit-padding": [2, 5, 2, 5],
                    "icon-allow-overlap": false,
                    "text-field": ["get", "label"],
                    "text-font": this.getMapTextFont(),
                    "text-size": 10,
                    "text-allow-overlap": false
                },
                paint: {
                    "text-color": "#222222",
                    "text-halo-color": "#ffffff",
                    "text-halo-width": 0.5
                }
            });
        }
        if (!this.map.getLayer(WAYPOINT_LAYER_ID)) {
            this.map.addLayer({
                id: WAYPOINT_LAYER_ID,
                type: "circle",
                source: WAYPOINT_SOURCE_ID,
                filter: ["!=", ["get", "kind"], "via"],
                paint: {
                    "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 2, 16, 3],
                    "circle-color": "#ffffff",
                    "circle-stroke-color": [
                        "case",
                        ["==", ["get", "kind"], "start"],
                        "#F98D00",
                        "#ff1744"
                    ],
                    "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 16, 5]
                }
            });
        }
        if (!this.map.getLayer(VIA_WAYPOINT_LAYER_ID)) {
            this.map.addLayer({
                id: VIA_WAYPOINT_LAYER_ID,
                type: "symbol",
                source: WAYPOINT_SOURCE_ID,
                filter: ["==", ["get", "kind"], "via"],
                layout: {
                    "icon-image": VIA_MARKER_IMAGE_ID,
                    "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 16, 1.03],
                    "icon-allow-overlap": true,
                    "icon-ignore-placement": true
                }
            });
        }

        this.updateSources();
    }

    getLineData() {
        const features = this.routeLegs
            .map((coordinates, index) => {
                if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
                return {
                    type: "Feature",
                    properties: {
                        legIndex: index,
                        fallback: this.routeLegMetrics[index]?.fallback === true
                    },
                    geometry: { type: "LineString", coordinates }
                };
            })
            .filter(feature => feature !== null);
        const retainedRouteLeg = this.dragState?.retainedRouteLeg;
        if (Array.isArray(retainedRouteLeg) && retainedRouteLeg.length >= 2) {
            features.push({
                type: "Feature",
                properties: {
                    legIndex: this.dragState.previewLegIndexes[0],
                    fallback: false
                },
                geometry: { type: "LineString", coordinates: retainedRouteLeg }
            });
        }
        return {
            type: "FeatureCollection",
            features
        };
    }

    getGradientRouteData() {
        const features = [];
        let coordinates = [];
        const finishLine = () => {
            if (coordinates.length >= 2) {
                features.push({
                    type: "Feature",
                    properties: {},
                    geometry: { type: "LineString", coordinates }
                });
            }
            coordinates = [];
        };

        this.routeLegs.forEach((leg, index) => {
            if (
                !Array.isArray(leg)
                || leg.length < 2
            ) {
                finishLine();
                return;
            }

            if (coordinates.length === 0) {
                coordinates = leg.slice();
                return;
            }

            const previousEnd = coordinates[coordinates.length - 1];
            const nextStart = leg[0];
            if (previousEnd[0] !== nextStart[0] || previousEnd[1] !== nextStart[1]) {
                const waypoint = this.waypoints[index];
                if (waypoint) coordinates.push(waypoint);
                if (!waypoint || waypoint[0] !== nextStart[0] || waypoint[1] !== nextStart[1]) {
                    coordinates.push(nextStart);
                }
            }
            coordinates.push(...leg.slice(1));
        });
        finishLine();
        const retainedRouteLeg = this.dragState?.retainedRouteLeg;
        if (Array.isArray(retainedRouteLeg) && retainedRouteLeg.length >= 2) {
            features.push({
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: retainedRouteLeg }
            });
        }

        return { type: "FeatureCollection", features };
    }

    getWaypointData() {
        return {
            type: "FeatureCollection",
            features: this.waypoints.map((coordinates, index) => ({
                type: "Feature",
                properties: {
                    index,
                    kind: index === 0
                        ? "start"
                        : index === this.waypoints.length - 1
                            ? "finish"
                            : "via"
                },
                geometry: { type: "Point", coordinates }
            }))
        };
    }

    updateSources() {
        this.updateRouteLine();
        const waypointSource = this.map?.getSource(WAYPOINT_SOURCE_ID);
        if (waypointSource) waypointSource.setData(this.getWaypointData());

        this.updateView();
    }

    updateRouteLine() {
        this.rebuildRouteCoordinates();
        const lineSource = this.map?.getSource(LINE_SOURCE_ID);
        if (lineSource) lineSource.setData(this.getLineData());
        const gradientSource = this.map?.getSource(GRADIENT_SOURCE_ID);
        if (gradientSource) gradientSource.setData(this.getGradientRouteData());
        this.updateDistanceMarkers();
    }

    updateDistanceMarkers() {
        const distanceSource = this.map?.getSource(DISTANCE_SOURCE_ID);
        if (distanceSource) distanceSource.setData(this.getDistanceMarkerData());
    }

    rebuildRouteCoordinates() {
        if (!this.isRouteCurrent()) {
            this.routeCoordinates = [];
            return;
        }

        this.routeCoordinates = [];
        this.routeLegs.forEach(leg => {
            const startsAtPreviousEnd = this.routeCoordinates.length > 0
                && this.routeCoordinates[this.routeCoordinates.length - 1][0] === leg[0][0]
                && this.routeCoordinates[this.routeCoordinates.length - 1][1] === leg[0][1];
            this.routeCoordinates.push(...(startsAtPreviousEnd ? leg.slice(1) : leg));
        });
    }

    exportGpx() {
        if (this.routeCoordinates.length < 2) return;

        const trackName = "경로 만들기";
        const trackPoints = this.routeCoordinates
            .map(([lon, lat]) => `      <trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"></trkpt>`)
            .join("\n");
        const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Jandi Earth" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escapeXml(trackName)}</name></metadata>
  <trk>
    <name>${escapeXml(trackName)}</name>
    <trkseg>
${trackPoints}
    </trkseg>
  </trk>
</gpx>`;
        const url = URL.createObjectURL(new Blob([gpx], { type: "application/gpx+xml;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "route.gpx";
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}
