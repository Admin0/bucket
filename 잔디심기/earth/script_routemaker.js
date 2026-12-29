const ROUTER_URL = "https://routing.openstreetmap.de/";
const ROUTER_PROFILE_PATHS = {
    pedestrian: "routed-foot",
    bicycle: "routed-bike"
};
const MAX_CONCURRENT_ROUTE_REQUESTS = 1;
const ROUTE_REQUEST_INTERVAL_MS = 1000;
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
const HOVER_BORDER_LAYER_ID = "route-maker-hover-line-border";
const DRAG_PREVIEW_LAYER_ID = "route-maker-drag-preview-line";
const WAYPOINT_LAYER_ID = "route-maker-waypoints";
const VIA_WAYPOINT_LAYER_ID = "route-maker-via-waypoints";
const VIA_WAYPOINT_HOVER_LAYER_ID = "route-maker-via-waypoints-hover";
const DISTANCE_LAYER_ID = "route-maker-distance-markers";
const DISTANCE_MARKER_IMAGE_ID = "route-maker-distance-marker";
const VIA_MARKER_IMAGE_ID = "route-maker-via-marker";
const VIA_MARKER_HOVER_IMAGE_ID = "route-maker-via-marker-hover";
const WAYPOINT_BORDER_LAYER_ID = "route-maker-waypoint-border";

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
        this.lastRouteRequestStartedAt = 0;
        this.active = false;
        this.dragState = null;
        this.pendingLineDrag = null;
        this.dragPanWasEnabled = null;
        this.suppressNextMapClick = false;
        this.touchTapState = null;
        this.longPressTimer = null;
        this.contextMenuOpenedByTouch = false;
        this.suppressNextContextMenu = false;
        this.hoveredLegIndex = null;
        this.hoveredWaypointIndex = null;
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
        this.handleLoadJsonEvent = this.handleLoadJsonEvent.bind(this);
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
                <button type="button" data-action="clear" disabled title="초기화" aria-label="초기화"><span class="material-symbols-outlined">close</span></button>
                <button type="button" data-action="undo" disabled title="실행취소" aria-label="실행취소"><span class="material-symbols-outlined">undo</span></button>
                <button type="button" data-action="redo" disabled title="되돌리기" aria-label="되돌리기"><span class="material-symbols-outlined">redo</span></button>
                <button type="button" data-action="export" disabled title="GPX 저장" aria-label="GPX 저장"><span class="material-symbols-outlined">download</span></button>
                <button type="button" data-action="project" title="수정 가능한 경로 불러오기" aria-label="수정 가능한 경로 불러오기"><span class="material-symbols-outlined">upload_file</span></button>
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
                    <span class="route-maker-powered">
                        Powered by <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener noreferrer">OSRM / FOSSGIS</a>
                        · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener noreferrer">지도 수정</a>
                    </span>
                </li>
                <li class="route-maker-body">
                    <p class="route-maker-summary" data-role="summary" aria-live="polite"></p>
                    <p class="route-maker-status" data-role="status" role="status" aria-live="polite">지도를 클릭해 시작점을 추가하세요.</p>
                    <div class="route-maker-actions">
                        <button type="button" data-action="clear" disabled><span class="material-symbols-outlined" aria-hidden="true">close</span> 초기화</button>
                        <button type="button" data-action="undo" disabled><span class="material-symbols-outlined" aria-hidden="true">undo</span> 실행취소</button>
                        <button type="button" data-action="redo" disabled><span class="material-symbols-outlined" aria-hidden="true">redo</span> 되돌리기</button>
                        <button type="button" data-action="export" disabled><span class="material-symbols-outlined" aria-hidden="true">download</span> GPX 저장</button>
                        <button type="button" data-action="project"><span class="material-symbols-outlined" aria-hidden="true">upload_file</span> 수정 가능한 경로 불러오기</button>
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
        this.projectButton = this.panel.querySelector('[data-action="project"]');
        this.mobileProjectButton = this.container.querySelector('.route-maker-mobile-actions [data-action="project"]');
        this.projectFileInput = document.createElement("input");
        this.projectFileInput.type = "file";
        this.projectFileInput.accept = ".json,.route.json,application/json";
        this.projectFileInput.hidden = true;
        this.container.appendChild(this.projectFileInput);
        this.handleProjectFileChange = this.handleProjectFileChange.bind(this);
        this.projectFileInput.addEventListener("change", this.handleProjectFileChange);
        this.mobileUndoButton = this.container.querySelector('.route-maker-mobile-actions [data-action="undo"]');
        this.mobileRedoButton = this.container.querySelector('.route-maker-mobile-actions [data-action="redo"]');
        this.mobileClearButton = this.container.querySelector('.route-maker-mobile-actions [data-action="clear"]');
        this.mobileExportButton = this.container.querySelector('.route-maker-mobile-actions [data-action="export"]');
        this.resultsContainer = document.getElementById("gpx-list-container");
        if (this.resultsContainer) {
            const listRoot = this.resultsContainer.querySelector("ul");
            this.resultsContainer.insertBefore(this.panel, listRoot || null);
        }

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
        this.map.on("route-maker-load-json", this.handleLoadJsonEvent);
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
        this.clearLongPressTimer();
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
        this.map?.off("route-maker-load-json", this.handleLoadJsonEvent);
        window.removeEventListener("keydown", this.handleKeyDown);
        this.container?.removeEventListener("click", this.handleControlClick);
        this.panel?.removeEventListener("click", this.handleControlClick);
        this.contextMenu?.removeEventListener("click", this.handleContextMenuClick);
        this.profileSelect?.removeEventListener("change", this.handleProfileChange);
        this.projectFileInput?.removeEventListener("change", this.handleProjectFileChange);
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
                VIA_WAYPOINT_HOVER_LAYER_ID,
                WAYPOINT_LAYER_ID,
                WAYPOINT_BORDER_LAYER_ID,
                HOVER_LINE_LAYER_ID,
                HOVER_BORDER_LAYER_ID,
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
            if (this.map.hasImage(VIA_MARKER_HOVER_IMAGE_ID)) {
                this.map.removeImage(VIA_MARKER_HOVER_IMAGE_ID);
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
                && event.key.toLowerCase() !== "q"
                && event.key !== "Delete"
                && event.key !== "Escape")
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
            if (event.code === "KeyZ") {
                event.preventDefault();
                this.undo();
            } else if (event.code === "KeyY") {
                event.preventDefault();
                this.redo();
            } else if (event.code === "KeyS") {
                event.preventDefault();
                this.exportGpx();
            }
            return;
        }

        if (event.key === "Delete" && this.waypoints.length > 0) {
            event.preventDefault();
            this.clearRoute();
            return;
        }

        if (this.active && event.key === "Escape") {
            event.preventDefault();
            this.clearRoute();
            return;
        }

        if (event.code === "KeyQ" || event.key.toLowerCase() === "q") {
            event.preventDefault();
            this.setActive(!this.active);
        }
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
        } else if (action === "project") {
            if (this.waypoints.length > 0) this.exportEditableRoute();
            else this.projectFileInput.click();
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
        if (this.suppressNextMapClick || this.contextMenuOpenedByTouch) {
            this.suppressNextMapClick = false;
            return;
        }
        if (!this.active) return;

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

    appendWaypoint(coordinates) {
        if (!Array.isArray(coordinates) || coordinates.length < 2) return;
        this.pushHistory();
        if (this.waypoints.length > 0) {
            this.routeLegs.push(null);
            this.routeLegKeys.push(null);
            this.routeLegMetrics.push(null);
            this.routeLegModes.push("route");
        }
        this.waypoints.push([
            Number(coordinates[0].toFixed(6)),
            Number(coordinates[1].toFixed(6))
        ]);
        this.updateWaypoints();
        if (this.waypoints.length < 2) {
            this.setStatus("도착점을 추가하려면 지도를 한 번 더 클릭하세요.");
            return;
        }
        this.calculateRoute();
    }

    // 임의의 점을 마지막 지점과 직선으로 연결
    appendStraightWaypoint(coordinates) {
        if (!Array.isArray(coordinates) || coordinates.length < 2) return;
        this.pushHistory();
        const point = [
            Number(coordinates[0].toFixed(6)),
            Number(coordinates[1].toFixed(6))
        ];
        const start = this.waypoints[this.waypoints.length - 1];
        this.waypoints.push(point);
        if (start) {
            this.routeLegs.push([start, point]);
            this.routeLegMetrics.push({
                distance: distanceMeters(start, point) / 1000,
                duration: null,
                fallback: false
            });
            this.routeLegModes.push("straight");
            // 키는 waypoints에 점을 넣은 뒤에 계산해야 함
            // (먼저 계산하면 end가 없어 오류가 나고 straight만 남아 다음 구간에 붙음)
            this.routeLegKeys.push(this.getRouteLegKey(this.routeLegKeys.length));
        }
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

        this.pendingLineDrag = { startPoint: point, nearest };
        this.suppressNextMapClick = true;
        this.disableDragPan();
        this.map.getCanvas().style.cursor = "grabbing";
    }

    handleMapMouseMove(event) {
        if (!this.active) {
            this.clearRouteHover();
            return;
        }
        if (!this.dragState && !this.pendingLineDrag) {
            const waypoint = this.getWaypointAtPoint(event.point);
            if (waypoint) {
                this.clearRouteHover();
                this.updateWaypointHover(waypoint);
                this.map.getCanvas().style.cursor = "pointer";
                return;
            }
            this.clearWaypointHover();
            this.updateRouteHover(event);
            return;
        }
        if (this.pendingLineDrag && !this.dragState) {
            const deltaX = event.point.x - this.pendingLineDrag.startPoint.x;
            const deltaY = event.point.y - this.pendingLineDrag.startPoint.y;
            if (Math.hypot(deltaX, deltaY) < 4) return;

            const waypointIndex = Math.min(
                this.pendingLineDrag.nearest.legIndex + 1,
                this.waypoints.length - 1
            );
            if (waypointIndex < 1) return;
            this.abortRouteRequest();
            const preInsertSnapshot = this.captureSnapshot();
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
                preInsertSnapshot,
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
            if (this.dragState.isInsertingWaypoint && this.dragState.preInsertSnapshot) {
                this.undoStack.push(this.dragState.preInsertSnapshot);
                if (this.undoStack.length > 50) this.undoStack.shift();
                this.redoStack = [];
            } else {
                this.pushHistory();
            }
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
        if (!this.active) {
            this.clearRouteHover();
            return;
        }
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
        if (this.hoverTooltip && event.point) {
            this.hoverTooltip.style.left = `${event.point.x + 12}px`;
            this.hoverTooltip.style.top = `${event.point.y - 12}px`;
        }
        this.hoverTooltip?.replaceChildren(tooltipComment);
        this.hoverTooltip?.classList.remove("is-hiding");
        this.hoverTooltip?.classList.add("on", "generic", "route-maker");
        this.map.getCanvas().style.cursor = "pointer";
    }

    updateWaypointHover(feature) {
        let waypointIndex = Number(feature.properties?.index);
        if (!Number.isInteger(waypointIndex)) {
            const coordinates = feature.geometry?.coordinates;
            waypointIndex = this.waypoints.findIndex(([lon, lat]) => (
                coordinates
                && lon === coordinates[0]
                && lat === coordinates[1]
            ));
        }
        if (
            !Number.isInteger(waypointIndex)
            || waypointIndex < 0
            || waypointIndex >= this.waypoints.length
        ) return;

        if (this.hoveredWaypointIndex !== waypointIndex) {
            this.hoveredWaypointIndex = waypointIndex;
            this.updateWaypoints();
        }
    }

    clearRouteHover(immediate = false) {
        if (this.hoveredLegIndex !== null) {
            this.hoveredLegIndex = null;
            this.map?.getSource(HOVER_SOURCE_ID)?.setData({
                type: "FeatureCollection",
                features: []
            });
        }
        this.clearWaypointHover();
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

    clearWaypointHover() {
        if (this.hoveredWaypointIndex === null) return;
        this.hoveredWaypointIndex = null;
        this.updateWaypoints();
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

        const dragState = this.dragState;
        const pendingLineDrag = this.pendingLineDrag;
        const shouldRecalculate = Boolean(dragState?.moved);
        this.dragState = null;
        this.pendingLineDrag = null;
        if (dragState?.isInsertingWaypoint && !dragState.moved && dragState.preInsertSnapshot) {
            this.restoreSnapshot(dragState.preInsertSnapshot);
        }

        this.map.getSource(DRAG_PREVIEW_SOURCE_ID)?.setData({
            type: "FeatureCollection",
            features: []
        });
        this.restoreDragPan();
        this.map.getCanvas().style.cursor = this.active ? "crosshair" : "";
        this.clearRouteHover(true);

        if (shouldRecalculate) {
            this.calculateRoute();
        } else if (dragState && !dragState.moved && !dragState.isInsertingWaypoint) {
            const clickedPoint = this.waypoints[dragState.waypointIndex];
            if (clickedPoint) this.appendWaypoint([...clickedPoint]);
        } else if (pendingLineDrag?.nearest?.coordinates) {
            this.appendWaypoint([...pendingLineDrag.nearest.coordinates]);
        }
        window.setTimeout(() => {
            this.suppressNextMapClick = false;
        }, 0);
    }

    handleMapMouseOut() {
        this.clearRouteHover();
    }

    clearLongPressTimer() {
        if (this.longPressTimer !== null) {
            window.clearTimeout(this.longPressTimer);
            this.longPressTimer = null;
        }
    }

    handleMapTouchStart(event) {
        if (!this.active) return;
        this.clearLongPressTimer();
        const startPoint = { x: event.point.x, y: event.point.y };
        this.touchTapState = {
            startPoint,
            longPressed: false
        };
        this.handleMapMouseDown(event);
        this.longPressTimer = window.setTimeout(() => {
            this.longPressTimer = null;
            if (!this.touchTapState || !this.active) return;
            this.touchTapState.longPressed = true;
            this.contextMenuOpenedByTouch = true;
            this.suppressNextMapClick = true;
            this.dragState = null;
            this.pendingLineDrag = null;
            this.restoreDragPan();
            this.map.getCanvas().style.cursor = this.active ? "crosshair" : "";
            this.openContextMenuAt(event.point, event.originalEvent, { fromTouch: true });
        }, 550);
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
                this.clearLongPressTimer();
                this.touchTapState = null;
            }
        }
        if (this.touchTapState?.longPressed) {
            event.originalEvent?.preventDefault();
            return;
        }
        this.handleMapMouseMove(event);
        if (this.dragState || this.pendingLineDrag) {
            event.originalEvent?.preventDefault();
        }
    }

    handleMapTouchEnd(event) {
        if (!this.active) return;
        this.clearLongPressTimer();
        const tapState = this.touchTapState;
        const wasLongPressed = Boolean(tapState?.longPressed);
        const shouldCreatePoint = Boolean(
            tapState
            && !wasLongPressed
            && !this.dragState
            && !this.pendingLineDrag
        );
        const tapPoint = tapState?.startPoint;
        this.touchTapState = null;

        if (wasLongPressed) {
            this.dragState = null;
            this.pendingLineDrag = null;
            this.restoreDragPan();
            this.map.getSource(DRAG_PREVIEW_SOURCE_ID)?.setData({
                type: "FeatureCollection",
                features: []
            });
            this.suppressNextMapClick = true;
            window.setTimeout(() => {
                this.suppressNextMapClick = false;
                this.contextMenuOpenedByTouch = false;
            }, 350);
            event.originalEvent?.preventDefault();
            return;
        }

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
        if (this.suppressNextContextMenu) {
            this.suppressNextContextMenu = false;
            event.originalEvent?.preventDefault();
            return;
        }
        this.openContextMenuAt(event.point, event.originalEvent, { fromTouch: false });
    }

    openContextMenuAt(point, originalEvent, { fromTouch = false } = {}) {
        const waypoint = this.getWaypointAtPoint(point);
        const waypointIndex = Number(waypoint?.properties?.index);
        if (
            Number.isInteger(waypointIndex)
            && waypointIndex >= 0
            && waypointIndex < this.waypoints.length
        ) {
            originalEvent?.preventDefault();
            const label = waypointIndex === 0
                ? "시작점 삭제"
                : waypointIndex === this.waypoints.length - 1
                    ? "도착점 삭제"
                    : "경유지 삭제";
            this.showContextMenu(point, {
                type: "waypoint",
                index: waypointIndex
            }, [{
                action: "delete-waypoint",
                icon: "delete",
                label
            }]);
            return;
        }

        const nearest = this.findNearestRoutePoint(point);
        const clicked = this.map.unproject(point);
        const straightAction = {
            action: "append-straight",
            icon: "straight",
            label: "여기까지 직선으로 연결"
        };
        if (!nearest) {
            if (this.waypoints.length === 0) {
                this.hideContextMenu();
                return;
            }
            originalEvent?.preventDefault();
            this.showContextMenu(point, {
                type: "point",
                coordinates: [clicked.lng, clicked.lat]
            }, [straightAction]);
            return;
        }

        originalEvent?.preventDefault();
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
        const actions = [modeAction, straightAction];
        if (this.isLoopRoute()) {
            actions.push({
                action: "set-start-here",
                icon: "flag",
                label: "시작 위치를 여기로 변경"
            });
        }
        this.showContextMenu(point, {
            type: "leg",
            index: nearest.legIndex,
            coordinates: nearest.coordinates,
            clickedCoordinates: [clicked.lng, clicked.lat]
        }, actions);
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
        } else if (menuAction === "append-straight") {
            this.appendStraightWaypoint(context.clickedCoordinates || context.coordinates);
        } else if (menuAction === "set-start-here" && context.type === "leg") {
            this.setStartPointAt(context.index, context.coordinates);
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
            const prevMode = this.routeLegModes[waypointIndex - 1] || "route";
            const nextMode = this.routeLegModes[waypointIndex] || "route";
            const mergedMode = prevMode === "straight" && nextMode === "straight"
                ? "straight"
                : "route";
            this.routeLegs.splice(waypointIndex - 1, 2, null);
            this.routeLegKeys.splice(waypointIndex - 1, 2, null);
            this.routeLegMetrics.splice(waypointIndex - 1, 2, null);
            this.routeLegModes.splice(waypointIndex - 1, 2, mergedMode);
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
                fallback: false
            };
        } else {
            this.routeLegKeys[legIndex] = null;
        }
        this.updateRouteLine();
        this.updateView();
        this.calculateRoute();
    }

    isLoopRoute() {
        if (this.waypoints.length < 3) return false;
        const first = this.waypoints[0];
        const last = this.waypoints[this.waypoints.length - 1];
        if (!first || !last) return false;
        return distanceMeters(first, last) < 500;
    }

    findClosestVertexOnCoordinates(coords, target) {
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < coords.length; i++) {
            const d = distanceMeters(coords[i], target);
            if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        return bestIdx;
    }

    sliceCoordinatesBetween(coords, startCoord, endCoord) {
        if (!Array.isArray(coords) || coords.length < 2) {
            return [[...startCoord], [...endCoord]];
        }
        const sIdx = this.findClosestVertexOnCoordinates(coords, startCoord);
        const eIdx = this.findClosestVertexOnCoordinates(coords, endCoord);
        let segment;
        if (sIdx <= eIdx) {
            segment = coords.slice(sIdx, eIdx + 1).map(p => [...p]);
        } else {
            segment = [
                ...coords.slice(sIdx).map(p => [...p]),
                ...coords.slice(1, eIdx + 1).map(p => [...p])
            ];
        }
        if (segment.length === 0) return [[...startCoord], [...endCoord]];
        segment[0] = [...startCoord];
        segment[segment.length - 1] = [...endCoord];
        return segment;
    }

    async setStartPointAt(legIndex, coordinates) {
        if (
            !this.isLoopRoute()
            || legIndex < 0
            || legIndex >= this.waypoints.length - 1
            || !Array.isArray(coordinates)
            || coordinates.length < 2
        ) {
            return;
        }

        const newStart = [
            Number(coordinates[0].toFixed(6)),
            Number(coordinates[1].toFixed(6))
        ];

        this.pushHistory();
        this.abortRouteRequest();
        this.clearRouteHover();

        const oldFirst = this.waypoints[0];
        const oldLast = this.waypoints[this.waypoints.length - 1];
        const wasExactLoop = oldFirst && oldLast && oldFirst[0] === oldLast[0] && oldFirst[1] === oldLast[1];
        const needsClosingRoute = !wasExactLoop && oldFirst && oldLast;

        const prevMetrics = this.routeMetrics ? { ...this.routeMetrics } : null;
        const rawLegs = this.routeLegs.map(leg => (
            Array.isArray(leg) && leg.length >= 2 ? leg.map(p => [...p]) : null
        ));

        const loopCoords = [];
        rawLegs.forEach(leg => {
            if (!leg) return;
            if (loopCoords.length === 0) {
                loopCoords.push(...leg);
            } else {
                const lastPt = loopCoords[loopCoords.length - 1];
                const startSame = lastPt[0] === leg[0][0] && lastPt[1] === leg[0][1];
                loopCoords.push(...(startSame ? leg.slice(1) : leg));
            }
        });
        if (loopCoords.length >= 2) {
            const firstPt = loopCoords[0];
            const lastPt = loopCoords[loopCoords.length - 1];
            if (firstPt[0] !== lastPt[0] || firstPt[1] !== lastPt[1]) {
                loopCoords.push([...firstPt]);
            }
        }

        const splitIdx = loopCoords.length >= 2
            ? this.findClosestVertexOnCoordinates(loopCoords, newStart)
            : 0;

        const rotatedLoop = loopCoords.length >= 2
            ? [
                [...newStart],
                ...loopCoords.slice(splitIdx + 1).map(p => [...p]),
                ...loopCoords.slice(1, splitIdx + 1).map(p => [...p]),
                [...newStart]
            ]
            : [[...newStart], [...newStart]];

        const inner = wasExactLoop ? this.waypoints.slice(0, -1) : this.waypoints.slice();

        const newWaypoints = [
            [...newStart],
            ...inner.slice(legIndex + 1).map(p => [...p]),
            ...inner.slice(0, legIndex + 1).map(p => [...p]),
            [...newStart]
        ];

        const newLegs = [];
        const newModes = [];
        const totalLoopLen = Math.max(getCoordinatesLength(rotatedLoop), 1e-6);
        const totalPrevDist = prevMetrics && Number.isFinite(prevMetrics.distance)
            ? prevMetrics.distance
            : totalLoopLen / 1000;
        const totalPrevDur = prevMetrics && Number.isFinite(prevMetrics.duration)
            ? prevMetrics.duration
            : null;

        for (let i = 0; i < newWaypoints.length - 1; i++) {
            const segStart = newWaypoints[i];
            const segEnd = newWaypoints[i + 1];
            const segCoords = this.sliceCoordinatesBetween(rotatedLoop, segStart, segEnd);
            newLegs.push(segCoords);
            newModes.push(this.routeLegModes[i] || "route");
        }

        const legLengths = newLegs.map(leg => getCoordinatesLength(leg));
        const sumLegLengths = Math.max(legLengths.reduce((a, b) => a + b, 0), 1e-6);

        this.waypoints = newWaypoints;
        this.routeLegs = newLegs;
        this.routeLegModes = newModes;
        this.routeLegKeys = newWaypoints.slice(0, -1).map((_, i) => this.getRouteLegKey(i));
        this.routeLegMetrics = legLengths.map(len => {
            const ratio = len / sumLegLengths;
            return {
                distance: totalPrevDist * ratio,
                duration: totalPrevDur !== null ? totalPrevDur * ratio : null,
                fallback: false
            };
        });

        this.routeMetrics = {
            distance: totalPrevDist,
            duration: totalPrevDur
        };
        this.renderSummary();
        this.updateSources();

        if (!needsClosingRoute) {
            this.setStatus("순환 경로의 시작 위치를 변경했습니다.");
            return;
        }

        const originalClosingLegIndex = rawLegs.length;
        const controller = new AbortController();
        this.requestController = controller;
        this.setStatus("시작·끝 연결 구간 경로를 불러오는 중...");

        try {
            const data = await this.fetchRouteSegment([oldLast, oldFirst], controller.signal);
            if (this.requestController !== controller) return;

            const route = data.routes?.[0];
            const coords = route?.geometry?.coordinates;
            if (route?.geometry?.type !== "LineString" || !Array.isArray(coords) || coords.length < 2) {
                return;
            }
            const parsedClosing = coords.map(([lon, lat]) => [Number(lon), Number(lat)]);
            const leg = route.legs?.[0];
            const closingDistKm = Number.isFinite(Number(leg?.distance ?? route.distance))
                ? Number(leg?.distance ?? route.distance) / 1000
                : getCoordinatesLength(parsedClosing) / 1000;
            const closingDur = Number.isFinite(Number(leg?.duration ?? route.duration))
                ? Number(leg?.duration ?? route.duration)
                : null;

            const allOriginalLegs = [...rawLegs, parsedClosing];
            const rebuiltLoop = [];
            allOriginalLegs.forEach(legCoords => {
                if (!Array.isArray(legCoords) || legCoords.length < 2) return;
                if (rebuiltLoop.length === 0) {
                    rebuiltLoop.push(...legCoords);
                } else {
                    const lastPt = rebuiltLoop[rebuiltLoop.length - 1];
                    const same = lastPt[0] === legCoords[0][0] && lastPt[1] === legCoords[0][1];
                    rebuiltLoop.push(...(same ? legCoords.slice(1) : legCoords));
                }
            });

            if (rebuiltLoop.length >= 2) {
                const firstPt = rebuiltLoop[0];
                const lastPt = rebuiltLoop[rebuiltLoop.length - 1];
                if (firstPt[0] !== lastPt[0] || firstPt[1] !== lastPt[1]) {
                    rebuiltLoop.push([...firstPt]);
                }
                const newSplitIdx = this.findClosestVertexOnCoordinates(rebuiltLoop, newStart);
                const newRotated = [
                    [...newStart],
                    ...rebuiltLoop.slice(newSplitIdx + 1).map(p => [...p]),
                    ...rebuiltLoop.slice(1, newSplitIdx + 1).map(p => [...p]),
                    [...newStart]
                ];
                this.routeLegs = this.waypoints.slice(0, -1).map((segStart, i) => (
                    this.sliceCoordinatesBetween(newRotated, segStart, this.waypoints[i + 1])
                ));
                const oldClosingDist = this.routeLegMetrics[originalClosingLegIndex]?.distance ?? 0;
                const oldClosingDur = this.routeLegMetrics[originalClosingLegIndex]?.duration ?? 0;
                const diffDist = closingDistKm - oldClosingDist;
                this.routeLegMetrics[originalClosingLegIndex] = {
                    distance: closingDistKm,
                    duration: closingDur,
                    fallback: false
                };
                if (this.routeMetrics && Number.isFinite(this.routeMetrics.distance)) {
                    this.routeMetrics.distance = Math.max(0, this.routeMetrics.distance + diffDist);
                }
                if (closingDur !== null && this.routeMetrics && Number.isFinite(this.routeMetrics.duration)) {
                    this.routeMetrics.duration = Math.max(0, this.routeMetrics.duration + (closingDur - oldClosingDur));
                }
                this.renderSummary();
                this.updateSources();
            }
            this.setStatus("순환 경로의 시작 위치를 변경했습니다.");
        } catch (error) {
            if (error.name === "AbortError" || this.requestController !== controller) return;
            this.setStatus("순환 경로의 시작 위치를 변경했습니다.");
        } finally {
            if (this.requestController === controller) {
                this.requestController = null;
                this.updateView();
            }
        }
    }

    getWaypointAtPoint(point) {
        const waypointLayers = [
            WAYPOINT_LAYER_ID,
            WAYPOINT_BORDER_LAYER_ID,
            VIA_WAYPOINT_LAYER_ID,
            VIA_WAYPOINT_HOVER_LAYER_ID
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


    // 모드 ON: 그라데이션+흰 테두리+웨이포인트/거리 마커 (강조)
    // 모드 OFF: gpx 업로드 강조 해제 상태처럼 얇은 주황색 줄만
    applyRouteDisplayMode() {
        if (!this.map) return;
        const active = this.active;
        const setVis = (id, visible) => {
            if (this.map.getLayer(id)) this.map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
        };
        // 강조 요소는 모드 안에서만
        [GRADIENT_LAYER_ID, WAYPOINT_LAYER_ID, VIA_WAYPOINT_LAYER_ID,
         VIA_WAYPOINT_HOVER_LAYER_ID, WAYPOINT_BORDER_LAYER_ID, DISTANCE_LAYER_ID,
         HOVER_LINE_LAYER_ID, HOVER_BORDER_LAYER_ID, DRAG_PREVIEW_LAYER_ID]
            .forEach(id => setVis(id, active));
        if (this.map.getLayer(LINE_BORDER_LAYER_ID)) {
            this.map.setPaintProperty(LINE_BORDER_LAYER_ID, "line-width",
                active ? ["interpolate", ["linear"], ["zoom"], 5, 6, 12, 8] : 0);
        }
        if (this.map.getLayer(LINE_LAYER_ID)) {
            this.map.setPaintProperty(LINE_LAYER_ID, "line-color", ROUTE_COLOR);
            this.map.setPaintProperty(LINE_LAYER_ID, "line-width",
                active
                    ? ["interpolate", ["linear"], ["zoom"], 9, 3, 16, 5]
                    // script_gpx applyUploadedRouteDesign 과 같은 얇은 폭
                    : ["interpolate", ["linear"], ["zoom"], 11, 4, 13, 1.5]);
            this.map.setPaintProperty(LINE_LAYER_ID, "line-opacity", 1);
        }
    }

    setActive(active) {
        if (active && !this.active) this.map.fire("route-search-leave");
        this.clearRouteHover();

        if (!active && (this.dragState || this.pendingLineDrag)) this.handleMapMouseUp();

        if (active && !this.active) {
            this.resultsPanelWasOpen = this.resultsContainer?.classList.contains("on") ?? null;
            this.resultsContainer?.classList.add("route-maker-open");
            this.resultsContainer?.classList.remove("on");
        } else if (!active && this.active) {
            this.resultsContainer?.classList.remove("route-maker-open");
            if (this.resultsPanelWasOpen) {
                this.resultsContainer?.classList.add("on");
            } else {
                this.resultsContainer?.classList.remove("on");
            }
            this.resultsPanelWasOpen = null;
        }
        if (!active) {
            this.clearLongPressTimer();
            this.hideContextMenu();
        }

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
        this.applyRouteDisplayMode();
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
        const hasWaypoints = this.waypoints.length > 0;
        this.undoButton.disabled = !canUndo;
        this.redoButton.disabled = !canRedo;
        this.clearButton.disabled = !canClear;
        this.exportButton.disabled = !canExport;
        this.mobileUndoButton.disabled = !canUndo;
        this.mobileRedoButton.disabled = !canRedo;
        this.mobileClearButton.disabled = !canClear;
        this.mobileExportButton.disabled = !canExport;

        const projectLabel = hasWaypoints ? "수정 가능한 경로 저장하기" : "수정 가능한 경로 불러오기";
        const projectIcon = hasWaypoints ? "save" : "upload_file";
        if (this.projectButton) {
            this.projectButton.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">${projectIcon}</span> ${projectLabel}`;
            this.projectButton.title = projectLabel;
            this.projectButton.setAttribute("aria-label", projectLabel);
        }
        if (this.mobileProjectButton) {
            this.mobileProjectButton.innerHTML = `<span class="material-symbols-outlined">${projectIcon}</span>`;
            this.mobileProjectButton.title = projectLabel;
            this.mobileProjectButton.setAttribute("aria-label", projectLabel);
        }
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
                fallback: !isStraight
            };
        });
        this.updateRouteLine(); // 직선 구간은 stale이 아니어도 선을 다시 그려야 함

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
                : "경로를 업데이트하는 중..."
        );

        try {
            let nextLegIndex = 0;
            const routeWorker = async () => {
                while (nextLegIndex < routeRequestLegIndexes.length) {
                    const legIndex = routeRequestLegIndexes[nextLegIndex++];
                    const legKey = this.getRouteLegKey(legIndex);

                    try {
                        const data = await this.fetchRouteSegment(
                            [this.waypoints[legIndex], this.waypoints[legIndex + 1]],
                            controller.signal
                        );
                        if (this.requestController !== controller) return;

                        const route = data.routes?.[0];
                        const coordinates = route?.geometry?.coordinates;
                        if (
                            route?.geometry?.type !== "LineString"
                            || !Array.isArray(coordinates)
                        ) {
                            throw new Error("라우터가 경로 구간을 올바르게 반환하지 않았습니다.");
                        }
                        const parsedCoordinates = coordinates.map(([lon, lat]) => [
                            Number(lon),
                            Number(lat)
                        ]);
                        if (
                            parsedCoordinates.length < 2
                            || parsedCoordinates.some(coordinate => coordinate.some(value => !Number.isFinite(value)))
                        ) {
                            throw new Error("라우터가 경로 좌표를 충분히 반환하지 않았습니다.");
                        }

                        const leg = route.legs?.[0];
                        const distance = Number(leg?.distance ?? route.distance);
                        const duration = Number(leg?.duration ?? route.duration);
                        this.routeLegs[legIndex] = parsedCoordinates;
                        this.routeLegKeys[legIndex] = legKey;
                        this.routeLegMetrics[legIndex] = {
                            distance: Number.isFinite(distance) ? distance / 1000 : null,
                            duration: Number.isFinite(duration) ? duration : null,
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
            this.setStatus(`경로를 만들었습니다.${this.getStraightLineNotice()}`);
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
        this.routeMetrics = {
            distance: hasDistance
                ? metrics.reduce((total, metric) => total + metric.distance, 0)
                : null,
            duration: hasDuration
                ? metrics.reduce((total, metric) => total + metric.duration, 0)
                : null
        };
        this.renderSummary();
    }

    async waitForRouteRequestSlot(signal) {
        if (signal.aborted) {
            throw new DOMException("Route request aborted.", "AbortError");
        }
        const elapsed = Date.now() - this.lastRouteRequestStartedAt;
        const waitMs = ROUTE_REQUEST_INTERVAL_MS - elapsed;
        if (waitMs <= 0) return;

        await new Promise((resolve, reject) => {
            const abort = () => {
                clearTimeout(timeout);
                signal.removeEventListener("abort", abort);
                reject(new DOMException("Route request aborted.", "AbortError"));
            };
            const timeout = setTimeout(() => {
                signal.removeEventListener("abort", abort);
                resolve();
            }, waitMs);
            signal.addEventListener("abort", abort, { once: true });
        });
    }

    async fetchRouteSegment(locations, signal) {
        await this.waitForRouteRequestSlot(signal);
        const profilePath = ROUTER_PROFILE_PATHS[this.profile];
        if (!profilePath) {
            throw new Error(`지원하지 않는 경로 프로필입니다: ${this.profile}`);
        }

        const coordinatePath = locations
            .map(([lon, lat]) => `${lon},${lat}`)
            .join(";");
        const requestUrl = new URL(
            `${profilePath}/route/v1/driving/${coordinatePath}`,
            ROUTER_URL
        );
        requestUrl.searchParams.set("overview", "full");
        requestUrl.searchParams.set("geometries", "geojson");
        requestUrl.searchParams.set("steps", "false");

        this.lastRouteRequestStartedAt = Date.now();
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
        if (data.code !== "Ok" || !Array.isArray(data.routes) || data.routes.length === 0) {
            const message = data.message || data.code || "라우터가 경로를 찾지 못했습니다.";
            throw new Error(message);
        }
        return data;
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
        if (!this.map.hasImage(VIA_MARKER_IMAGE_ID)) {
            this.addViaWaypointImage(VIA_MARKER_IMAGE_ID, "#ffffff", ROUTE_COLOR);
        }
        if (!this.map.hasImage(VIA_MARKER_HOVER_IMAGE_ID)) {
            this.addViaWaypointImage(VIA_MARKER_HOVER_IMAGE_ID, "#ffffff", "rgba(252, 82, 0, 0.5)");
        }
    }

    addViaWaypointImage(imageId, borderColor, innerColor) {
        const canvas = document.createElement("canvas");
        canvas.width = 40;
        canvas.height = 40;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("경유지 표시 아이콘을 만들 수 없습니다.");

        context.translate(canvas.width / 2, canvas.height / 2);
        context.rotate(Math.PI / 4);
        context.fillStyle = borderColor;
        context.fillRect(-13, -13, 26, 26);
        context.fillStyle = innerColor;
        context.fillRect(-9, -9, 18, 18);
        this.map.addImage(
            imageId,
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
        if (!this.map.getLayer(HOVER_BORDER_LAYER_ID)) {
            this.map.addLayer({
                id: HOVER_BORDER_LAYER_ID,
                type: "line",
                source: HOVER_SOURCE_ID,
                layout: { "line-join": "round", "line-cap": "round" },
                paint: {
                    "line-color": "#ffffff",
                    "line-width": ["interpolate", ["linear"], ["zoom"], 5, 6, 12, 8]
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
                    "line-color": ROUTE_COLOR,
                    "line-opacity": 0.5,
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
                    "line-color": "#fc5200",
                    "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 16, 5],
                    "line-opacity": 0.5,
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
                        ["==", ["get", "hover"], true],
                        ROUTE_COLOR,
                        ["==", ["get", "kind"], "start"],
                        "#F98D00",
                        "#ff1744"
                    ],
                    "circle-stroke-opacity": [
                        "case",
                        ["==", ["get", "hover"], true],
                        0.5,
                        1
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
        if (!this.map.getLayer(VIA_WAYPOINT_HOVER_LAYER_ID)) {
            this.map.addLayer({
                id: VIA_WAYPOINT_HOVER_LAYER_ID,
                type: "symbol",
                source: WAYPOINT_SOURCE_ID,
                filter: [
                    "all",
                    ["==", ["get", "kind"], "via"],
                    ["==", ["get", "hover"], true]
                ],
                layout: {
                    "icon-image": VIA_MARKER_HOVER_IMAGE_ID,
                    "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 16, 1.03],
                    "icon-allow-overlap": true,
                    "icon-ignore-placement": true
                }
            });
        }

        this.updateSources();
        this.applyRouteDisplayMode();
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
        const retainedRouteLeg = !this.dragState?.moved
            ? this.dragState?.retainedRouteLeg
            : null;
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
        const retainedRouteLeg = !this.dragState?.moved
            ? this.dragState?.retainedRouteLeg
            : null;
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
                id: index,
                properties: {
                    index,
                    hover: index === this.hoveredWaypointIndex,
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

    async getAddressFromCoordinates(lat, lon) {
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}&addressdetails=1&accept-language=ko,en`;
        try {
            const response = await fetch(url);
            if (!response.ok) return null;
            const data = await response.json();
            const address = data.address;
            if (!address) return null;
            return address.road || address.suburb || address.village || address.city || address.country || null;
        } catch (error) {
            console.warn("Reverse geocoding failed:", error);
            return null;
        }
    }

    sanitizeFilenamePart(value) {
        return String(value || "")
            .trim()
            .replace(/[\/:*?"<>|]/g, "")
            .replace(/\s+/g, " ");
    }

    formatLocalDate(date = new Date()) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
    }

    getRouteDistanceKmForFilename() {
        if (Number.isFinite(this.routeMetrics?.distance)) {
            return this.routeMetrics.distance;
        }
        const legCount = this.waypoints.length - 1;
        if (legCount >= 1) {
            const metricDist = this.routeLegMetrics
                .slice(0, legCount)
                .reduce((sum, m) => sum + (Number.isFinite(m?.distance) ? m.distance : 0), 0);
            if (metricDist > 0) return metricDist;
            const geomDist = this.routeLegs
                .slice(0, legCount)
                .reduce((sum, leg) => sum + (Array.isArray(leg) && leg.length >= 2 ? getCoordinatesLength(leg) : 0), 0);
            if (geomDist > 0) return geomDist / 1000;
        }
        return this.routeCoordinates.length >= 2 ? getCoordinatesLength(this.routeCoordinates) / 1000 : 0;
    }

    async buildRouteFilename(extension) {
        const datePart = this.formatLocalDate();
        const startCoord = this.waypoints[0] || this.routeCoordinates[0];
        let startName = "";
        if (Array.isArray(startCoord) && startCoord.length >= 2) {
            const addressName = await this.getAddressFromCoordinates(startCoord[1], startCoord[0]);
            if (addressName) startName = this.sanitizeFilenamePart(addressName);
        }
        const distanceKm = this.getRouteDistanceKmForFilename();
        const distancePart = distanceKm > 0 ? `(${distanceKm.toFixed(1)} km)` : "";
        const nameWithPlace = [datePart, startName || "route"].join(" ");
        const baseName = distancePart ? `${nameWithPlace} ${distancePart}` : nameWithPlace;
        return `${baseName}.${extension}`;
    }

    async exportGpx() {
        if (this.routeCoordinates.length < 2) return;

        const filename = await this.buildRouteFilename("gpx");
        const trackName = filename.replace(/\.gpx$/i, "");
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
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async exportEditableRoute() {
        const filename = await this.buildRouteFilename("json");
        const payload = {
            version: 1,
            profile: this.profile,
            waypoints: this.waypoints,
            routeLegs: this.routeLegs,
            routeLegKeys: this.routeLegKeys,
            routeLegMetrics: this.routeLegMetrics,
            routeLegModes: this.routeLegModes
        };
        const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    fitBoundsToLoadedRoute() {
        if (!this.map || typeof this.map.fitBounds !== "function") return;

        const points = [];
        if (Array.isArray(this.routeLegs)) {
            this.routeLegs.forEach(leg => {
                if (Array.isArray(leg)) {
                    leg.forEach(coord => {
                        if (Array.isArray(coord) && coord.length >= 2) points.push(coord);
                    });
                }
            });
        }
        if (points.length === 0 && Array.isArray(this.waypoints)) {
            this.waypoints.forEach(coord => {
                if (Array.isArray(coord) && coord.length >= 2) points.push(coord);
            });
        }
        if (points.length === 0) return;

        let minLng = Infinity;
        let minLat = Infinity;
        let maxLng = -Infinity;
        let maxLat = -Infinity;
        for (const [lng, lat] of points) {
            if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
            if (lng < minLng) minLng = lng;
            if (lat < minLat) minLat = lat;
            if (lng > maxLng) maxLng = lng;
            if (lat > maxLat) maxLat = lat;
        }
        if (!Number.isFinite(minLng) || !Number.isFinite(minLat) || !Number.isFinite(maxLng) || !Number.isFinite(maxLat)) {
            return;
        }

        const canvas = this.map.getCanvas?.();
        const maxPadding = 256;
        const padding = canvas
            ? Math.min(maxPadding, Math.floor(Math.min(canvas.clientWidth, canvas.clientHeight) * 0.2))
            : 120;

        const fit = () => {
            if (!this.map || typeof this.map.fitBounds !== "function") return;
            if (minLng === maxLng && minLat === maxLat) {
                this.map.easeTo?.({ center: [minLng, minLat], zoom: Math.max(this.map.getZoom?.() ?? 14, 14) });
                return;
            }
            this.map.fitBounds(
                [[minLng, minLat], [maxLng, maxLat]],
                { padding, maxZoom: 15 }
            );
        };

        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(fit);
        } else {
            fit();
        }
    }

    handleLoadJsonEvent(event) {
        // script_gpx 드래그드롭에서 { file } 또는 { data } 로 전달
        if (event?.file) this.loadEditableRouteFile(event.file);
        else if (event?.data) this.loadEditableRoute(event.data);
    }

    async loadEditableRouteFile(file) {
        try {
            this.loadEditableRoute(JSON.parse(await file.text()));
        } catch (error) {
            this.setActive(true);
            this.setStatus(`경로 불러오기 실패: ${error.message}`, true);
        }
    }

    loadEditableRoute(data) {
        if (!Array.isArray(data?.waypoints)) throw new Error("잘못된 경로 파일입니다.");
        this.setActive(true); // 경로 생성 모드 진입
        this.pushHistory();
        this.abortRouteRequest();
        this.clearRouteHover();
        this.profile = data.profile === "bicycle" ? "bicycle" : "pedestrian";
        if (this.profileSelect) this.profileSelect.value = this.profile;
        this.waypoints = data.waypoints;
        this.routeLegs = Array.isArray(data.routeLegs) ? data.routeLegs : [];
        this.routeLegKeys = Array.isArray(data.routeLegKeys) ? data.routeLegKeys : [];
        this.routeLegMetrics = Array.isArray(data.routeLegMetrics) ? data.routeLegMetrics : [];
        this.routeLegModes = Array.isArray(data.routeLegModes) ? data.routeLegModes : [];
        this.routeMetrics = null;
        this.updateSources();
        this.fitBoundsToLoadedRoute();
        if (this.waypoints.length >= 2) this.calculateRoute();
        else this.setStatus("도착점을 추가하려면 지도를 한 번 더 클릭하세요.");
    }

    async handleProjectFileChange(event) {
        const file = event.target?.files?.[0];
        if (!file) return;
        try {
            await this.loadEditableRouteFile(file);
        } finally {
            event.target.value = "";
        }
    }
}