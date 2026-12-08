<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { convertModelBufferHeadless } from '@cad-studio/model-engine';
import { studioApi } from '../api/client';
import { useStudioStore } from '../stores/studio';
import { formatBytes, formatShortTime, toCsvWithBom } from '../utils/export';
import SvgIcon from '../components/SvgIcon.vue';

const store = useStudioStore();

const convertCategory = ref<'model_3d' | 'drawing_2d'>('model_3d');
const selectedResourceId = ref<string>('');
const target3DFormat = ref<'glb' | 'stl' | 'obj' | 'ply'>('glb');
const target2DFormat = ref<'entities_json' | 'entities_csv' | 'layers_csv'>('entities_json');
const running = ref(false);
const lastResultSummary = ref('');

const candidateResources = computed(() => {
  if (convertCategory.value === 'model_3d') {
    return store.modelResources;
  }
  return store.drawingResources.filter(
    (r) => r.format === 'DXF' || r.versions?.[0]?.parseStatus === 'converted'
  );
});

watch(
  candidateResources,
  (list) => {
    if (list.length > 0 && !list.some((r) => r.id === selectedResourceId.value)) {
      selectedResourceId.value = list[0].id;
    }
  },
  { immediate: true }
);

const selectedResource = computed(
  () => candidateResources.value.find((r) => r.id === selectedResourceId.value) ?? candidateResources.value[0] ?? null
);

const conversionArtifacts = computed(() =>
  store.artifacts.filter((a) => a.artifactKind === 'converted_model' || a.artifactKind === 'entity_export')
);

