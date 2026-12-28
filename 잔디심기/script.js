
// --- Splash Screen Logic ---
// Create and inject the splash screen and its styles as soon as the script is loaded.
const splash = document.createElement('div');
splash.id = 'loading-splash';
splash.innerHTML = '<img src="./imgs/icon_loading.svg" alt="Loading...">';

// Append the splash screen to the html element to ensure it's on top.
document.documentElement.appendChild(splash);

// This function handles the fade-out and removal of the splash screen.
function hideSplashScreen() {
    const splash = document.getElementById('loading-splash');
    if (splash) {
        splash.style.opacity = '0';
        splash.addEventListener('transitionend', () => {
            splash.remove();
        });
    }
}
// --- End Splash Screen Logic ---

// 전역 'hermes' 객체 초기화
import { createTooltip, initializeTooltips } from './script_tooltip.js';
import { gpx2svg } from './script_gpx.js';

// Google Sheet에서 데이터를 비동기적으로 로드하는 함수
async function loadSheetData() {
    const googleSheetUrl = "https://docs.google.com/spreadsheets/d/e/2PACX-1vT90q_lKriPriF0lBgggvlbnHwJgbtLz-SrkUd8YsU-IBiFkmhzlDcHaLZ7BUvWZSZept-iBvMKVVAs/pub?gid=0&single=true&output=csv";
    try {
        const response = await fetch(googleSheetUrl);
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const csvText = await response.text();

        const rows = csvText.trim().split('\n');
        const headers = rows.shift().trim().split(',').map(h => h.trim());

        hermes.records = rows.map(row => {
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
        }).filter(r => r && r.date); // 유효한 날짜가 있는 레코드만 필터링

    } catch (error) {
        console.error("Google Sheet에서 기록을 불러오지 못했습니다:", error);
        hermes.records = []; // 오류 발생 시 빈 배열로 초기화
    }
}


// 코스 카테고리 정의: 트랙 ID를 코스 및 유형 정보에 매핑
hermes.courseCategories = {
    "track-full": { course: "full", type: "run" },
    "track-half": { course: "half", type: "run" },
    "track-10k": { course: "10k", type: "run" },
    "track-5k": { course: "5k", type: "run" },
    "track-trail": { type: "trail" }
};

// 날짜를 기반으로 주차 정보(연도, 주)를 가져오는 헬퍼 함수
function getWeekInfo(d) {
    d = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    const year = d.getUTCFullYear();
    const yearStart = new Date(Date.UTC(year, 0, 1));
    const weekNo = Math.min(52, Math.ceil(((d - yearStart) / 86400000 + 1) / 7));
    return { year, week: weekNo };
}

// 기록 데이터 초기화 및 계산된 속성 추가
hermes.recordInit = function () {
    hermes.records = hermes.records.map((record, index) => {

        // 미래 날짜의 경우에도 기록이 있는데, 이거는 계획을 나타냄
        const isPlaned = record.record === undefined || new Date(record.date) > new Date();

        // 기록 시간을 초로 변환
        const parts = !isPlaned ? record.record.split(":").map(Number) : [0, 0, 0];
        let time;
        if (parts.length === 3) {
            time = parts[0] * 3600 + parts[1] * 60 + parts[2];
        } else if (parts.length === 2) {
            time = parts[0] * 60 + parts[1];
        }

        // 거리, 고도, 트레일 여부 설정
        const distance = parseFloat(record.distance) || (record.course == "full" ? 42.195 : record.course == "half" ? 21.0975 : record.course == "10k" ? 10 : record.course == "5k" ? 5 : 0);
        const elevation = parseFloat(record.elevation) || 0;
        const isTrail = record.type == "trail";

        // 페이스 계산
        let elevation_pace = Infinity;
        let distance_pace = Infinity;

        if (elevation > 0) elevation_pace = (time / elevation / 2) * 60; // 60m당 페이스
        if (distance > 0) distance_pace = time / distance;

        const dateObj = new Date(record.date);

        // 계산된 속성을 포함하여 새로운 기록 객체 반환
        return {
            ...record,
            id: index,
            isOfficial: record.course !== undefined,
            isPlaned: record.record === undefined || new Date(record.date) > new Date(),
            time,
            distance,
            distance_pace: time / distance,
            elevation,
            pace: time / distance,
            elevation_pace,
            distance_pace,
            course: record.type == "run" ? (distance >= 42.195 ? "full" : distance >= 21.0975 ? "half" : distance >= 10 ? "10k" : "5k") : record.type,
            dateObj: dateObj,
            weekInfo: getWeekInfo(dateObj)
        };
    });
};

