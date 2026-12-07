<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ModelNode } from '@cad-studio/contracts';
import { ModelViewportController } from '@cad-studio/model-engine';
import { studioApi } from '../api/client';
import { useStudioStore } from '../stores/studio';
import { toCsvWithBom } from '../utils/export';
import SvgIcon from '../components/SvgIcon.vue';

const store = useStudioStore();

const engineHostRef = ref<HTMLElement | null>(null);
let controller: ModelViewportController | null = null;

const loadingModel = ref(false);
const loadError = ref('');

// Left tree controls
const treeMode = ref<'hierarchy' | 'ifcClass'>('hierarchy');
const nodeSearch = ref('');
const hiddenNodeIds = ref<Set<string>>(new Set());

// Viewport display, section & explode controls
const displayStyle = ref<'shaded_edges' | 'shaded' | 'wireframe' | 'xray'>('shaded_edges');
const activeTool3D = ref<'pick' | 'measure_distance'>('pick');
const sectionAxis = ref<'none' | 'x' | 'y' | 'z'>('none');
const sectionRatio = ref(0.55);
const sectionInverted = ref(false);
const explodeFactor = ref(0);
const showLink2D = ref(false);

// Bottom sheet tab
const sheetTab = ref<'nodes' | 'bim_props' | 'measurements' | 'quality'>('nodes');
const tableGroupFilter = ref('');

const allNodes = computed<ModelNode[]>(() => store.activeModel?.nodes ?? []);

