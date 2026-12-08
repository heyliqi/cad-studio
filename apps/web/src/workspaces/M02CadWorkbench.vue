<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { CadEntity, CadPoint2D, Layer } from '@cad-studio/contracts';
import { CadViewportController } from '@cad-studio/cad-engine';
import {
  angleBetweenThreePointsDeg,
  distance2D,
  polygonArea2D,
  snapPointToEntities,
} from '@cad-studio/geometry';
import { studioApi } from '../api/client';
import { useStudioStore } from '../stores/studio';
import { formatBytes, toCsvWithBom } from '../utils/export';
import SvgIcon from '../components/SvgIcon.vue';

const store = useStudioStore();

const engineHostRef = ref<HTMLElement | null>(null);
const overlaySvgRef = ref<SVGSVGElement | null>(null);
let controller: CadViewportController | null = null;

const loadingDrawing = ref(false);
const loadError = ref('');
const viewTick = ref(0);

// Left pane mode: layers vs block definitions
const leftTab = ref<'layers' | 'blocks'>('layers');
const layerSearch = ref('');
const activeLayerName = ref<string>('');

// Viewport interaction tool
type CadTool =
  | 'select'
  | 'pan'
  | 'measure_distance'
  | 'measure_area'
  | 'measure_angle'
  | 'measure_coord'
  | 'patch_line'
  | 'annotation';

const activeTool = ref<CadTool>('select');
const snapEnabled = ref(true);
const orthoEnabled = ref(false);
const draftPoints = ref<CadPoint2D[]>([]);
const hoverSnap = ref<{ point: CadPoint2D; snapped: boolean; handle?: string } | null>(null);
const annotationInputOpen = ref(false);
const annotationPendingPt = ref<CadPoint2D | null>(null);
const annotationDraftText = ref('现场复核标记');

// Bottom sheet state & multi-criteria AND filters
const sheetTab = ref<'entities' | 'blocks' | 'texts' | 'dimensions' | 'measurements' | 'corrections'>('entities');
const filterKeyword = ref('');
const filterLayer = ref('');
const filterType = ref('');

const isOverlayInteractive = computed(() =>
  ['measure_distance', 'measure_area', 'measure_angle', 'measure_coord', 'patch_line', 'annotation'].includes(
    activeTool.value
  )
);

const isUnconvertedDwg = computed(
  () => store.active2DEntry?.version.parseStatus === 'requires_converter'
);

const isUnsupportedPdf = computed(
  () => store.active2DEntry?.version.parseStatus === 'raster_pdf_unsupported'
);

const isViewportBlocked = computed(() => isUnconvertedDwg.value || isUnsupportedPdf.value);

const activePdfInfo = computed(() =>
  store.active2DEntry?.version.format === 'PDF' ? store.active2DEntry.version.pdfInfo ?? null : null
);

async function handleRecalibrateActivePdf(nextScale: number) {
  const vid = store.active2DEntry?.version.id;
  if (!vid) return;
  const updated = await store.recalibratePdfScale(vid, nextScale);
  if (updated) {
    await loadActive2DDrawing();
  }
}

async function handleConvertActiveDwg() {
  const vid = store.active2DEntry?.version.id;
  if (!vid) return;
  const updated = await store.triggerDwgOnDemandConvert(vid);
  if (updated) {
    await loadActive2DDrawing();
  }
}

const unitScaleFactor = computed(() => {
  const drwScaleToM = store.activeDrawing?.coordinateSystem.unitToMeterScale ?? 0.001;
  return store.displayUnit === 'm' ? drwScaleToM : drwScaleToM * 1000;
});

function fmtVal(rawVal?: number): string {
  if (rawVal === undefined || !Number.isFinite(rawVal)) return '-';
  return (rawVal * unitScaleFactor.value).toFixed(store.precision);
}

function fmtAreaSqm(rawArea?: number): string {
  if (rawArea === undefined || !Number.isFinite(rawArea)) return '-';
  const s = store.activeDrawing?.coordinateSystem.unitToMeterScale ?? 0.001;
  return (rawArea * s * s).toFixed(store.precision);
}

const filteredLayers = computed<Layer[]>(() => {
  const list = store.activeDrawing?.layers ?? [];
  const q = layerSearch.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter((l) => l.name.toLowerCase().includes(q));
});

const distinctEntityTypes = computed<string[]>(() => {
  const set = new Set<string>();
  for (const e of store.activeDrawing?.entities ?? []) {
    set.add(e.type);
  }
  return [...set].sort();
});

