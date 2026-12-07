<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  exportParametricBuildingGlb,
  extractParametricConfigFromDrawing,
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
const sheetTab = ref<'floors' | 'walls' | 'openings' | 'devices'>('floors');
const building = ref(false);
const lastGlbBuffer = ref<ArrayBuffer | null>(null);
const lastPreviewStats = ref<{ meshCount: number; triangleCount: number; byteSize: number }>({
  meshCount: 0,
  triangleCount: 0,
  byteSize: 0,
});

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

async function syncFromActiveDrawingAndRebuild() {
  if (store.active2DVersionId) {
    try {
      const drw = await store.ensureDrawingParsedHeadless(store.active2DVersionId);
      store.parametricConfig = extractParametricConfigFromDrawing(drw, store.activeCorrections2D);
    } catch {
      // Fallback to current parametricConfig if active 2D is unconverted DWG
    }
  }
  await rebuildGlbPreview();
}

async function rebuildGlbPreview() {
  if (!previewHostRef.value) return;
  building.value = true;
  try {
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
        facadeStyle: store.parametricConfig.facadeStyle,
      },
      status: 'succeeded',
      progress: 100,
      summary: `生成标准二进制 GLB (${formatBytes(glbBuf.byteLength)}, ${lastPreviewStats.value.triangleCount} 三角面)`,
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
    content: JSON.stringify(store.parametricConfig, null, 2),
  });
}

async function ingestGlbAndOpenInM03() {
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
            <b>1. 图纸墙体与单位预处理</b>
          </button>
          <button
            type="button"
            class="tree-row"
            :class="{ active: activeStep === 2 }"
            @click="activeStep = 2"
          >
            <b>2. 楼层层高与墙板厚度</b>
          </button>
          <button
            type="button"
            class="tree-row"
            :class="{ active: activeStep === 3 }"
            @click="activeStep = 3"
          >
            <b>3. 门窗洞口、立面与设备</b>
          </button>
          <button
            type="button"
            class="tree-row"
            :class="{ active: activeStep === 4 }"
            @click="activeStep = 4"
          >
            <b>4. 模型检查与 GLB 成果输出</b>
          </button>
        </div>

        <div class="info-callout" style="margin-bottom: 12px">
          <div><b>当前图纸几何来源</b></div>
          <div style="margin-top: 3px">{{ store.parametricConfig.sourceFileName }}</div>
          <div>提取墙段：<b>{{ store.parametricConfig.walls.length }}</b> 段 (图层 <code>{{ store.parametricConfig.wallLayer }}</code>)</div>
          <div>联动补线：<b>{{ store.activeCorrections2D.filter((c) => c.kind === 'patch_line').length }}</b> 条</div>
          <div>映射设备：<b>{{ store.parametricConfig.devices.length }}</b> 台</div>
        </div>

        <button
          type="button"
          class="btn"
          style="width: 100%; margin-bottom: 10px"
          @click="syncFromActiveDrawingAndRebuild"
        >
          从当前激活 DXF 图纸重新提取轮廓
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
          <span v-if="building">正在生成二进制 glTF 2.0 网格...</span>
          <span v-else>
            实时二进制 GLB ({{ formatBytes(lastPreviewStats.byteSize) }}) · {{ lastPreviewStats.meshCount }} 构件网格 ·
            {{ lastPreviewStats.triangleCount }} 三角面 · 局部米制 (Y-Up)
          </span>
        </div>
      </div>

      <section class="bottom-sheet">
        <div class="sheet-tabs">
          <button type="button" :class="{ active: sheetTab === 'floors' }" @click="sheetTab = 'floors'">
            楼层与楼板 ({{ store.parametricConfig.floors.length }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'walls' }" @click="sheetTab = 'walls'">
            提取墙段 ({{ store.parametricConfig.walls.length }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'openings' }" @click="sheetTab = 'openings'">
            门窗洞口 ({{ store.parametricConfig.openings.length }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'devices' }" @click="sheetTab = 'devices'">
            三维标准设备布置 ({{ store.parametricConfig.devices.length }})
          </button>
        </div>

        <div class="sheet-toolbar">
          <span class="stat-chip">楼层<strong>{{ visibleFloorCount }}</strong></span>
          <span class="stat-chip ok">总高<strong>{{ totalHeightM }} m</strong></span>
          <div style="flex: 1"></div>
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
                <th>内外墙属性</th>
                <th>来源图元句柄</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="w in store.parametricConfig.walls" :key="w.id">
                <td><code>{{ w.id }}</code></td>
                <td><b>{{ w.name }}</b></td>
                <td>{{ w.x1 }}, {{ w.y1 }}</td>
                <td>{{ w.x2 }}, {{ w.y2 }}</td>
                <td>{{ w.exterior ? '外墙轮廓' : '室内隔墙' }}</td>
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

          <table v-else class="data-table">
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
        </div>
      </section>
    </main>

    <!-- Right Pane: Editable Parametric Controls -->
    <aside class="pane-right">
      <div class="pane-title"><span>建筑参数配置与实时重算</span></div>
      <div class="pane-scroll">
        <div class="inspector-section">
          <div class="section-head"><span>标准层几何参数</span></div>
          <div v-if="store.parametricConfig.floors[0]" style="display: grid; gap: 9px">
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
            <div>
              <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">楼板厚度 (m)</label>
              <input
                v-model.number="store.parametricConfig.floors[0].slabThicknessM"
                type="number"
                step="0.02"
                min="0.1"
                max="0.6"
                class="input-sm"
              />
            </div>
          </div>
        </div>

        <div class="inspector-section">
          <div class="section-head"><span>立面外观、屋顶与底座</span></div>
          <div style="display: grid; gap: 9px">
            <div>
              <label style="display: block; font-size: 11px; color: #65798e; margin-bottom: 3px">立面幕墙样式</label>
              <select v-model="store.parametricConfig.facadeStyle" class="input-sm">
                <option value="curtain_wall">玻璃幕墙立面</option>
                <option value="ribbon_window">横向带形窗立面</option>
                <option value="concrete">实体清水混凝土立面</option>
              </select>
            </div>
            <div>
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