const inspectableNodes = computed<ModelNode[]>(() => {
  const q = nodeSearch.value.trim().toLowerCase();
  const grp = tableGroupFilter.value;
  return allNodes.value.filter((n) => {
    if (n.nodeType === 'root' && allNodes.value.length > 1) return false;
    if (grp && n.groupLabel !== grp && n.ifcClass !== grp) return false;
    if (q) {
      const hay = `${n.name} ${n.ifcClass ?? ''} ${n.externalId ?? ''} ${n.groupLabel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

const ifcClassSummary = computed(() => {
  const map = new Map<string, number>();
  for (const n of allNodes.value) {
    const key = n.ifcClass || n.nodeType;
    if (key === 'root') continue;
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
});

const selectedNode = computed<ModelNode | null>(() => {
  if (!store.selectedModelNodeId || !store.activeModel) return null;
  return store.activeModel.nodes.find((n) => n.id === store.selectedModelNodeId) ?? null;
});

const flattenedProperties = computed(() => {
  const node = selectedNode.value;
  if (!node) return [];
  const rows: Array<{ group: string; name: string; value: string | number | boolean }> = [];
  for (const g of node.propertyGroups) {
    for (const p of g.properties) {
      rows.push({ group: g.name, name: p.name, value: p.value });
    }
  }
  return rows;
});

const qualityChecks = computed(() => {
  const m = store.activeModel;
  if (!m) return [];
  const checks: Array<{ item: string; status: 'ok' | 'warn'; detail: string }> = [
    {
      item: '单位与物理量纲标定',
      status: m.coordinateSystem.calibrated ? 'ok' : 'warn',
      detail: m.coordinateSystem.calibrated
        ? `已标定本地物理单位 (${m.coordinateSystem.unit})`
        : '原始模型格式未声明物理单位（按 1:1 局部无量纲坐标显示）',
    },
    {
      item: 'BIM 空间与构件语义属性保留',
      status: m.hasBimProperties ? 'ok' : 'warn',
      detail: m.hasBimProperties
        ? `完整保留构件属性集 (${allNodes.value.filter((n) => n.propertyGroups.length > 0).length} 个带属性节点)`
        : '纯几何网格/B-Rep 模型，不含 BIM 属性集',
    },
    {
      item: '网格三角面与拓扑完整性',
      status: m.triangleCount > 0 ? 'ok' : 'warn',
      detail: `${m.meshCount} 个网格对象 · ${m.vertexCount.toLocaleString()} 顶点 · ${m.triangleCount.toLocaleString()} 三角面`,
    },
    {
      item: '材质与着色定义',
      status: m.materialCount > 0 ? 'ok' : 'warn',
      detail: `共解析 ${m.materialCount} 种材质定义`,
    },
  ];
  return checks;
});

async function loadActive3DModel() {
  const entry = store.active3DEntry;
  if (!entry || !engineHostRef.value) return;

  loadingModel.value = true;
  loadError.value = '';
  try {
    if (!controller) {
      controller = new ModelViewportController(engineHostRef.value, {
        onNodePicked: (nodeId) => {
          store.selectedModelNodeId = nodeId;
        },
        onMeasureCompleted: (res) => {
          store.measurements3D = [res, ...store.measurements3D];
          sheetTab.value = 'measurements';
          store.showToast(`三维点距测量: ${res.distance} ${res.unit}`);
        },
      });
      controller.init(store.theme);
    }

    const buffer = await studioApi.fetchVersionBuffer(entry.version.id, false);
    const snapshot = await controller.loadModelBuffer(
      entry.version.fileName,
      buffer,
      {
        resourceId: entry.resource.id,
        resourceVersionId: entry.version.id,
        format: entry.version.format,
      },
      store.theme
    );
    store.activeModel = snapshot;
    hiddenNodeIds.value = new Set();
    sectionAxis.value = 'none';
    explodeFactor.value = 0;

    // Auto-select first meaningful element/storey node for rich right-pane inspection
    const firstLeaf = snapshot.nodes.find((n) => n.nodeType === 'element' || n.nodeType === 'mesh');
    store.selectedModelNodeId = firstLeaf?.id ?? snapshot.rootNodeId;
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loadingModel.value = false;
  }
}

function applyDisplayStyle(style: 'shaded_edges' | 'shaded' | 'wireframe' | 'xray') {
  displayStyle.value = style;
  controller?.setDisplayStyle(style);
}

function updateSection() {
  controller?.setSectionPlane(sectionAxis.value, sectionRatio.value, sectionInverted.value);
}

function updateExplode() {
  controller?.setExplodeFactor(explodeFactor.value);
}

function toggleNodeVisibility(node: ModelNode) {
  const nextHidden = new Set(hiddenNodeIds.value);
  if (nextHidden.has(node.id)) nextHidden.delete(node.id);
  else nextHidden.add(node.id);
  hiddenNodeIds.value = nextHidden;

  const visibleIds = new Set(
    allNodes.value.filter((n) => !nextHidden.has(n.id)).map((n) => n.id)
  );
  controller?.setVisibleNodes(visibleIds);
}

function isolateSelectedNode(node: ModelNode) {
  const allowed = new Set<string>([node.id, ...node.childIds]);
  hiddenNodeIds.value = new Set(
    allNodes.value.filter((n) => !allowed.has(n.id) && n.nodeType !== 'root').map((n) => n.id)
  );
  controller?.setVisibleNodes(allowed);
  controller?.focusNode(node.id);
  store.showToast(`已隔离显示构件: ${node.name}`);
}

function restoreAllNodes() {
  hiddenNodeIds.value = new Set();
  controller?.showAllNodes();
  controller?.fitToWindow(true);
  store.showToast('已恢复全部构件显示');
}

function selectAndFocusNode(node: ModelNode) {
  store.selectedModelNodeId = node.id;
  controller?.highlightNode(node.id);
  controller?.focusNode(node.id);
}

async function exportNodeAttributes(format: 'CSV' | 'JSON') {
  const m = store.activeModel;
  if (!m) return;
  const base = m.fileName.replace(/\.[^.]+$/, '');
  const list = inspectableNodes.value;

  if (format === 'CSV') {
    const csv = toCsvWithBom(
      [
        { key: 'id', label: '节点ID' },
        { key: 'name', label: '构件名称' },
        { key: 'nodeType', label: '节点层级' },
        { key: 'ifcClass', label: 'IFC类型' },
        { key: 'externalId', label: 'GlobalId/外部标识' },
        { key: 'groupLabel', label: '所属楼层/装配组' },
        { key: 'vertexCount', label: '顶点数' },
        { key: 'triangleCount', label: '三角面数' },
      ],
      list.map((n) => ({
        id: n.id,
        name: n.name,
        nodeType: n.nodeType,
        ifcClass: n.ifcClass ?? '',
        externalId: n.externalId ?? '',
        groupLabel: n.groupLabel,
        vertexCount: n.vertexCount,
        triangleCount: n.triangleCount,
      }))
    );
    await store.archiveAndDownloadArtifact({
      name: `${base}_model_nodes_${list.length}.csv`,
      artifactKind: 'model_attributes',
      format: 'CSV',
      mimeType: 'text/csv;charset=utf-8',
      reviewScope: 'raw',
      recordCount: list.length,
      sourceVersionIds: [m.resourceVersionId],
      content: csv,
    });
  } else {
    await store.archiveAndDownloadArtifact({
      name: `${base}_bim_model_snapshot.json`,
      artifactKind: 'model_attributes',
      format: 'JSON',
      mimeType: 'application/json;charset=utf-8',
      reviewScope: 'raw',
      recordCount: list.length,
      sourceVersionIds: [m.resourceVersionId],
      content: JSON.stringify(m, null, 2),
    });
  }
}

async function exportConvertedModel(targetFmt: 'glb' | 'stl' | 'obj' | 'ply') {
  if (!controller || !store.activeModel) return;
  try {
    const res = await controller.exportCurrentModel(targetFmt, store.activeModel.fileName);
    await store.archiveAndDownloadArtifact({
      name: res.fileName,
      artifactKind: 'converted_model',
      format: targetFmt.toUpperCase(),
      mimeType: res.mimeType,
      reviewScope: 'raw',
      recordCount: store.activeModel.meshCount,
      sourceVersionIds: [store.activeModel.resourceVersionId],
      content: res.content,
    });
  } catch (err) {
    store.showToast(`模型导出失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function handleExternalAction(action: string) {
  if (action === 'fit') controller?.fitToWindow(true);
  else if (action === 'show_all') restoreAllNodes();
  else if (action === 'style_shaded_edges') applyDisplayStyle('shaded_edges');
  else if (action === 'style_wireframe') applyDisplayStyle('wireframe');
  else if (action === 'style_xray') applyDisplayStyle('xray');
  else if (action === 'toggle_section') {
    sectionAxis.value = sectionAxis.value === 'none' ? 'y' : 'none';
    updateSection();
  } else if (action === 'measure_3d') {
    activeTool3D.value = activeTool3D.value === 'measure_distance' ? 'pick' : 'measure_distance';
    controller?.setInteractionTool(activeTool3D.value);
  } else if (action === 'toggle_link2d') {
    showLink2D.value = !showLink2D.value;
    void nextTick(() => controller?.resize());
  } else if (action === 'export_glb') void exportConvertedModel('glb');
  else if (action === 'export_attrs_csv') void exportNodeAttributes('CSV');
}

defineExpose({ handleExternalAction });

watch(
  () => store.active3DVersionId,
  () => {
    void nextTick(() => loadActive3DModel());
  }
);

watch(
  () => store.theme,
  (t) => {
    controller?.setTheme(t);
  }
);

onMounted(() => {
  void loadActive3DModel();
});

onBeforeUnmount(() => {
  controller?.destroy();
  controller = null;
});
</script>

<template>
  <div class="workbench-grid">
    <!-- Left Pane: 3D Resource Switcher + Spatial / Assembly / IFC Tree -->
    <aside class="pane-left">
      <div class="pane-title">
        <span>三维与 BIM 资源 ({{ store.modelResources.length }})</span>
        <button
          type="button"
          class="btn"
          style="height: 23px; padding: 0 7px"
          @click="store.uploadTargetResourceId = ''; store.uploadModalOpen = true"
        >
          ＋上传
        </button>
      </div>
      <div class="tree-list" style="max-height: 155px; overflow: auto; border-bottom: 1px solid #d5dfe9">
        <div
          v-for="res in store.modelResources"
          :key="res.id"
          :data-testid="`model-res-${res.format.toLowerCase()}`"
          class="tree-row"
          :class="{ active: store.active3DEntry?.resource.id === res.id }"
          @click="store.openResourceVersion(res, res.currentVersionId, false)"
        >
          <span class="filemark m3d">{{ res.format }}</span>
          <span style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ res.name }}</span>
        </div>
      </div>

      <div class="sheet-tabs" style="padding-left: 4px">
        <button type="button" :class="{ active: treeMode === 'hierarchy' }" @click="treeMode = 'hierarchy'">
          模型结构树 ({{ inspectableNodes.length }})
        </button>
        <button type="button" :class="{ active: treeMode === 'ifcClass' }" @click="treeMode = 'ifcClass'">
          类型分组 ({{ ifcClassSummary.length }})
        </button>
      </div>

      <div class="search-box">
        <input v-model="nodeSearch" data-testid="input-model-node-search" class="input-sm" placeholder="搜索构件 / GlobalId / IFC 类..." />
        <button type="button" class="btn" @click="restoreAllNodes">全显</button>
      </div>

      <div v-if="treeMode === 'hierarchy'" class="pane-scroll" data-testid="model-node-tree">
        <div
          v-for="node in inspectableNodes.slice(0, 250)"
          :key="node.id"
          class="tree-row"
          :class="{ active: store.selectedModelNodeId === node.id }"
          :style="{ paddingLeft: node.nodeType === 'storey' || node.nodeType === 'assembly' ? '8px' : '20px' }"
          @click="selectAndFocusNode(node)"
        >
          <input
            type="checkbox"
            :checked="!hiddenNodeIds.has(node.id)"
            @click.stop="toggleNodeVisibility(node)"
          />
          <span style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
            {{ node.name }}
            <small v-if="node.ifcClass" style="color: #6f849a">· {{ node.ifcClass }}</small>
          </span>
        </div>
      </div>

      <div v-else class="pane-scroll" style="padding: 6px 8px">
        <div
          v-for="[cls, count] in ifcClassSummary"
          :key="cls"
          class="tree-row"
          :class="{ active: tableGroupFilter === cls }"
          style="justify-content: space-between"
          @click="tableGroupFilter = tableGroupFilter === cls ? '' : cls"
        >
          <b>{{ cls }}</b>
          <span class="pill">{{ count }} 构件</span>
        </div>
      </div>

      <div style="padding: 9px 12px; border-top: 1px solid #d5dfe9; background: #eff3f8; font-size: 11px; color: #5b6f84; line-height: 1.65">
        <div><b>{{ store.activeModel?.fileName ?? '未加载模型' }}</b></div>
        <div v-if="store.activeModel">
          网格 {{ store.activeModel.meshCount }} · 三角面 {{ store.activeModel.triangleCount.toLocaleString() }} · 单位 {{ store.activeModel.coordinateSystem.unit }}
        </div>
      </div>
    </aside>

    <!-- Center Pane: 3D WebGL Viewport + Section/Explode Controls + Linked Data Sheet -->
    <main class="pane-mid">
      <div class="doc-tabs">
        <button
          v-for="res in store.modelResources"
          :key="res.id"
          type="button"
          class="doc-tab"
          :class="{ active: store.active3DEntry?.resource.id === res.id }"
          @click="store.openResourceVersion(res, res.currentVersionId, false)"
        >
          <span class="filemark m3d">{{ res.format }}</span>
          <span>{{ res.versions?.[0]?.fileName ?? res.name }}</span>
        </button>
      </div>

      <!-- Viewport Stage (supports optional 2D/3D Linked Split View) -->
      <div style="flex: 1; min-height: 250px; display: flex; overflow: hidden">
        <div class="viewport-stage" :class="{ light: store.theme === 'light' }" data-testid="model-viewport-stage">
          <div ref="engineHostRef" class="engine-host" data-testid="model-engine-host"></div>

          <!-- Top HUD -->
          <div class="viewport-hud-top">
            <button type="button" :class="{ active: displayStyle === 'shaded_edges' }" @click="applyDisplayStyle('shaded_edges')">着色+边线</button>
            <button type="button" :class="{ active: displayStyle === 'shaded' }" @click="applyDisplayStyle('shaded')">着色</button>
            <button type="button" :class="{ active: displayStyle === 'wireframe' }" @click="applyDisplayStyle('wireframe')">线框</button>
            <button type="button" :class="{ active: displayStyle === 'xray' }" @click="applyDisplayStyle('xray')">半透</button>
            <span style="opacity: 0.45">|</span>
            <button type="button" @click="controller?.setCameraPreset('iso')">等轴</button>
            <button type="button" @click="controller?.setCameraPreset('top')">俯视</button>
            <button type="button" @click="controller?.setCameraPreset('front')">正视</button>
            <button type="button" @click="controller?.setCameraPreset('right')">侧视</button>
            <span style="opacity: 0.45">|</span>
            <button
              type="button"
              :class="{ active: activeTool3D === 'pick' }"
              @click="activeTool3D = 'pick'; controller?.setInteractionTool('pick')"
            >
              构件拾取
            </button>
            <button
              type="button"
              :class="{ active: activeTool3D === 'measure_distance' }"
              @click="activeTool3D = 'measure_distance'; controller?.setInteractionTool('measure_distance')"
            >
              三维测距
            </button>
            <button
              type="button"
              :class="{ active: showLink2D }"
              @click="showLink2D = !showLink2D; nextTick(() => controller?.resize())"
            >
              二三维联动
            </button>
          </div>

          <!-- Section Plane & Explode Floating Bar -->
          <div
            style="position: absolute; bottom: 10px; left: 12px; z-index: 5; background: rgba(27, 43, 59, 0.92); border: 1px solid #3c546d; border-radius: 4px; padding: 5px 10px; color: #d5e2ef; display: flex; align-items: center; gap: 8px; font-size: 11px"
          >
            <span>剖切:</span>
            <select
              v-model="sectionAxis"
              data-testid="select-section-axis"
              style="background: #172738; color: #e2ecf6; border: 1px solid #48617a; border-radius: 3px; height: 23px; font-size: 11px"
              @change="updateSection"
            >
              <option value="none">关闭</option>
              <option value="x">X 轴剖切</option>
              <option value="y">Y 轴(层高)剖切</option>
              <option value="z">Z 轴剖切</option>
            </select>
            <input
              v-if="sectionAxis !== 'none'"
              v-model.number="sectionRatio"
              type="range"
              min="0.05"
              max="0.95"
              step="0.02"
              style="width: 85px"
              @input="updateSection"
            />
            <label v-if="sectionAxis !== 'none'" style="display: inline-flex; align-items: center; gap: 3px">
              <input v-model="sectionInverted" type="checkbox" @change="updateSection" />反向
            </label>
            <span style="opacity: 0.45">|</span>
            <span>爆炸分解:</span>
            <input
              v-model.number="explodeFactor"
              type="range"
              min="0"
              max="1"
              step="0.05"
              style="width: 80px"
              @input="updateExplode"
            />
          </div>

          <!-- Right Floating Reset Controls -->
          <div class="viewport-tools-right">
            <button type="button" title="重置适配视角" @click="controller?.fitToWindow(true)"><SvgIcon name="fit" /></button>
            <button type="button" title="恢复全部构件显示" @click="restoreAllNodes"><SvgIcon name="eye" /></button>
          </div>

          <div class="viewport-badge-bottom">
            <span v-if="loadingModel">正在通过离线 WASM / WebGL 解析三维模型...</span>
            <span v-else-if="loadError" style="color: #fca5a5">{{ loadError }}</span>
            <span v-else-if="store.activeModel">
              {{ store.activeModel.format }} 已就绪 · {{ store.activeModel.nodeCount }} 节点 · {{ store.activeModel.parseDurationMs }}ms
            </span>
          </div>
        </div>

        <!-- Optional 2D / 3D Linked Split Reference Pane -->
        <div
          v-if="showLink2D"
          style="width: 295px; background: #182838; color: #d5e3f0; border-left: 1px solid #364e66; display: flex; flex-direction: column"
        >
          <div style="height: 34px; padding: 0 10px; background: #213549; display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 700">
            <span>二维图纸空间/点位联动</span>
            <button type="button" style="color: #9ec5eb; font-size: 11px" @click="store.activeWorkspace = 'view'">打开 M02 →</button>
          </div>
          <div style="padding: 10px; font-size: 11px; overflow: auto; flex: 1; line-height: 1.65">
            <div style="color: #9bb3ca; margin-bottom: 8px">
              关联二维图纸：<b>{{ store.active2DEntry?.version.fileName ?? '未关联' }}</b>
            </div>
            <template v-if="store.businessObjects.length > 0">
              <div
                v-for="bo in store.businessObjects.slice(0, 20)"
                :key="bo.id"
                style="padding: 7px 8px; border: 1px solid #314960; border-radius: 3px; margin-bottom: 6px; cursor: pointer; background: #1e3145"
                @click="tableGroupFilter = ''; nodeSearch = bo.level"
              >
                <div><b>{{ bo.code }}</b> · {{ bo.name }}</div>
                <div style="color: #8ea8c1">楼层 {{ bo.level }} · 图层 {{ bo.layer }}</div>
              </div>
            </template>
            <div v-else style="color: #94acc4">
              可在 M04 图纸解析中提取楼层空间与设备台账，即可在此按楼层联动检索三维构件。
            </div>
          </div>
        </div>
      </div>

      <!-- Bottom Linked 3D Data Sheet -->
      <section class="bottom-sheet">
        <div class="sheet-tabs">
          <button type="button" :class="{ active: sheetTab === 'nodes' }" @click="sheetTab = 'nodes'">
            构件节点清单 ({{ inspectableNodes.length }})
          </button>
          <button type="button" data-testid="model-tab-bim" :class="{ active: sheetTab === 'bim_props' }" @click="sheetTab = 'bim_props'">
            当前构件属性集 ({{ flattenedProperties.length }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'measurements' }" @click="sheetTab = 'measurements'">
            三维测量 ({{ store.measurements3D.length }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'quality' }" @click="sheetTab = 'quality'">
            模型检查 ({{ qualityChecks.length }})
          </button>
        </div>

        <div class="sheet-toolbar">
          <span class="stat-chip">总节点<strong>{{ store.activeModel?.nodeCount ?? 0 }}</strong></span>
          <span class="stat-chip ok">三角面<strong>{{ store.activeModel?.triangleCount ?? 0 }}</strong></span>
          <span v-if="tableGroupFilter" class="pill warn">
            过滤类型: {{ tableGroupFilter }}
            <button type="button" style="margin-left: 4px" @click="tableGroupFilter = ''">×</button>
          </span>
          <div style="flex: 1"></div>
          <button type="button" class="btn" data-testid="btn-model-export-csv" @click="exportNodeAttributes('CSV')">
            导出构件 CSV
          </button>
          <button type="button" class="btn" @click="exportConvertedModel('stl')">导出 STL</button>
          <button type="button" class="btn primary" data-testid="btn-model-export-glb" @click="exportConvertedModel('glb')">
            导出 GLB
          </button>
        </div>

        <div class="table-scroll">
          <table v-if="sheetTab === 'nodes'" class="data-table">
            <thead>
              <tr>
                <th>构件名称</th>
                <th>节点层级</th>
                <th>IFC 类型</th>
                <th>GlobalId / 标识</th>
                <th>楼层 / 装配组</th>
                <th>顶点数</th>
                <th>三角面数</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="n in inspectableNodes.slice(0, 250)"
                :key="n.id"
                :class="{ active: store.selectedModelNodeId === n.id }"
                @click="selectAndFocusNode(n)"
              >
                <td><b>{{ n.name }}</b></td>
                <td>{{ n.nodeType }}</td>
                <td><code>{{ n.ifcClass || '-' }}</code></td>
                <td><code>{{ n.externalId || n.id }}</code></td>
                <td>{{ n.groupLabel }}</td>
                <td>{{ n.vertexCount }}</td>
                <td>{{ n.triangleCount }}</td>
              </tr>
            </tbody>
          </table>

          <table v-else-if="sheetTab === 'bim_props'" class="data-table">
            <thead>
              <tr>
                <th>属性组 / PropertySet</th>
                <th>属性名称</th>
                <th>属性值</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="flattenedProperties.length === 0">
                <td colspan="3" style="text-align: center; padding: 18px; color: #7a8da1">
                  当前选中节点无附加 BIM PropertySet（选择 IFC 墙体/门窗/楼板构件可查看原始 IfcPropertySet）。
                </td>
              </tr>
              <tr v-for="(prop, idx) in flattenedProperties" :key="idx">
                <td><code>{{ prop.group }}</code></td>
                <td><b>{{ prop.name }}</b></td>
                <td>{{ prop.value }}</td>
              </tr>
            </tbody>
          </table>

          <table v-else-if="sheetTab === 'measurements'" class="data-table">
            <thead>
              <tr>
                <th>测量编号</th>
                <th>三维空间距离</th>
                <th>起点 (X, Y, Z)</th>
                <th>终点 (X, Y, Z)</th>
                <th>分量差 (ΔX, ΔY, ΔZ)</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="store.measurements3D.length === 0">
                <td colspan="5" style="text-align: center; padding: 18px; color: #7a8da1">
                  切换至「三维测距」工具并在模型表面依次点击两点，即可通过三维射线拾取计算真实空间距离。
                </td>
              </tr>
              <tr v-for="m in store.measurements3D" :key="m.id">
                <td><code>{{ m.id }}</code></td>
                <td><b>{{ m.distance }} {{ m.unit }}</b></td>
                <td>{{ m.pointA.join(', ') }}</td>
                <td>{{ m.pointB.join(', ') }}</td>
                <td>{{ m.delta.join(', ') }}</td>
              </tr>
            </tbody>
          </table>

          <table v-else-if="sheetTab === 'quality'" class="data-table">
            <thead>
              <tr>
                <th>检查项</th>
                <th>结论</th>
                <th>检查详情</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="chk in qualityChecks" :key="chk.item">
                <td><b>{{ chk.item }}</b></td>
                <td>
                  <span class="pill" :class="chk.status">{{ chk.status === 'ok' ? '通过' : '提示' }}</span>
                </td>
                <td>{{ chk.detail }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>

    <!-- Right Pane: 3D Element & BIM Inspector -->
    <aside class="pane-right">
      <div class="pane-title">
        <span>三维构件属性检视</span>
        <span v-if="selectedNode?.ifcClass" class="pill ok">{{ selectedNode.ifcClass }}</span>
      </div>
      <div class="pane-scroll">
        <template v-if="selectedNode">
          <div class="inspector-section">
            <div class="section-head">
              <span>{{ selectedNode.name }}</span>
              <code>{{ selectedNode.nodeType }}</code>
            </div>
            <div v-if="selectedNode.externalId" class="kv-row">
              <span class="kv-key">GlobalId</span>
              <span class="kv-val"><code>{{ selectedNode.externalId }}</code></span>
            </div>
            <div v-if="selectedNode.expressId" class="kv-row">
              <span class="kv-key">ExpressID</span>
              <span class="kv-val"><code>#{{ selectedNode.expressId }}</code></span>
            </div>
            <div class="kv-row"><span class="kv-key">所属分组</span><span class="kv-val">{{ selectedNode.groupLabel }}</span></div>
            <div class="kv-row"><span class="kv-key">顶点 / 面数</span><span class="kv-val">{{ selectedNode.vertexCount }} / {{ selectedNode.triangleCount }}</span></div>
            <div v-if="selectedNode.materialNames.length" class="kv-row">
              <span class="kv-key">关联材质</span>
              <span class="kv-val">{{ selectedNode.materialNames.join(', ') }}</span>
            </div>
            <div v-if="selectedNode.bbox" class="kv-row">
              <span class="kv-key">三维包围盒</span>
              <span class="kv-val">
                {{ (selectedNode.bbox.maxX - selectedNode.bbox.minX).toFixed(2) }} ×
                {{ (selectedNode.bbox.maxY - selectedNode.bbox.minY).toFixed(2) }} ×
                {{ (selectedNode.bbox.maxZ - selectedNode.bbox.minZ).toFixed(2) }}
                {{ store.activeModel?.coordinateSystem.unit }}
              </span>
            </div>
          </div>

          <div
            v-for="pg in selectedNode.propertyGroups"
            :key="pg.name"
            class="inspector-section"
          >
            <div class="section-head"><span>{{ pg.name }}</span></div>
            <div v-for="p in pg.properties" :key="p.name" class="kv-row">
              <span class="kv-key">{{ p.name }}</span>
              <span class="kv-val"><b>{{ p.value }}</b></span>
            </div>
          </div>

          <div class="inspector-section" style="display: flex; gap: 7px">
            <button type="button" class="btn" style="flex: 1" @click="isolateSelectedNode(selectedNode)">
              隔离此构件
            </button>
            <button type="button" class="btn" style="flex: 1" @click="restoreAllNodes">
              恢复全显
            </button>
          </div>
        </template>
      </div>
    </aside>
  </div>
</template>
