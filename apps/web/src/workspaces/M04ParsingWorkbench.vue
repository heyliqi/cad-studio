<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { BusinessObject, ExtractionCategory } from '@cad-studio/contracts';
import { CadViewportController } from '@cad-studio/cad-engine';
import { extractBusinessObjectsFromDrawing } from '@cad-studio/geometry';
import { studioApi } from '../api/client';
import { useStudioStore } from '../stores/studio';
import { toCsvWithBom } from '../utils/export';
import SvgIcon from '../components/SvgIcon.vue';

const store = useStudioStore();

const engineHostRef = ref<HTMLElement | null>(null);
let controller: CadViewportController | null = null;
const viewTick = ref(0);

// Rule parameters bound to active template with live customization
const layerPattern = ref('E-CCTV,E-FIRE,E-ACS');
const blockPattern = ref('');
const labelRadiusM = ref(2.0);
const endpointToleranceM = ref(0.2);

// Custom schema field editor
const newFieldKey = ref('');
const newFieldLabel = ref('');

// Review filter & inline edit
const statusFilter = ref<'all' | 'confirmed' | 'pending' | 'issues'>('all');
const editCode = ref('');
const editName = ref('');
const batchSummary = ref('');

function syncRuleParamsFromTemplate() {
  const tpl = store.activeTemplate;
  if (!tpl) return;
  const rule =
    tpl.rules.find((r) => r.targetCategory === store.activeExtractionCategory) ??
    tpl.rules[0];
  if (rule) {
    store.activeExtractionCategory = rule.targetCategory;
    layerPattern.value = rule.layerPattern;
    blockPattern.value = rule.blockPattern;
    labelRadiusM.value = rule.labelRadiusM;
    endpointToleranceM.value = rule.endpointToleranceM;
  }
}

function selectCategoryPreset(cat: ExtractionCategory) {
  store.activeExtractionCategory = cat;
  if (cat === 'device') {
    layerPattern.value = 'E-CCTV,E-FIRE,E-ACS';
    blockPattern.value = '';
  } else if (cat === 'space') {
    layerPattern.value = 'A-ROOM,A-AREA';
    blockPattern.value = '';
  } else if (cat === 'pipe') {
    layerPattern.value = 'M-PIPE';
    blockPattern.value = '';
  } else if (cat === 'table_row') {
    layerPattern.value = 'A-TABLE';
    blockPattern.value = '';
  }
}

const categoryObjects = computed<BusinessObject[]>(() =>
  store.businessObjects.filter((o) => o.category === store.activeExtractionCategory)
);

const filteredObjects = computed<BusinessObject[]>(() => {
  return categoryObjects.value.filter((o) => {
    if (statusFilter.value === 'confirmed') return o.reviewState === 'confirmed';
    if (statusFilter.value === 'pending') return o.reviewState === 'pending';
    if (statusFilter.value === 'issues') return o.issues.length > 0;
    return o.reviewState !== 'ignored';
  });
});

const confirmedCount = computed(
  () => categoryObjects.value.filter((o) => o.reviewState === 'confirmed').length
);
const pendingCount = computed(
  () => categoryObjects.value.filter((o) => o.reviewState === 'pending').length
);
const issueCount = computed(
  () => categoryObjects.value.filter((o) => o.issues.length > 0).length
);

const selectedObject = computed<BusinessObject | null>(() => {
  return (
    filteredObjects.value.find((o) => o.id === store.selectedBusinessObjectId) ??
    filteredObjects.value[0] ??
    null
  );
});

watch(
  selectedObject,
  (obj) => {
    if (obj) {
      editCode.value = obj.code;
      editName.value = obj.name;
    }
  },
  { immediate: true }
);

const projectedMarkers = computed(() => {
  void viewTick.value;
  if (!controller || !store.activeDrawing) return [];
  const scaleToM = store.activeDrawing.coordinateSystem.unitToMeterScale || 0.001;

  return filteredObjects.value
    .filter((o) => o.positionLocal !== null)
    .map((o) => {
      const rawX = o.positionLocal!.x / scaleToM;
      const rawY = o.positionLocal!.y / scaleToM;
      const scr = controller!.worldToScreen({ x: rawX, y: rawY });
      const color =
        o.issues.length > 0
          ? '#ef4444'
          : o.reviewState === 'confirmed'
            ? '#22c55e'
            : '#f59e0b';
      return {
        id: o.id,
        x: scr.x,
        y: scr.y,
        label: o.code || o.name,
        color,
        selected: selectedObject.value?.id === o.id,
      };
    });
});

