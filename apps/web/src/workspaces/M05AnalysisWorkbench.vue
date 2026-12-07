<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { DrawingDiffItem, QualityIssueItem } from '@cad-studio/contracts';
import { CadViewportController } from '@cad-studio/cad-engine';
import { studioApi } from '../api/client';
import { useStudioStore } from '../stores/studio';
import { toCsvWithBom } from '../utils/export';

const store = useStudioStore();

const engineHostRef = ref<HTMLElement | null>(null);
let controller: CadViewportController | null = null;
const viewTick = ref(0);

const toleranceMm = ref(20);
const sheetTab = ref<'diff' | 'quality' | 'stats'>('diff');
const diffTypeFilter = ref<'all' | 'added' | 'modified' | 'deleted'>('all');
const selectedDiffId = ref<string>('');

const availableDxfVersions = computed(() =>
  store.allVersionsFlat.filter(
    (x) => x.resource.kind === 'drawing_2d' && x.version.parseStatus !== 'requires_converter'
  )
);

const filteredDiffItems = computed<DrawingDiffItem[]>(() => {
  const list = store.currentAnalysis?.diffItems ?? [];
  if (diffTypeFilter.value === 'all') return list;
  return list.filter((d) => d.changeType === diffTypeFilter.value);
});

const selectedDiff = computed<DrawingDiffItem | null>(
  () => filteredDiffItems.value.find((d) => d.id === selectedDiffId.value) ?? filteredDiffItems.value[0] ?? null
);

const layerQuantityStats = computed(() => {
  const drw = store.compareTargetVersionId
    ? store.drawingCache[store.compareTargetVersionId]
    : store.activeDrawing;
  return drw?.layers ?? [];
});

const projectedDiffMarkers = computed(() => {
  void viewTick.value;
  if (!controller || !store.currentAnalysis) return [];
  const cmpDrw = store.drawingCache[store.compareTargetVersionId] ?? store.activeDrawing;
  const scaleToM = cmpDrw?.coordinateSystem.unitToMeterScale ?? 0.001;

  return filteredDiffItems.value.map((d) => {
    const rawPt = { x: d.positionLocal.x / scaleToM, y: d.positionLocal.y / scaleToM };
    const scr = controller!.worldToScreen(rawPt);
    const color =
      d.changeType === 'added'
        ? '#22c55e'
        : d.changeType === 'modified'
          ? '#f59e0b'
          : '#ef4444';
    const prefix = d.changeType === 'added' ? '+' : d.changeType === 'modified' ? '~' : '-';
    return {
      id: d.id,
      x: scr.x,
      y: scr.y,
      color,
      text: `${prefix} ${d.label}`,
      selected: selectedDiff.value?.id === d.id,
    };
  });
});

async function loadCompareViewportAndRun() {
  if (!store.compareTargetVersionId || !engineHostRef.value) return;
  const entry = availableDxfVersions.value.find((x) => x.version.id === store.compareTargetVersionId);
  if (!entry) return;

  if (!controller) {
    controller = new CadViewportController(engineHostRef.value, {
      onCursorMove: (pt) => (store.cursorWcs = pt),
      onViewChanged: () => (viewTick.value += 1),
    });
    await controller.init(store.theme);
  }

  const buf = await studioApi.fetchVersionBuffer(entry.version.id, true);
  const drw = await controller.loadDxfBuffer(
    entry.version.fileName,
    buf,
    {
      resourceId: entry.resource.id,
      resourceVersionId: entry.version.id,
    },
    store.theme
  );
  store.registerParsedDrawing(drw);
  await store.runVersionDiffAnalysis(toleranceMm.value);
  selectedDiffId.value = store.currentAnalysis?.diffItems[0]?.id ?? '';
  viewTick.value += 1;
}

function focusDiffItem(item: DrawingDiffItem) {
  selectedDiffId.value = item.id;
  if (!controller) return;
  const cmpDrw = store.drawingCache[store.compareTargetVersionId] ?? store.activeDrawing;
  const scaleToM = cmpDrw?.coordinateSystem.unitToMeterScale ?? 0.001;
  const cx = item.positionLocal.x / scaleToM;
  const cy = item.positionLocal.y / scaleToM;
  controller.focusBBox(
    {
      minX: cx - 1800,
      minY: cy - 1800,
      maxX: cx + 1800,
      maxY: cy + 1800,
    },
    1.5
  );
}