const filteredEntities = computed<CadEntity[]>(() => {
  const list = store.activeDrawing?.entities ?? [];
  const kw = filterKeyword.value.trim().toLowerCase();
  const lyr = filterLayer.value;
  const typ = filterType.value;
  return list.filter((e) => {
    if (lyr && e.layer !== lyr) return false;
    if (typ && e.type !== typ) return false;
    if (kw) {
      const hay = `${e.handle} ${e.type} ${e.layer} ${e.blockName ?? ''} ${e.text ?? ''} ${JSON.stringify(e.attributes ?? {})}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
});

const textEntities = computed(() =>
  filteredEntities.value.filter((e) => e.type === 'TEXT' || e.type === 'MTEXT')
);

const dimensionEntities = computed(() =>
  filteredEntities.value.filter((e) => e.type === 'DIMENSION')
);

const filteredBlockInstances = computed(() => {
  const list = store.activeDrawing?.blockInstances ?? [];
  const kw = filterKeyword.value.trim().toLowerCase();
  const lyr = filterLayer.value;
  return list.filter((b) => {
    if (lyr && b.layer !== lyr) return false;
    if (kw) {
      const hay = `${b.handle} ${b.blockName} ${b.layer} ${JSON.stringify(b.attributes)}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
});

const selectedEntity = computed<CadEntity | null>(() => {
  const id = store.selectedCadEntityIds[0];
  if (!id || !store.activeDrawing) return null;
  return store.activeDrawing.entities.find((e) => e.id === id) ?? null;
});

// Projected SVG overlay elements synchronized via viewTick
const projectedOverlay = computed(() => {
  // Touch viewTick so Vue recomputes screen coordinates when camera pans/zooms
  void viewTick.value;
  if (!controller) {
    return {
      selectedRect: null,
      draftPolyline: '',
      draftSnapPt: null,
      measurements: [] as Array<{ id: string; pts: string; labelX: number; labelY: number; text: string; closed: boolean }>,
      corrections: [] as Array<{ id: string; kind: string; pts: string; x: number; y: number; text?: string }>,
    };
  }

  let selectedRect: { x: number; y: number; w: number; h: number } | null = null;
  if (selectedEntity.value) {
    const b = selectedEntity.value.bbox;
    const p1 = controller.worldToScreen({ x: b.minX, y: b.maxY });
    const p2 = controller.worldToScreen({ x: b.maxX, y: b.minY });
    selectedRect = {
      x: Math.min(p1.x, p2.x) - 5,
      y: Math.min(p1.y, p2.y) - 5,
      w: Math.max(10, Math.abs(p2.x - p1.x) + 10),
      h: Math.max(10, Math.abs(p2.y - p1.y) + 10),
    };
  }

  const draftScreenPts = draftPoints.value.map((pt) => controller!.worldToScreen(pt));
  if (hoverSnap.value && draftScreenPts.length > 0) {
    draftScreenPts.push(controller.worldToScreen(hoverSnap.value.point));
  }
  const draftPolyline = draftScreenPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const draftSnapPt = hoverSnap.value ? controller.worldToScreen(hoverSnap.value.point) : null;

  const measurements = store.activeMeasurements2D.map((m) => {
    const sPts = m.points.map((p) => controller!.worldToScreen(p));
    const mid = sPts[Math.floor(sPts.length / 2)] ?? { x: 0, y: 0 };
    return {
      id: m.id,
      pts: sPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
      labelX: mid.x,
      labelY: mid.y - 8,
      text: m.valueFormatted,
      closed: m.kind === 'area',
    };
  });

  const corrections = store.activeCorrections2D.map((c) => {
    const sPts = c.points.map((p) => controller!.worldToScreen(p));
    const first = sPts[0] ?? { x: 0, y: 0 };
    return {
      id: c.id,
      kind: c.kind,
      pts: sPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
      x: first.x,
      y: first.y,
      text: c.text,
    };
  });

  return { selectedRect, draftPolyline, draftSnapPt, measurements, corrections };
});

async function loadActive2DDrawing() {
  const entry = store.active2DEntry;
  if (!entry || !engineHostRef.value) return;

  loadError.value = '';
  if (
    entry.version.parseStatus === 'requires_converter' ||
    entry.version.parseStatus === 'raster_pdf_unsupported'
  ) {
    return;
  }

  loadingDrawing.value = true;
  try {
    if (!controller) {
      controller = new CadViewportController(engineHostRef.value, {
        onCursorMove: (pt) => {
          store.cursorWcs = pt;
        },
        onSelectionChange: (ids) => {
          store.selectedCadEntityIds = ids;
        },
        onViewChanged: () => {
          viewTick.value += 1;
        },
      });
      await controller.init(store.theme);
    }

    const buffer = await studioApi.fetchVersionBuffer(entry.version.id, true);
    const fmtUpper = entry.version.format.toUpperCase();
    const snapshot = await controller.loadDxfBuffer(
      entry.version.fileName,
      buffer,
      {
        resourceId: entry.resource.id,
        resourceVersionId: entry.version.id,
        fileType: fmtUpper === 'PDF' ? 'PDF' : fmtUpper === 'DWG' ? 'DWG' : 'DXF',
      },
      store.theme
    );
    store.registerParsedDrawing(snapshot);
    viewTick.value += 1;
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loadingDrawing.value = false;
  }
}

function setTool(tool: CadTool) {
  activeTool.value = tool;
  draftPoints.value = [];
  hoverSnap.value = null;
  if (tool === 'select' || tool === 'pan') {
    controller?.setInteractionMode(tool);
  } else {
    controller?.setInteractionMode('select');
  }
}

function resolveCanvasEventWcs(ev: MouseEvent): CadPoint2D {
  if (!controller || !overlaySvgRef.value) return { x: 0, y: 0 };
  const rect = overlaySvgRef.value.getBoundingClientRect();
  const sx = ev.clientX - rect.left;
  const sy = ev.clientY - rect.top;
  let wcs = controller.screenToWorld({ x: sx, y: sy });

  if (snapEnabled.value && store.activeDrawing) {
    // Convert 14px snap radius into world units
    const pA = controller.screenToWorld({ x: sx, y: sy });
    const pB = controller.screenToWorld({ x: sx + 14, y: sy });
    const snapRadiusWorld = Math.max(1, Math.hypot(pB.x - pA.x, pB.y - pA.y));
    const snapped = snapPointToEntities(wcs, store.activeDrawing.entities, snapRadiusWorld);
    hoverSnap.value = snapped;
    wcs = snapped.point;
  } else {
    hoverSnap.value = { point: wcs, snapped: false };
  }

  if ((orthoEnabled.value || ev.shiftKey) && draftPoints.value.length > 0) {
    const prev = draftPoints.value[draftPoints.value.length - 1];
    if (Math.abs(wcs.x - prev.x) >= Math.abs(wcs.y - prev.y)) {
      wcs = { x: wcs.x, y: prev.y };
    } else {
      wcs = { x: prev.x, y: wcs.y };
    }
    hoverSnap.value = { point: wcs, snapped: hoverSnap.value?.snapped ?? false };
  }

  store.cursorWcs = wcs;
  viewTick.value += 1;
  return wcs;
}

function onOverlayMouseMove(ev: MouseEvent) {
  if (!isOverlayInteractive.value) return;
  resolveCanvasEventWcs(ev);
}

function onOverlayClick(ev: MouseEvent) {
  if (!isOverlayInteractive.value) return;
  const pt = resolveCanvasEventWcs(ev);
  const tool = activeTool.value;

  if (tool === 'measure_coord') {
    const valStr = `(${fmtVal(pt.x)}, ${fmtVal(pt.y)}) ${store.displayUnit}`;
    store.addMeasurement2D({
      id: `M-CRD-${Date.now().toString(36).toUpperCase()}`,
      kind: 'coordinate',
      points: [pt],
      valueFormatted: valStr,
      numericValue: pt.x,
      unit: store.displayUnit,
      createdAt: new Date().toISOString(),
    });
    sheetTab.value = 'measurements';
    store.showToast(`已记录捕捉坐标: ${valStr}`);
    return;
  }

  if (tool === 'annotation') {
    annotationPendingPt.value = pt;
    annotationInputOpen.value = true;
    return;
  }

  draftPoints.value = [...draftPoints.value, pt];

  if (tool === 'measure_distance' && draftPoints.value.length === 2) {
    const [a, b] = draftPoints.value;
    const rawDist = distance2D(a, b);
    const valNum = Number((rawDist * unitScaleFactor.value).toFixed(store.precision));
    const formatted = `${valNum} ${store.displayUnit}`;
    store.addMeasurement2D({
      id: `M-DST-${Date.now().toString(36).toUpperCase()}`,
      kind: 'distance',
      points: [a, b],
      valueFormatted: formatted,
      numericValue: valNum,
      unit: store.displayUnit,
      createdAt: new Date().toISOString(),
    });
    draftPoints.value = [];
    sheetTab.value = 'measurements';
    store.showToast(`距离测量结果: ${formatted}`);
  } else if (tool === 'measure_angle' && draftPoints.value.length === 3) {
    const [a, vtx, c] = draftPoints.value;
    const deg = Number(angleBetweenThreePointsDeg(a, vtx, c).toFixed(2));
    store.addMeasurement2D({
      id: `M-ANG-${Date.now().toString(36).toUpperCase()}`,
      kind: 'angle',
      points: [a, vtx, c],
      valueFormatted: `${deg}°`,
      numericValue: deg,
      unit: 'deg',
      createdAt: new Date().toISOString(),
    });
    draftPoints.value = [];
    sheetTab.value = 'measurements';
    store.showToast(`角度测量结果: ${deg}°`);
  } else if (tool === 'patch_line' && draftPoints.value.length === 2) {
    const [a, b] = draftPoints.value;
    store.addCorrection2D({
      id: `COR-LINE-${Date.now().toString(36).toUpperCase()}`,
      kind: 'patch_line',
      layer: 'CAD_CORRECTION',
      points: [a, b],
      createdAt: new Date().toISOString(),
    });
    draftPoints.value = [];
    sheetTab.value = 'corrections';
    store.showToast('已生成派生闭合补线（位于 CAD_CORRECTION 层，不改动原始图纸）');
  }
}

function finishAreaMeasurement() {
  if (activeTool.value !== 'measure_area' || draftPoints.value.length < 3) return;
  const pts = [...draftPoints.value];
  const rawArea = polygonArea2D(pts);
  const s = store.activeDrawing?.coordinateSystem.unitToMeterScale ?? 0.001;
  const sqm = Number((rawArea * s * s).toFixed(store.precision));
  store.addMeasurement2D({
    id: `M-AREA-${Date.now().toString(36).toUpperCase()}`,
    kind: 'area',
    points: pts,
    valueFormatted: `${sqm} m²`,
    numericValue: sqm,
    unit: 'm²',
    createdAt: new Date().toISOString(),
  });
  draftPoints.value = [];
  sheetTab.value = 'measurements';
  store.showToast(`多边形面积测量结果: ${sqm} m²`);
}

function confirmAnnotation() {
  if (!annotationPendingPt.value || !annotationDraftText.value.trim()) return;
  store.addCorrection2D({
    id: `COR-NOTE-${Date.now().toString(36).toUpperCase()}`,
    kind: 'annotation',
    layer: 'CAD_CORRECTION',
    points: [annotationPendingPt.value],
    text: annotationDraftText.value.trim(),
    createdAt: new Date().toISOString(),
  });
  annotationInputOpen.value = false;
  sheetTab.value = 'corrections';
  store.showToast('已添加派生审阅批注（原始图纸保持只读不可变）');
}

function toggleLayerOn(layer: Layer) {
  const next = !layer.isOn;
  layer.isOn = next;
  controller?.setLayerVisible(layer.name, next);
  for (const e of store.activeDrawing?.entities ?? []) {
    if (e.layer === layer.name) e.visible = next;
  }
}

function isolateLayer(layerName: string) {
  if (!store.activeDrawing) return;
  controller?.isolateLayers([layerName]);
  for (const l of store.activeDrawing.layers) {
    l.isOn = l.name === layerName;
  }
  for (const e of store.activeDrawing.entities) {
    e.visible = e.layer === layerName;
  }
  store.showToast(`已隔离显示图层: ${layerName}`);
}

function showAllLayers() {
  if (!store.activeDrawing) return;
  controller?.showAllLayers();
  for (const l of store.activeDrawing.layers) {
    l.isOn = true;
  }
  for (const e of store.activeDrawing.entities) {
    e.visible = true;
  }
  store.showToast('已恢复全部图层显示');
}

function selectAndFocusEntity(entity: CadEntity) {
  store.selectedCadEntityIds = [entity.id];
  controller?.selectEntityIds([entity.id]);
  controller?.focusBBox(entity.bbox);
}

function selectBlockInstance(entityId: string) {
  const target = store.activeDrawing?.entities.find((e) => e.id === entityId);
  if (target) selectAndFocusEntity(target);
}

function findSimilarEntities(entity: CadEntity) {
  filterLayer.value = entity.layer;
  filterType.value = entity.type;
  filterKeyword.value = entity.blockName ?? '';
  sheetTab.value = 'entities';
  store.showToast(`已筛选同类图元: ${entity.layer} / ${entity.type}${entity.blockName ? ` (${entity.blockName})` : ''}`);
}

function locateBlockDefinitionInstances(blockName: string) {
  sheetTab.value = 'blocks';
  filterKeyword.value = blockName;
  const first = store.activeDrawing?.entities.find((e) => e.type === 'INSERT' && e.blockName === blockName);
  if (first) {
    selectAndFocusEntity(first);
  }
}

async function exportCadData(format: 'CSV' | 'JSON') {
  const drw = store.activeDrawing;
  if (!drw) {
    store.showToast('当前没有可导出的二维解析数据');
    return;
  }
  const baseName = drw.fileName.replace(/\.[^.]+$/, '');
  const list = filteredEntities.value;

  if (format === 'CSV') {
    const csv = toCsvWithBom(
      [
        { key: 'handle', label: '句柄(Handle)' },
        { key: 'type', label: '图元类型' },
        { key: 'layer', label: '图层' },
        { key: 'posX', label: `X(${store.displayUnit})` },
        { key: 'posY', label: `Y(${store.displayUnit})` },
        { key: 'blockName', label: '图块名' },
        { key: 'text', label: '文字/标注内容' },
        { key: 'length', label: `长度(${store.displayUnit})` },
        { key: 'areaSqm', label: '面积(m²)' },
        { key: 'attributes', label: '图块属性JSON' },
      ],
      list.map((e) => ({
        handle: e.handle,
        type: e.type,
        layer: e.layer,
        posX: fmtVal(e.position.x),
        posY: fmtVal(e.position.y),
        blockName: e.blockName ?? '',
        text: e.text ?? '',
        length: e.lengthRaw !== undefined ? fmtVal(e.lengthRaw) : '',
        areaSqm: e.areaRaw !== undefined ? fmtAreaSqm(e.areaRaw) : '',
        attributes: e.attributes && Object.keys(e.attributes).length ? JSON.stringify(e.attributes) : '',
      }))
    );
    await store.archiveAndDownloadArtifact({
      name: `${baseName}_entities_${list.length}.csv`,
      artifactKind: 'entity_export',
      format: 'CSV',
      mimeType: 'text/csv;charset=utf-8',
      reviewScope: 'raw',
      recordCount: list.length,
      sourceVersionIds: [drw.resourceVersionId],
      content: csv,
    });
  } else {
    const payload = {
      exportedAt: new Date().toISOString(),
      sourceFileName: drw.fileName,
      resourceVersionId: drw.resourceVersionId,
      coordinateSystem: drw.coordinateSystem,
      layerCount: drw.layerCount,
      entityCount: list.length,
      layers: drw.layers,
      blockDefinitions: drw.blockDefinitions,
      entities: list,
      measurements: store.activeMeasurements2D,
      derivedCorrections: store.activeCorrections2D,
    };
    await store.archiveAndDownloadArtifact({
      name: `${baseName}_cad_snapshot.json`,
      artifactKind: 'entity_export',
      format: 'JSON',
      mimeType: 'application/json;charset=utf-8',
      reviewScope: 'raw',
      recordCount: list.length,
      sourceVersionIds: [drw.resourceVersionId],
      content: JSON.stringify(payload, null, 2),
    });
  }
}

function handleExternalAction(action: string) {
  if (action === 'fit') controller?.zoomToFit();
  else if (action === 'select') setTool('select');
  else if (action === 'pan') setTool('pan');
  else if (action === 'measure_distance') setTool('measure_distance');
  else if (action === 'measure_area') setTool('measure_area');
  else if (action === 'measure_angle') setTool('measure_angle');
  else if (action === 'measure_coord') setTool('measure_coord');
  else if (action === 'patch_line') setTool('patch_line');
  else if (action === 'annotation') setTool('annotation');
  else if (action === 'show_all_layers') showAllLayers();
  else if (action === 'export_csv') void exportCadData('CSV');
  else if (action === 'export_json') void exportCadData('JSON');
  else if (action === 'cancel_tool') setTool('select');
}

defineExpose({ handleExternalAction });

watch(
  () => store.active2DVersionId,
  () => {
    void nextTick(() => loadActive2DDrawing());
  }
);

watch(
  () => store.theme,
  (t) => {
    controller?.setTheme(t);
  }
);

onMounted(() => {
  void loadActive2DDrawing();
});

onBeforeUnmount(() => {
  if (controller) {
    void controller.destroy();
    controller = null;
  }
});
</script>

<template>
  <div class="workbench-grid">
    <!-- Left Pane: Project Drawings + Layer / Block Tree -->
    <aside class="pane-left">
      <div class="pane-title">
        <span>二维图纸资源 ({{ store.drawingResources.length }})</span>
        <button
          type="button"
          class="btn"
          style="height: 23px; padding: 0 7px"
          title="上传新图纸"
          @click="store.uploadTargetResourceId = ''; store.uploadModalOpen = true"
        >
          ＋上传
        </button>
      </div>
      <div class="tree-list" style="max-height: 155px; overflow: auto; border-bottom: 1px solid #d5dfe9">
        <div
          v-for="res in store.drawingResources"
          :key="res.id"
          class="tree-row"
          :class="{ active: store.active2DEntry?.resource.id === res.id }"
          @click="store.openResourceVersion(res, res.currentVersionId, false)"
        >
          <span class="filemark" :class="{ dwg: res.format === 'DWG' }">{{ res.format }}</span>
          <span style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ res.name }}</span>
          <small style="color: #7c8ea2">{{ res.versions?.[0]?.versionLabel }}</small>
        </div>
      </div>

      <!-- Layer / Block Switcher -->
      <div class="sheet-tabs" style="padding-left: 4px">
        <button type="button" :class="{ active: leftTab === 'layers' }" @click="leftTab = 'layers'">
          图层管理 ({{ store.activeDrawing?.layerCount ?? 0 }})
        </button>
        <button type="button" :class="{ active: leftTab === 'blocks' }" @click="leftTab = 'blocks'">
          图块定义 ({{ store.activeDrawing?.blockDefinitionCount ?? 0 }})
        </button>
      </div>

      <template v-if="leftTab === 'layers'">
        <div class="search-box">
          <input v-model="layerSearch" data-testid="input-layer-search" class="input-sm" placeholder="搜索图层名称..." />
          <button type="button" class="btn" title="恢复全部图层可见" @click="showAllLayers">全显</button>
        </div>
        <div class="pane-scroll" data-testid="cad-layer-list">
          <div
            v-for="lyr in filteredLayers"
            :key="lyr.id"
            class="layer-item"
            :class="{ active: activeLayerName === lyr.name }"
            @click="activeLayerName = lyr.name; filterLayer = filterLayer === lyr.name ? '' : lyr.name"
          >
            <input
              type="checkbox"
              :checked="lyr.isOn"
              :aria-label="`切换图层 ${lyr.name}`"
              @click.stop="toggleLayerOn(lyr)"
            />
            <span class="swatch" :style="{ background: lyr.colorHex }"></span>
            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{ lyr.name }}
              <small v-if="lyr.semanticRole && lyr.semanticRole !== 'unassigned'" style="color: #7a8da1">
                · {{ lyr.semanticRole }}
              </small>
            </span>
            <span style="color: #718499; font-size: 11px">{{ lyr.entityCount }}</span>
          </div>
        </div>
        <div v-if="activeLayerName" style="padding: 6px 10px; border-top: 1px solid #dde5ee; display: flex; gap: 6px">
          <button type="button" class="btn" style="flex: 1; height: 25px" @click="isolateLayer(activeLayerName)">
            隔离 {{ activeLayerName }}
          </button>
          <button type="button" class="btn" style="height: 25px" @click="filterLayer = ''">清除筛选</button>
        </div>
      </template>

      <template v-else>
        <div class="pane-scroll" style="padding: 6px 8px">
          <div
            v-for="bdef in store.activeDrawing?.blockDefinitions ?? []"
            :key="bdef.id"
            class="tree-row"
            style="justify-content: space-between"
            @click="locateBlockDefinitionInstances(bdef.name)"
          >
            <div style="overflow: hidden; text-overflow: ellipsis">
              <b>{{ bdef.name }}</b>
              <div style="font-size: 10.5px; color: #75889c">
                图元 {{ bdef.entityCount }} · 属性标签: {{ bdef.attributeTags.join(', ') || '无' }}
              </div>
            </div>
            <span class="pill">{{ bdef.instanceCount }} 实例</span>
          </div>
        </div>
      </template>

      <div style="padding: 9px 12px; border-top: 1px solid #d5dfe9; background: #eff3f8; font-size: 11px; color: #5b6f84; line-height: 1.65">
        <div>
          <b>{{ store.active2DEntry?.version.fileName ?? '未打开图纸' }}</b>
        </div>
        <div v-if="store.activeDrawing">
          版本 {{ store.activeDrawing.cadVersion }} · 单位 {{ store.activeDrawing.coordinateSystem.unit }}
          ({{ store.activeDrawing.coordinateSystem.calibrated ? '已标定' : '无量纲待核' }})
        </div>
      </div>
    </aside>

    <!-- Center Pane: Document Tabs + Real WebGL CAD Canvas + Linked Bottom Data Sheet -->
    <main class="pane-mid">
      <div class="doc-tabs">
        <button
          v-for="res in store.drawingResources"
          :key="res.id"
          type="button"
          class="doc-tab"
          :class="{ active: store.active2DEntry?.resource.id === res.id }"
          @click="store.openResourceVersion(res, res.currentVersionId, false)"
        >
          <span class="filemark" :class="{ dwg: res.format === 'DWG' }">{{ res.format }}</span>
          <span>{{ res.versions?.find((v) => v.id === res.currentVersionId)?.fileName ?? res.name }}</span>
        </button>
        <button
          v-if="store.modelResources.length > 0"
          type="button"
          class="doc-tab"
          title="切换至三维模型工作台"
          @click="store.activeWorkspace = '3d'"
        >
          <span class="filemark m3d">3D</span>
          <span>切换三维视口 →</span>
        </button>
      </div>

      <!-- 2D WebGL Viewport Stage -->
      <div class="viewport-stage" :class="{ light: store.theme === 'light' }" data-testid="cad-viewport-stage">
        <!-- Honest DWG Compliance & Header Card when viewing unconverted raw DWG -->
        <div
          v-if="isUnconvertedDwg && store.active2DEntry"
          style="position: absolute; inset: 0; z-index: 10; background: #152332; color: #dbe7f3; display: grid; place-items: center; padding: 28px"
        >
          <div style="max-width: 620px; background: #1e3146; border: 1px solid #3c5670; border-radius: 6px; padding: 22px">
            <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 12px">
              <span class="filemark dwg" style="font-size: 11px; padding: 4px 8px">DWG 二进制头已验证</span>
              <b style="font-size: 16px">{{ store.active2DEntry.version.fileName }}</b>
            </div>
            <div style="font-size: 12.5px; line-height: 1.75; color: #bfd2e5">
              <div>• 检测版本：<b>{{ store.active2DEntry.version.dwgHeader?.versionCode }}</b> ({{ store.active2DEntry.version.dwgHeader?.releaseName }})</div>
              <div>• 只读不可变 SHA-256：<code>{{ store.active2DEntry.version.sha256 }}</code></div>
              <div>• 文件大小：{{ formatBytes(store.active2DEntry.version.byteSize) }}</div>
              <div style="margin-top: 10px; padding: 10px 12px; background: #162637; border: 1px solid #334b63; border-radius: 4px">
                {{ store.active2DEntry.version.dwgHeader?.complianceNote }}
              </div>
            </div>
            <div style="margin-top: 16px; display: flex; flex-wrap: wrap; gap: 10px">
              <button
                v-if="store.health?.dwgConverterConfigured"
                type="button"
                class="btn primary"
                @click="handleConvertActiveDwg"
              >
                调用已配置外挂转换器生成派生 DXF
              </button>
              <button
                v-if="store.drawingResources.find((r) => r.format === 'DXF')"
                type="button"
                class="btn primary"
                @click="store.openResourceVersion(store.drawingResources.find((r) => r.format === 'DXF')!, undefined, false)"
              >
                切换查看工程内 DXF 图纸
              </button>
              <button
                type="button"
                class="btn"
                @click="store.uploadTargetResourceId = ''; store.uploadModalOpen = true"
              >
                上传配套 DXF / 矢量 PDF 图纸
              </button>
            </div>
          </div>
        </div>

        <!-- Honest Raster / Encrypted PDF Guard Card (Never Fakes Vector Coordinates) -->
        <div
          v-else-if="isUnsupportedPdf && store.active2DEntry"
          style="position: absolute; inset: 0; z-index: 10; background: #152332; color: #dbe7f3; display: grid; place-items: center; padding: 28px"
        >
          <div style="max-width: 620px; background: #1e3146; border: 1px solid #3c5670; border-radius: 6px; padding: 22px">
            <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 12px">
              <span class="filemark dwg" style="font-size: 11px; padding: 4px 8px">PDF 预处理真实性拦截</span>
              <b style="font-size: 16px">{{ store.active2DEntry.version.fileName }}</b>
            </div>
            <div style="font-size: 12.5px; line-height: 1.75; color: #bfd2e5">
              <div>• PDF 版本：<b>PDF {{ store.active2DEntry.version.pdfInfo?.pdfVersion ?? '1.x' }}</b> (共 {{ store.active2DEntry.version.pdfInfo?.pageCount ?? 0 }} 页)</div>
              <div>• 矢量几何路径：<b>{{ store.active2DEntry.version.pdfInfo?.vectorPathCount ?? 0 }} 条</b> · 嵌入位图：<b>{{ store.active2DEntry.version.pdfInfo?.imageCount ?? 0 }} 幅</b></div>
              <div>• 只读不可变 SHA-256：<code>{{ store.active2DEntry.version.sha256 }}</code></div>
              <div style="margin-top: 10px; padding: 10px 12px; background: #162637; border: 1px solid #334b63; border-radius: 4px">
                {{ store.active2DEntry.version.pdfInfo?.note || '该 PDF 无可提取矢量几何流（扫描件或加密保护），系统严格拒绝伪造矢量 CAD 坐标。' }}
              </div>
            </div>
          </div>
        </div>

        <!-- MLightCAD WebGL Host -->
        <div v-show="!isViewportBlocked" ref="engineHostRef" class="engine-host" data-testid="cad-engine-host"></div>

        <!-- Synchronized SVG Overlay for Snapped Measurements, Derived Patch Lines & Selection Highlight -->
        <svg
          v-if="!isViewportBlocked"
          ref="overlaySvgRef"
          class="svg-overlay"
          :class="{ interactive: isOverlayInteractive }"
          @mousemove="onOverlayMouseMove"
          @click="onOverlayClick"
          @dblclick="finishAreaMeasurement"
        >
          <!-- Selected Entity Highlight Frame -->
          <rect
            v-if="projectedOverlay.selectedRect"
            :x="projectedOverlay.selectedRect.x"
            :y="projectedOverlay.selectedRect.y"
            :width="projectedOverlay.selectedRect.w"
            :height="projectedOverlay.selectedRect.h"
            fill="rgba(56, 189, 248, 0.12)"
            stroke="#38bdf8"
            stroke-width="1.8"
            stroke-dasharray="5 3"
          />

          <!-- Non-Destructive Derived Corrections (CAD_CORRECTION) -->
          <g v-for="cor in projectedOverlay.corrections" :key="cor.id">
            <polyline
              v-if="cor.kind === 'patch_line'"
              :points="cor.pts"
              fill="none"
              stroke="#fb923c"
              stroke-width="2.2"
              stroke-dasharray="6 3"
            />
            <g v-else>
              <circle :cx="cor.x" :cy="cor.y" r="5" fill="#f97316" />
              <text
                :x="cor.x + 8"
                :y="cor.y + 4"
                fill="#fed7aa"
                font-size="12"
                font-weight="700"
              >
                [批注] {{ cor.text }}
              </text>
            </g>
          </g>

          <!-- Completed Measurements -->
          <g v-for="m in projectedOverlay.measurements" :key="m.id">
            <polygon
              v-if="m.closed"
              :points="m.pts"
              fill="rgba(52, 211, 153, 0.15)"
              stroke="#34d399"
              stroke-width="1.6"
            />
            <polyline
              v-else
              :points="m.pts"
              fill="none"
              stroke="#34d399"
              stroke-width="1.8"
            />
            <text
              :x="m.labelX"
              :y="m.labelY"
              fill="#6ee7b7"
              font-size="11.5"
              font-weight="700"
              text-anchor="middle"
            >
              {{ m.text }}
            </text>
          </g>

          <!-- Active Draft Rubber-Band & Object Snap Indicator -->
          <polyline
            v-if="projectedOverlay.draftPolyline"
            :points="projectedOverlay.draftPolyline"
            fill="none"
            stroke="#facc15"
            stroke-width="1.6"
            stroke-dasharray="4 3"
          />
          <g v-if="isOverlayInteractive && projectedOverlay.draftSnapPt">
            <rect
              v-if="hoverSnap?.snapped"
              :x="projectedOverlay.draftSnapPt.x - 5"
              :y="projectedOverlay.draftSnapPt.y - 5"
              width="10"
              height="10"
              fill="none"
              stroke="#22c55e"
              stroke-width="2"
            />
            <circle
              v-else
              :cx="projectedOverlay.draftSnapPt.x"
              :cy="projectedOverlay.draftSnapPt.y"
              r="3.5"
              fill="none"
              stroke="#facc15"
              stroke-width="1.4"
            />
          </g>
        </svg>

        <!-- Top-Left Viewport Tool HUD -->
        <div v-if="!isViewportBlocked" class="viewport-hud-top">
          <button type="button" :class="{ active: activeTool === 'select' }" @click="setTool('select')">拾取</button>
          <button type="button" :class="{ active: activeTool === 'pan' }" @click="setTool('pan')">平移</button>
          <button type="button" :class="{ active: activeTool === 'measure_distance' }" @click="setTool('measure_distance')">测距</button>
          <button type="button" :class="{ active: activeTool === 'measure_area' }" @click="setTool('measure_area')">测面</button>
          <button type="button" :class="{ active: activeTool === 'measure_angle' }" @click="setTool('measure_angle')">测角</button>
          <button type="button" :class="{ active: activeTool === 'measure_coord' }" @click="setTool('measure_coord')">坐标</button>
          <button type="button" :class="{ active: activeTool === 'patch_line' }" @click="setTool('patch_line')">补线</button>
          <button type="button" :class="{ active: activeTool === 'annotation' }" @click="setTool('annotation')">批注</button>
          <button
            v-if="activeTool === 'measure_area' && draftPoints.length >= 3"
            type="button"
            class="active"
            @click="finishAreaMeasurement"
          >
            完成闭合面积 ({{ draftPoints.length }}点)
          </button>
          <span style="opacity: 0.45">|</span>
          <button type="button" :class="{ active: snapEnabled }" @click="snapEnabled = !snapEnabled">
            捕捉:{{ snapEnabled ? '开' : '关' }}
          </button>
          <button type="button" :class="{ active: orthoEnabled }" @click="orthoEnabled = !orthoEnabled">
            正交:{{ orthoEnabled ? '开' : '关' }}
          </button>
        </div>

        <!-- Right Floating Zoom Controls -->
        <div v-if="!isViewportBlocked" class="viewport-tools-right">
          <button type="button" title="放大" @click="controller?.zoomByFactor(1.25)"><SvgIcon name="zoom" /></button>
          <button type="button" title="缩小" @click="controller?.zoomByFactor(0.8)">－</button>
          <button type="button" title="全图范围" @click="controller?.zoomToFit()"><SvgIcon name="fit" /></button>
          <button
            type="button"
            title="切换深浅画布背景"
            @click="store.theme = store.theme === 'dark' ? 'light' : 'dark'"
          >
            <SvgIcon name="eye" />
          </button>
        </div>

        <div class="viewport-badge-bottom">
          <span v-if="loadingDrawing">正在通过 MLightCAD 解析并构建 WebGL 图元...</span>
          <span v-else-if="loadError" style="color: #fca5a5">{{ loadError }}</span>
          <span v-else-if="store.activeDrawing">
            真实引擎已渲染<template v-if="activePdfInfo"> (矢量 PDF 1:{{ activePdfInfo.drawingScale }})</template> · {{ store.activeDrawing.layerCount }} 图层 · {{ store.activeDrawing.entityCount }} 图元 · {{ store.activeDrawing.parseDurationMs }}ms
            <template v-if="activePdfInfo">
              · 标定比例:
              <button
                v-for="sc in [50, 100, 200, 500]"
                :key="sc"
                type="button"
                style="margin-left: 3px; padding: 1px 5px; font-size: 10.5px; border-radius: 3px; border: 1px solid #486581; background: #1e3348; color: #dbe7f3; cursor: pointer"
                @click="handleRecalibrateActivePdf(sc)"
              >
                1:{{ sc }}
              </button>
            </template>
          </span>
        </div>
      </div>

      <!-- Bottom Linked Engineering Data Sheet -->
      <section class="bottom-sheet">
        <div class="sheet-tabs">
          <button type="button" data-testid="cad-tab-entities" :class="{ active: sheetTab === 'entities' }" @click="sheetTab = 'entities'">
            CAD 图元 ({{ filteredEntities.length }})
          </button>
          <button type="button" data-testid="cad-tab-blocks" :class="{ active: sheetTab === 'blocks' }" @click="sheetTab = 'blocks'">
            图块实例 ({{ filteredBlockInstances.length }})
          </button>
          <button type="button" data-testid="cad-tab-texts" :class="{ active: sheetTab === 'texts' }" @click="sheetTab = 'texts'">
            文字提取 ({{ textEntities.length }})
          </button>
          <button type="button" data-testid="cad-tab-dimensions" :class="{ active: sheetTab === 'dimensions' }" @click="sheetTab = 'dimensions'">
            尺寸标注 ({{ dimensionEntities.length }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'measurements' }" @click="sheetTab = 'measurements'">
            测量记录 ({{ store.activeMeasurements2D.length }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'corrections' }" @click="sheetTab = 'corrections'">
            派生修正 ({{ store.activeCorrections2D.length }})
          </button>
        </div>

        <div class="sheet-toolbar">
          <span class="stat-chip">总图元<strong>{{ store.activeDrawing?.entityCount ?? 0 }}</strong></span>
          <span class="stat-chip ok">当前筛选<strong>{{ filteredEntities.length }}</strong></span>
          <input
            v-model="filterKeyword"
            data-testid="cad-filter-keyword"
            class="input-sm"
            style="width: 190px"
            placeholder="组合搜索句柄 / 文字 / 图块 / 属性..."
          />
          <select v-model="filterLayer" class="input-sm" style="width: 135px">
            <option value="">全部图层</option>
            <option v-for="l in store.activeDrawing?.layers ?? []" :key="l.id" :value="l.name">
              {{ l.name }} ({{ l.entityCount }})
            </option>
          </select>
          <select v-model="filterType" class="input-sm" style="width: 125px">
            <option value="">全部图元类型</option>
            <option v-for="t in distinctEntityTypes" :key="t" :value="t">{{ t }}</option>
          </select>
          <button
            v-if="filterKeyword || filterLayer || filterType"
            type="button"
            class="btn"
            @click="filterKeyword = ''; filterLayer = ''; filterType = ''"
          >
            重置筛选
          </button>
          <div style="flex: 1"></div>
          <button type="button" class="btn" data-testid="btn-cad-export-csv" @click="exportCadData('CSV')">
            导出 CSV
          </button>
          <button type="button" class="btn primary" data-testid="btn-cad-export-json" @click="exportCadData('JSON')">
            导出 JSON
          </button>
        </div>

        <div class="table-scroll">
          <!-- Entities Tab -->
          <table v-if="sheetTab === 'entities'" class="data-table">
            <thead>
              <tr>
                <th>句柄</th>
                <th>类型</th>
                <th>图层</th>
                <th>坐标 X ({{ store.displayUnit }})</th>
                <th>坐标 Y ({{ store.displayUnit }})</th>
                <th>长度 / 面积</th>
                <th>图块 / 文字摘要</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="ent in filteredEntities.slice(0, 300)"
                :key="ent.id"
                :class="{ active: store.selectedCadEntityIds.includes(ent.id) }"
                @click="selectAndFocusEntity(ent)"
              >
                <td><code>{{ ent.handle }}</code></td>
                <td><b>{{ ent.type }}</b></td>
                <td>{{ ent.layer }}</td>
                <td>{{ fmtVal(ent.position.x) }}</td>
                <td>{{ fmtVal(ent.position.y) }}</td>
                <td>
                  <span v-if="ent.areaRaw !== undefined">{{ fmtAreaSqm(ent.areaRaw) }} m²</span>
                  <span v-else-if="ent.lengthRaw !== undefined">{{ fmtVal(ent.lengthRaw) }} {{ store.displayUnit }}</span>
                  <span v-else>-</span>
                </td>
                <td>{{ ent.blockName || ent.text || (ent.closed ? '闭合轮廓' : '-') }}</td>
              </tr>
            </tbody>
          </table>

          <!-- Blocks Tab -->
          <table v-else-if="sheetTab === 'blocks'" class="data-table">
            <thead>
              <tr>
                <th>句柄</th>
                <th>图块名称</th>
                <th>图层</th>
                <th>插入点 ({{ store.displayUnit }})</th>
                <th>旋转角</th>
                <th>ATTRIB 属性键值对</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="bi in filteredBlockInstances"
                :key="bi.id"
                :class="{ active: store.selectedCadEntityIds.includes(bi.entityId) }"
                @click="selectBlockInstance(bi.entityId)"
              >
                <td><code>{{ bi.handle }}</code></td>
                <td><b>{{ bi.blockName }}</b></td>
                <td>{{ bi.layer }}</td>
                <td>{{ fmtVal(bi.insertionPoint.x) }}, {{ fmtVal(bi.insertionPoint.y) }}</td>
                <td>{{ bi.rotationDeg }}°</td>
                <td>
                  <code v-if="Object.keys(bi.attributes).length">{{ JSON.stringify(bi.attributes) }}</code>
                  <span v-else style="color: #8294a7">无属性</span>
                </td>
              </tr>
            </tbody>
          </table>

          <!-- Texts Tab -->
          <table v-else-if="sheetTab === 'texts'" class="data-table">
            <thead>
              <tr>
                <th>句柄</th>
                <th>类型</th>
                <th>图层</th>
                <th>文字内容</th>
                <th>坐标 ({{ store.displayUnit }})</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="te in textEntities"
                :key="te.id"
                :class="{ active: store.selectedCadEntityIds.includes(te.id) }"
                @click="selectAndFocusEntity(te)"
              >
                <td><code>{{ te.handle }}</code></td>
                <td>{{ te.type }}</td>
                <td>{{ te.layer }}</td>
                <td><b>{{ te.text }}</b></td>
                <td>{{ fmtVal(te.position.x) }}, {{ fmtVal(te.position.y) }}</td>
              </tr>
            </tbody>
          </table>

          <!-- Dimensions Tab -->
          <table v-else-if="sheetTab === 'dimensions'" class="data-table">
            <thead>
              <tr>
                <th>句柄</th>
                <th>图层</th>
                <th>测量标注值</th>
                <th>显示文本</th>
                <th>定位坐标 ({{ store.displayUnit }})</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="de in dimensionEntities"
                :key="de.id"
                :class="{ active: store.selectedCadEntityIds.includes(de.id) }"
                @click="selectAndFocusEntity(de)"
              >
                <td><code>{{ de.handle }}</code></td>
                <td>{{ de.layer }}</td>
                <td><b>{{ de.measurement !== undefined ? fmtVal(de.measurement) : '-' }} {{ store.displayUnit }}</b></td>
                <td>{{ de.text }}</td>
                <td>{{ fmtVal(de.position.x) }}, {{ fmtVal(de.position.y) }}</td>
              </tr>
            </tbody>
          </table>

          <!-- Measurements Tab -->
          <table v-else-if="sheetTab === 'measurements'" class="data-table">
            <thead>
              <tr>
                <th>测量编号</th>
                <th>测量类型</th>
                <th>确定性计算结果</th>
                <th>采样点数</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="store.activeMeasurements2D.length === 0">
                <td colspan="5" style="text-align: center; padding: 18px; color: #7a8da1">
                  点击视口上方「测距 / 测面 / 测角 / 坐标」工具在图纸上捕捉采样即可生成确定性测量记录。
                </td>
              </tr>
              <tr v-for="m in store.activeMeasurements2D" :key="m.id">
                <td><code>{{ m.id }}</code></td>
                <td>{{ m.kind }}</td>
                <td><b>{{ m.valueFormatted }}</b></td>
                <td>{{ m.points.length }} 点</td>
                <td>
                  <button type="button" class="btn" style="height: 22px" @click="store.clearMeasurements2D()">清空测量</button>
                </td>
              </tr>
            </tbody>
          </table>

          <!-- Derived Corrections Tab -->
          <table v-else-if="sheetTab === 'corrections'" class="data-table">
            <thead>
              <tr>
                <th>修正 ID</th>
                <th>修正类别</th>
                <th>目标派生层</th>
                <th>内容 / 端点</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="store.activeCorrections2D.length === 0">
                <td colspan="5" style="text-align: center; padding: 18px; color: #7a8da1">
                  暂无派生补线或批注。使用「闭合补线 / 批注标记」生成的修正记录存于派生层 CAD_CORRECTION，并可同步至 M06 空间建模，绝不篡改原始文件。
                </td>
              </tr>
              <tr v-for="c in store.activeCorrections2D" :key="c.id">
                <td><code>{{ c.id }}</code></td>
                <td>{{ c.kind === 'patch_line' ? '墙体/区域闭合补线' : '审阅文字批注' }}</td>
                <td><code>{{ c.layer }}</code></td>
                <td>{{ c.text || `${c.points.length} 个捕捉端点` }}</td>
                <td>
                  <button type="button" class="btn" style="height: 22px" @click="store.clearCorrections2D()">清空派生层</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>

    <!-- Right Pane: Real Entity Property Inspector -->
    <aside class="pane-right">
      <div class="pane-title">
        <span>图元属性与证据检视</span>
        <span v-if="selectedEntity" class="pill ok">{{ selectedEntity.type }}</span>
      </div>
      <div class="pane-scroll">
        <template v-if="selectedEntity">
          <div class="inspector-section">
            <div class="section-head">
              <span>{{ selectedEntity.blockName || selectedEntity.text || `${selectedEntity.type} 图元` }}</span>
              <code>#{{ selectedEntity.handle }}</code>
            </div>
            <div class="kv-row"><span class="kv-key">内部对象 ID</span><span class="kv-val"><code>{{ selectedEntity.id }}</code></span></div>
            <div class="kv-row"><span class="kv-key">DXF 图元类型</span><span class="kv-val"><b>{{ selectedEntity.type }}</b></span></div>
            <div class="kv-row"><span class="kv-key">所属图层</span><span class="kv-val">{{ selectedEntity.layer }}</span></div>
            <div class="kv-row">
              <span class="kv-key">定位坐标</span>
              <span class="kv-val">
                X: {{ fmtVal(selectedEntity.position.x) }} {{ store.displayUnit }}<br />
                Y: {{ fmtVal(selectedEntity.position.y) }} {{ store.displayUnit }}
              </span>
            </div>
            <div class="kv-row">
              <span class="kv-key">包围盒尺寸</span>
              <span class="kv-val">
                {{ fmtVal(selectedEntity.bbox.maxX - selectedEntity.bbox.minX) }} ×
                {{ fmtVal(selectedEntity.bbox.maxY - selectedEntity.bbox.minY) }} {{ store.displayUnit }}
              </span>
            </div>
            <div v-if="selectedEntity.lengthRaw !== undefined" class="kv-row">
              <span class="kv-key">几何长度</span>
              <span class="kv-val">{{ fmtVal(selectedEntity.lengthRaw) }} {{ store.displayUnit }}</span>
            </div>
            <div v-if="selectedEntity.areaRaw !== undefined" class="kv-row">
              <span class="kv-key">闭合面积</span>
              <span class="kv-val"><b>{{ fmtAreaSqm(selectedEntity.areaRaw) }} m²</b></span>
            </div>
            <div v-if="selectedEntity.closed !== undefined" class="kv-row">
              <span class="kv-key">闭合状态</span>
              <span class="kv-val">{{ selectedEntity.closed ? '已闭合 (Closed)' : '未闭合 (Open)' }}</span>
            </div>
            <div v-if="selectedEntity.text" class="kv-row">
              <span class="kv-key">文字内容</span>
              <span class="kv-val"><b>{{ selectedEntity.text }}</b></span>
            </div>
          </div>

          <div v-if="selectedEntity.attributes && Object.keys(selectedEntity.attributes).length" class="inspector-section">
            <div class="section-head"><span>图块 ATTRIB 属性字段</span></div>
            <div v-for="(val, key) in selectedEntity.attributes" :key="key" class="kv-row">
              <span class="kv-key"><code>{{ key }}</code></span>
              <span class="kv-val"><b>{{ val }}</b></span>
            </div>
          </div>

          <div class="inspector-section" style="display: grid; gap: 7px">
            <button type="button" class="btn" @click="findSimilarEntities(selectedEntity)">
              筛选同类图元（同图层 + 同类型）
            </button>
            <button type="button" class="btn primary" @click="store.activeWorkspace = 'industry'">
              前往 M04 按规则批量提取此图纸
            </button>
          </div>
        </template>

        <template v-else>
          <div class="inspector-section">
            <div class="section-head"><span>当前图纸统计摘要</span></div>
            <template v-if="store.activeDrawing">
              <div class="kv-row"><span class="kv-key">文件名</span><span class="kv-val">{{ store.activeDrawing.fileName }}</span></div>
              <div class="kv-row"><span class="kv-key">图层总数</span><span class="kv-val">{{ store.activeDrawing.layerCount }}</span></div>
              <div class="kv-row"><span class="kv-key">模型空间图元</span><span class="kv-val">{{ store.activeDrawing.entityCount }}</span></div>
              <div class="kv-row"><span class="kv-key">图块定义 / 实例</span><span class="kv-val">{{ store.activeDrawing.blockDefinitionCount }} / {{ store.activeDrawing.blockInstanceCount }}</span></div>
              <div class="kv-row"><span class="kv-key">文字 / 尺寸标注</span><span class="kv-val">{{ store.activeDrawing.textCount }} / {{ store.activeDrawing.dimensionCount }}</span></div>
              <div class="kv-row">
                <span class="kv-key">图纸外包范围</span>
                <span class="kv-val">
                  {{ fmtVal(store.activeDrawing.extents.maxX - store.activeDrawing.extents.minX) }} ×
                  {{ fmtVal(store.activeDrawing.extents.maxY - store.activeDrawing.extents.minY) }} {{ store.displayUnit }}
                </span>
              </div>
            </template>
            <div class="info-callout" style="margin-top: 10px">
              在二维 WebGL 画布中直接点击任意图元，或在下方数据表中选择一行，即可联动定位并查看完整几何与图块属性。
            </div>
          </div>
        </template>
      </div>
    </aside>

    <!-- Non-destructive Annotation Dialog -->
    <div v-if="annotationInputOpen" class="modal-backdrop" @click.self="annotationInputOpen = false">
      <div class="modal-box" style="width: 420px" role="dialog" aria-label="添加派生批注">
        <div class="modal-head">
          <span>添加派生审阅批注 (CAD_CORRECTION)</span>
          <button type="button" class="btn" @click="annotationInputOpen = false">关闭</button>
        </div>
        <div class="modal-body">
          <label style="display: block; font-size: 12px; color: #5b6f84; margin-bottom: 6px">批注文字内容</label>
          <input v-model="annotationDraftText" class="input-sm" autofocus @keyup.enter="confirmAnnotation" />
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" @click="annotationInputOpen = false">取消</button>
          <button type="button" class="btn primary" @click="confirmAnnotation">确认标注</button>
        </div>
      </div>
    </div>
  </div>
</template>