async function mountPreviewCanvas() {
  const entry = store.active2DEntry;
  if (!entry || !engineHostRef.value || entry.version.parseStatus === 'requires_converter') return;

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
  viewTick.value += 1;

  // Auto-run initial deterministic extraction if this version has no persisted objects yet
  if (store.businessObjects.length === 0) {
    await executeExtraction();
  }
}

async function executeExtraction() {
  await store.runRuleExtraction(store.activeExtractionCategory, {
    layerPattern: layerPattern.value,
    blockPattern: blockPattern.value,
    labelRadiusM: labelRadiusM.value,
    endpointToleranceM: endpointToleranceM.value,
  });
  viewTick.value += 1;
}

async function runBatchProjectExtraction() {
  if (!store.activeProjectId || !store.activeTemplate) return;
  const dxfEntries = store.drawingResources
    .filter((r) => r.format === 'DXF')
    .map((r) => ({ res: r, verId: r.currentVersionId }));

  let totalExtracted = 0;
  for (const item of dxfEntries) {
    const drw = await store.ensureDrawingParsedHeadless(item.verId);
    const objs = extractBusinessObjectsFromDrawing(
      drw,
      store.activeProjectId,
      store.activeTemplate,
      store.activeExtractionCategory,
      {
        layerPattern: layerPattern.value,
        blockPattern: blockPattern.value,
        labelRadiusM: labelRadiusM.value,
        endpointToleranceM: endpointToleranceM.value,
      }
    );
    await studioApi.saveBusinessObjects(item.verId, store.activeExtractionCategory, objs);
    totalExtracted += objs.length;
  }
  if (store.active2DVersionId) {
    await store.loadPersistedBusinessObjects(store.active2DVersionId);
  }
  batchSummary.value = `已完成 ${dxfEntries.length} 张 DXF 图纸批量解析，累计入库 ${totalExtracted} 条记录`;
  store.showToast(batchSummary.value);
}

async function saveTemplateRuleChanges() {
  const tpl = store.activeTemplate;
  if (!tpl) return;
  const nextRules = tpl.rules.some((r) => r.targetCategory === store.activeExtractionCategory)
    ? tpl.rules.map((r) =>
        r.targetCategory === store.activeExtractionCategory
          ? {
              ...r,
              layerPattern: layerPattern.value,
              blockPattern: blockPattern.value,
              labelRadiusM: labelRadiusM.value,
              endpointToleranceM: endpointToleranceM.value,
            }
          : r
      )
    : [
        ...tpl.rules,
        {
          id: `R-${Date.now().toString(36).toUpperCase()}`,
          version: '1.1',
          name: `${tpl.name}-${store.activeExtractionCategory}`,
          targetCategory: store.activeExtractionCategory,
          layerPattern: layerPattern.value,
          entityTypes: ['INSERT', 'LWPOLYLINE', 'LINE'],
          blockPattern: blockPattern.value,
          labelRadiusM: labelRadiusM.value,
          endpointToleranceM: endpointToleranceM.value,
          enabled: true,
        },
      ];

  await studioApi.upsertTemplate({
    ...tpl,
    rules: nextRules,
  });
  store.templates = await studioApi.listTemplates();
  store.showToast(`已持久化更新模板规则: ${tpl.name}`);
}

async function addCustomSchemaField() {
  const tpl = store.activeTemplate;
  if (!tpl || !newFieldKey.value.trim() || !newFieldLabel.value.trim()) return;
  const updated = await studioApi.upsertTemplate({
    ...tpl,
    schemaFields: [
      ...tpl.schemaFields,
      {
        key: newFieldKey.value.trim(),
        label: newFieldLabel.value.trim(),
        sourceAttr: newFieldKey.value.trim().toUpperCase(),
        required: false,
      },
    ],
  });
  store.templates = store.templates.map((t) => (t.id === updated.id ? updated : t));
  newFieldKey.value = '';
  newFieldLabel.value = '';
  store.showToast('已新增自定义输出字段映射');
}