// 트랙 시각화 생성
hermes.track = function () {
    if (!hermes.records || hermes.records.length === 0) return;

    // 달리기 기록 페이스 계산
    const runRecords = hermes.records.filter((r) => r.type === "run" && !r.isPlaned);
    const runPaces = runRecords.map((r) => r.pace).filter((p) => p !== Infinity);
    const limitPace = 7 * 60; // 7분/km
    const minPace = runPaces.length > 0 ? Math.min(...runPaces) : 0;
    const maxPace = runPaces.length > 0 ? Math.min(Math.max(...runPaces), limitPace) : limitPace;

    // 트레일 기록 통계 계산
    const trailRecords = hermes.records.filter((r) => r.type === "trail" && !r.isPlaned);
    hermes.trailStats = {
        elevations: trailRecords.map((r) => r.elevation),
        elevation_paces: trailRecords.map((r) => r.elevation_pace).filter((p) => p !== Infinity),
        distances: trailRecords.map((r) => r.distance),
        distance_paces: trailRecords.map((r) => r.distance_pace).filter((p) => p !== Infinity)
    };

    const limitElevationPace = 12 * 60; // 12분/60m
    const limitTrailDistancePace = 28 * 60; // 28분/km

    hermes.trailStats.maxElevation = Math.max(0, ...hermes.trailStats.elevations);
    hermes.trailStats.minElevation = Math.min(...hermes.trailStats.elevations.filter((e) => e > 0));
    hermes.trailStats.maxElevationPace = Math.min(Math.max(0, ...hermes.trailStats.elevation_paces), limitElevationPace);
    hermes.trailStats.minElevationPace = Math.min(...hermes.trailStats.elevation_paces);
    hermes.trailStats.maxDistance = Math.max(0, ...hermes.trailStats.distances);
    hermes.trailStats.minDistance = Math.min(...hermes.trailStats.distances.filter((d) => d > 0));
    hermes.trailStats.maxDistancePace = Math.min(Math.max(0, ...hermes.trailStats.distance_paces), limitTrailDistancePace);
    hermes.trailStats.minDistancePace = Math.min(...hermes.trailStats.distance_paces);

    // 기록의 시작 및 종료 연도 설정
    const years = [...new Set(hermes.records.map((r) => r.weekInfo.year))].filter((years) => years <= new Date().getFullYear());
    const startYear = years.length > 0 ? Math.min(...years) : new Date().getFullYear();
    const endYear = years.length > 0 ? Math.max(...years) : new Date().getFullYear();

    // 트랙 렌더링 함수
    function renderTracks() {
        const trailFilterValue = document.querySelector('input[name="trail-filter"]:checked').value;

        for (const trackId in hermes.courseCategories) {
            const category = hermes.courseCategories[trackId];
            const element = document.getElementById(trackId);
            if (!element) continue;

            element.innerHTML = "";

            let categoryRecords = hermes.records.filter((r) => {
                if (category.type === "trail") return r.course === "trail";
                return r.course === category.course;
            });

            const bestRecordContainer = element.parentElement.querySelector(".best-record-container");
            if (bestRecordContainer) bestRecordContainer.innerHTML = "";

            // 최고 기록 표시
            if (category.type === "trail") {
                if (categoryRecords.length > 0) {
                    let bestRecord;
                    switch (trailFilterValue) {
                        case "elevation":
                            bestRecord = categoryRecords.reduce((best, cur) => (cur.elevation > best.elevation ? cur : best));
                            break;
                        case "elevation_pace":
                            bestRecord = categoryRecords.reduce((best, cur) => (cur.elevation_pace < best.elevation_pace ? cur : best));
                            break;
                        case "distance":
                            bestRecord = categoryRecords.reduce((best, cur) => (cur.distance > best.distance ? cur : best));
                            break;
                        case "distance_pace":
                            bestRecord = categoryRecords.reduce((best, cur) => (cur.distance_pace < best.distance_pace ? cur : best));
                            break;
                    }

                    if (bestRecord) {
                        let value, pace, unit;
                        if (trailFilterValue.includes("elevation")) {
                            value = `${bestRecord.elevation.toLocaleString()}m`;
                            pace = bestRecord.elevation_pace;
                            unit = "/60 m↑";
                        } else {
                            value = `${bestRecord.distance.toFixed(2)}km`;
                            pace = bestRecord.distance_pace;
                            unit = "/km";
                        }
                        const paceMinutes = Math.floor(pace / 60);
                        const paceSeconds = Math.floor(pace % 60)
                            .toString()
                            .padStart(2, "0");

                        const p = document.createElement("p");
                        p.className = `best-record ${bestRecord.isOfficial ? "official" : "unofficial"}`;
                        p.innerHTML = `<strong>${value}</strong> (${paceMinutes}\'${paceSeconds}\'\'<span class="unit">${unit}</span>)`;
                        p.dataset.recordId = bestRecord.id;
                        bestRecordContainer.appendChild(p);
                    }
                }
            } else {
                const officialRecords = categoryRecords.filter((r) => r.isOfficial && !r.isPlaned);
                const unofficialRecords = categoryRecords.filter((r) => !r.isOfficial && !r.isPlaned);
                let bestOfficial = officialRecords.length > 0 ? officialRecords.reduce((best, current) => (current.pace < best.pace ? current : best)) : null;
                let bestUnofficial = unofficialRecords.length > 0 ? unofficialRecords.reduce((best, current) => (current.pace < best.pace ? current : best)) : null;

                if (bestOfficial) {
                    const p = document.createElement("p");
                    p.className = "best-record official";
                    p.innerHTML = `<strong>${bestOfficial.record}</strong> (${Math.floor(bestOfficial.pace / 60)}\'${Math.floor(bestOfficial.pace % 60)}\'\'<span class="unit">/km</span>)`;
                    p.dataset.recordId = bestOfficial.id;
                    bestRecordContainer.appendChild(p);
                }
                if (bestUnofficial && (!bestOfficial || bestUnofficial.time < bestOfficial.time)) {
                    const p = document.createElement("p");
                    p.className = "best-record unofficial";
                    p.innerHTML = `<strong>${bestUnofficial.record}</strong> (${Math.floor(bestUnofficial.pace / 60)}\'${Math.floor(bestUnofficial.pace % 60)}\'\'<span class="unit">/km</span>)`;
                    p.dataset.recordId = bestUnofficial.id;
                    bestRecordContainer.appendChild(p);
                }
            }
            if (bestRecordContainer.innerHTML === "") {
                const p = document.createElement("p");
                p.className = "best-record unofficial";
                p.innerHTML = `-`;
                bestRecordContainer.appendChild(p);
            }

            // 연도별 마커 생성
            for (let year = endYear; year >= startYear; year--) {
                const yearRecords = categoryRecords.filter((r) => r.weekInfo.year === year);
                const yearMarkerContainer = document.createElement("div");
                yearMarkerContainer.className = `year-marker-container`;
                const yearLabel = document.createElement("div");
                yearLabel.className = "year-label";
                yearLabel.textContent = year;
                yearMarkerContainer.appendChild(yearLabel);
                const markerGrid = document.createElement("div");
                markerGrid.className = "marker-grid";

                const weeklyRecords = new Array(52).fill(null).map(() => []);
                yearRecords.forEach((record) => {
                    const week = record.weekInfo.week;
                    if (week >= 1 && week <= 52) {
                        weeklyRecords[week - 1].push(record);
                    }
                });

                for (let i = 0; i < 52; i++) {
                    const marker = document.createElement("div");
                    const weekNumber = 52 - i;
                    marker.className = "marker";
                    marker.dataset.year = year;
                    marker.dataset.week = weekNumber;

                    const recordsForWeek = weeklyRecords[weekNumber - 1];
                    if (recordsForWeek && recordsForWeek.length > 0) {

                        // 해당 주간의 기록들(recordsForWeek) 중에서 색상 계산의 기준이 될 '최고의 기록'을 담기 위한 변수입니다.
                        let bestRecordForColor;

                        if (category.type === "trail") {
                            const higherIsBetter = ["elevation", "distance"].includes(trailFilterValue);
                            bestRecordForColor = recordsForWeek.reduce((best, current) => {
                                const bestValue = best[trailFilterValue];
                                const currentValue = current[trailFilterValue];
                                if (higherIsBetter) {
                                    return currentValue > bestValue ? current : best;
                                } else {
                                    return currentValue < bestValue ? current : best;
                                }
                            });
                        } else { // 일반 러닝: pace가 가장 낮은 기록 선택
                            bestRecordForColor = recordsForWeek.reduce((best, current) => {
                                return current.pace < best.pace ? current : best;
                            });
                        }
                        const representativeRecord = bestRecordForColor;

                        marker.dataset.recordIds = JSON.stringify(recordsForWeek.map((r) => r.id));
                        marker.classList.add("has-record");
                        if (recordsForWeek.some((r) => r.isOfficial)) {
                            marker.classList.add("official");
                            marker.addEventListener("click", (event) => {
                                if (!navigator.userAgentData.mobile || event.detail === 2) {
                                    open(representativeRecord.certi);
                                }
                            });
                        } else {
                            marker.classList.add("unofficial");
                        }

                        // 마커에 대한 툴팁 및 하이라이트 이벤트 리스너
                        marker.addEventListener("mouseenter", (e) => {
                            let tooltip = document.getElementById("tooltip");
                            recordsForWeek.sort((a, b) => {
                                const dateDiff = new Date(a.date) - new Date(b.date);
                                if (dateDiff !== 0) return dateDiff;
                                return (a.over || 0) - (b.over || 0);
                            });
                            hermes.tooltip(recordsForWeek).show();
                            const recordIds = JSON.parse(marker.dataset.recordIds || '[]');
                            recordIds.forEach((id) => {
                                document.querySelector(`#records-table tr[data-record-id="${id}"]`)?.classList.add("highlight");
                            });
                        });

                        marker.addEventListener("mouseleave", () => {
                            hermes.tooltip().hide();
                            const recordIds = JSON.parse(marker.dataset.recordIds || '[]');
                            recordIds.forEach((id) => {
                                document.querySelector(`#records-table tr[data-record-id="${id}"]`)?.classList.remove("highlight");
                            });
                        });

                        // 기록 값에 따라 마커 색상 계산
                        let colorValue = 50;
                        const record = representativeRecord;

                        if (record.course === "trail") {
                            let value,
                                min,
                                max,
                                limit,
                                higherIsBetter = false;
                            switch (trailFilterValue) {
                                case "elevation":
                                    value = record.elevation;
                                    min = hermes.trailStats.minElevation;
                                    max = hermes.trailStats.maxElevation;
                                    higherIsBetter = true;
                                    break;
                                case "elevation_pace":
                                    value = record.elevation_pace;
                                    min = hermes.trailStats.minElevationPace;
                                    max = hermes.trailStats.maxElevationPace;
                                    limit = limitElevationPace;
                                    break;
                                case "distance":
                                    value = record.distance;
                                    min = hermes.trailStats.minDistance;
                                    max = hermes.trailStats.maxDistance;
                                    higherIsBetter = true;
                                    break;
                                case "distance_pace":
                                    value = record.distance_pace;
                                    min = hermes.trailStats.minDistancePace;
                                    max = hermes.trailStats.maxDistancePace;
                                    limit = limitTrailDistancePace;
                                    break;
                            }
                            if (limit) value = Math.min(value, limit);
                            if (max > min) {
                                colorValue = ((value - min) / (max - min)) * 100;
                                if (higherIsBetter) colorValue = 100 - colorValue;
                            }
                        } else if (record.pace !== Infinity && maxPace > minPace) {
                            colorValue = ((Math.min(record.pace, limitPace) - minPace) / (maxPace - minPace)) * 100;
                        }
                        marker.style.backgroundColor = `color-mix(in oklab, var(--color--gpx-start), var(--color--gpx-end) ${colorValue}%)`;
                        if (record.isPlaned) {
                            marker.style.backgroundColor = `color-mix(in oklab, var(--color--gold), var(--color--indigo) 80%)`;
                            // marker.style.backgroundColor = `var(--color--theme)`;                            
                        }

                    }
                    marker.textContent = `${weekNumber}`;
                    markerGrid.appendChild(marker);
                }
                yearMarkerContainer.appendChild(markerGrid);
                element.appendChild(yearMarkerContainer);
            }
        }

        // 트랙 스크롤 동기화 및 그림자 효과 업데이트
        const tracks = document.querySelectorAll('.track');
        let isSyncing = false; // 스크롤 동기화 중 무한 루프 방지용 플래그

        tracks.forEach(track => {
            // 각 트랙에 대해 초기 그림자 상태를 설정합니다.
            const initialUpdate = () => {
                const { scrollTop, scrollHeight, clientHeight } = track;
                const isAtTop = scrollTop === 0;
                const isAtBottom = scrollTop + clientHeight >= scrollHeight - 1;
                track.classList.toggle('shadow-top', !isAtTop);
                track.classList.toggle('shadow-bottom', !isAtBottom);
            };
            initialUpdate();

            track.addEventListener('scroll', e => {
                // 동기화로 인한 스크롤 이벤트인 경우, 추가 동작을 방지합니다.
                if (isSyncing) return;

                // 동기화 시작을 알립니다.
                isSyncing = true;

                const scrolledTrack = e.target;

                // 스크롤 동기화: 현재 스크롤된 트랙의 위치를 다른 모든 트랙에 적용합니다.
                tracks.forEach(otherTrack => {
                    if (otherTrack !== scrolledTrack) {
                        otherTrack.scrollTop = scrolledTrack.scrollTop;
                    }
                });

                // 그림자 업데이트: 모든 트랙의 그림자 상태를 다시 계산하고 적용합니다.
                tracks.forEach(t => {
                    const { scrollTop, scrollHeight, clientHeight } = t;
                    const isAtTop = scrollTop === 0;
                    const isAtBottom = scrollTop + clientHeight >= scrollHeight - 1;
                    t.classList.toggle('shadow-top', !isAtTop);
                    t.classList.toggle('shadow-bottom', !isAtBottom);
                });

                // requestAnimationFrame을 사용하여 다음 프레임에 동기화 플래그를 리셋합니다.
                // 이는 불필요한 재동기화를 방지하고 부드러운 스크롤을 보장합니다.
                requestAnimationFrame(() => {
                    isSyncing = false;
                });
            });
        });

        // 최고 기록에 대한 툴팁
        const bestRecord = document.querySelectorAll(".best-record:has(.unit)");
        bestRecord.forEach((record) => {
            record.addEventListener("mouseenter", (e) => {
                hermes.tooltip(hermes.records.filter((r) => r.id === parseInt(record.dataset.recordId))).show();
            });
            record.addEventListener("mouseleave", (e) => {
                hermes.tooltip().hide();
            });
        });
        console.log(bestRecord);
    }

    renderTracks();

    // 트레일 필터 변경 시 트랙 다시 렌더링
    document.querySelectorAll('input[name="trail-filter"]').forEach((radio) => {
        radio.addEventListener("change", renderTracks);
    });
};

