<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { ModelQualityReport } from '@cad-studio/contracts';
import {
  autoRepairParametricConfig,
  buildDefaultMasterplanSurround,
  evaluateParametricModelQuality,
  exportParametricBuildingGlb,
  extractParametricConfigFromDrawing,
  polygonArea2D,
  polylineLength2D,
} from '@cad-studio/geometry';
import { ModelViewportController } from '@cad-studio/model-engine';
import { studioApi } from '../api/client';
import { useStudioStore } from '../stores/studio';
import { formatBytes } from '../utils/export';
import SvgIcon from '../components/SvgIcon.vue';

const store = useStudioStore();

const previewHostRef = ref<HTMLElement | null>(null);
let previewController: ModelViewportController | null = null;

const activeStep = ref<1 | 2 | 3 | 4>(1);
const sheetTab = ref<'floors' | 'walls' | 'openings' | 'site' | 'devices' | 'quality'>('floors');
const building = ref(false);
const lastGlbBuffer = ref<ArrayBuffer | null>(null);
const lastPreviewStats = ref<{ meshCount: number; triangleCount: number; byteSize: number }>({
  meshCount: 0,
  triangleCount: 0,
  byteSize: 0,
});
const qualityReport = ref<ModelQualityReport | null>(null);

const visibleFloorCount = computed(
  () => store.parametricConfig.floors.filter((f) => f.visible).length
);

const totalHeightM = computed(() =>
  Number(
    store.parametricConfig.floors
      .filter((f) => f.visible)
      .reduce((acc, f) => acc + f.heightM, 0)
      .toFixed(2)
  )
);

const curvedWallCount = computed(
  () => store.parametricConfig.walls.filter((w) => Math.abs(w.bulge ?? 0) > 1e-3 || w.isCurtain).length
);

const siteElementCount = computed(() => {
  if (!store.parametricConfig.siteEnabled) return 0;
  return (store.parametricConfig.plots?.length ?? 0) + (store.parametricConfig.roads?.length ?? 0);
});

const primaryExtWall = computed(
  () => store.parametricConfig.walls.find((w) => w.exterior) ?? store.parametricConfig.walls[0] ?? null
);

const primaryCurtainBulge = computed<number>({
  get() {
    return Number((primaryExtWall.value?.bulge ?? 0).toFixed(2));
  },
  set(val: number) {
    const w = primaryExtWall.value;
    if (!w) return;
    const clamped = Math.max(-0.8, Math.min(0.8, Number(val) || 0));
    w.bulge = clamped;
    w.isCurtain = Math.abs(clamped) > 0.01;
  },
});

const primaryRoadWidthM = computed<number>({
  get() {
    return store.parametricConfig.roads?.[0]?.widthM ?? 6.0;
  },
  set(val: number) {
    const nextW = Math.max(2.5, Math.min(28, Number(val) || 6.0));
    for (const rd of store.parametricConfig.roads ?? []) {
      rd.widthM = nextW;
    }
  },
});

async function syncFromActiveDrawingAndRebuild() {
  if (store.active2DVersionId) {
    try {
      const drw = await store.ensureDrawingParsedHeadless(store.active2DVersionId);
      store.parametricConfig = extractParametricConfigFromDrawing(drw, store.activeCorrections2D);
    } catch {
      // Fallback to current parametricConfig if active 2D is unconverted DWG or raster PDF
    }
  }
  await rebuildGlbPreview();
}

async function switchSourceDrawingResource(resourceId: string) {
  const res = store.drawingResources.find((r) => r.id === resourceId);
  if (!res) return;
  await store.openResourceVersion(res, res.currentVersionId, false);
  await syncFromActiveDrawingAndRebuild();
}