async function runSingleConversion() {
  const res = selectedResource.value;
  if (!res || !store.activeProjectId) {
    store.showToast('请选择有效的源工程文件');
    return;
  }
  running.value = true;
  try {
    if (convertCategory.value === 'model_3d') {
      const buf = await studioApi.fetchVersionBuffer(res.currentVersionId, false);
      const sourceFile = res.versions?.find((v) => v.id === res.currentVersionId)?.fileName ?? `${res.name}.${res.format.toLowerCase()}`;
      const converted = await convertModelBufferHeadless(sourceFile, buf, target3DFormat.value);

      const art = await store.archiveAndDownloadArtifact({
        name: converted.fileName,
        artifactKind: 'converted_model',
        format: target3DFormat.value.toUpperCase(),
        mimeType: converted.mimeType,
        reviewScope: 'raw',
        recordCount: converted.meshCount,
        sourceVersionIds: [res.currentVersionId],
        content: converted.content,
      });

      await studioApi.createJob(store.activeProjectId, {
        jobType: 'convert_format',
        name: `三维格式转换 (${sourceFile} -> ${target3DFormat.value.toUpperCase()})`,
        inputRefs: [res.currentVersionId],
        parameters: { targetFormat: target3DFormat.value },
        status: 'succeeded',
        progress: 100,
        outputArtifactIds: art ? [art.id] : [],
        summary: `转换成功：${converted.meshCount} 网格 / ${converted.triangleCount} 三角面`,
      });
      lastResultSummary.value = `已完成 ${sourceFile} -> ${converted.fileName} (${converted.meshCount} 网格, ${converted.triangleCount} 三角面)`;
    } else {
      const drw = await store.ensureDrawingParsedHeadless(res.currentVersionId);
      const base = drw.fileName.replace(/\.[^.]+$/, '');
      if (target2DFormat.value === 'entities_json') {
        await store.archiveAndDownloadArtifact({
          name: `${base}_structured_entities.json`,
          artifactKind: 'entity_export',
          format: 'JSON',
          mimeType: 'application/json;charset=utf-8',
          reviewScope: 'raw',
          recordCount: drw.entityCount,
          sourceVersionIds: [drw.resourceVersionId],
          content: JSON.stringify(drw, null, 2),
        });
        lastResultSummary.value = `已导出结构化 JSON (${drw.layerCount} 图层, ${drw.entityCount} 图元)`;
      } else if (target2DFormat.value === 'entities_csv') {
        const csv = toCsvWithBom(
          [
            { key: 'handle', label: '句柄' },
            { key: 'type', label: '图元类型' },
            { key: 'layer', label: '图层' },
            { key: 'x', label: `X(${drw.coordinateSystem.unit})` },
            { key: 'y', label: `Y(${drw.coordinateSystem.unit})` },
            { key: 'blockName', label: '图块名' },
            { key: 'text', label: '文本' },
          ],
          drw.entities.map((e) => ({
            handle: e.handle,
            type: e.type,
            layer: e.layer,
            x: e.position.x,
            y: e.position.y,
            blockName: e.blockName ?? '',
            text: e.text ?? '',
          }))
        );
        await store.archiveAndDownloadArtifact({
          name: `${base}_entities.csv`,
          artifactKind: 'entity_export',
          format: 'CSV',
          mimeType: 'text/csv;charset=utf-8',
          reviewScope: 'raw',
          recordCount: drw.entityCount,
          sourceVersionIds: [drw.resourceVersionId],
          content: csv,
        });
        lastResultSummary.value = `已导出图元明细 CSV (${drw.entityCount} 行)`;
      } else {
        const csv = toCsvWithBom(
          [
            { key: 'name', label: '图层名称' },
            { key: 'semanticRole', label: '语义分类' },
            { key: 'entityCount', label: '图元数量' },
            { key: 'colorHex', label: '颜色' },
            { key: 'linetype', label: '线型' },
          ],
          drw.layers.map((l) => ({
            name: l.name,
            semanticRole: l.semanticRole ?? '',
            entityCount: l.entityCount,
            colorHex: l.colorHex,
            linetype: l.linetype,
          }))
        );
        await store.archiveAndDownloadArtifact({
          name: `${base}_layers.csv`,
          artifactKind: 'entity_export',
          format: 'CSV',
          mimeType: 'text/csv;charset=utf-8',
          reviewScope: 'raw',
          recordCount: drw.layerCount,
          sourceVersionIds: [drw.resourceVersionId],
          content: csv,
        });
        lastResultSummary.value = `已导出图层清单 CSV (${drw.layerCount} 个图层)`;
      }
    }
    await store.refreshProjectData();
  } catch (err) {
    store.showToast(`转换失败: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    running.value = false;
  }
}

async function runBatch3DToGlb() {
  if (!store.activeProjectId) return;
  running.value = true;
  let count = 0;
  try {
    for (const res of store.modelResources) {
      if (res.format === 'GLB') continue;
      const buf = await studioApi.fetchVersionBuffer(res.currentVersionId, false);
      const sourceFile = res.versions?.[0]?.fileName ?? `${res.name}.${res.format.toLowerCase()}`;
      const converted = await convertModelBufferHeadless(sourceFile, buf, 'glb');
      await store.archiveAndDownloadArtifact({
        name: converted.fileName,
        artifactKind: 'converted_model',
        format: 'GLB',
        mimeType: converted.mimeType,
        reviewScope: 'raw',
        recordCount: converted.meshCount,
        sourceVersionIds: [res.currentVersionId],
        content: converted.content,
        downloadNow: false,
      });
      count += 1;
    }
    lastResultSummary.value = `批量转换完成：已将工程内 ${count} 个非 GLB 三维模型统一转换为标准二进制 GLB 并归档至成果库`;
    store.showToast(lastResultSummary.value);
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <div class="workbench-grid">
    <!-- Left Pane: Conversion Type Nav -->
    <aside class="pane-left">
      <div class="pane-title"><span>M07 格式转换工作台</span></div>
      <div class="pane-scroll" style="padding: 10px">
        <button
          type="button"
          class="tree-row"
          style="width: 100%; height: 36px; margin-bottom: 6px"
          :class="{ active: convertCategory === 'model_3d' }"
          @click="convertCategory = 'model_3d'"
        >
          <SvgIcon name="cube" />
          <span>三维与 BIM 模型转换</span>
        </button>
        <button
          type="button"
          class="tree-row"
          style="width: 100%; height: 36px; margin-bottom: 14px"
          :class="{ active: convertCategory === 'drawing_2d' }"
          @click="convertCategory = 'drawing_2d'"
        >
          <SvgIcon name="layers" />
          <span>二维 CAD 结构化导出</span>
        </button>

        <div class="info-callout">
          <b>真实支持转换矩阵</b><br />
          • 三维输入：<code>IFC</code>、<code>STEP/STP</code>、<code>IGES</code>、<code>OBJ</code>、<code>STL</code>、<code>GLB</code><br />
          • 三维输出：<code>GLB (glTF 2.0)</code>、<code>Binary STL</code>、<code>OBJ</code>、<code>PLY</code><br />
          • 二维输出：<code>DXF / 矢量 PDF / 已转换 DWG -> 结构化图元 JSON / CSV</code><br />
          • DWG 转换：通过进程隔离 <code>CAD_DWG_CONVERTER_CMD</code> 执行，绝不静默伪造。
        </div>
      </div>
    </aside>

    <!-- Center Main Conversion Config & Artifact History -->
    <main class="page-main">
      <div class="card">
        <div class="card-head">
          <span>{{ convertCategory === 'model_3d' ? '三维模型资产标准转换 (基于离线 OCCT / WebIFC / O3DV)' : '二维图纸确定性结构化数据导出' }}</span>
          <button
            v-if="convertCategory === 'model_3d'"
            type="button"
            class="btn"
            :disabled="running"
            @click="runBatch3DToGlb"
          >
            一键批量将工程内 STEP / IFC / STL 转为 GLB 归档
          </button>
        </div>
        <div class="card-body" style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px">
          <div>
            <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 5px">选择源工程文件资源</label>
            <select v-model="selectedResourceId" data-testid="select-convert-source" class="input-sm" style="height: 34px">
              <option v-for="r in candidateResources" :key="r.id" :value="r.id">
                [{{ r.format }}] {{ r.name }} ({{ r.versions?.[0]?.fileName }})
              </option>
            </select>
          </div>

          <div v-if="convertCategory === 'model_3d'">
            <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 5px">目标三维资产格式</label>
            <select v-model="target3DFormat" data-testid="select-convert-target-3d" class="input-sm" style="height: 34px">
              <option value="glb">二进制 glTF 2.0 (.glb) — 数字孪生/Web3D 标准</option>
              <option value="stl">二进制三角网格 (.stl) — 几何检测/3D打印</option>
              <option value="obj">Wavefront 网格 (.obj) — 通用交换格式</option>
              <option value="ply">Polygon 网格 (.ply) — 点面分析格式</option>
            </select>
          </div>

          <div v-else>
            <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 5px">目标结构化数据格式</label>
            <select v-model="target2DFormat" class="input-sm" style="height: 34px">
              <option value="entities_json">完整图层+图块+图元快照 (.json)</option>
              <option value="entities_csv">CAD 图元坐标与属性明细表 (.csv)</option>
              <option value="layers_csv">CAD 图层语义与工程量汇总表 (.csv)</option>
            </select>
          </div>

          <div style="grid-column: 1 / -1; display: flex; align-items: center; gap: 12px">
            <button
              type="button"
              class="btn primary"
              data-testid="btn-execute-conversion"
              style="height: 34px; padding: 0 18px"
              :disabled="running || !selectedResource"
              @click="runSingleConversion"
            >
              {{ running ? '正在执行引擎转换...' : '执行转换并归档下载' }}
            </button>
            <span v-if="lastResultSummary" style="color: #1d7a60; font-size: 12px; font-weight: 600">
              ✓ {{ lastResultSummary }}
            </span>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <span>已生成的转换与结构化成果清单 ({{ conversionArtifacts.length }})</span>
        </div>
        <table class="data-table">
          <thead>
            <tr>
              <th>格式</th>
              <th>成果文件名</th>
              <th>网格 / 记录数</th>
              <th>文件大小</th>
              <th>SHA-256</th>
              <th>生成时间</th>
              <th>下载</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="conversionArtifacts.length === 0">
              <td colspan="7" style="text-align: center; padding: 20px; color: #788b9f">
                尚无转换记录，点击上方「执行转换并归档下载」即可生成真实转换文件。
              </td>
            </tr>
            <tr v-for="art in conversionArtifacts" :key="art.id">
              <td><span class="filemark m3d">{{ art.format }}</span></td>
              <td><b>{{ art.name }}</b></td>
              <td>{{ art.recordCount }}</td>
              <td>{{ formatBytes(art.byteSize) }}</td>
              <td><code>{{ art.sha256.slice(0, 14) }}…</code></td>
              <td>{{ formatShortTime(art.createdAt) }}</td>
              <td>
                <a
                  class="btn primary"
                  style="height: 24px; text-decoration: none"
                  :href="`/api/v1/artifacts/${art.id}/download`"
                  download
                >
                  下载
                </a>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </main>

    <!-- Right Pane: Coordinate & Precision Governance -->
    <aside class="pane-right">
      <div class="pane-title"><span>坐标、精度与质量约束</span></div>
      <div class="pane-scroll">
        <div class="inspector-section" v-if="selectedResource">
          <div class="section-head"><span>源文件元数据</span></div>
          <div class="kv-row"><span class="kv-key">资源名称</span><span class="kv-val"><b>{{ selectedResource.name }}</b></span></div>
          <div class="kv-row"><span class="kv-key">源格式</span><span class="kv-val">{{ selectedResource.format }}</span></div>
          <div class="kv-row">
            <span class="kv-key">源坐标单位</span>
            <span class="kv-val">本地坐标 ({{ selectedResource.versions?.[0]?.coordinateSystem.unit }})</span>
          </div>
          <div class="kv-row">
            <span class="kv-key">SHA-256</span>
            <span class="kv-val"><code>{{ (selectedResource.versions?.[0]?.sha256 ?? '').slice(0, 20) }}…</code></span>
          </div>
        </div>
        <div class="inspector-section">
          <div class="info-callout">
            <b>转换不可变保障：</b>所有转换任务仅读取源文件的只读字节流，并将输出写入独立的
            <code>Artifact</code> 存储目录与 SQLite 成果表，绝不修改原始入库文件。
          </div>
        </div>
      </div>
    </aside>
  </div>
</template>