// 기록 테이블 생성 및 관리
hermes.table = function () {
    const tableBody = document.querySelector("#records-table tbody");
    const tableHeaders = document.querySelectorAll("#records-table th");
    const typeRadios = document.querySelectorAll('#table-container input[name="type"]');
    const courseFilterContainer = document.getElementById("course-filter-container");
    const courseRadios = document.querySelectorAll('#table-container input[name="course"]');
    const yearRadiosContainer = document.getElementById("year-filter-container");
    const yearRadios = document.querySelectorAll('#table-container input[name="year"]');
    const resetButton = document.getElementById("reset-filters");
    const searchInput = document.getElementById("search-input"); // 검색 입력 필드

    if (!hermes.records || hermes.records.length === 0) return;

    let currentSort = { key: "date", direction: "desc" };
    let filteredRecords = [...hermes.records];

    // 연도 필터 동적 생성
    const years = [...new Set(hermes.records.filter((r) => !r.isPlaned).map((r) => r.weekInfo.year))].sort((a, b) => b - a);
    if (yearRadiosContainer.children.length < years.length + 1) {
        years.forEach((year) => {
            const label = document.createElement("label");
            const radio = document.createElement("input");
            radio.type = "radio";
            radio.name = "year";
            radio.value = year;
            label.appendChild(radio);
            label.appendChild(document.createTextNode(`${year}`));
            yearRadiosContainer.appendChild(label);
        });
    }
    document.querySelectorAll('input[name="year"]').forEach((radio) => radio.addEventListener("change", filterAndRender));

    // 기본 연도 필터 설정
    function setDefaultYearFilter() {
        const currentYear = new Date().getFullYear();
        const currentYearRadio = document.querySelector(`input[name="year"][value="${currentYear}"]`);
        if (currentYearRadio) {
            currentYearRadio.checked = true;
        } else {
            document.querySelector('input[name="year"][value="all"]').checked = true;
        }
    }

    // 코스 필터 활성화/비활성화
    function toggleCourseFilter(disabled) {
        courseFilterContainer.classList.toggle("disabled", disabled);
        courseRadios.forEach((radio) => (radio.disabled = disabled));
        if (disabled) {
            document.querySelector('input[name="course"][value="all"]').checked = true;
        }
    }

    // 기록 필터링 및 렌더링
    function filterAndRender() {
        const type = document.querySelector('input[name="type"]:checked').value;
        const course = document.querySelector('input[name="course"]:checked').value;
        const year = document.querySelector('input[name="year"]:checked').value;
        const searchTerm = searchInput.value.toLowerCase(); // 검색어

        toggleCourseFilter(type === "trail" || type === "walk");

        filteredRecords = hermes.records.filter((record) => {
            const recordType = record.type;
            const matchesType = type === "all" || recordType === type;
            const matchesCourse = course === "all" || record.course === course || type === "trail";
            const matchesYear = year === "all" || record.weekInfo.year == year;
            const matchesSearch =
                searchTerm === "" ||
                (record.title || "").toLowerCase().includes(searchTerm) ||
                (record.course || "").toLowerCase().includes(searchTerm) ||
                (record.comment || "").toLowerCase().includes(searchTerm) ||
                (record.date || "").toLowerCase().includes(searchTerm) ||
                (record.record || "").toLowerCase().includes(searchTerm);

            return matchesType && matchesCourse && matchesYear && matchesSearch;
        });

        renderTable();
    }

    // 테이블 렌더링
    function renderTable() {
        // 현재 정렬 기준에 따라 기록 정렬
        filteredRecords.sort((a, b) => {
            const key = currentSort.key;
            let valA = a[key];
            let valB = b[key];

            if (key === "date") {
                valA = a.dateObj;
                valB = b.dateObj;
            }
            if (key === "distance") {
                valA = a.course === "trail" ? a.elevation : a.distance;
                valB = b.course === "trail" ? b.elevation : b.distance;
            }

            if (valA < valB) return currentSort.direction === "asc" ? -1 : 1;
            if (valA > valB) return currentSort.direction === "asc" ? 1 : -1;

            // 날짜가 같을 경우 over를 기준으로 추가 정렬 (역순으로)
            const overA = a.over || 0;
            const overB = b.over || 0;
            if (overA < overB) return 1;
            if (overA > overB) return -1;
            return 0;
        });

        tableBody.innerHTML = "";
        filteredRecords.forEach((record) => {
            const row = document.createElement("tr");
            row.dataset.recordId = record.id;
            row.classList.add(record.course);
            // row.title = record.comment + `<svg>`;

            const isTrail = record.course === "trail";

            // 페이스 및 거리 문자열 형식화
            const paceString = `${Math.floor(record.pace / 60)}′${Math.floor(record.pace % 60)
                .toString()
                .padStart(2, "0")}″<span class="unit">/km</span>`;
            const paceStringTrail = `${Math.floor(record.elevation_pace / 60)}′${Math.floor(record.elevation_pace % 60)
                .toString()
                .padStart(2, "0")}″<span class="unit">/60 m↑</span>`;
            const paceDetail = isTrail ? `<span class="replace">${paceString}</span><span class="main">${paceStringTrail}</span>` : `${paceString}`;

            const distanceDetail = isTrail
                ? `<span class="main">${record.elevation}<span class="unit"> m</span></span><span class="replace">${record.distance.toFixed(2)}<span class="unit"> km</span></span>`
                : `${record.distance.toFixed(2)} <span class="unit"> km</span>`;
            const icon_distance = record.course === "trail" ? `<span class="main">altitude</span><span class="replace">conversion_path</span>` : "conversion_path";
            const dateString = `w${record.weekInfo.week}`;

            // 테이블 행 내용 설정
            row.innerHTML = `
                <td class="course">${record.course}</td>
                <td class="date"><span class="main">${record.date}</span><span class="replace">${dateString}</span></td>
                <td class="title">${record.title}</td>
                <td class="isOfficial">${record.isOfficial ? '<span class="material-symbols icon"> crown </span>' : ""}</td>
                <td class="distance"><span class="material-symbols-outlined icon distance"> ${icon_distance} </span>${distanceDetail} </td>
                <td class="record"><span class="material-symbols-outlined icon record"> timer </span>${record.record} </td>
                <td class="pace"><span class="material-symbols-outlined icon pace"> speed </span>${paceDetail}</td>
            `;

            // 행에 마우스 오버/아웃 시 트랙 마커 하이라이트
            // row.addEventListener("mouseenter", () => {
            //     const courseType = record.course;
            //     const trackId = Object.keys(hermes.courseCategories).find((key) => {
            //         const category = hermes.courseCategories[key];
            //         return (category.type === "trail" && courseType === "trail") || category.course === courseType;
            //     });
            //     if (trackId) {
            //         const marker = document.querySelector(`#${trackId} .marker[data-year="${record.weekInfo.year}"][data-week="${record.weekInfo.week}"]`);
            //         marker?.classList.add("highlight");
            //     }
            //     // hermes.gpx2svg(`records/${new Date(record.date).getFullYear()}/${record.date + (record.over !== undefined ? "_" + record.over : "")}.gpx`, `#tooltip svg`);
            // });
            // row.addEventListener("mouseleave", () => {
            //     const courseType = record.course;
            //     const trackId = Object.keys(hermes.courseCategories).find((key) => {
            //         const category = hermes.courseCategories[key];
            //         return (category.type === "trail" && courseType === "trail") || category.course === courseType;
            //     });
            //     if (trackId) {
            //         const marker = document.querySelector(`#${trackId} .marker[data-year="${record.weekInfo.year}"][data-week="${record.weekInfo.week}"]`);
            //         marker?.classList.remove("highlight");
            //     }
            // });

            // 마커에 대한 툴팁 및 하이라이트 이벤트 리스너
            row.addEventListener("mouseenter", (e) => {
                let tooltip = document.getElementById("tooltip");
                const commentHtml = record.comment ? `<span class="tooltip-comment">${record.comment}</span>` : `<span class="tooltip-null"></span>`;
                tooltip.innerHTML = `${commentHtml} <svg class="svg-records"></svg>`;
                hermes.gpx2svg(record.geometry, `#tooltip svg`);
                tooltip.classList.remove("official");
                tooltip.classList.add("on", record.isOfficial ? "official" : "on");
            });

            row.addEventListener("mouseleave", () => {
                tooltip.classList.remove("on");
                if (tooltip.classList.contains("official")) {
                    officialTooltipTimeout = setTimeout(() => {
                        tooltip.classList.remove("official");
                    }, 250);
                }
            });

            tableBody.appendChild(row);
        });
    }

    // 필터 변경 이벤트 리스너
    const eventSettings = [
        { el: [...typeRadios, ...courseRadios, ...yearRadios], type: 'change' },
        { el: [searchInput], type: 'input' }
    ];

    eventSettings.forEach(({ el, type }) => {
        el?.forEach?.((item) => {
            if (!item) return;

            item.addEventListener(type, (e) => {
                filterAndRender();
                if (e.isTrusted) document.getElementById('table-container').scrollIntoView({ behavior: 'smooth' });
            });
        });
    });

    // 테이블 헤더 클릭 시 정렬
    tableHeaders.forEach((header) => {
        header.addEventListener("click", () => {
            const sortKey = header.dataset.sort;
            if (!sortKey) return;

            if (currentSort.key === sortKey) {
                currentSort.direction = currentSort.direction === "asc" ? "desc" : "asc";
            } else {
                currentSort.key = sortKey;
                currentSort.direction = ["date", "isOfficial", "distance"].includes(sortKey) ? "desc" : "asc";
            }
            tableHeaders.forEach((th) => th.classList.remove("sort-asc", "sort-desc"));
            header.classList.add(`sort-${currentSort.direction}`);

            renderTable();
        });
    });

    // 필터 초기화 버튼
    if (resetButton) {
        resetButton.addEventListener("click", () => {
            document.querySelector('input[name="type"][value="all"]').checked = true;
            document.querySelector('input[name="course"][value="all"]').checked = true;
            searchInput.value = ""; // 검색 필드 초기화
            setDefaultYearFilter();
            toggleCourseFilter(false);
            currentSort = { key: "date", direction: "desc" };
            tableHeaders.forEach((th) => th.classList.remove("sort-asc", "sort-desc"));
            document.querySelector('th[data-sort="date"]').classList.add("sort-desc");
            filterAndRender();
        });
    }

    // 초기화
    setDefaultYearFilter();
    document.querySelector('th[data-sort="date"]').classList.add("sort-desc");
    filterAndRender();
};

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

// 애플리케이션 초기화 함수
hermes.initiate = async function () {
    initializeTooltips();
    await loadSheetData(); // 데이터를 먼저 로드
    hermes.recordInit();
    hermes.track();
    hermes.calendar();
    hermes.table();
    hermes.stats();
    hermes.key();
    hermes.tooltip = createTooltip; // 전역에서 접근 가능하도록 할당
    hermes.gpx2svg = gpx2svg; // 전역에서 접근 가능하도록 할당
};

// DOM 콘텐츠 로드 완료 시 애플리케이션 초기화 및 스플래시 화면 숨기기
document.addEventListener("DOMContentLoaded", async (event) => {
    await hermes.initiate();
    hideSplashScreen();
});