function focusQualityIssue(qi: QualityIssueItem) {
  if (!controller || !qi.positionLocal) return;
  const cmpDrw = store.drawingCache[store.compareTargetVersionId] ?? store.activeDrawing;
  const scaleToM = cmpDrw?.coordinateSystem.unitToMeterScale ?? 0.001;
  const cx = qi.positionLocal.x / scaleToM;
  const cy = qi.positionLocal.y / scaleToM;
  controller.focusBBox({ minX: cx - 2200, minY: cy - 2200, maxX: cx + 2200, maxY: cy + 2200 }, 1.5);
}

function toggleDiffConfirmed(item: DrawingDiffItem) {
  item.reviewState = item.reviewState === 'confirmed' ? 'pending' : 'confirmed';
}

async function exportAnalysisReport(format: 'CSV' | 'JSON') {
  const task = store.currentAnalysis;
  if (!task) return;
  if (format === 'CSV') {
    const csv = toCsvWithBom(
      [
        { key: 'changeType', label: '变更类型' },
        { key: 'entityType', label: '图元类型' },
        { key: 'layer', label: '图层' },
        { key: 'label', label: '对象标识' },
        { key: 'posX', label: '坐标X(m)' },
        { key: 'posY', label: '坐标Y(m)' },
        { key: 'detail', label: '变更详情' },
        { key: 'reviewState', label: '复核状态' },
      ],
      task.diffItems.map((d) => ({
        changeType: d.changeType,
        entityType: d.entityType,
        layer: d.layer,
        label: d.label,
        posX: d.positionLocal.x,
        posY: d.positionLocal.y,
        detail: d.detail,
        reviewState: d.reviewState,
      }))
    );
    await store.archiveAndDownloadArtifact({
      name: `drawing_diff_report_${task.diffItems.length}.csv`,
      artifactKind: 'diff_report',
      format: 'CSV',
      mimeType: 'text/csv;charset=utf-8',
      reviewScope: 'raw',
      recordCount: task.diffItems.length,
      sourceVersionIds: [task.baseVersionId, task.compareVersionId ?? ''].filter(Boolean),
      content: csv,
    });
  } else {
    await store.archiveAndDownloadArtifact({
      name: `drawing_analysis_report.json`,
      artifactKind: 'diff_report',
      format: 'JSON',
      mimeType: 'application/json;charset=utf-8',
      reviewScope: 'raw',
      recordCount: task.diffItems.length + task.qualityIssues.length,
      sourceVersionIds: [task.baseVersionId, task.compareVersionId ?? ''].filter(Boolean),
      content: JSON.stringify(task, null, 2),
    });
  }
}

watch(
  () => store.compareTargetVersionId,
  () => {
    void nextTick(() => loadCompareViewportAndRun());
  }
);

