// options/graph.js — the draggable response curve of the graphic equalizer.

const EQ_GRAPH = { width: 360, height: 160, minHz: 40, maxHz: 20000, maxDb: 18, pad: 10 };

let eqGraphNodes = null;
let dragBand = -1;

function eqGraphX(hz) {
  return (Math.log(hz / EQ_GRAPH.minHz) / Math.log(EQ_GRAPH.maxHz / EQ_GRAPH.minHz)) * EQ_GRAPH.width;
}

function eqGraphY(db) {
  const half = EQ_GRAPH.height / 2 - EQ_GRAPH.pad;
  const clamped = Math.max(-EQ_GRAPH.maxDb, Math.min(EQ_GRAPH.maxDb, db));
  return EQ_GRAPH.height / 2 - (clamped / EQ_GRAPH.maxDb) * half;
}

function eqGraphHz(x) {
  const ratio = Math.max(0, Math.min(1, x / EQ_GRAPH.width));
  return EQ_GRAPH.minHz * Math.pow(EQ_GRAPH.maxHz / EQ_GRAPH.minHz, ratio);
}

function eqGraphDb(y) {
  const half = EQ_GRAPH.height / 2 - EQ_GRAPH.pad;
  return ((EQ_GRAPH.height / 2 - y) / half) * EQ_GRAPH.maxDb;
}

function drawEqGraph(state) {
  const svg = $("eqGraph");
  if (!svg) return;
  const { width, height } = EQ_GRAPH;
  const parts = [];
  for (const db of [-12, -6, 0, 6, 12]) {
    parts.push(svgNode("line", {
      x1: 0, x2: width, y1: eqGraphY(db), y2: eqGraphY(db), class: db === 0 ? "eq-zero" : "eq-grid",
    }));
  }
  for (const hz of [100, 1000, 10000]) {
    parts.push(svgNode("line", { x1: eqGraphX(hz), x2: eqGraphX(hz), y1: 0, y2: height, class: "eq-grid" }));
  }
  const curve = svgNode("polyline", { points: "", class: "eq-curve" });
  parts.push(curve);
  // Invisible, wider targets so a point can be grabbed without hitting it exactly.
  IRTTS_GRAPHIC_FREQUENCIES.forEach((hz, i) => {
    parts.push(svgNode("circle", {
      cx: eqGraphX(hz).toFixed(1), cy: eqGraphY(state.settings.eq.graphic[i]).toFixed(1), r: 15,
      class: "eq-hit", "data-band": i,
    }));
  });
  const points = IRTTS_GRAPHIC_FREQUENCIES.map((hz, i) => {
    const gain = state.settings.eq.graphic[i];
    return svgNode("circle", {
      cx: eqGraphX(hz).toFixed(1),
      cy: eqGraphY(gain).toFixed(1),
      r: 6,
      class: "eq-point",
      "data-band": i,
      tabindex: 0,
      role: "slider",
      "aria-label": `${hz} Hz`,
      "aria-valuenow": gain,
      "aria-valuemin": -IRTTS_GRAPHIC_RANGE,
      "aria-valuemax": IRTTS_GRAPHIC_RANGE,
    });
  });
  parts.push(...points);
  svg.replaceChildren(...parts);
  eqGraphNodes = { curve, points };
  updateEqGraph(state);
}

/** Redraws the curve and the handles in place, so a drag never replaces the node it captured. */
function updateEqGraph(state) {
  if (!eqGraphNodes) return;
  const { width } = EQ_GRAPH;
  const frequencies = [];
  for (let i = 0; i <= 120; i++) frequencies.push(eqGraphHz((i / 120) * width));
  const response = irttsEqResponse(state.settings.eq, 48000, frequencies);
  eqGraphNodes.curve.setAttribute(
    "points",
    frequencies.map((hz, i) => `${eqGraphX(hz).toFixed(1)},${eqGraphY(response[i]).toFixed(1)}`).join(" "),
  );
  eqGraphNodes.points.forEach((node, i) => {
    const gain = state.settings.eq.graphic[i];
    node.setAttribute("cy", eqGraphY(gain).toFixed(1));
    node.setAttribute("aria-valuenow", String(gain));
  });
}

/** Index of the control point under the pointer, or -1. Never derives an index from a missing attribute. */
function bandAt(state, event) {
  const hit = event.target.closest ? event.target.closest("[data-band]") : null;
  if (hit) {
    const band = Number(hit.getAttribute("data-band"));
    if (Number.isInteger(band) && band >= 0) return band;
  }
  const rect = $("eqGraph").getBoundingClientRect();
  if (!rect.width || !rect.height) return -1;
  let nearest = -1;
  let nearestDistance = Infinity;
  IRTTS_GRAPHIC_FREQUENCIES.forEach((hz, i) => {
    const x = rect.left + (eqGraphX(hz) / EQ_GRAPH.width) * rect.width;
    const y = rect.top + (eqGraphY(state.settings.eq.graphic[i]) / EQ_GRAPH.height) * rect.height;
    const distance = Math.hypot(event.clientX - x, event.clientY - y);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = i;
    }
  });
  return nearestDistance <= 28 ? nearest : -1;
}

function setGraphicBand(state, index, gain) {
  const value = Math.max(-IRTTS_GRAPHIC_RANGE, Math.min(IRTTS_GRAPHIC_RANGE, Math.round(gain)));
  if (state.settings.eq.graphic[index] === value) return;
  state.settings.eq.graphic = state.settings.eq.graphic.map((current, i) => (i === index ? value : current));
  state.audio.setEq(state.settings.eq);
  state.refreshOutputs();
}

(window.IrttsOptionGroups = window.IrttsOptionGroups || []).push({
  id: "graph",
  init(state) {
    $("eqGraph").addEventListener("pointerdown", (event) => {
      const band = bandAt(state, event);
      if (band < 0) return;
      dragBand = band;
      try {
        $("eqGraph").setPointerCapture(event.pointerId);
      } catch (err) {
        // A synthetic or already released pointer cannot be captured; the drag still works.
      }
      event.preventDefault();
    });

    $("eqGraph").addEventListener("pointermove", (event) => {
      if (dragBand < 0) return;
      const rect = $("eqGraph").getBoundingClientRect();
      const y = ((event.clientY - rect.top) / rect.height) * EQ_GRAPH.height;
      setGraphicBand(state, dragBand, eqGraphDb(y));
    });

    $("eqGraph").addEventListener("pointerup", async (event) => {
      if (dragBand < 0) return;
      dragBand = -1;
      if ($("eqGraph").hasPointerCapture(event.pointerId)) $("eqGraph").releasePointerCapture(event.pointerId);
      await state.save();
    });

    $("eqGraph").addEventListener("pointercancel", () => {
      dragBand = -1;
    });

    $("eqGraph").addEventListener("keydown", async (event) => {
      const band = Number(event.target.getAttribute("data-band"));
      if (!Number.isInteger(band) || band < 0) return;
      const step = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      setGraphicBand(state, band, state.settings.eq.graphic[band] + step);
      await state.save();
    });

    $("resetGraphic").addEventListener("click", async () => {
      state.settings.eq.graphic = [...IRTTS_DEFAULT_SETTINGS.eq.graphic];
      state.audio.setEq(state.settings.eq);
      state.refreshOutputs();
      await state.save();
    });
  },
  refresh(state) {
    if (eqGraphNodes) updateEqGraph(state);
    else drawEqGraph(state);
  },
});