function focusBusinessObject(obj: BusinessObject) {
  store.selectedBusinessObjectId = obj.id;
  if (!controller || !store.activeDrawing) return;
  const primaryRef = obj.sources[0];
  const ent = store.activeDrawing.entities.find(
    (e) => e.id === primaryRef?.sourceObjectId || e.handle === primaryRef?.rawHandle
  );
  if (ent) {
    controller.selectEntityIds([ent.id]);
    controller.focusBBox(ent.bbox, 2.2);
  }
}

async function exportLedger(scope: 'confirmed_only' | 'all_candidates', format: 'CSV' | 'JSON') {
  const sourceList =
    scope === 'confirmed_only'
      ? categoryObjects.value.filter((o) => o.reviewState === 'confirmed')
      : categoryObjects.value.filter((o) => o.reviewState !== 'ignored');

  if (sourceList.length === 0) {
    store.showToast(
      scope === 'confirmed_only'
        ? '当前尚无「已确认」记录，请先人工校核确认或选择导出含待校核标记的候选表'
        : '当前分类暂无可导出记录'
    );
    return;
  }

  const base = (store.active2DEntry?.version.fileName ?? 'ledger').replace(/\.[^.]+$/, '');
  const suffix = scope === 'confirmed_only' ? 'confirmed' : 'candidates_unverified';

  if (format === 'CSV') {
    const csv = toCsvWithBom(
      [
        { key: 'code', label: '对象编号' },
        { key: 'name', label: '名称/类型' },
        { key: 'category', label: '分类' },
        { key: 'layer', label: '来源图层' },
        { key: 'level', label: '楼层' },
        { key: 'posX', label: '本地坐标X(m)' },
        { key: 'posY', label: '本地坐标Y(m)' },
        { key: 'extra', label: '面积/长度/规格' },
        { key: 'reviewState', label: '人工校核状态' },
        { key: 'evidence', label: '原始图元句柄证据' },
      ],
      sourceList.map((o) => ({
        code: o.code,
        name: o.name,
        category: o.category,
        layer: o.layer,
        level: o.level,
        posX: o.positionLocal?.x ?? '',
        posY: o.positionLocal?.y ?? '',
        extra: o.attributes.areaSqm
          ? `${o.attributes.areaSqm} m²`
          : o.attributes.lengthM
            ? `${o.attributes.lengthM} m`
            : o.attributes.spec ?? '',
        reviewState: o.reviewState,
        evidence: o.sources.map((s) => `${s.sourceKind}:#${s.rawHandle}`).join(' | '),
      }))
    );
    await store.archiveAndDownloadArtifact({
      name: `${base}_${store.activeExtractionCategory}_${suffix}.csv`,
      artifactKind: 'business_ledger',
      format: 'CSV',
      mimeType: 'text/csv;charset=utf-8',
      reviewScope: scope,
      recordCount: sourceList.length,
      sourceVersionIds: store.active2DVersionId ? [store.active2DVersionId] : [],
      ruleVersion: sourceList[0]?.ruleVersion,
      content: csv,
    });
  } else {
    await store.archiveAndDownloadArtifact({
      name: `${base}_${store.activeExtractionCategory}_${suffix}.json`,
      artifactKind: 'business_ledger',
      format: 'JSON',
      mimeType: 'application/json;charset=utf-8',
      reviewScope: scope,
      recordCount: sourceList.length,
      sourceVersionIds: store.active2DVersionId ? [store.active2DVersionId] : [],
      ruleVersion: sourceList[0]?.ruleVersion,
      content: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          reviewScope: scope,
          warning:
            scope === 'all_candidates'
              ? '包含未经人工确认的规则候选记录，不可直接作为正式竣工结算数据使用'
              : undefined,
          recordCount: sourceList.length,
          objects: sourceList,
        },
        null,
        2
      ),
    });
  }
}

watch(
  () => store.activeTemplateId,
  () => syncRuleParamsFromTemplate()
);

watch(
  () => store.active2DVersionId,
  () => {
    void nextTick(() => mountPreviewCanvas());
  }
);