onMounted(() => {
  void loadCompareViewportAndRun();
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
    <!-- Left Pane: Version Selection & Filter -->
    <aside class="pane-left">
      <div class="pane-title"><span>M05 图纸对比与质量检查</span></div>
      <div class="pane-scroll" style="padding: 10px 11px">
        <div style="margin-bottom: 10px">
          <label style="display: block; font-size: 11.5px; color: #5b6f84; margin-bottom: 4px">基准版本 (Base V1)</label>
          <select v-model="store.compareBaseVersionId" data-testid="select-diff-base" class="input-sm" style="height: 30px">
            <option v-for="item in availableDxfVersions" :key="item.version.id" :value="item.version.id">
              {{ item.resource.name }} · {{ item.version.versionLabel }}
            </option>
          </select>
        </div>

        <div style="margin-bottom: 10px">
          <label style="display: block; font-size: 11.5px; color: #5b6f84; margin-bottom: 4px">对比版本 (Compare V2)</label>
          <select v-model="store.compareTargetVersionId" data-testid="select-diff-target" class="input-sm" style="height: 30px">
            <option v-for="item in availableDxfVersions" :key="item.version.id" :value="item.version.id">
              {{ item.resource.name }} · {{ item.version.versionLabel }}
            </option>
          </select>
        </div>

        <div style="margin-bottom: 12px">
          <label style="display: block; font-size: 11.5px; color: #5b6f84; margin-bottom: 4px">位置匹配几何容差 (mm)</label>
          <input v-model.number="toleranceMm" type="number" min="1" max="500" class="input-sm" />
        </div>

        <button
          type="button"
          class="btn primary"
          data-testid="btn-run-diff"
          style="width: 100%; height: 32px; margin-bottom: 14px"
          @click="loadCompareViewportAndRun"
        >
          重新执行确定性差异分析
        </button>

        <div v-if="store.currentAnalysis" class="info-callout">
          <div><b>对比统计汇总</b></div>
          <div style="margin-top: 4px; color: #1f7a5e">＋ 新增图元：<b>{{ store.currentAnalysis.summary.addedCount }}</b></div>
          <div style="color: #9b6b1f">～ 修改位移/闭合：<b>{{ store.currentAnalysis.summary.modifiedCount }}</b></div>
          <div style="color: #b43e3e">－ 删除图元：<b>{{ store.currentAnalysis.summary.deletedCount }}</b></div>
          <div>＝ 未变更图元：<b>{{ store.currentAnalysis.summary.unchangedCount }}</b></div>
          <div style="margin-top: 4px">！ 质量检查问题：<b>{{ store.currentAnalysis.summary.qualityIssueCount }}</b></div>
        </div>
      </div>
    </aside>

    <!-- Center Pane: Diff Overlay Viewport + Diff/Quality Table -->
    <main class="pane-mid">
      <div class="viewport-stage" :class="{ light: store.theme === 'light' }">
        <div ref="engineHostRef" class="engine-host"></div>

        <svg class="svg-overlay">
          <g v-for="mk in projectedDiffMarkers" :key="mk.id">
            <circle
              :cx="mk.x"
              :cy="mk.y"
              :r="mk.selected ? 13 : 8"
              :fill="mk.color"
              fill-opacity="0.26"
              :stroke="mk.color"
              stroke-width="2"
            />
            <text :x="mk.x + 12" :y="mk.y + 4" :fill="mk.color" font-size="11.5" font-weight="700">
              {{ mk.text }}
            </text>
          </g>
        </svg>

        <div class="viewport-hud-top">
          <button type="button" :class="{ active: diffTypeFilter === 'all' }" @click="diffTypeFilter = 'all'">全部差异</button>
          <button type="button" :class="{ active: diffTypeFilter === 'added' }" @click="diffTypeFilter = 'added'">新增</button>
          <button type="button" :class="{ active: diffTypeFilter === 'modified' }" @click="diffTypeFilter = 'modified'">修改</button>
          <button type="button" :class="{ active: diffTypeFilter === 'deleted' }" @click="diffTypeFilter = 'deleted'">删除</button>
          <button type="button" @click="controller?.zoomToFit()">全图</button>
        </div>
      </div>

      <section class="bottom-sheet">
        <div class="sheet-tabs">
          <button type="button" :class="{ active: sheetTab === 'diff' }" @click="sheetTab = 'diff'">
            版本差异明细 ({{ filteredDiffItems.length }})
          </button>
          <button type="button" data-testid="diff-tab-quality" :class="{ active: sheetTab === 'quality' }" @click="sheetTab = 'quality'">
            几何与闭合质量检查 ({{ store.currentAnalysis?.qualityIssues.length ?? 0 }})
          </button>
          <button type="button" :class="{ active: sheetTab === 'stats' }" @click="sheetTab = 'stats'">
            图层工程量统计 ({{ layerQuantityStats.length }})
          </button>
        </div>

        <div class="sheet-toolbar">
          <span class="stat-chip ok">新增<strong>{{ store.currentAnalysis?.summary.addedCount ?? 0 }}</strong></span>
          <span class="stat-chip warn">修改<strong>{{ store.currentAnalysis?.summary.modifiedCount ?? 0 }}</strong></span>
          <span class="stat-chip">删除<strong>{{ store.currentAnalysis?.summary.deletedCount ?? 0 }}</strong></span>
          <div style="flex: 1"></div>
          <button type="button" class="btn" data-testid="btn-export-diff-csv" @click="exportAnalysisReport('CSV')">
            导出差异报告 CSV
          </button>
          <button type="button" class="btn primary" @click="exportAnalysisReport('JSON')">
            导出完整分析 JSON
          </button>
        </div>

        <div class="table-scroll">
          <table v-if="sheetTab === 'diff'" class="data-table" data-testid="diff-items-table">
            <thead>
              <tr>
                <th>变更类型</th>
                <th>对象标识</th>
                <th>图元类型</th>
                <th>图层</th>
                <th>本地坐标 (m)</th>
                <th>变更详情描述</th>
                <th>复核</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in filteredDiffItems"
                :key="item.id"
                :class="{ active: selectedDiff?.id === item.id }"
                @click="focusDiffItem(item)"
              >
                <td>
                  <span
                    class="pill"
                    :class="item.changeType === 'added' ? 'ok' : 'warn'"
                  >
                    {{ item.changeType === 'added' ? '＋新增' : item.changeType === 'modified' ? '～修改' : '－删除' }}
                  </span>
                </td>
                <td><b>{{ item.label }}</b></td>
                <td>{{ item.entityType }}</td>
                <td>{{ item.layer }}</td>
                <td>{{ item.positionLocal.x }}, {{ item.positionLocal.y }}</td>
                <td>{{ item.detail }}</td>
                <td>
                  <button type="button" class="btn" style="height: 22px" @click.stop="toggleDiffConfirmed(item)">
                    {{ item.reviewState === 'confirmed' ? '已复核 ✓' : '标记复核' }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>

          <table v-else-if="sheetTab === 'quality'" class="data-table">
            <thead>
              <tr>
                <th>检查规则</th>
                <th>级别</th>
                <th>图层</th>
                <th>关联句柄</th>
                <th>问题描述与建议</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="qi in store.currentAnalysis?.qualityIssues ?? []"
                :key="qi.id"
                @click="focusQualityIssue(qi)"
              >
                <td><code>{{ qi.checkKind }}</code></td>
                <td><span class="pill warn">{{ qi.severity }}</span></td>
                <td>{{ qi.layer }}</td>
                <td><code>{{ qi.entityHandle || '-' }}</code></td>
                <td>{{ qi.description }}</td>
              </tr>
            </tbody>
          </table>

          <table v-else class="data-table">
            <thead>
              <tr>
                <th>图层名称</th>
                <th>语义角色</th>
                <th>图元数量</th>
                <th>线型</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="lyr in layerQuantityStats" :key="lyr.id">
                <td><b>{{ lyr.name }}</b></td>
                <td>{{ lyr.semanticRole }}</td>
                <td>{{ lyr.entityCount }}</td>
                <td>{{ lyr.linetype }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>

    <!-- Right Pane: Diff Inspector -->
    <aside class="pane-right">
      <div class="pane-title"><span>差异与质量证据检视</span></div>
      <div class="pane-scroll">
        <div v-if="selectedDiff" class="inspector-section">
          <div class="section-head">
            <span>{{ selectedDiff.label }}</span>
            <span class="pill" :class="selectedDiff.changeType === 'added' ? 'ok' : 'warn'">
              {{ selectedDiff.changeType }}
            </span>
          </div>
          <div class="kv-row"><span class="kv-key">图元类型</span><span class="kv-val">{{ selectedDiff.entityType }}</span></div>
          <div class="kv-row"><span class="kv-key">所属图层</span><span class="kv-val">{{ selectedDiff.layer }}</span></div>
          <div v-if="selectedDiff.handleBase" class="kv-row">
            <span class="kv-key">基准版句柄</span>
            <span class="kv-val"><code>#{{ selectedDiff.handleBase }}</code></span>
          </div>
          <div v-if="selectedDiff.handleCompare" class="kv-row">
            <span class="kv-key">对比版句柄</span>
            <span class="kv-val"><code>#{{ selectedDiff.handleCompare }}</code></span>
          </div>
          <div class="kv-row">
            <span class="kv-key">变更定位</span>
            <span class="kv-val">{{ selectedDiff.positionLocal.x }} m, {{ selectedDiff.positionLocal.y }} m</span>
          </div>
          <div class="info-callout" style="margin-top: 10px">{{ selectedDiff.detail }}</div>
        </div>
      </div>
    </aside>
  </div>
</template>