async function rebuildGlbPreview() {
  if (!previewHostRef.value) return;
  building.value = true;
  try {
    // Ensure roof & site defaults exist on restored configs
    if (!store.parametricConfig.roofType) store.parametricConfig.roofType = 'flat';
    if (store.parametricConfig.roofPitchDeg === undefined) store.parametricConfig.roofPitchDeg = 22;
    if (store.parametricConfig.roofOverhangM === undefined) store.parametricConfig.roofOverhangM = 0.6;
    if (!store.parametricConfig.plots?.length && !store.parametricConfig.roads?.length) {
      const defSite = buildDefaultMasterplanSurround(store.parametricConfig.walls);
      store.parametricConfig.plots = defSite.plots;
      store.parametricConfig.roads = defSite.roads;
    }

    qualityReport.value = evaluateParametricModelQuality(store.parametricConfig);

    if (!previewController) {
      previewController = new ModelViewportController(previewHostRef.value);
      previewController.init(store.theme);
    }
    const glbBuf = await exportParametricBuildingGlb(store.parametricConfig);
    lastGlbBuffer.value = glbBuf;
    const snap = await previewController.loadModelBuffer(
      'parametric_building.glb',
      glbBuf,
      {
        resourceId: 'PARAMETRIC-PREVIEW',
        resourceVersionId: store.active2DVersionId || 'PREVIEW-V1',
        format: 'GLB',
      },
      store.theme
    );
    lastPreviewStats.value = {
      meshCount: snap.meshCount,
      triangleCount: snap.triangleCount,
      byteSize: glbBuf.byteLength,
    };
  } catch (err) {
    store.showToast(`参数化三维构建失败: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    building.value = false;
  }
}

async function runDeterministicAutoRepair() {
  const { config: repaired, fixesApplied } = autoRepairParametricConfig(store.parametricConfig);
  store.parametricConfig = repaired;
  await rebuildGlbPreview();
  if (fixesApplied.length > 0) {
    store.showToast(`已自动修复 ${fixesApplied.length} 项几何/量纲问题：${fixesApplied[0]}`);
  } else {
    store.showToast('当前模型几何质量已达最优，无需修复');
  }
}

function regenerateMasterplanSurround() {
  const site = buildDefaultMasterplanSurround(store.parametricConfig.walls);
  store.parametricConfig.plots = site.plots;
  store.parametricConfig.roads = site.roads;
  store.parametricConfig.siteEnabled = true;
  sheetTab.value = 'site';
  void rebuildGlbPreview();
}

function addStandardFloor() {
  const nextNo = store.parametricConfig.floors.length + 1;
  store.parametricConfig.floors.push({
    id: `F0${nextNo}`,
    name: `${nextNo}F 标准层`,
    heightM: 3.6,
    wallHeightM: 3.2,
    slabThicknessM: 0.22,
    wallThicknessM: 0.24,
    visible: true,
  });
  void rebuildGlbPreview();
}

function removeTopFloor() {
  if (store.parametricConfig.floors.length <= 1) return;
  store.parametricConfig.floors.pop();
  void rebuildGlbPreview();
}

async function exportBinaryGlbArtifact() {
  const q = qualityReport.value ?? evaluateParametricModelQuality(store.parametricConfig);
  qualityReport.value = q;
  if (q.grade === 'BLOCKED') {
    store.showToast('模型质量门禁拦截：存在非法量纲或空网格，请先点击「一键自动修复几何」');
    sheetTab.value = 'quality';
    return;
  }

  const glbBuf = lastGlbBuffer.value ?? (await exportParametricBuildingGlb(store.parametricConfig));
  lastGlbBuffer.value = glbBuf;
  const base = store.parametricConfig.sourceFileName.replace(/\.[^.]+$/, '');
  const fileName = `${base}_${visibleFloorCount.value}F_parametric.glb`;

  if (store.activeProjectId) {
    await studioApi.createJob(store.activeProjectId, {
      jobType: 'build_3d',
      name: `参数化三维空间建模 (${fileName})`,
      inputRefs: store.active2DVersionId ? [store.active2DVersionId] : [],
      parameters: {
        floors: visibleFloorCount.value,
        walls: store.parametricConfig.walls.length,
        curvedWalls: curvedWallCount.value,
        facadeStyle: store.parametricConfig.facadeStyle,
        roofType: store.parametricConfig.roofType ?? 'flat',
        roofPitchDeg: store.parametricConfig.roofPitchDeg ?? 0,
        siteEnabled: Boolean(store.parametricConfig.siteEnabled),
        qualityScore: q.score,
      },
      status: 'succeeded',
      progress: 100,
      summary: `质量评分 ${q.score}/100 (${q.grade}) · 生成标准二进制 GLB (${formatBytes(glbBuf.byteLength)}, ${lastPreviewStats.value.triangleCount} 三角面)`,
    });
  }

  await store.archiveAndDownloadArtifact({
    name: fileName,
    artifactKind: 'parametric_glb',
    format: 'GLB',
    mimeType: 'model/gltf-binary',
    reviewScope: 'raw',
    recordCount: lastPreviewStats.value.meshCount,
    sourceVersionIds: store.active2DVersionId ? [store.active2DVersionId] : [],
    content: glbBuf,
  });
}

async function exportSemanticJsonArtifact() {
  const base = store.parametricConfig.sourceFileName.replace(/\.[^.]+$/, '');
  await store.archiveAndDownloadArtifact({
    name: `${base}_parametric_building.json`,
    artifactKind: 'parametric_config',
    format: 'JSON',
    mimeType: 'application/json;charset=utf-8',
    reviewScope: 'raw',
    recordCount: store.parametricConfig.walls.length + store.parametricConfig.floors.length,
    sourceVersionIds: store.active2DVersionId ? [store.active2DVersionId] : [],
    content: JSON.stringify(
      {
        config: store.parametricConfig,
        qualityReport: qualityReport.value ?? evaluateParametricModelQuality(store.parametricConfig),
      },
      null,
      2
    ),
  });
}

async function ingestGlbAndOpenInM03() {
  const q = qualityReport.value ?? evaluateParametricModelQuality(store.parametricConfig);
  qualityReport.value = q;
  if (q.grade === 'BLOCKED') {
    store.showToast('模型质量门禁拦截：存在非法量纲或空网格，请先点击「一键自动修复几何」');
    sheetTab.value = 'quality';
    return;
  }
  const glbBuf = lastGlbBuffer.value ?? (await exportParametricBuildingGlb(store.parametricConfig));
  const base = store.parametricConfig.sourceFileName.replace(/\.[^.]+$/, '');
  const file = new File([glbBuf], `${base}_${visibleFloorCount.value}F_model.glb`, {
    type: 'model/gltf-binary',
  });
  await store.uploadEngineeringFile(file, {
    name: `${base} 参数化三维模型 (${visibleFloorCount.value}F)`,
    versionLabel: 'V1 参数化生成',
    autoOpen: true,
  });
}

onMounted(() => {
  void syncFromActiveDrawingAndRebuild();
});

onBeforeUnmount(() => {
  previewController?.destroy();
  previewController = null;
});
</script>

<template>
  <div class="workbench-grid">
    <!-- Left Pane: 4-Stage White-Box Parametric Pipeline -->
    <aside class="pane-left">
      <div class="pane-title"><span>M06 白箱参数化建模流程</span></div>
      <div class="pane-scroll" style="padding: 10px 11px">
        <div style="display: grid; gap: 6px; margin-bottom: 12px">
          <button
            type="button"
            class="tree-row"
            :class="{ active: activeStep === 1 }"
            @click="activeStep = 1"
          >
            <b>1. 图纸/PDF矢量预处理</b>
          </button>
          <button
            type="button"
            class="tree-row"
            :class="{ active: activeStep === 2 }"
            @click="activeStep = 2"
          >
            <b>2. 楼层层高与弧形幕墙</b>
          </button>
          <button
            type="button"
            class="tree-row"
            :class="{ active: activeStep === 3 }"
            @click="activeStep = 3; sheetTab = 'site'"
          >
            <b>3. 斜屋顶裁剪与总图道路</b>
          </button>
          <button
            type="button"
            class="tree-row"
            :class="{ active: activeStep === 4 }"
            @click="activeStep = 4; sheetTab = 'quality'"
          >
            <b>4. 质量质检与 GLB 输出</b>
          </button>
        </div>

        <div class="info-callout" style="margin-bottom: 10px">
          <div><b>当前图纸几何来源 (DXF / 矢量PDF)</b></div>
          <select
            class="input-sm"
            style="margin-top: 5px; margin-bottom: 6px"
            :value="store.active2DEntry?.resource.id ?? ''"
            @change="switchSourceDrawingResource(($event.target as HTMLSelectElement).value)"
          >
            <option
              v-for="r in store.drawingResources.filter((x) => x.format === 'DXF' || (x.versions?.find((v) => v.id === x.currentVersionId) ?? x.versions?.[0])?.parseStatus === 'converted')"
              :key="r.id"
              :value="r.id"
            >
              [{{ r.format }}] {{ r.name }}
            </option>
          </select>
          <div>提取墙段：<b>{{ store.parametricConfig.walls.length }}</b> 段 (弧墙/幕墙 <b>{{ curvedWallCount }}</b>)</div>
          <div>总图要素：<b>{{ siteElementCount }}</b> 项 (道路/地块)</div>
          <div>映射设备：<b>{{ store.parametricConfig.devices.length }}</b> 台</div>
        </div>

        <button
          type="button"
          class="btn"
          style="width: 100%; margin-bottom: 10px"
          @click="syncFromActiveDrawingAndRebuild"
        >
          从当前激活图纸重新提取轮廓
        </button>

        <div style="font-size: 11.5px; font-weight: 700; margin-bottom: 6px">
          楼层结构树 ({{ visibleFloorCount }} 层 · 总高 {{ totalHeightM }} m)
        </div>
        <div
          v-for="fl in store.parametricConfig.floors"
          :key="fl.id"
          class="layer-item"
          style="grid-template-columns: 18px 1fr auto"
        >
          <input v-model="fl.visible" type="checkbox" @change="rebuildGlbPreview" />
          <span><b>{{ fl.name }}</b></span>
          <span style="color: #6e8296">{{ fl.heightM }} m</span>
        </div>
        <div style="display: flex; gap: 6px; margin-top: 8px">
          <button type="button" class="btn" style="flex: 1" @click="addStandardFloor">＋ 增加标准层</button>
          <button type="button" class="btn" @click="removeTopFloor">－ 减层</button>
        </div>
      </div>
    </aside>

    <!-- Center Pane: Live Binary GLB WebGL Preview + Parametric Elements Table -->
    <main class="pane-mid">
      <div class="viewport-stage" :class="{ light: store.theme === 'light' }" data-testid="parametric-viewport-stage">
        <div ref="previewHostRef" class="engine-host"></div>

        <div class="viewport-hud-top">
          <span>实时 GLB 三维预览</span>
          <span>|</span>
          <button type="button" @click="previewController?.setCameraPreset('iso')">等轴</button>
          <button type="button" @click="previewController?.setCameraPreset('top')">俯视</button>
          <button type="button" @click="previewController?.setCameraPreset('front')">立面</button>
          <button type="button" @click="previewController?.fitToWindow(true)">全图</button>
        </div>

        <div class="viewport-badge-bottom">
          <span v-if="building">正在生成二进制 glTF 2.0 网格与三维质检...</span>
          <span v-else>
            实时二进制 GLB ({{ formatBytes(lastPreviewStats.byteSize) }}) · {{ lastPreviewStats.meshCount }} 构件网格 ·
            {{ lastPreviewStats.triangleCount }} 三角面 · 质量评分 {{ qualityReport?.score ?? 100 }}/100 ({{ qualityReport?.grade ?? 'A' }})
          </span>
        </div>
      </div>

      <section class="bottom-sheet">
        <div class="sheet-tabs">
          <button type="button" :class="{ active: sheetTab === 'floors' }" @click="sheetTab = 'floors'">
            楼层 ({{ store.parametricConfig.floors.length }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'walls' }" @click="sheetTab = 'walls'">
            墙段与弧幕 ({{ store.parametricConfig.walls.length }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'openings' }" @click="sheetTab = 'openings'">
            门窗洞口 ({{ store.parametricConfig.openings.length }})
          </button>
          <button type="button" data-testid="parametric-tab-site" :class="{ active: sheetTab === 'site' }" @click="sheetTab = 'site'">
            总图道路与地块 ({{ (store.parametricConfig.roads?.length ?? 0) + (store.parametricConfig.plots?.length ?? 0) }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'devices' }" @click="sheetTab = 'devices'">
            三维设备 ({{ store.parametricConfig.devices.length }})
          </button>
          <button type="button" data-testid="parametric-tab-quality" :class="{ active: sheetTab === 'quality' }" @click="sheetTab = 'quality'">
            生成质量质检 ({{ qualityReport?.score ?? 100 }}分)
          </button>
        </div>

        <div class="sheet-toolbar">
          <span class="stat-chip">楼层<strong>{{ visibleFloorCount }}</strong></span>
          <span class="stat-chip ok">总高<strong>{{ totalHeightM }} m</strong></span>
          <span
            v-if="qualityReport"
            class="stat-chip"
            :class="qualityReport.passed ? 'ok' : 'warn'"
            data-testid="parametric-quality-badge"
          >
            质量门禁<strong>{{ qualityReport.score }}分 ({{ qualityReport.grade }})</strong>
          </span>
          <div style="flex: 1"></div>
          <button
            v-if="qualityReport && (!qualityReport.passed || qualityReport.score < 98)"
            type="button"
            class="btn"
            @click="runDeterministicAutoRepair"
          >
            一键自动修复几何
          </button>
          <button type="button" class="btn" @click="exportSemanticJsonArtifact">导出参数 JSON</button>
          <button type="button" class="btn" @click="ingestGlbAndOpenInM03">入库并在 M03 打开</button>
          <button
            type="button"
            class="btn primary"
            data-testid="btn-export-parametric-glb"
            @click="exportBinaryGlbArtifact"
          >
            <SvgIcon name="export" /><span>导出二进制 GLB</span>
          </button>
        </div>

        <div class="table-scroll">
          <table v-if="sheetTab === 'floors'" class="data-table">
            <thead>
              <tr>
                <th>楼层编码</th>
                <th>楼层名称</th>
                <th>层高 (m)</th>
                <th>净墙高 (m)</th>
                <th>楼板厚 (m)</th>
                <th>墙厚 (m)</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="fl in store.parametricConfig.floors" :key="fl.id">
                <td><code>{{ fl.id }}</code></td>
                <td><b>{{ fl.name }}</b></td>
                <td>{{ fl.heightM }}</td>
                <td>{{ fl.wallHeightM }}</td>
                <td>{{ fl.slabThicknessM }}</td>
                <td>{{ fl.wallThicknessM }}</td>
              </tr>
            </tbody>
          </table>

          <table v-else-if="sheetTab === 'walls'" class="data-table">
            <thead>
              <tr>
                <th>墙段 ID</th>
                <th>名称</th>
                <th>起点 (m)</th>
                <th>终点 (m)</th>
                <th>弧度 Bulge</th>
                <th>幕墙属性</th>
                <th>来源句柄</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="w in store.parametricConfig.walls" :key="w.id">
                <td><code>{{ w.id }}</code></td>
                <td><b>{{ w.name }}</b></td>
                <td>{{ w.x1 }}, {{ w.y1 }}</td>
                <td>{{ w.x2 }}, {{ w.y2 }}</td>
                <td>
                  <input
                    v-model.number="w.bulge"
                    type="number"
                    step="0.05"
                    min="-0.8"
                    max="0.8"
                    class="input-sm"
                    style="width: 72px; height: 23px"
                    @change="rebuildGlbPreview"
                  />
                </td>
                <td>
                  <label style="display: inline-flex; align-items: center; gap: 4px; font-size: 11px">
                    <input v-model="w.isCurtain" type="checkbox" @change="rebuildGlbPreview" />
                    {{ w.isCurtain ? '弧形/玻璃幕墙' : w.exterior ? '外墙实体' : '室内隔墙' }}
                  </label>
                </td>
                <td><code>{{ w.sourceHandle ? `#${w.sourceHandle}` : '参数/补线' }}</code></td>
              </tr>
            </tbody>
          </table>

          <table v-else-if="sheetTab === 'openings'" class="data-table">
            <thead>
              <tr>
                <th>洞口 ID</th>
                <th>构件类别</th>
                <th>宿主墙段</th>
                <th>墙内偏移 (m)</th>
                <th>宽 × 高 (m)</th>
                <th>窗台高 (m)</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="op in store.parametricConfig.openings" :key="op.id">
                <td><code>{{ op.id }}</code></td>
                <td><b>{{ op.kind === 'door' ? '标准门' : '采光窗' }}</b></td>
                <td><code>{{ op.wallId }}</code></td>
                <td>{{ op.offsetM }}</td>
                <td>{{ op.widthM }} × {{ op.heightM }}</td>
                <td>{{ op.sillM }}</td>
              </tr>
            </tbody>
          </table>

          <table v-else-if="sheetTab === 'site'" class="data-table">
            <thead>
              <tr>
                <th>要素 ID</th>
                <th>总图类别</th>
                <th>名称</th>
                <th>几何指标 (米制)</th>
                <th>标高 (m)</th>
                <th>来源图元</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="rd in store.parametricConfig.roads ?? []" :key="rd.id">
                <td><code>{{ rd.id }}</code></td>
                <td><span class="pill ok">车行道路 + 路缘石</span></td>
                <td><b>{{ rd.name }}</b></td>
                <td>中心线长 {{ polylineLength2D(rd.centerline, false).toFixed(1) }} m · 路幅宽 {{ rd.widthM }} m</td>
                <td>{{ rd.elevationM }} m</td>
                <td><code>{{ rd.sourceHandle ? `#${rd.sourceHandle}` : '总图环路生成' }}</code></td>
              </tr>
              <tr v-for="plt in store.parametricConfig.plots ?? []" :key="plt.id">
                <td><code>{{ plt.id }}</code></td>
                <td><span class="pill">{{ plt.usage === 'greenbelt' ? '生态绿地' : plt.usage === 'plaza' ? '硬质广场' : '用地红线地块' }}</span></td>
                <td><b>{{ plt.name }}</b></td>
                <td>闭合多边形面积 {{ polygonArea2D(plt.polygon).toFixed(1) }} m² ({{ plt.polygon.length }} 顶点)</td>
                <td>{{ plt.elevationM }} m</td>
                <td><code>{{ plt.sourceHandle ? `#${plt.sourceHandle}` : '总图基底生成' }}</code></td>
              </tr>
            </tbody>
          </table>

          <table v-else-if="sheetTab === 'devices'" class="data-table">
            <thead>
              <tr>
                <th>三维设备 ID</th>
                <th>设备标识</th>
                <th>专业</th>
                <th>楼层</th>
                <th>安装位置 (X, Y, Z m)</th>
                <th>来源图块句柄</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="dev in store.parametricConfig.devices" :key="dev.id">
                <td><code>{{ dev.id }}</code></td>
                <td><b>{{ dev.name }}</b></td>
                <td>{{ dev.category }}</td>
                <td>{{ dev.floorId }}</td>
                <td>{{ dev.xM }}, {{ dev.yM }}, {{ dev.zM }}</td>
                <td><code>#{{ dev.sourceHandle }}</code></td>
              </tr>
            </tbody>
          </table>

          <table v-else class="data-table">
            <thead>
              <tr>
                <th>质检维度</th>
                <th>检查项</th>
                <th>状态</th>
                <th>确定性几何/物理核验结论</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="chk in qualityReport?.checks ?? []" :key="chk.code">
                <td><code>{{ chk.category }}</code></td>
                <td><b>{{ chk.title }}</b></td>
                <td>
                  <span class="pill" :class="chk.severity === 'pass' ? 'ok' : 'warn'">
                    {{ chk.severity === 'pass' ? '通过' : chk.severity === 'warning' ? '警告' : '阻断' }}
                  </span>
                </td>
                <td>{{ chk.detail }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>

    <!-- Right Pane: Editable Parametric Controls -->
    <aside class="pane-right">
      <div class="pane-title"><span>建筑/幕墙/斜屋顶/总图参数重算</span></div>
      <div class="pane-scroll">
        <div class="inspector-section" v-if="qualityReport">
          <div class="section-head">
            <span>三维生成质量门禁</span>
            <span class="pill" :class="qualityReport.passed ? 'ok' : 'warn'">
              {{ qualityReport.score }} / 100 · {{ qualityReport.grade }}
            </span>
          </div>
          <div style="font-size: 11px; color: #5d7287; line-height: 1.6">
            <div>包络尺寸：<b>{{ qualityReport.metrics.bboxMeters.join(' × ') }} m</b></div>
            <div>外墙闭合率：<b>{{ (qualityReport.metrics.perimeterClosedRatio * 100).toFixed(0) }}%</b> · 洞口合规：<b>{{ (qualityReport.metrics.validOpeningRatio * 100).toFixed(0) }}%</b></div>
            <div>NaN 非法顶点：<b>{{ qualityReport.metrics.nanVertexCount }}</b></div>
          </div>
        </div>

        <div class="inspector-section">
          <div class="section-head"><span>标准层与弧形玻璃幕墙</span></div>
          <div v-if="store.parametricConfig.floors[0]" style="display: grid; gap: 8px">
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
              <div>
                <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">首层层高 (m)</label>
                <input
                  v-model.number="store.parametricConfig.floors[0].heightM"
                  type="number"
                  step="0.1"
                  min="2.4"
                  max="12"
                  class="input-sm"
                />
              </div>
              <div>
                <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">墙体厚度 (m)</label>
                <input
                  v-model.number="store.parametricConfig.floors[0].wallThicknessM"
                  type="number"
                  step="0.02"
                  min="0.1"
                  max="1.0"
                  class="input-sm"
                />
              </div>
            </div>
            <div>
              <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">立面外观样式</label>
              <select v-model="store.parametricConfig.facadeStyle" class="input-sm">
                <option value="curtain_wall">竖挺横梁玻璃幕墙立面</option>
                <option value="ribbon_window">横向带形窗立面</option>
                <option value="concrete">实体清水混凝土立面</option>
              </select>
            </div>
            <div>
              <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">
                主立面弧形幕墙曲率 Bulge ({{ primaryCurtainBulge }} · 0=平直)
              </label>
              <input
                v-model.number="primaryCurtainBulge"
                data-testid="input-curtain-bulge"
                type="number"
                step="0.05"
                min="-0.65"
                max="0.65"
                class="input-sm"
              />
            </div>
          </div>
        </div>

        <div class="inspector-section">
          <div class="section-head"><span>屋顶造型与半空间布尔裁剪</span></div>
          <div style="display: grid; gap: 8px">
            <div>
              <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">屋顶结构类型</label>
              <select v-model="store.parametricConfig.roofType" data-testid="select-roof-type" class="input-sm">
                <option value="flat">平屋顶 + 女儿墙围护</option>
                <option value="gable">双坡斜屋顶（山墙半空间布尔裁剪）</option>
                <option value="hip">四坡斜屋顶（四向坡面交汇裁剪）</option>
                <option value="shed">单坡节能斜屋顶（侧山墙布尔裁剪）</option>
              </select>
            </div>
            <div v-if="store.parametricConfig.roofType && store.parametricConfig.roofType !== 'flat'" style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
              <div>
                <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">屋面坡角 (°)</label>
                <input
                  v-model.number="store.parametricConfig.roofPitchDeg"
                  type="number"
                  step="1"
                  min="8"
                  max="45"
                  class="input-sm"
                />
              </div>
              <div>
                <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">挑檐出挑 (m)</label>
                <input
                  v-model.number="store.parametricConfig.roofOverhangM"
                  type="number"
                  step="0.1"
                  min="0.2"
                  max="1.8"
                  class="input-sm"
                />
              </div>
            </div>
            <div v-else>
              <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">屋顶女儿墙高度 (m)</label>
              <input
                v-model.number="store.parametricConfig.parapetHeightM"
                type="number"
                step="0.05"
                min="0"
                max="2.5"
                class="input-sm"
              />
            </div>
          </div>
        </div>

        <div class="inspector-section">
          <div class="section-head"><span>总平面道路、地块与底座</span></div>
          <div style="display: grid; gap: 8px">
            <label style="display: flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 600">
              <input
                v-model="store.parametricConfig.siteEnabled"
                data-testid="chk-parametric-site"
                type="checkbox"
              />
              生成总平面地块、广场绿地与车行道
            </label>
            <div v-if="store.parametricConfig.siteEnabled" style="display: grid; grid-template-columns: 1fr auto; gap: 6px; align-items: end">
              <div>
                <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">园区道路路幅宽 (m)</label>
                <input v-model.number="primaryRoadWidthM" type="number" step="0.5" min="3" max="24" class="input-sm" />
              </div>
              <button type="button" class="btn" style="height: 28px" @click="regenerateMasterplanSurround">
                重置环路
              </button>
            </div>
            <label style="display: flex; align-items: center; gap: 7px; font-size: 12px">
              <input v-model="store.parametricConfig.includePodium" type="checkbox" />
              生成建筑室外散水底座
            </label>
            <label style="display: flex; align-items: center; gap: 7px; font-size: 12px">
              <input v-model="store.parametricConfig.includeEntrance" type="checkbox" />
              生成主入口雨棚构件
            </label>
          </div>
        </div>

        <div class="inspector-section">
          <button
            type="button"
            class="btn primary"
            data-testid="btn-rebuild-parametric"
            style="width: 100%; height: 33px"
            @click="rebuildGlbPreview"
          >
            应用参数并重新生成三维预览
          </button>
        </div>
      </div>
    </aside>
  </div>
</template>