onMounted(() => {
  syncRuleParamsFromTemplate();
  void mountPreviewCanvas();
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
    <!-- Left Pane: Template, Rule Parameters & Batch Runner -->
    <aside class="pane-left">
      <div class="pane-title">
        <span>M04 规则模板与提取配置</span>
      </div>
      <div class="pane-scroll" style="padding: 10px 11px">
        <div style="margin-bottom: 10px">
          <label style="display: block; font-size: 11.5px; color: #5b6f84; margin-bottom: 4px">当前解析图纸</label>
          <select v-model="store.active2DVersionId" class="input-sm" style="height: 30px">
            <option
              v-for="res in store.drawingResources.filter((r) => r.format === 'DXF')"
              :key="res.id"
              :value="res.currentVersionId"
            >
              {{ res.name }} ({{ res.versions?.[0]?.versionLabel }})
            </option>
          </select>
        </div>

        <div style="margin-bottom: 10px">
          <label style="display: block; font-size: 11.5px; color: #5b6f84; margin-bottom: 4px">行业解析模板</label>
          <select v-model="store.activeTemplateId" data-testid="select-extraction-template" class="input-sm" style="height: 30px">
            <option v-for="tpl in store.templates" :key="tpl.id" :value="tpl.id">
              {{ tpl.name }} ({{ tpl.industry }})
            </option>
          </select>
        </div>

        <div style="margin-bottom: 10px">
          <label style="display: block; font-size: 11.5px; color: #5b6f84; margin-bottom: 4px">目标提取业务对象</label>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 5px">
            <button
              type="button"
              class="btn"
              :class="{ primary: store.activeExtractionCategory === 'device' }"
              @click="selectCategoryPreset('device')"
            >
              设备点位
            </button>
            <button
              type="button"
              class="btn"
              :class="{ primary: store.activeExtractionCategory === 'space' }"
              @click="selectCategoryPreset('space')"
            >
              闭合空间
            </button>
            <button
              type="button"
              class="btn"
              :class="{ primary: store.activeExtractionCategory === 'pipe' }"
              @click="selectCategoryPreset('pipe')"
            >
              管线拓扑
            </button>
            <button
              type="button"
              class="btn"
              :class="{ primary: store.activeExtractionCategory === 'table_row' }"
              @click="selectCategoryPreset('table_row')"
            >
              工程表格
            </button>
          </div>
        </div>

        <div style="margin-bottom: 9px">
          <label style="display: block; font-size: 11.5px; color: #5b6f84; margin-bottom: 4px">图层匹配规则（逗号分隔或 *）</label>
          <input v-model="layerPattern" class="input-sm" placeholder="如 E-CCTV,E-FIRE" />
        </div>

        <div v-if="store.activeExtractionCategory === 'device'" style="margin-bottom: 9px">
          <label style="display: block; font-size: 11.5px; color: #5b6f84; margin-bottom: 4px">图块名称关键字（留空匹配图层内全部图块）</label>
          <input v-model="blockPattern" class="input-sm" placeholder="如 CAM 或 FIRE" />
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 11px">
          <div>
            <label style="display: block; font-size: 11px; color: #5b6f84; margin-bottom: 4px">编号关联半径(m)</label>
            <input v-model.number="labelRadiusM" type="number" step="0.2" min="0.1" class="input-sm" />
          </div>
          <div>
            <label style="display: block; font-size: 11px; color: #5b6f84; margin-bottom: 4px">管线连通容差(m)</label>
            <input v-model.number="endpointToleranceM" type="number" step="0.05" min="0.01" class="input-sm" />
          </div>
        </div>

        <div style="display: grid; gap: 7px; margin-bottom: 12px">
          <button
            type="button"
            class="btn primary"
            data-testid="btn-run-extraction"
            style="height: 32px"
            @click="executeExtraction"
          >
            <SvgIcon name="scan" /><span>运行确定性规则提取</span>
          </button>
          <button type="button" class="btn" @click="runBatchProjectExtraction">
            批量提取工程内全部 DXF 图纸
          </button>
          <button type="button" class="btn" @click="saveTemplateRuleChanges">
            将当前参数保存至模板
          </button>
        </div>

        <div v-if="batchSummary" class="info-callout" style="margin-bottom: 10px">
          {{ batchSummary }}
        </div>

        <!-- Custom Data Field Schema -->
        <div style="border-top: 1px solid #d7e1ec; padding-top: 10px">
          <div style="font-size: 11.5px; font-weight: 700; margin-bottom: 6px">模板字段映射 ({{ store.activeTemplate?.schemaFields.length ?? 0 }})</div>
          <div style="display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 8px">
            <span v-for="f in store.activeTemplate?.schemaFields ?? []" :key="f.key" class="pill">
              {{ f.label }} (<code>{{ f.key }}</code>)
            </span>
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr auto; gap: 4px">
            <input v-model="newFieldKey" class="input-sm" placeholder="字段key" />
            <input v-model="newFieldLabel" class="input-sm" placeholder="显示名" />
            <button type="button" class="btn" @click="addCustomSchemaField">＋</button>
          </div>
        </div>
      </div>
    </aside>

    <!-- Center Pane: Live CAD Evidence Preview + Extracted BusinessObject Ledger -->
    <main class="pane-mid">
      <div class="viewport-stage" :class="{ light: store.theme === 'light' }">
        <div ref="engineHostRef" class="engine-host"></div>

        <!-- Provenance Markers Overlay -->
        <svg class="svg-overlay">
          <g v-for="mk in projectedMarkers" :key="mk.id">
            <circle
              :cx="mk.x"
              :cy="mk.y"
              :r="mk.selected ? 11 : 7"
              :fill="mk.color"
              fill-opacity="0.24"
              :stroke="mk.color"
              :stroke-width="mk.selected ? 2.4 : 1.6"
            />
            <text
              :x="mk.x + 10"
              :y="mk.y + 4"
              :fill="mk.color"
              font-size="11"
              font-weight="700"
            >
              {{ mk.label }}
            </text>
          </g>
        </svg>

        <div class="viewport-hud-top">
          <span>证据联动视口：</span>
          <span style="color: #86efac">● 已确认 ({{ confirmedCount }})</span>
          <span style="color: #fcd34d">● 待校核 ({{ pendingCount }})</span>
          <span style="color: #fca5a5">● 几何/编号告警 ({{ issueCount }})</span>
          <button type="button" @click="controller?.zoomToFit()">全图适配</button>
        </div>
      </div>

      <!-- Extracted Business Ledger Sheet -->
      <section class="bottom-sheet" style="height: 255px">
        <div class="sheet-tabs">
          <button type="button" :class="{ active: statusFilter === 'all' }" @click="statusFilter = 'all'">
            全部候选 ({{ categoryObjects.filter((o) => o.reviewState !== 'ignored').length }})
          </button>
          <button type="button" :class="{ active: statusFilter === 'pending' }" @click="statusFilter = 'pending'">
            待人工校核 ({{ pendingCount }})
          </button>
          <button type="button" :class="{ active: statusFilter === 'confirmed' }" @click="statusFilter = 'confirmed'">
            已确认通过 ({{ confirmedCount }})
          </button>
          <button type="button" :class="{ active: statusFilter === 'issues' }" @click="statusFilter = 'issues'">
            异常待处理 ({{ issueCount }})
          </button>
        </div>

        <div class="sheet-toolbar">
          <span class="stat-chip">候选<strong>{{ categoryObjects.length }}</strong></span>
          <span class="stat-chip ok">已确认<strong>{{ confirmedCount }}</strong></span>
          <span class="stat-chip warn">待核<strong>{{ pendingCount }}</strong></span>
          <button
            type="button"
            class="btn success"
            data-testid="btn-confirm-all-objects"
            @click="store.confirmAllCurrentCategoryObjects()"
          >
            批量确认全部待核项
          </button>
          <div style="flex: 1"></div>
          <button
            type="button"
            class="btn warn"
            title="导出包含待校核标记的候选清单"
            @click="exportLedger('all_candidates', 'CSV')"
          >
            导出候选(含待核标记)
          </button>
          <button
            type="button"
            class="btn primary"
            data-testid="btn-export-confirmed-csv"
            @click="exportLedger('confirmed_only', 'CSV')"
          >
            导出已确认台账 CSV
          </button>
          <button
            type="button"
            class="btn primary"
            @click="exportLedger('confirmed_only', 'JSON')"
          >
            导出已确认 JSON
          </button>
        </div>

        <div class="table-scroll">
          <table class="data-table" data-testid="parsing-ledger-table">
            <thead>
              <tr>
                <th>编号</th>
                <th>业务对象名称</th>
                <th>图层</th>
                <th>楼层</th>
                <th>本地坐标 (m)</th>
                <th>面积 / 长度 / 规格</th>
                <th>原始图元证据链</th>
                <th>校核状态</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="obj in filteredObjects"
                :key="obj.id"
                :class="{ active: selectedObject?.id === obj.id }"
                @click="focusBusinessObject(obj)"
              >
                <td><b>{{ obj.code || '(缺编号)' }}</b></td>
                <td>{{ obj.name }}</td>
                <td>{{ obj.layer }}</td>
                <td>{{ obj.level }}</td>
                <td>
                  <span v-if="obj.positionLocal">{{ obj.positionLocal.x }}, {{ obj.positionLocal.y }}</span>
                  <span v-else>-</span>
                </td>
                <td>
                  <span v-if="obj.attributes.areaSqm">{{ obj.attributes.areaSqm }} m²</span>
                  <span v-else-if="obj.attributes.lengthM">{{ obj.attributes.lengthM }} m ({{ obj.attributes.topologyGroup }})</span>
                  <span v-else-if="obj.attributes.spec">{{ obj.attributes.spec }} × {{ obj.attributes.qty }}</span>
                  <span v-else>{{ obj.attributes.blockName || '-' }}</span>
                </td>
                <td>
                  <code>{{ obj.sources.map((s) => `#${s.rawHandle}`).join(' + ') }}</code>
                </td>
                <td>
                  <span v-if="obj.issues.length > 0" class="pill warn">{{ obj.issues[0] }}</span>
                  <span v-else-if="obj.reviewState === 'confirmed'" class="pill ok">已确认</span>
                  <span v-else class="pill">待校核</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>

    <!-- Right Pane: Human Review & SourceReference Inspector -->
    <aside class="pane-right">
      <div class="pane-title">
        <span>人工校核与来源追溯</span>
        <span v-if="selectedObject" class="pill" :class="selectedObject.reviewState === 'confirmed' ? 'ok' : 'warn'">
          {{ selectedObject.reviewState === 'confirmed' ? '已确认' : '待校核' }}
        </span>
      </div>
      <div class="pane-scroll">
        <template v-if="selectedObject">
          <div class="inspector-section">
            <div class="section-head">
              <span>字段修订与人工确认</span>
              <code>{{ selectedObject.ruleVersion }}</code>
            </div>
            <div style="margin-bottom: 8px">
              <label style="display: block; font-size: 11px; color: #677b90; margin-bottom: 3px">对象编号 (支持人工覆写)</label>
              <input v-model="editCode" class="input-sm" />
            </div>
            <div style="margin-bottom: 10px">
              <label style="display: block; font-size: 11px; color: #677b90; margin-bottom: 3px">对象名称 / 类型</label>
              <input v-model="editName" class="input-sm" />
            </div>
            <div style="display: flex; gap: 6px">
              <button
                type="button"
                class="btn success"
                style="flex: 1"
                @click="store.updateBusinessObjectReview(selectedObject.id, 'confirmed', { code: editCode, name: editName })"
              >
                确认通过
              </button>
              <button
                type="button"
                class="btn"
                @click="store.updateBusinessObjectReview(selectedObject.id, 'pending', { code: editCode, name: editName })"
              >
                保存待核
              </button>
              <button
                type="button"
                class="btn warn"
                @click="store.updateBusinessObjectReview(selectedObject.id, 'ignored')"
              >
                忽略
              </button>
            </div>
          </div>

          <div v-if="selectedObject.issues.length > 0" class="inspector-section">
            <div class="warn-callout">
              <b>几何/规则告警：</b>{{ selectedObject.issues.join('；') }}
            </div>
          </div>

          <div class="inspector-section">
            <div class="section-head"><span>SourceReference 原始图元证据链</span></div>
            <div
              v-for="(src, idx) in selectedObject.sources"
              :key="idx"
              class="info-callout"
              style="margin-bottom: 7px"
            >
              <div><b>{{ src.relationRole }}</b> · <code>{{ src.sourceKind }}</code></div>
              <div>原始图元句柄: <code>#{{ src.rawHandle }}</code> (图层 <code>{{ src.layerOrGroup }}</code>)</div>
              <div v-if="src.distanceM !== undefined">空间关联距离: <b>{{ src.distanceM }} m</b></div>
              <div>置信机制: {{ src.confidence === 'deterministic' ? '确定性几何提取' : '空间邻近规则候选' }}</div>
            </div>
          </div>
        </template>
      </div>
    </aside>
  </div>
</template>
