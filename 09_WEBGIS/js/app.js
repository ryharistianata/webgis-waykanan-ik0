/* WebGIS Kerawanan Kebakaran Lahan Kabupaten Way Kanan (Kelompok IK-07) */
(function () {
  "use strict";

  const JENKS_COLORS = ["#ffffb2", "#fecc5c", "#fd8d3c", "#f03b20", "#bd0026"];
  const P4_COLORS = {
    Rendah: "#fef0d9",
    Sedang: "#fd8d3c",
    Tinggi: "#b30000",
  };
  const P2_LAND_COLORS = {
    "lahan sekitar permukiman": "#e31a1c",
    "kebun milik warga": "#ff7f00",
  };
  const P2_SIM_COLORS = {
    "lahan kosong": "#eab308",
    "semak belukar pinggir jalan": "#0d9488",
  };
  const P2_LC_PROFILES = {
    cropland: { label: "Tree cover + Sekunder Cropland", color: "#f3d1fa" },
    grassland: { label: "Tree cover + Sekunder Grassland", color: "#fef3a3" },
    built_up: { label: "Tree cover + Sekunder Built-up", color: "#f9c2c2" },
    default: { label: "Tree cover Dominan", color: "#ccebc5" },
  };
  const DEMO_MONTH = "2026-11";
  const EXAMPLE_2026_11 = {
    "Bahuga": { hotspot: 2, kejadian: 0 },
    "Banjit": { hotspot: 1, kejadian: 0 },
    "Baradatu": { hotspot: 1, kejadian: 0 },
    "Blambangan Umpu": { hotspot: 14, kejadian: 1 },
    "Buay Bahuga": { hotspot: 1, kejadian: 0 },
    "Bumi Agung": { hotspot: 0, kejadian: 0 },
    "Gunung Labuhan": { hotspot: 1, kejadian: 0 },
    "Kasui": { hotspot: 1, kejadian: 0 },
    "Negara Batin": { hotspot: 15, kejadian: 1 },
    "Negeri Agung": { hotspot: 6, kejadian: 0 },
    "Negeri Besar": { hotspot: 12, kejadian: 0 },
    "Pakuan Ratu": { hotspot: 20, kejadian: 0 },
    "Rebang Tangkas": { hotspot: 0, kejadian: 0 },
    "Umpu Semenguk": { hotspot: 4, kejadian: 0 },
    "Way Tuba": { hotspot: 8, kejadian: 0 },
  };

  const state = {
    mode: "P5",
    months: [],
    activeMonthIdx: 8, // 2026-09 (peak)
    selectedKec: "__ALL__",
    playTimer: null,
    demoActive: false,
    demoRows: {}, // kecamatan -> { hotspot, kejadian, catatan }
    data: null,
    layers: {},
    map: null,
    kecLabels: null,
  };

  async function loadResource(filename) {
    if (window.location.protocol !== "file:") {
      try {
        const res = await fetch(`data/${filename}`);
        if (res.ok) return await res.json();
      } catch (_err) {
        // Fallback to bundled JS
      }
    }
    if (window.WEBGIS_BUNDLE && window.WEBGIS_BUNDLE[filename]) {
      return JSON.parse(JSON.stringify(window.WEBGIS_BUNDLE[filename]));
    }
    throw new Error(`Gagal memuat data/${filename}`);
  }

  function classifyJenks(val, breaks) {
    const nCls = breaks.length - 1;
    for (let i = 0; i < nCls; i++) {
      if (val <= breaks[i + 1]) return i + 1;
    }
    return nCls;
  }

  function getLandcoverProfile(kecName) {
    const lc = state.data && state.data.meta && state.data.meta.landcover_by_kec
      ? state.data.meta.landcover_by_kec[kecName]
      : null;
    if (!lc) return { key: "default", pct: 0, ...P2_LC_PROFILES.default, lc: null };
    const candidates = [
      { key: "cropland", pct: Number(lc.cropland || 0) },
      { key: "grassland", pct: Number(lc.grassland || 0) },
      { key: "built_up", pct: Number(lc.built_up || 0) },
    ].sort((a, b) => b.pct - a.pct);
    const topSec = candidates[0];
    if (!topSec || topSec.pct <= 0) {
      return { key: "default", pct: 0, ...P2_LC_PROFILES.default, lc };
    }
    return { key: topSec.key, pct: topSec.pct, ...(P2_LC_PROFILES[topSec.key] || P2_LC_PROFILES.default), lc };
  }

  function calcP3Radius(val, maxHot) {
    if (!val || val <= 0) return 0;
    return Math.max(4, Math.sqrt(val / Math.max(1, maxHot)) * 28);
  }

  function formatNumber(n, dec = 2) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return "-";
    return Number(n).toLocaleString("id-ID", {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec,
    });
  }

  function getActiveMonth() {
    return state.months[state.activeMonthIdx] || "2026-09";
  }

  function getAllMonthlyRecords() {
    const base = state.data.meta.monthly_records.slice();
    if (!state.demoActive) return base;

    const breaks = state.data.meta.jenks_global.breaks;
    const kecAreaMap = {};
    const kecPcodeMap = {};
    state.data.kecAnalisis.features.forEach((f) => {
      kecAreaMap[f.properties.kecamatan] = Number(f.properties.area_km2);
      kecPcodeMap[f.properties.kecamatan] = f.properties.adm3_pcode;
    });

    Object.keys(state.demoRows)
      .sort()
      .forEach((kec) => {
        const row = state.demoRows[kec];
        const area = kecAreaMap[kec] || 1;
        const dens = (Number(row.hotspot) / area) * 100.0;
        base.push({
          kecamatan: kec,
          adm3_pcode: kecPcodeMap[kec] || "",
          bulan: DEMO_MONTH,
          area_km2: area,
          jumlah_hotspot_nh: Number(row.hotspot),
          kejadian_kebakaran: Number(row.kejadian || 0),
          kerapatan_100km2_nh: Number(dens.toFixed(4)),
          jenks_kelas: classifyJenks(dens, breaks),
          hujan_mean_mm: null,
          is_demo: true,
        });
      });
    return base;
  }

  function computeEffectiveP4() {
    const features = state.data.kecAnalisis.features.map((f) => {
      const p = Object.assign({}, f.properties);
      if (state.demoActive && state.demoRows[p.kecamatan]) {
        const d = state.demoRows[p.kecamatan];
        p.hotspot_nh_eff = Number(p.hotspot_nh) + Number(d.hotspot || 0);
        p.kejadian_eff = Number(p.kejadian_observasi_2026) + Number(d.kejadian || 0);
        p.kerapatan_eff = (p.hotspot_nh_eff / Number(p.area_km2)) * 100.0;
      } else {
        p.hotspot_nh_eff = Number(p.hotspot_nh);
        p.kejadian_eff = Number(p.kejadian_observasi_2026);
        p.kerapatan_eff = Number(p.kerapatan_total_100km2);
      }
      return { feature: f, props: p };
    });

    if (state.demoActive) {
      const vals = features.map((x) => x.props.kerapatan_eff);
      const vmin = Math.min(...vals);
      const vmax = Math.max(...vals);
      const span = vmax - vmin;
      const w = state.data.meta.p4_meta.weights_used;
      const th = state.data.meta.p4_meta.manual_thresholds;
      features.forEach((x) => {
        const p = x.props;
        const normHot = span > 0 ? (p.kerapatan_eff - vmin) / span : 0;
        p.norm_hotspot_eff = Number(normHot.toFixed(6));
        const score =
          w.hotspot_density * normHot +
          w.dry_rainfall_deficit * Number(p.norm_hujan_kering) +
          w.flammable_landcover * Number(p.norm_tutupan) +
          w.road_proximity_exposure * Number(p.norm_jalan) +
          w.settlement_proximity_exposure * Number(p.norm_permukiman);
        p.skor_eff = Number(score.toFixed(4));
        if (p.skor_eff <= th.rendah_max) {
          p.kelas_eff = "Rendah";
        } else if (p.skor_eff <= th.sedang_max) {
          p.kelas_eff = "Sedang";
        } else {
          p.kelas_eff = "Tinggi";
        }
      });
    } else {
      features.forEach((x) => {
        const p = x.props;
        p.norm_hotspot_eff = Number(p.norm_hotspot);
        p.skor_eff = Number(p.skor_kerawanan);
        p.kelas_eff = p.kelas_kerawanan;
      });
    }

    const mapByKec = {};
    features.forEach((x) => {
      mapByKec[x.props.kecamatan] = x.props;
    });
    return mapByKec;
  }

  function initMap() {
    const map = L.map("map", {
      zoomControl: true,
      preferCanvas: true,
    }).setView([-4.55, 104.65], 10);

    const osm = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);

    const carto = L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png", {
      maxZoom: 18,
      attribution: "&copy; OpenStreetMap &copy; CARTO",
    });

    const esri = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 18,
      attribution: "Tiles &copy; Esri",
    });

    const blankOffline = L.layerGroup();

    L.control.layers(
      {
        "OpenStreetMap": osm,
        "CartoDB Positron": carto,
        "Citra Satelit (Esri)": esri,
        "Polos (Mode Offline)": blankOffline,
      },
      {},
      { position: "topright" }
    ).addTo(map);

    L.control.scale({ imperial: false, metric: true, position: "bottomleft" }).addTo(map);

    state.map = map;
  }

  function buildStaticLayers() {
    const map = state.map;

    // 1. Roads
    state.layers.roads = L.geoJSON(state.data.roads, {
      style: { color: "#785a3c", weight: 1.5, opacity: 0.75 },
      interactive: false,
    }).addTo(map);

    // 2. FIRMS Points
    state.layers.firms = L.layerGroup();

    // 3. Digitasi Observasi 2026 (pewarnaan kualitatif jenis_lahan sesuai P2)
    state.layers.obs = L.geoJSON(state.data.obs2026, {
      pointToLayer: (f, latlng) => {
        const jenis = (f.properties.jenis_lahan || "").toLowerCase();
        const col = P2_LAND_COLORS[jenis] || "#dc2626";
        return L.circleMarker(latlng, {
          radius: 7.5,
          fillColor: col,
          color: "#ffffff",
          weight: 2,
          fillOpacity: 0.95,
        });
      },
      onEachFeature: (f, layer) => {
        const p = f.properties;
        layer.bindPopup(
          `<div><span class="badge-obs">OBSERVASI BERITA 2026</span><br>
          <b>ID ${p.id}: ${p.lokasi}</b><br>
          Kecamatan (BIG 2026): <b>${p.kecamatan_admin || p.kecamatan}</b><br>
          Tanggal: ${p.tanggal}<br>
          Jenis Lahan: <b>${p.jenis_lahan}</b><br>
          Luas Perkiraan: ${p.luas_ha_perkiraan ?? "-"} ha<br>
          <small>${p.status_koordinat}</small><br>
          <a href="${p.sumber_url}" target="_blank" rel="noopener">Sumber Berita</a></div>`
        );
      },
    }).addTo(map);

    // 4. Digitasi Simulasi 2026 (wajib berlabel SIMULASI, dibedakan warna per jenis_lahan)
    state.layers.sim = L.geoJSON(state.data.sim2026, {
      pointToLayer: (f, latlng) => {
        const jenis = (f.properties.jenis_lahan || "").toLowerCase();
        const col = P2_SIM_COLORS[jenis] || "#f59e0b";
        return L.circleMarker(latlng, {
          radius: 7,
          fillColor: col,
          color: "#1e293b",
          weight: 2,
          dashArray: "3,3",
          fillOpacity: 0.92,
        });
      },
      onEachFeature: (f, layer) => {
        const p = f.properties;
        layer.bindPopup(
          `<div><span class="badge-sim">SIMULASI (BUKAN OBSERVASI LAPANGAN)</span><br>
          <b>ID ${p.id}: ${p.lokasi}</b><br>
          Kecamatan: <b>${p.kecamatan_admin || p.kecamatan}</b><br>
          Tanggal: ${p.tanggal}<br>
          Jenis Lahan: <b>${p.jenis_lahan}</b><br>
          <small>${p.status_koordinat}</small></div>`
        );
      },
    });

    // 4b. Demo 2026-11 kejadian markers
    state.layers.demoKejadian = L.layerGroup().addTo(map);

    // 5. Labels on centroids
    state.kecLabels = L.layerGroup();
    state.data.centroids.features.forEach((f) => {
      const [lng, lat] = f.geometry.coordinates;
      const kec = f.properties.kecamatan;
      L.marker([lat, lng], { interactive: false, opacity: 0 })
        .bindTooltip(kec, { permanent: true, direction: "center", className: "kec-label" })
        .addTo(state.kecLabels);
    });
    state.kecLabels.addTo(map);

    // 6. Main thematic polygon & P3 proportional layers
    state.layers.thematic = L.layerGroup().addTo(map);
    state.layers.p3Circles = L.layerGroup();

    const bounds = L.geoJSON(state.data.kecAnalisis).getBounds();
    map.fitBounds(bounds, { padding: [20, 20] });
  }

  function renderFirmsLayer() {
    const grp = state.layers.firms;
    grp.clearLayers();
    if (!document.getElementById("chkFirms").checked) {
      if (state.map.hasLayer(grp)) state.map.removeLayer(grp);
      document.getElementById("firmsFilterNote").textContent = "";
      return;
    }

    const activeMonth = getActiveMonth();
    if (state.mode === "P5" && activeMonth === DEMO_MONTH) {
      document.getElementById("firmsFilterNote").textContent = `(${DEMO_MONTH} Demo: 0 titik observasi)`;
      if (state.map.hasLayer(grp)) state.map.removeLayer(grp);
      return;
    }

    const filterByMonth = state.mode === "P5";
    let pts = state.data.firms.features;
    if (filterByMonth) {
      pts = pts.filter((f) => f.properties.bulan === activeMonth);
      document.getElementById("firmsFilterNote").textContent = `(${activeMonth}: ${pts.length})`;
    } else {
      document.getElementById("firmsFilterNote").textContent = `(Total Jan-Okt: ${pts.length})`;
    }

    pts.forEach((f) => {
      const [lng, lat] = f.geometry.coordinates;
      const p = f.properties;
      const isNrt = p.source_dataset === "NRT";
      const m = L.circleMarker([lat, lng], {
        radius: 3.5,
        fillColor: isNrt ? "#fb923c" : "#ef4444",
        color: "#7f1d1d",
        weight: 0.7,
        fillOpacity: 0.8,
      });
      m.bindPopup(
        `<b>Titik Panas FIRMS (${p.source_dataset}${isNrt ? " - Provisional" : ""})</b><br>
        Kecamatan: ${p.kecamatan}<br>
        Tanggal: ${p.acq_date} | Confidence: <b>${p.confidence}</b><br>
        Brightness: ${p.brightness} K | FRP: ${p.frp} MW`
      );
      grp.addLayer(m);
    });

    if (!state.map.hasLayer(grp)) grp.addTo(state.map);
  }

  function renderDemoKejadianLayer() {
    const grp = state.layers.demoKejadian;
    if (!grp) return;
    grp.clearLayers();
    if (!state.demoActive) return;

    state.data.centroids.features.forEach((f) => {
      const kec = f.properties.kecamatan;
      const d = state.demoRows[kec];
      if (!d || Number(d.kejadian || 0) <= 0) return;
      const [lng, lat] = f.geometry.coordinates;
      const m = L.circleMarker([lat + 0.012, lng + 0.012], {
        radius: 8,
        fillColor: "#f59e0b",
        color: "#7f1d1d",
        weight: 2.2,
        dashArray: "4,3",
        fillOpacity: 0.95,
      });
      m.bindTooltip(`DEMO 2026-11: ${kec} (+${d.kejadian} kejadian)`, { direction: "top" });
      m.bindPopup(
        `<div><span class="badge-sim">SIMULASI DEMO 2026-11</span><br>
        <b>Kec. ${kec}</b><br>
        Kejadian Kebakaran Demo: <b>${d.kejadian} kejadian</b><br>
        Hotspot Demo 2026-11: <b>${d.hotspot} titik</b></div>`
      );
      grp.addLayer(m);
    });
  }

  function showDetailDrawer(kecName) {
    const drawer = document.getElementById("detailDrawer");
    const p4Map = computeEffectiveP4();
    const p = p4Map[kecName];
    if (!p) return;

    const records = getAllMonthlyRecords().filter((r) => r.kecamatan === kecName);
    const activeMonth = getActiveMonth();
    const curRec = records.find((r) => r.bulan === activeMonth);
    const lcProf = getLandcoverProfile(kecName);
    const lc = lcProf.lc;
    const demoRow = state.demoActive ? state.demoRows[kecName] : null;

    document.getElementById("detailTitle").textContent = `Kec. ${kecName} (${p.adm3_pcode})`;
    const simBadge = state.demoActive ? `<span class="badge-sim">MODE DEMO 2026-11</span>` : "";
    const lcText = lc
      ? `Tree ${formatNumber(lc.tree_cover, 1)}%, Crop ${formatNumber(lc.cropland, 1)}%, Grass ${formatNumber(lc.grassland, 1)}%, Built ${formatNumber(lc.built_up, 1)}%`
      : "-";
    document.getElementById("detailBody").innerHTML = `
      ${simBadge}
      <div class="detail-kv"><span>Luas Wilayah (BIG 2026)</span><b>${formatNumber(p.area_km2)} km&sup2;</b></div>
      <div class="detail-kv"><span>Hotspot ${activeMonth}</span><b>${curRec ? curRec.jumlah_hotspot_nh : 0} titik (${formatNumber(curRec ? curRec.kerapatan_100km2_nh : 0)} /100km&sup2;)</b></div>
      <div class="detail-kv"><span>Hujan CHIRPS ${activeMonth}</span><b>${curRec && curRec.hujan_mean_mm !== null ? formatNumber(curRec.hujan_mean_mm, 1) + " mm" : "Demo (N/A)"}</b></div>
      <div class="detail-kv"><span>Total Hotspot ${state.demoActive ? "(+ Demo)" : "(Jan–Okt, n/h)"}</span><b>${p.hotspot_nh_eff} titik</b></div>
      <div class="detail-kv"><span>Kejadian Kebakaran ${state.demoActive ? "(Obs + Demo)" : "(Obs 2026)"}</span><b>${p.kejadian_eff} titik${demoRow ? ` (+${demoRow.kejadian} demo)` : ""}</b></div>
      <div class="detail-kv"><span>Rata-rata Hujan Kemarau</span><b>${formatNumber(p.hujan_rata_kemarau_mm, 1)} mm</b></div>
      <div class="detail-kv"><span>Profil Tutupan Lahan</span><b>${lcProf.label}</b></div>
      <div class="detail-kv"><span>Komposisi WorldCover</span><b>${lcText}</b></div>
      <div class="detail-kv"><span>Indeks Tutupan Rawan</span><b>${p.indeks_tutupan_rawan}</b></div>
      <div class="detail-kv"><span>Kepadatan Jalan OSM</span><b>${formatNumber(p.kepadatan_jalan_km2)} km/km&sup2;</b></div>
      <div class="detail-kv"><span>Permukiman OSM</span><b>${formatNumber(p.persen_permukiman, 3)}%</b></div>
      <div class="detail-kv"><span>Skor Kerawanan (P4)</span><b>${formatNumber(p.skor_eff, 4)} (${p.kelas_eff})</b></div>
      ${state.demoActive ? `<div class="detail-kv"><span>Skor Sebelum Demo</span><span>${formatNumber(p.skor_kerawanan, 4)} (${p.kelas_kerawanan})</span></div>` : ""}
    `;
    drawer.classList.remove("hidden");
  }

  function renderMapTheme() {
    const thematic = state.layers.thematic;
    const p3Circles = state.layers.p3Circles;
    thematic.clearLayers();
    p3Circles.clearLayers();

    const mode = state.mode;
    const activeMonth = getActiveMonth();
    const allMonthly = getAllMonthlyRecords();
    const breaks = state.data.meta.jenks_global.breaks;
    const p4Map = computeEffectiveP4();

    const monthlyByKec = {};
    allMonthly
      .filter((r) => r.bulan === activeMonth)
      .forEach((r) => {
        monthlyByKec[r.kecamatan] = r;
      });

    const selected = state.selectedKec;

    const polyLayer = L.geoJSON(state.data.kecAnalisis, {
      style: (f) => {
        const kec = f.properties.kecamatan;
        const isSel = selected === "__ALL__" || selected === kec;
        let fillColor = "#f5f1e6";
        let fillOpacity = isSel ? 0.78 : 0.25;

        if (mode === "P1") {
          fillColor = selected === kec ? "#fde68a" : "#f5f1e6";
          fillOpacity = isSel ? 0.65 : 0.3;
        } else if (mode === "P2") {
          const prof = getLandcoverProfile(kec);
          fillColor = prof.color;
          fillOpacity = isSel ? 0.72 : 0.25;
        } else if (mode === "P3") {
          fillColor = selected === kec ? "#fde68a" : "#f4f3ef";
          fillOpacity = isSel ? 0.6 : 0.25;
        } else if (mode === "P4") {
          const cls = p4Map[kec].kelas_eff;
          fillColor = P4_COLORS[cls] || "#fef0d9";
        } else if (mode === "P5") {
          const rec = monthlyByKec[kec];
          const clsId = rec ? rec.jenks_kelas : 1;
          fillColor = JENKS_COLORS[Math.max(0, Math.min(4, clsId - 1))];
        }

        return {
          color: selected === kec ? "#0f172a" : "#475569",
          weight: selected === kec ? 2.5 : 1.1,
          fillColor,
          fillOpacity,
        };
      },
      onEachFeature: (f, layer) => {
        const kec = f.properties.kecamatan;
        const p = p4Map[kec];
        let tip = `Kec. ${kec}`;
        if (mode === "P1") {
          tip = `<b>Kec. ${kec}</b><br>Luas: ${formatNumber(p.area_km2, 1)} km&sup2;`;
        } else if (mode === "P2") {
          tip = `<b>Kec. ${kec}</b><br>${getLandcoverProfile(kec).label}`;
        } else if (mode === "P3") {
          tip = `<b>Kec. ${kec}</b><br>${p.hotspot_nh_eff} hotspot`;
        } else if (mode === "P4") {
          tip = `<b>Kec. ${kec}</b><br>${p.kelas_eff} (Skor ${formatNumber(p.skor_eff, 4)})`;
        } else if (mode === "P5") {
          const rec = monthlyByKec[kec];
          tip = `<b>Kec. ${kec}</b> (${activeMonth})<br>${formatNumber(rec ? rec.kerapatan_100km2_nh : 0, 2)} /100 km&sup2; (Kelas ${rec ? rec.jenks_kelas : 1})`;
        }
        layer.bindTooltip(tip, { sticky: true, direction: "auto" });
        layer.on("click", () => {
          document.getElementById("kecSelect").value = kec;
          state.selectedKec = kec;
          showDetailDrawer(kec);
          updateDashboard();
        });
      },
    });
    thematic.addLayer(polyLayer);

    if (mode === "P3") {
      const maxHot = Math.max(
        1,
        ...Object.values(p4Map).map((p) => p.hotspot_nh_eff)
      );
      state.data.centroids.features.forEach((f) => {
        const [lng, lat] = f.geometry.coordinates;
        const kec = f.properties.kecamatan;
        const p = p4Map[kec];
        const val = p.hotspot_nh_eff;
        const radius = calcP3Radius(val, maxHot);
        if (radius <= 0) return;
        const isSel = selected === "__ALL__" || selected === kec;
        const circle = L.circleMarker([lat, lng], {
          radius,
          fillColor: "#d7301f",
          color: "#7f0000",
          weight: isSel ? 1.5 : 1,
          opacity: isSel ? 1 : 0.35,
          fillOpacity: isSel ? 0.78 : 0.22,
        });
        circle.bindTooltip(`${kec}: ${val} hotspot`, { direction: "top" });
        circle.on("click", () => {
          document.getElementById("kecSelect").value = kec;
          state.selectedKec = kec;
          showDetailDrawer(kec);
          updateDashboard();
        });
        p3Circles.addLayer(circle);
      });
      if (!state.map.hasLayer(p3Circles)) p3Circles.addTo(state.map);
    } else if (state.map.hasLayer(p3Circles)) {
      state.map.removeLayer(p3Circles);
    }

    renderDemoKejadianLayer();
    renderFirmsLayer();
    renderLegend(p4Map);
  }

  function renderLegend(p4MapArg) {
    const title = document.getElementById("legendTitle");
    const sub = document.getElementById("legendSub");
    const items = document.getElementById("legendItems");
    const foot = document.getElementById("legendFoot");
    const mode = state.mode;
    const activeMonth = getActiveMonth();
    const isDemoMonth = activeMonth === DEMO_MONTH;
    const p4Map = p4MapArg || computeEffectiveP4();

    if (mode === "P5") {
      const jenks = state.data.meta.jenks_global;
      title.textContent = `P5: Kerapatan Titik Panas (${activeMonth})`;
      sub.textContent = isDemoMonth
        ? "SIMULASI DEMO 2026-11 (Jenks Global 5 Kelas)"
        : `Global Fisher-Jenks 5 Kelas (GVF = ${jenks.gvf})`;
      items.innerHTML = jenks.class_labels
        .map((c, i) => {
          const lo = formatNumber(c.min, 2);
          const hi = formatNumber(c.max, 2);
          const lbl = i === 0 ? `${lo} &ndash; ${hi}` : i === 4 && isDemoMonth ? `&gt; ${lo} (maks ${hi}+)` : `&gt; ${lo} &ndash; ${hi}`;
          return `
          <div class="legend-row">
            <span class="legend-swatch" style="background:${JENKS_COLORS[i]}"></span>
            <span>Kelas ${c.kelas}: ${lbl} /100 km&sup2;</span>
          </div>`;
        })
        .join("");
      foot.textContent = isDemoMonth
        ? "Sumber: SIMULASI DEMO 2026-11 (batas Jenks global Jan–Okt 2026)."
        : "Sumber: NASA FIRMS J1 VIIRS (n/h) & BIG 2026 (15 kec).";
    } else if (mode === "P4") {
      title.textContent = "P4: Kelas Kerawanan Kebakaran";
      sub.textContent = state.demoActive
        ? "Simulasi Skor Berbobot + Demo 2026-11"
        : "Klasifikasi Manual 3 Kelas (Bobot Disetujui Dosen)";
      items.innerHTML = [
        ["Rendah (&le; 0,3333)", P4_COLORS.Rendah],
        ["Sedang (0,3334 &ndash; 0,6667)", P4_COLORS.Sedang],
        ["Tinggi (&gt; 0,6667)", P4_COLORS.Tinggi],
      ]
        .map(
          ([lbl, col]) => `
          <div class="legend-row">
            <span class="legend-swatch" style="background:${col}"></span>
            <span>${lbl}</span>
          </div>`
        )
        .join("");
      foot.textContent = "Bobot: FIRMS 0.35, CHIRPS 0.25, WorldCover 0.20, Jalan 0.10, Permukiman 0.10.";
    } else if (mode === "P3") {
      const maxHot = Math.max(1, ...Object.values(p4Map).map((p) => p.hotspot_nh_eff));
      const refs = [
        { label: "10 titik", val: 10 },
        { label: "100 titik", val: 100 },
        { label: `${maxHot} titik (Maks)`, val: maxHot },
      ];
      title.textContent = "P3: Jumlah Titik Panas (Proporsional)";
      sub.textContent = state.demoActive
        ? "Simbol Proporsional Tanpa Kelas (+ Demo 2026-11)"
        : "Simbol Proporsional Tanpa Kelas (Centroid)";
      items.innerHTML = refs
        .map((r) => {
          const d = Math.max(6, Math.round(calcP3Radius(r.val, maxHot) * 2));
          return `<div class="legend-row"><span class="legend-circle-wrap"><span class="legend-circle" style="width:${d}px;height:${d}px"></span></span><span>${r.label}</span></div>`;
        })
        .join("");
      foot.textContent = state.demoActive
        ? "Sumber: NASA FIRMS J1 VIIRS (Jan–Okt 2026) + SIMULASI DEMO 2026-11."
        : "Sumber: NASA FIRMS J1 VIIRS (n/h), Jan–Okt 2026.";
    } else if (mode === "P2") {
      title.textContent = "P2: Jenis Lahan pada Titik Kejadian";
      sub.textContent = "Tematik Kualitatif (Unique Values) + Profil WorldCover";
      items.innerHTML = `
        <div class="legend-row"><span class="legend-circle" style="width:12px;height:12px;background:#e31a1c;border-color:#fff"></span><span>Obs: Lahan sekitar permukiman (ID 2)</span></div>
        <div class="legend-row"><span class="legend-circle" style="width:12px;height:12px;background:#ff7f00;border-color:#fff"></span><span>Obs: Kebun milik warga (ID 4)</span></div>
        <div class="legend-row"><span class="legend-circle" style="width:12px;height:12px;background:#eab308;border-color:#1e293b;border-style:dashed"></span><span>SIMULASI: Lahan kosong (ID 3)</span></div>
        <div class="legend-row"><span class="legend-circle" style="width:12px;height:12px;background:#0d9488;border-color:#1e293b;border-style:dashed"></span><span>SIMULASI: Semak belukar jalan (ID 5)</span></div>
        <div class="legend-row"><span class="legend-swatch" style="background:${P2_LC_PROFILES.cropland.color}"></span><span>Latar: Tree cover + Cropland</span></div>
        <div class="legend-row"><span class="legend-swatch" style="background:${P2_LC_PROFILES.grassland.color}"></span><span>Latar: Tree cover + Grassland</span></div>
        <div class="legend-row"><span class="legend-swatch" style="background:${P2_LC_PROFILES.built_up.color}"></span><span>Latar: Tree cover + Built-up</span></div>
      `;
      foot.textContent = "Sumber: Digitasi berita 2026 (terpisah dari simulasi/eksklusi) & ESA WorldCover 2021.";
    } else {
      title.textContent = "P1: Lokasi & Administrasi";
      sub.textContent = "15 Kecamatan Kab. Way Kanan (BIG 2026)";
      items.innerHTML = `
        <div class="legend-row"><span class="legend-swatch" style="background:#f5f1e6"></span><span>Batas Kecamatan (BIG 2026)</span></div>
        <div class="legend-row"><span class="legend-swatch" style="background:#785a3c;height:3px"></span><span>Jalan Utama (OSM)</span></div>
        <div class="legend-row"><span class="legend-circle" style="width:11px;height:11px;background:#dc2626;border-color:#fff"></span><span>Observasi Kebakaran 2026</span></div>
        <div class="legend-row"><span class="legend-circle" style="width:11px;height:11px;background:#eab308;border-color:#1e293b;border-style:dashed"></span><span>Titik SIMULASI (Terpisah)</span></div>
      `;
      foot.textContent = "Sistem Referensi Analisis: EPSG:32748 | Web: EPSG:4326.";
    }
  }

  function renderKPIs() {
    const activeMonth = getActiveMonth();
    const allMonthly = getAllMonthlyRecords();
    const sel = state.selectedKec;
    const p4Map = computeEffectiveP4();
    const selectedProps = sel === "__ALL__" ? Object.values(p4Map) : (p4Map[sel] ? [p4Map[sel]] : []);

    if (state.mode === "P5") {
      const monthRows = allMonthly.filter(
        (r) => r.bulan === activeMonth && (sel === "__ALL__" || r.kecamatan === sel)
      );
      const totalHot = monthRows.reduce((s, r) => s + Number(r.jumlah_hotspot_nh), 0);
      const rainRows = monthRows.filter((r) => r.hujan_mean_mm !== null);
      const avgRain =
        rainRows.length > 0
          ? rainRows.reduce((s, r) => s + Number(r.hujan_mean_mm), 0) / rainRows.length
          : null;

      document.getElementById("kpiHotspotLabel").textContent = `Hotspot ${activeMonth}`;
      document.getElementById("kpiHotspot").textContent = `${totalHot} titik`;
      document.getElementById("kpiRainLabel").textContent = "Hujan CHIRPS";
      document.getElementById("kpiRain").textContent =
        avgRain !== null ? `${formatNumber(avgRain, 1)} mm` : "Demo (N/A)";
      document.getElementById("kpiTopLabel").textContent = "Tertinggi (P5)";

      if (monthRows.length > 0) {
        const top = monthRows.slice().sort((a, b) => b.kerapatan_100km2_nh - a.kerapatan_100km2_nh)[0];
        document.getElementById("kpiTop").textContent = `${top.kecamatan} (${formatNumber(top.kerapatan_100km2_nh, 1)})`;
      } else {
        document.getElementById("kpiTop").textContent = "-";
      }
    } else {
      const totalHot = selectedProps.reduce((s, p) => s + Number(p.hotspot_nh_eff || 0), 0);
      const avgDryRain =
        selectedProps.length > 0
          ? selectedProps.reduce((s, p) => s + Number(p.hujan_rata_kemarau_mm || 0), 0) / selectedProps.length
          : null;

      document.getElementById("kpiHotspotLabel").textContent = state.demoActive ? "Total Hotspot (+Demo)" : "Total Hotspot (Jan–Okt)";
      document.getElementById("kpiHotspot").textContent = `${totalHot} titik`;
      document.getElementById("kpiRainLabel").textContent = "Rata Hujan Kemarau";
      document.getElementById("kpiRain").textContent =
        avgDryRain !== null ? `${formatNumber(avgDryRain, 1)} mm` : "-";

      if (state.mode === "P4") {
        document.getElementById("kpiTopLabel").textContent = sel === "__ALL__" ? "Skor Tertinggi (P4)" : "Skor Wilayah (P4)";
        const top = selectedProps.slice().sort((a, b) => b.skor_eff - a.skor_eff)[0];
        document.getElementById("kpiTop").textContent = top ? `${top.kecamatan} (${formatNumber(top.skor_eff, 2)})` : "-";
      } else {
        document.getElementById("kpiTopLabel").textContent = sel === "__ALL__" ? "Hotspot Tertinggi" : "Total Kejadian";
        const top = selectedProps.slice().sort((a, b) => b.hotspot_nh_eff - a.hotspot_nh_eff)[0];
        document.getElementById("kpiTop").textContent =
          sel === "__ALL__"
            ? (top ? `${top.kecamatan} (${top.hotspot_nh_eff})` : "-")
            : (top ? `${top.kejadian_eff} titik` : "-");
      }
    }

    const highLabelEl = document.getElementById("kpiHighLabel");
    if (sel === "__ALL__") {
      const highCount = Object.values(p4Map).filter((p) => p.kelas_eff === "Tinggi").length;
      if (highLabelEl) highLabelEl.textContent = "Kelas Tinggi (P4)";
      document.getElementById("kpiHighCount").textContent = `${highCount} / ${Object.keys(p4Map).length} kec`;
    } else {
      const p = p4Map[sel];
      if (highLabelEl) highLabelEl.textContent = "Status Kerawanan (P4)";
      document.getElementById("kpiHighCount").textContent = p ? `${p.kelas_eff} (${formatNumber(p.skor_eff, 2)})` : "-";
    }
  }

  function renderTrendChart() {
    const container = document.getElementById("trendChart");
    const allMonthly = getAllMonthlyRecords();
    const sel = state.selectedKec;
    const months = state.months;

    const series = months.map((m) => {
      const rows = allMonthly.filter((r) => r.bulan === m && (sel === "__ALL__" || r.kecamatan === sel));
      const hot = rows.reduce((s, r) => s + Number(r.jumlah_hotspot_nh), 0);
      const rRows = rows.filter((r) => r.hujan_mean_mm !== null);
      const rain = rRows.length > 0 ? rRows.reduce((s, r) => s + Number(r.hujan_mean_mm), 0) / rRows.length : null;
      return { m, hot, rain, isDemo: m === DEMO_MONTH };
    });

    const W = 320;
    const H = 140;
    const padL = 28;
    const padR = 28;
    const padT = 14;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const maxHot = Math.max(10, ...series.map((d) => d.hot));
    const maxRain = Math.max(50, ...series.map((d) => d.rain || 0));
    const stepX = plotW / Math.max(1, series.length);
    const barW = Math.max(8, stepX * 0.56);

    const activeIdx = state.activeMonthIdx;
    const bars = series
      .map((d, i) => {
        const x = padL + i * stepX + (stepX - barW) / 2;
        const bh = (d.hot / maxHot) * plotH;
        const y = padT + plotH - bh;
        const fill = d.isDemo ? "#f59e0b" : i === activeIdx ? "#b91c1c" : "#fca5a5";
        const stroke = i === activeIdx ? "#7f1d1d" : "none";
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="1.2" rx="2">
          <title>${d.m}: ${d.hot} hotspot${d.rain !== null ? `, Hujan ${d.rain.toFixed(1)} mm` : " (DEMO)"}</title>
        </rect>`;
      })
      .join("");

    const rainPts = series
      .map((d, i) => {
        if (d.rain === null) return null;
        const cx = padL + i * stepX + stepX / 2;
        const cy = padT + plotH - (d.rain / maxRain) * plotH;
        return { cx, cy, m: d.m, rain: d.rain };
      })
      .filter(Boolean);

    const rainPath =
      rainPts.length > 1
        ? `<polyline fill="none" stroke="#0284c7" stroke-width="2" points="${rainPts
            .map((p) => `${p.cx.toFixed(1)},${p.cy.toFixed(1)}`)
            .join(" ")}" />`
        : "";
    const rainDots = rainPts
      .map(
        (p) =>
          `<circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="2.6" fill="#0284c7"><title>${p.m}: ${p.rain.toFixed(1)} mm</title></circle>`
      )
      .join("");

    const labels = series
      .map((d, i) => {
        const cx = padL + i * stepX + stepX / 2;
        return `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="8.5" fill="${
          i === activeIdx ? "#b91c1c" : "#64748b"
        }" font-weight="${i === activeIdx ? "700" : "400"}">${d.m.slice(5)}</text>`;
      })
      .join("");

    container.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="100%">
        <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#cbd5e1" stroke-width="1" />
        <text x="2" y="${padT + 6}" font-size="8" fill="#b91c1c">${maxHot}</text>
        <text x="${W - 2}" y="${padT + 6}" text-anchor="end" font-size="8" fill="#0284c7">${Math.round(maxRain)}</text>
        ${bars}
        ${rainPath}
        ${rainDots}
        ${labels}
      </svg>
    `;
  }

  function syncTimelineUI() {
    const slider = document.getElementById("monthSlider");
    slider.max = String(state.months.length - 1);
    slider.value = String(state.activeMonthIdx);

    const m = getActiveMonth();
    const pill = document.getElementById("activeMonthLabel");
    pill.textContent = m === DEMO_MONTH ? `${m} (DEMO)` : m;
    pill.classList.toggle("is-demo", m === DEMO_MONTH);

    const ticks = document.getElementById("monthTicks");
    ticks.innerHTML = state.months
      .map((x) => `<span>${x.slice(5)}${x === DEMO_MONTH ? "*" : ""}</span>`)
      .join("");

    const badge = document.getElementById("demoStatusBadge");
    if (state.demoActive) {
      const sumHot = Object.values(state.demoRows).reduce((s, r) => s + Number(r.hotspot || 0), 0);
      const sumKej = Object.values(state.demoRows).reduce((s, r) => s + Number(r.kejadian || 0), 0);
      badge.textContent = `SIMULASI DEMO 2026-11 (+${sumHot} hotspot, +${sumKej} kejadian)`;
      badge.className = "status-pill status-demo";
    } else {
      badge.textContent = "DATA OBSERVASI (10 BULAN)";
      badge.className = "status-pill status-observed";
    }

    document.getElementById("timelinePanel").style.opacity = state.mode === "P5" ? "1" : "0.72";
  }

  function updateDashboard() {
    syncTimelineUI();
    renderMapTheme();
    renderKPIs();
    renderTrendChart();
  }

  function populateKecSelect() {
    const sel = document.getElementById("kecSelect");
    const kecs = state.data.kecAnalisis.features.map((f) => f.properties.kecamatan).sort();
    kecs.forEach((k) => {
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = k;
      sel.appendChild(opt);
    });
  }

  function renderDemoTable() {
    const tbody = document.getElementById("demoTableBody");
    const feats = state.data.kecAnalisis.features.slice().sort((a, b) =>
      a.properties.kecamatan.localeCompare(b.properties.kecamatan)
    );
    tbody.innerHTML = feats
      .map((f) => {
        const kec = f.properties.kecamatan;
        const area = Number(f.properties.area_km2);
        const cur = state.demoRows[kec] || { hotspot: 0, kejadian: 0 };
        const dens = ((Number(cur.hotspot) / area) * 100).toFixed(2);
        return `<tr data-kec="${kec}">
          <td><b>${kec}</b></td>
          <td>${formatNumber(area, 2)}</td>
          <td><input type="number" min="0" step="1" class="demo-input-num js-hot" value="${cur.hotspot}" /></td>
          <td><input type="number" min="0" step="1" class="demo-input-num js-kej" value="${cur.kejadian}" /></td>
          <td class="js-dens">${dens}</td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("tr").forEach((tr) => {
      const kec = tr.getAttribute("data-kec");
      const area = Number(
        state.data.kecAnalisis.features.find((f) => f.properties.kecamatan === kec).properties.area_km2
      );
      const hotInput = tr.querySelector(".js-hot");
      const densCell = tr.querySelector(".js-dens");
      hotInput.addEventListener("input", () => {
        const v = Math.max(0, Number(hotInput.value || 0));
        densCell.textContent = ((v / area) * 100).toFixed(2);
      });
    });
  }

  function readDemoTableIntoState() {
    const next = {};
    document.querySelectorAll("#demoTableBody tr").forEach((tr) => {
      const kec = tr.getAttribute("data-kec");
      const hot = Math.max(0, Math.round(Number(tr.querySelector(".js-hot").value || 0)));
      const kej = Math.max(0, Math.round(Number(tr.querySelector(".js-kej").value || 0)));
      next[kec] = { hotspot: hot, kejadian: kej, catatan: "SIMULASI DEMO 2026-11" };
    });
    state.demoRows = next;
  }

  function applyDemoData(msg) {
    state.demoActive = true;
    if (!state.months.includes(DEMO_MONTH)) {
      state.months = state.data.meta.months.concat([DEMO_MONTH]);
    }
    state.activeMonthIdx = state.months.length - 1;
    const fb = document.getElementById("demoFeedback");
    fb.textContent = msg;
    fb.classList.remove("hidden");
    updateDashboard();
    if (state.selectedKec !== "__ALL__") showDetailDrawer(state.selectedKec);
  }

  function resetDemoData() {
    state.demoActive = false;
    state.demoRows = {};
    state.months = state.data.meta.months.slice();
    state.activeMonthIdx = Math.min(8, state.months.length - 1);
    document.getElementById("demoFeedback").classList.add("hidden");
    renderDemoTable();
    updateDashboard();
    if (state.selectedKec !== "__ALL__") showDetailDrawer(state.selectedKec);
  }

  function parseDemoCsv(text) {
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) throw new Error("CSV kosong atau tidak memiliki baris data.");
    const headers = lines[0].split(",").map((h) => h.replace(/^"|"$/g, "").trim().toLowerCase());
    const idxKec = headers.indexOf("kecamatan");
    const idxHot = headers.indexOf("jumlah_hotspot_nh");
    const idxKej = headers.indexOf("kejadian_kebakaran");
    if (idxKec === -1 || idxHot === -1) {
      throw new Error("Header CSV wajib memuat kolom: kecamatan, jumlah_hotspot_nh");
    }

    const canonicalByLower = {};
    const parsed = {};
    state.data.kecAnalisis.features.forEach((f) => {
      const k = f.properties.kecamatan;
      canonicalByLower[k.toLowerCase()] = k;
      parsed[k] = { hotspot: 0, kejadian: 0, catatan: "UPLOAD CSV DEMO 2026-11" };
    });

    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(",").map((c) => c.replace(/^"|"$/g, "").trim());
      const rawKec = cols[idxKec];
      if (!rawKec) continue;
      const matchedKec = canonicalByLower[rawKec.toLowerCase()] || rawKec;
      parsed[matchedKec] = {
        hotspot: Math.max(0, Math.round(Number(cols[idxHot] || 0))),
        kejadian: idxKej !== -1 ? Math.max(0, Math.round(Number(cols[idxKej] || 0))) : 0,
        catatan: "UPLOAD CSV DEMO 2026-11",
      };
    }
    return parsed;
  }

  function bindEvents() {
    // Mode buttons
    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".mode-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.mode = btn.getAttribute("data-mode");
        if (state.mode === "P2") {
          const chkObs = document.getElementById("chkObs");
          if (!chkObs.checked) {
            chkObs.checked = true;
            state.layers.obs.addTo(state.map);
          }
        }
        updateDashboard();
      });
    });

    function ensureP5ModeForTimeline() {
      if (state.mode !== "P5") {
        document.querySelectorAll(".mode-btn").forEach((b) => b.classList.remove("active"));
        const p5Btn = document.querySelector('.mode-btn[data-mode="P5"]');
        if (p5Btn) p5Btn.classList.add("active");
        state.mode = "P5";
      }
    }

    // Slider & timeline controls
    document.getElementById("monthSlider").addEventListener("input", (e) => {
      ensureP5ModeForTimeline();
      state.activeMonthIdx = Number(e.target.value);
      updateDashboard();
    });

    document.getElementById("btnPrevMonth").addEventListener("click", () => {
      ensureP5ModeForTimeline();
      state.activeMonthIdx = (state.activeMonthIdx - 1 + state.months.length) % state.months.length;
      updateDashboard();
    });

    document.getElementById("btnNextMonth").addEventListener("click", () => {
      ensureP5ModeForTimeline();
      state.activeMonthIdx = (state.activeMonthIdx + 1) % state.months.length;
      updateDashboard();
    });

    document.getElementById("btnPlayPause").addEventListener("click", (e) => {
      const btn = e.currentTarget;
      if (state.playTimer) {
        clearInterval(state.playTimer);
        state.playTimer = null;
        btn.textContent = "Putar";
      } else {
        if (state.mode !== "P5") {
          document.querySelector('.mode-btn[data-mode="P5"]').click();
        }
        btn.textContent = "Jeda";
        state.playTimer = setInterval(() => {
          state.activeMonthIdx = (state.activeMonthIdx + 1) % state.months.length;
          updateDashboard();
        }, 1100);
      }
    });

    // Kecamatan filter
    document.getElementById("kecSelect").addEventListener("change", (e) => {
      state.selectedKec = e.target.value;
      if (state.selectedKec === "__ALL__") {
        document.getElementById("detailDrawer").classList.add("hidden");
        state.map.fitBounds(L.geoJSON(state.data.kecAnalisis).getBounds(), { padding: [20, 20] });
      } else {
        const feat = state.data.kecAnalisis.features.find(
          (f) => f.properties.kecamatan === state.selectedKec
        );
        if (feat) {
          state.map.fitBounds(L.geoJSON(feat).getBounds(), { padding: [35, 35] });
          showDetailDrawer(state.selectedKec);
        }
      }
      updateDashboard();
    });

    document.getElementById("btnCloseDetail").addEventListener("click", () => {
      document.getElementById("detailDrawer").classList.add("hidden");
    });

    // Overlay layer checkboxes
    document.getElementById("chkLabels").addEventListener("change", (e) => {
      if (e.target.checked) state.kecLabels.addTo(state.map);
      else state.map.removeLayer(state.kecLabels);
    });
    document.getElementById("chkRoads").addEventListener("change", (e) => {
      if (e.target.checked) state.layers.roads.addTo(state.map);
      else state.map.removeLayer(state.layers.roads);
    });
    document.getElementById("chkFirms").addEventListener("change", renderFirmsLayer);
    document.getElementById("chkObs").addEventListener("change", (e) => {
      if (e.target.checked) state.layers.obs.addTo(state.map);
      else state.map.removeLayer(state.layers.obs);
    });
    document.getElementById("chkSim").addEventListener("change", (e) => {
      if (e.target.checked) state.layers.sim.addTo(state.map);
      else state.map.removeLayer(state.layers.sim);
    });

    // Demo Modal
    const modal = document.getElementById("demoModal");
    document.getElementById("btnOpenDemo").addEventListener("click", () => {
      renderDemoTable();
      modal.classList.remove("hidden");
    });
    document.getElementById("btnCloseDemo").addEventListener("click", () => {
      modal.classList.add("hidden");
    });

    document.getElementById("btnFillExample").addEventListener("click", () => {
      state.demoRows = JSON.parse(JSON.stringify(EXAMPLE_2026_11));
      renderDemoTable();
    });

    document.getElementById("btnApplyDemo").addEventListener("click", () => {
      readDemoTableIntoState();
      applyDemoData("Data SIMULASI DEMO 2026-11 berhasil diterapkan ke slider waktu P5, grafik tren, dan simulasi skor P4.");
      modal.classList.add("hidden");
    });

    document.getElementById("btnResetDemo").addEventListener("click", () => {
      resetDemoData();
    });

    document.getElementById("csvFileInput").addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          state.demoRows = parseDemoCsv(String(reader.result));
          renderDemoTable();
          applyDemoData(`Berhasil memuat CSV "${file.name}" untuk periode 2026-11 (SIMULASI DEMO).`);
          modal.classList.add("hidden");
        } catch (err) {
          alert(err.message);
        }
      };
      reader.readAsText(file, "utf-8");
      e.target.value = "";
    });

    document.getElementById("btnDownloadTemplate").addEventListener("click", () => {
      const rows = ["kecamatan,bulan,jumlah_hotspot_nh,kejadian_kebakaran,catatan"];
      Object.keys(EXAMPLE_2026_11)
        .sort()
        .forEach((k) => {
          const r = EXAMPLE_2026_11[k];
          rows.push(`${k},2026-11,${r.hotspot},${r.kejadian},SIMULASI DEMO PRESENTASI 2026-11`);
        });
      const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "demo_input_2026_11_SIMULASI.csv";
      a.click();
      URL.revokeObjectURL(url);
    });
  }

  async function bootstrap() {
    try {
      const [kecAnalisis, centroids, roads, obs2026, sim2026, firms, meta] = await Promise.all([
        loadResource("kecamatan_analisis_4326.geojson"),
        loadResource("centroid_hotspot_4326.geojson"),
        loadResource("jalan_utama_osm_4326.geojson"),
        loadResource("titik_observasi_2026_4326.geojson"),
        loadResource("titik_simulasi_2026_4326.geojson"),
        loadResource("firms_nh_4326.geojson"),
        loadResource("webgis_metadata_timeseries.json"),
      ]);

      state.data = { kecAnalisis, centroids, roads, obs2026, sim2026, firms, meta };
      state.months = meta.months.slice();
      state.activeMonthIdx = Math.max(0, state.months.indexOf(meta.jenks_global.max_observation.bulan));

      document.getElementById("headerSubtitle").textContent =
        `${meta.kecamatan_count} Kecamatan (${meta.boundary_note}) • NASA FIRMS + CHIRPS v3.0 (${meta.months[0]} s.d. ${meta.months[meta.months.length - 1]})`;

      initMap();
      populateKecSelect();
      buildStaticLayers();
      bindEvents();
      updateDashboard();
    } catch (err) {
      console.error(err);
      alert("Gagal inisialisasi WebGIS: " + err.message);
    }
  }

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
