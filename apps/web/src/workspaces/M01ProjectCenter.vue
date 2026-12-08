<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { DwgConverterProfile, Resource, ResourceVersion } from '@cad-studio/contracts';
import { studioApi } from '../api/client';
import { useStudioStore } from '../stores/studio';
import { formatBytes, formatShortTime, triggerBrowserDownload } from '../utils/export';
import SvgIcon from '../components/SvgIcon.vue';

const store = useStudioStore();

const navGroups = [
  {
    group: '工程与文件',
    items: [
      { id: 'overview', label: '工程总览', icon: 'grid' },
      { id: 'projects', label: '工程管理', icon: 'folder' },
      { id: 'files', label: '文件资源', icon: 'file' },
      { id: 'versions', label: '版本管理', icon: 'compare' },
    ],
  },
  {
    group: '任务与成果',
    items: [
      { id: 'jobs', label: '任务中心', icon: 'table' },
      { id: 'artifacts', label: '成果管理', icon: 'export' },
      { id: 'snapshots', label: '工作区快照', icon: 'save' },
    ],
  },
  {
    group: '扩展与运维',
    items: [
      { id: 'extensions', label: '引擎与合规', icon: 'layers' },
      { id: 'settings', label: '系统设置', icon: 'settings' },
      { id: 'deploy', label: '备份与运行监测', icon: 'check' },
    ],
  },
] as const;

const newPrjCode = ref('');
const newPrjName = ref('');
const newPrjCategory = ref('建筑与安防工程');
const newPrjDesc = ref('');
const createProjectModal = ref(false);

const fileFilterKind = ref<'all' | 'drawing_2d' | 'model_3d'>('all');
const fileSearch = ref('');
const selectedResourceId = ref<string>('');
const snapshotNameInput = ref('');
const restoreInputRef = ref<HTMLInputElement | null>(null);
const converterProfiles = ref<DwgConverterProfile[]>([]);

onMounted(async () => {
  try {
    const res = await studioApi.listConverterProfiles();
    converterProfiles.value = res.profiles;
  } catch {
    // Non-fatal
  }
});

const filteredResources = computed(() => {
  const q = fileSearch.value.trim().toLowerCase();
  return store.resources.filter((r) => {
    if (fileFilterKind.value !== 'all' && r.kind !== fileFilterKind.value) return false;
    if (q && !r.name.toLowerCase().includes(q) && !r.format.toLowerCase().includes(q)) return false;
    return true;
  });
});

const inspectedResource = computed<Resource | null>(() => {
  return (
    store.resources.find((r) => r.id === selectedResourceId.value) ??
    filteredResources.value[0] ??
    store.resources[0] ??
    null
  );
});

const inspectedVersion = computed<ResourceVersion | null>(() => {
  const res = inspectedResource.value;
  if (!res) return null;
  return res.versions?.find((v) => v.id === res.currentVersionId) ?? res.versions?.[0] ?? null;
});

async function handleCreateProject() {
  if (!newPrjName.value.trim()) {
    store.showToast('请输入工程名称');
    return;
  }
  try {
    const created = await studioApi.createProject({
      code: newPrjCode.value.trim(),
      name: newPrjName.value.trim(),
      category: newPrjCategory.value.trim() || '综合工程',
      description: newPrjDesc.value.trim(),
    });
    createProjectModal.value = false;
    newPrjCode.value = '';
    newPrjName.value = '';
    newPrjDesc.value = '';
    await store.refreshProjectData();
    await store.selectProject(created.id);
    store.showToast(`已创建并切换至工程: ${created.name}`);
  } catch (err) {
    store.showToast(`创建工程失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function toggleProjectStatus(prj: { id: string; name: string; category: string; description: string; status: 'active' | 'archived' }) {
  const nextStatus = prj.status === 'active' ? 'archived' : 'active';
  await studioApi.updateProject(prj.id, {
    name: prj.name,
    category: prj.category,
    description: prj.description,
    status: nextStatus,
  });
  await store.refreshProjectData();
  store.showToast(`工程状态已更新为: ${nextStatus === 'active' ? '进行中' : '已归档'}`);
}

async function handleActivateVersion(resourceId: string, versionId: string) {
  await studioApi.activateVersion(resourceId, versionId);
  await store.refreshProjectData();
  store.showToast('已切换当前激活文件版本');
}

function openUploadForResource(resourceId = '') {
  store.uploadTargetResourceId = resourceId;
  store.uploadModalOpen = true;
}

function sendResourceToDiff(res: Resource) {
  if ((res.versions?.length ?? 0) >= 2) {
    const sorted = [...(res.versions ?? [])].sort((a, b) => a.versionNo - b.versionNo);
    store.compareBaseVersionId = sorted[0].id;
    store.compareTargetVersionId = sorted[sorted.length - 1].id;
  }
  store.activeWorkspace = 'compare';
}

async function handleDeleteSnapshot(id: string) {
  await studioApi.deleteSnapshot(id);
  await store.refreshProjectData();
  store.showToast('已删除工作区快照');
}

async function handleExportCatalogJson() {
  const bundle = await studioApi.exportCatalogBackup();
  triggerBrowserDownload(
    `cad_studio_catalog_backup_${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify(bundle, null, 2),
    'application/json'
  );
  store.showToast('已导出工程目录元数据 JSON 备份');
}

async function handleRestoreCatalogJson(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const res = await studioApi.restoreCatalogBackup(parsed);
    await store.bootstrap();
    store.showToast(`备份恢复完成：共导入 ${res.projectCount} 个工程记录`);
  } catch (err) {
    store.showToast(`恢复备份失败: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    input.value = '';
  }
}
</script>

<template>
  <div class="workbench-grid">
    <!-- Left Navigation -->
    <aside class="pane-left">
      <div class="pane-title">
        <span>M01 工程中心</span>
        <span class="pill">{{ store.projects.length }} 个工程</span>
      </div>
      <div class="pane-scroll" style="padding: 8px">
        <div v-for="grp in navGroups" :key="grp.group" style="margin-bottom: 12px">
          <div style="font-size: 10.5px; font-weight: 700; color: #7a8c9f; padding: 4px 8px">
            {{ grp.group }}
          </div>
          <button
            v-for="item in grp.items"
            :key="item.id"
            type="button"
            :data-testid="`m01-nav-${item.id}`"
            class="tree-row"
            style="width: 100%; height: 34px"
            :class="{ active: store.m01Subpage === item.id }"
            @click="store.m01Subpage = item.id"
          >
            <SvgIcon :name="item.icon" />
            <span>{{ item.label }}</span>
          </button>
        </div>

        <div class="info-callout" style="margin-top: 12px">
          <div><b>当前激活工程</b></div>
          <div style="margin-top: 3px">{{ store.activeProject?.name ?? '未选择' }}</div>
          <div style="font-size: 11px; color: #6c8095; margin-top: 4px">
            资源 {{ store.resources.length }} 项 · 成果 {{ store.artifacts.length }} 份 · 任务 {{ store.jobs.length }} 条
          </div>
        </div>
      </div>
    </aside>

    <!-- Center Main Page -->
    <main class="page-main">
      <!-- 1. Overview -->
      <template v-if="store.m01Subpage === 'overview'">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 16px">
          <div>
            <h2 style="margin: 0; font-size: 19px">{{ store.activeProject?.name ?? '工程工作空间总览' }}</h2>
            <p style="margin: 5px 0 0; color: #677b90; font-size: 12px">
              {{ store.activeProject?.description || '智能 CAD 图纸查看、确定性规则解析、差异分析与三维资产生产一体化工作台' }}
            </p>
          </div>
          <div style="display: flex; gap: 8px">
            <button type="button" class="btn" @click="createProjectModal = true">＋ 新建工程</button>
            <button type="button" class="btn primary" @click="openUploadForResource('')">上传图纸 / 模型</button>
          </div>
        </div>

        <div class="metric-grid">
          <div class="metric-card">
            <small>二维工程图纸资源</small>
            <strong>{{ store.drawingResources.length }}</strong>
            <span style="font-size: 11px; color: #71859a">DXF 真实渲染 / DWG 头部校验</span>
          </div>
          <div class="metric-card">
            <small>三维与 BIM 模型资源</small>
            <strong>{{ store.modelResources.length }}</strong>
            <span style="font-size: 11px; color: #71859a">IFC / STEP / GLB / STL 离线解析</span>
          </div>
          <div class="metric-card">
            <small>持久化处理任务</small>
            <strong>{{ store.jobs.length }}</strong>
            <span style="font-size: 11px; color: #71859a">全部确定性执行可复现</span>
          </div>
          <div class="metric-card">
            <small>归档可追溯成果</small>
            <strong>{{ store.artifacts.length }}</strong>
            <span style="font-size: 11px; color: #71859a">附带 SHA-256 与来源版本证据</span>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <span>八大主工作区直达入口</span>
            <span style="font-size: 11px; color: #6e8296; font-weight: 400">全部接入真实解析引擎与 SQLite 持久化</span>
          </div>
          <div class="card-body" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px">
            <button type="button" class="btn" style="height: 44px; justify-content: flex-start" @click="store.activeWorkspace = 'view'">
              <SvgIcon name="layers" /><span><b>M02 二维查看</b> · 图层/拾取/测量/导出</span>
            </button>
            <button type="button" class="btn" style="height: 44px; justify-content: flex-start" @click="store.activeWorkspace = '3d'">
              <SvgIcon name="cube" /><span><b>M03 三维查看</b> · IFC/STEP/GLB/剖切</span>
            </button>
            <button type="button" class="btn" style="height: 44px; justify-content: flex-start" @click="store.activeWorkspace = 'industry'">
              <SvgIcon name="scan" /><span><b>M04 图纸解析</b> · 设备/空间/管线/表格</span>
            </button>
            <button type="button" class="btn" style="height: 44px; justify-content: flex-start" @click="store.activeWorkspace = 'compare'">
              <SvgIcon name="compare" /><span><b>M05 图纸分析</b> · V1/V2 差异与质量检查</span>
            </button>
            <button type="button" class="btn" style="height: 44px; justify-content: flex-start" @click="store.activeWorkspace = 'build'">
              <SvgIcon name="wall" /><span><b>M06 空间建模</b> · 参数化多楼层与 GLB</span>
            </button>
            <button type="button" class="btn" style="height: 44px; justify-content: flex-start" @click="store.activeWorkspace = 'convert'">
              <SvgIcon name="export" /><span><b>M07 格式转换</b> · 三维互转与结构化数据</span>
            </button>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <span>当前工程文件资源清单 ({{ store.resources.length }})</span>
            <button type="button" class="btn" @click="store.m01Subpage = 'files'">管理全部资源</button>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>格式</th>
                <th>资源名称</th>
                <th>当前版本</th>
                <th>大小</th>
                <th>解析与合规状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="res in store.resources"
                :key="res.id"
                :class="{ active: inspectedResource?.id === res.id }"
                @click="selectedResourceId = res.id"
              >
                <td>
                  <span
                    class="filemark"
                    :class="{ m3d: res.kind === 'model_3d', dwg: res.format === 'DWG' }"
                  >
                    {{ res.format }}
                  </span>
                </td>
                <td><b>{{ res.name }}</b></td>
                <td>{{ res.versions?.[0]?.versionLabel ?? 'V1' }} (共 {{ res.versionCount }} 版)</td>
                <td>{{ formatBytes(res.versions?.[0]?.byteSize ?? 0) }}</td>
                <td>
                  <span v-if="res.versions?.[0]?.parseStatus === 'requires_converter'" class="pill warn">
                    DWG {{ res.versions?.[0]?.dwgHeader?.versionCode }} · 需外部转换桥接
                  </span>
                  <span v-else-if="res.versions?.[0]?.parseStatus === 'raster_pdf_unsupported'" class="pill warn">
                    扫描/加密 PDF · 拒绝伪造矢量
                  </span>
                  <span v-else-if="res.format === 'PDF' && res.versions?.[0]?.parseStatus === 'converted'" class="pill ok">
                    矢量 PDF 已提取 (1:{{ res.versions?.[0]?.pdfInfo?.drawingScale ?? 100 }})
                  </span>
                  <span v-else class="pill ok">真实引擎可直接打开</span>
                </td>
                <td>
                  <div style="display: flex; gap: 5px">
                    <button
                      type="button"
                      class="btn primary"
                      style="height: 24px; font-size: 11px"
                      @click.stop="store.openResourceVersion(res, res.currentVersionId, true)"
                    >
                      {{ res.kind === 'model_3d' ? '三维打开' : '二维打开' }}
                    </button>
                    <button
                      type="button"
                      class="btn"
                      style="height: 24px; font-size: 11px"
                      @click.stop="openUploadForResource(res.id)"
                    >
                      ＋新版本
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 2. Projects -->
      <template v-else-if="store.m01Subpage === 'projects'">
        <div class="card">
          <div class="card-head">
            <span>工程目录管理 ({{ store.projects.length }})</span>
            <button type="button" class="btn primary" data-testid="btn-new-project" @click="createProjectModal = true">
              ＋ 新建工程
            </button>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>工程编码</th>
                <th>工程名称</th>
                <th>专业类别</th>
                <th>资源 / 成果</th>
                <th>状态</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="prj in store.projects"
                :key="prj.id"
                :class="{ active: store.activeProjectId === prj.id }"
              >
                <td><code>{{ prj.code }}</code></td>
                <td><b>{{ prj.name }}</b></td>
                <td>{{ prj.category }}</td>
                <td>{{ prj.resourceCount ?? 0 }} 项 / {{ prj.artifactCount ?? 0 }} 份</td>
                <td>
                  <span class="pill" :class="prj.status === 'active' ? 'ok' : 'warn'">
                    {{ prj.status === 'active' ? '进行中' : '已归档' }}
                  </span>
                </td>
                <td>{{ formatShortTime(prj.updatedAt) }}</td>
                <td>
                  <div style="display: flex; gap: 6px">
                    <button
                      type="button"
                      class="btn primary"
                      style="height: 24px"
                      @click="store.selectProject(prj.id)"
                    >
                      {{ store.activeProjectId === prj.id ? '当前激活' : '切换至此工程' }}
                    </button>
                    <button
                      type="button"
                      class="btn"
                      style="height: 24px"
                      @click="toggleProjectStatus(prj)"
                    >
                      {{ prj.status === 'active' ? '归档' : '恢复' }}
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 3. Files -->
      <template v-else-if="store.m01Subpage === 'files'">
        <div class="card">
          <div class="card-head">
            <span>工程文件资源管理</span>
            <div style="display: flex; gap: 8px; align-items: center">
              <select v-model="fileFilterKind" class="input-sm" style="width: 130px">
                <option value="all">全部资源类型</option>
                <option value="drawing_2d">二维 CAD 图纸</option>
                <option value="model_3d">三维 / BIM 模型</option>
              </select>
              <input v-model="fileSearch" class="input-sm" style="width: 190px" placeholder="搜索文件名或格式..." />
              <button type="button" class="btn primary" @click="openUploadForResource('')">＋ 上传文件</button>
            </div>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>类型</th>
                <th>资源名称</th>
                <th>当前文件名</th>
                <th>不可变 SHA-256 摘要</th>
                <th>单位 / 坐标系</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="res in filteredResources"
                :key="res.id"
                :class="{ active: inspectedResource?.id === res.id }"
                @click="selectedResourceId = res.id"
              >
                <td>
                  <span class="filemark" :class="{ m3d: res.kind === 'model_3d', dwg: res.format === 'DWG' }">
                    {{ res.format }}
                  </span>
                </td>
                <td><b>{{ res.name }}</b></td>
                <td>{{ res.versions?.[0]?.fileName }}</td>
                <td><code>{{ (res.versions?.[0]?.sha256 ?? '').slice(0, 16) }}…</code></td>
                <td>
                  本地坐标 · {{ res.versions?.[0]?.coordinateSystem.unit }}
                </td>
                <td>
                  <div style="display: flex; gap: 5px">
                    <button
                      type="button"
                      class="btn primary"
                      style="height: 24px"
                      @click.stop="store.openResourceVersion(res, res.currentVersionId, true)"
                    >
                      工作台打开
                    </button>
                    <a
                      class="btn"
                      style="height: 24px; text-decoration: none"
                      :href="`/api/v1/versions/${res.currentVersionId}/content`"
                      download
                      @click.stop
                    >
                      下载原件
                    </a>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 4. Versions -->
      <template v-else-if="store.m01Subpage === 'versions'">
        <div v-for="res in store.resources" :key="res.id" class="card">
          <div class="card-head">
            <span>{{ res.name }} ({{ res.format }} · 共 {{ res.versionCount }} 个不可变版本)</span>
            <div style="display: flex; gap: 6px">
              <button
                v-if="res.kind === 'drawing_2d' && (res.versions?.length ?? 0) >= 2"
                type="button"
                class="btn"
                @click="sendResourceToDiff(res)"
              >
                双版差异对比 (M05)
              </button>
              <button type="button" class="btn primary" @click="openUploadForResource(res.id)">
                ＋ 上传新版本
              </button>
            </div>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>版本号</th>
                <th>版本标签</th>
                <th>原始文件名</th>
                <th>字节大小</th>
                <th>SHA-256 校验值</th>
                <th>入库时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="ver in res.versions" :key="ver.id" :class="{ active: ver.id === res.currentVersionId }">
                <td>V{{ ver.versionNo }}</td>
                <td><b>{{ ver.versionLabel }}</b></td>
                <td>{{ ver.fileName }}</td>
                <td>{{ formatBytes(ver.byteSize) }}</td>
                <td><code>{{ ver.sha256.slice(0, 20) }}…</code></td>
                <td>{{ formatShortTime(ver.createdAt) }}</td>
                <td>
                  <div style="display: flex; gap: 5px">
                    <button
                      v-if="ver.id !== res.currentVersionId"
                      type="button"
                      class="btn"
                      style="height: 24px"
                      @click="handleActivateVersion(res.id, ver.id)"
                    >
                      设为当前版
                    </button>
                    <span v-else class="pill ok">当前激活版</span>
                    <button
                      type="button"
                      class="btn primary"
                      style="height: 24px"
                      @click="store.openResourceVersion(res, ver.id, true)"
                    >
                      打开此版
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 5. Jobs -->
      <template v-else-if="store.m01Subpage === 'jobs'">
        <div class="card">
          <div class="card-head">
            <span>处理与解析任务中心 ({{ store.jobs.length }})</span>
            <button type="button" class="btn" @click="store.refreshProjectData()">刷新状态</button>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>任务类型</th>
                <th>任务名称</th>
                <th>状态</th>
                <th>执行摘要</th>
                <th>执行时间</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="store.jobs.length === 0">
                <td colspan="5" style="text-align: center; padding: 22px; color: #788b9f">
                  暂无任务记录。在 M04 图纸解析、M05 版本对比、M06 空间建模或 M07 格式转换执行后自动持久化归档。
                </td>
              </tr>
              <tr v-for="job in store.jobs" :key="job.id">
                <td><code>{{ job.jobType }}</code></td>
                <td><b>{{ job.name }}</b></td>
                <td>
                  <span class="pill" :class="job.status === 'succeeded' ? 'ok' : 'warn'">
                    {{ job.status === 'succeeded' ? '已完成 100%' : job.status }}
                  </span>
                </td>
                <td>{{ job.summary }}</td>
                <td>{{ formatShortTime(job.createdAt) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 6. Artifacts -->
      <template v-else-if="store.m01Subpage === 'artifacts'">
        <div class="card">
          <div class="card-head">
            <span>工程成果归档管理 ({{ store.artifacts.length }})</span>
            <span style="font-size: 11px; color: #6c8095; font-weight: 400">支持已校核台账、差异报告与三维转换模型可追溯下载</span>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>格式</th>
                <th>成果名称</th>
                <th>类别</th>
                <th>校核范围</th>
                <th>记录数</th>
                <th>文件大小</th>
                <th>SHA-256</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="store.artifacts.length === 0">
                <td colspan="8" style="text-align: center; padding: 22px; color: #788b9f">
                  当前工程尚未导出归档成果。可在 M02/M03/M04/M05/M06/M07 导出 CSV、JSON 或 GLB 成果。
                </td>
              </tr>
              <tr v-for="art in store.artifacts" :key="art.id">
                <td><span class="filemark">{{ art.format }}</span></td>
                <td><b>{{ art.name }}</b></td>
                <td><code>{{ art.artifactKind }}</code></td>
                <td>
                  <span class="pill" :class="art.reviewScope === 'confirmed_only' ? 'ok' : 'warn'">
                    {{ art.reviewScope === 'confirmed_only' ? '仅已校核确认' : art.reviewScope === 'all_candidates' ? '含待校核候选' : '原始确定性提取' }}
                  </span>
                </td>
                <td>{{ art.recordCount }}</td>
                <td>{{ formatBytes(art.byteSize) }}</td>
                <td><code>{{ art.sha256.slice(0, 14) }}…</code></td>
                <td>
                  <a
                    class="btn primary"
                    style="height: 24px; text-decoration: none"
                    :href="`/api/v1/artifacts/${art.id}/download`"
                    download
                  >
                    下载成果
                  </a>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 7. Snapshots -->
      <template v-else-if="store.m01Subpage === 'snapshots'">
        <div class="card">
          <div class="card-head">
            <span>工作区快照保存与恢复 ({{ store.snapshots.length }})</span>
            <div style="display: flex; gap: 8px">
              <input v-model="snapshotNameInput" class="input-sm" style="width: 220px" placeholder="输入快照名称..." />
              <button
                type="button"
                class="btn primary"
                @click="store.saveWorkspaceSnapshot(snapshotNameInput); snapshotNameInput = ''"
              >
                保存当前工作区快照
              </button>
            </div>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>快照名称</th>
                <th>目标工作区</th>
                <th>主题 / 单位偏好</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="store.snapshots.length === 0">
                <td colspan="5" style="text-align: center; padding: 20px; color: #788b9f">
                  暂无保存的工作区快照（可使用快捷键 Ctrl/Cmd + S 随时保存）。
                </td>
              </tr>
              <tr v-for="snap in store.snapshots" :key="snap.id">
                <td><b>{{ snap.name }}</b></td>
                <td><code>{{ snap.activeWorkspace }}</code></td>
                <td>{{ snap.preferences.theme }} / {{ snap.preferences.unit }} ({{ snap.preferences.precision }}位)</td>
                <td>{{ formatShortTime(snap.createdAt) }}</td>
                <td>
                  <div style="display: flex; gap: 6px">
                    <button type="button" class="btn primary" style="height: 24px" @click="store.restoreWorkspaceSnapshot(snap)">
                      恢复快照
                    </button>
                    <button type="button" class="btn" style="height: 24px" @click="handleDeleteSnapshot(snap.id)">
                      删除
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 8. Extensions & License Boundary -->
      <template v-else-if="store.m01Subpage === 'extensions'">
        <div class="card">
          <div class="card-head">
            <span>底层引擎组件与开源许可证合规矩阵</span>
            <span class="pill ok">零 GPL 代码混入主工程</span>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>引擎模块</th>
                <th>许可证</th>
                <th>运行位置</th>
                <th>能力范围与隔离说明</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><b>MLightCAD Core (DXF + WebGL)</b></td>
                <td><span class="pill ok">MIT</span></td>
                <td>浏览器本地 + Worker</td>
                <td>DXF 图纸解析、AcDbDatabase 实体模型、图层显隐、拾取及开源字体离线渲染</td>
                <td><span class="pill ok">已启用</span></td>
              </tr>
              <tr>
                <td><b>洁净室 PDF 矢量图纸预处理器</b></td>
                <td><span class="pill ok">BSD-3 (Go Stdlib)</span></td>
                <td>Go 后端内置</td>
                <td>纯 Go 解析原生矢量 PDF 路径、Bezier 曲线、OCG CAD 图层与 UTF-16BE 中文标注，识别并拦截扫描位图 PDF</td>
                <td><span class="pill ok">离线就绪</span></td>
              </tr>
              <tr>
                <td><b>DWG 进程隔离转换桥接器</b></td>
                <td><span class="pill warn">进程隔离 CLI</span></td>
                <td>Go 后端子进程沙箱</td>
                <td>通过 <code>CAD_DWG_CONVERTER_CMD</code> 支持单文件与目录级 (<code>{input_dir}</code>/<code>{output_dir}</code>) 外挂免费转换器，不链接 GPL 库</td>
                <td>
                  <span class="pill" :class="store.health?.dwgConverterConfigured ? 'ok' : 'warn'">
                    {{ store.health?.dwgConverterConfigured ? '已配置外部转换命令' : '未配置（仅执行头部检测）' }}
                  </span>
                </td>
              </tr>
              <tr>
                <td><b>Online3DViewer + Three.js</b></td>
                <td><span class="pill ok">MIT</span></td>
                <td>浏览器 WebGL</td>
                <td>GLB / GLTF / OBJ / STL / PLY 三维模型解析、着色/线框/半透、GPU 剖切与多格式导出</td>
                <td><span class="pill ok">已启用</span></td>
              </tr>
              <tr>
                <td><b>Enhanced WebIFC BIM Adapter</b></td>
                <td><span class="pill ok">MPL-2.0</span></td>
                <td>本地静态 WASM</td>
                <td>加载未修改 <code>/libs/web-ifc/web-ifc.wasm</code>，完整重建空间楼层树与 IfcPropertySet 属性集</td>
                <td><span class="pill ok">离线就绪</span></td>
              </tr>
              <tr>
                <td><b>Local OCCT B-Rep Worker</b></td>
                <td><span class="pill ok">LGPL-2.1</span></td>
                <td>独立动态 Worker WASM</td>
                <td>动态加载未修改 <code>/libs/occt/occt-import-js.wasm</code> 解析 STEP / IGES 工业装配模型，满足 LGPL 可替换要求</td>
                <td><span class="pill ok">离线就绪</span></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="card">
          <div class="card-head">
            <span>本项目正式开源许可证（Apache-2.0 已确认生效 · 根目录 LICENSE）</span>
            <span class="pill ok">Apache-2.0 正式开源</span>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>候选开源许可证</th>
                <th>与当前依赖兼容性</th>
                <th>商业/政企集成友好度</th>
                <th>专利保护</th>
                <th>与 DWG 转换器配合方式与推荐结论</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><b>Apache-2.0（正式生效）</b></td>
                <td><span class="pill ok">100% 兼容</span></td>
                <td>极高（允许政企/集成商二开与私有部署）</td>
                <td><b>内置明确专利授权与反诉保护</b></td>
                <td>主仓库保持零 GPL 纯净分发；用户部署时通过 <code>CAD_DWG_CONVERTER_CMD</code> 外挂 MIT 的 ACadSharp/ezdwg 或进程隔离的 LibreDWG CLI。</td>
              </tr>
              <tr>
                <td><b>MPL-2.0（折中弱传染）</b></td>
                <td><span class="pill ok">100% 兼容</span></td>
                <td>高（文件级开源回馈，允许系统级商业组合）</td>
                <td>内置明确专利条款</td>
                <td>对本仓源码文件修改须继续开源，但允许企业作为独立模块集成；DWG 同样走进程外挂桥接。</td>
              </tr>
              <tr>
                <td><b>GPL-3.0-or-later（强传染）</b></td>
                <td><span class="pill ok">兼容</span></td>
                <td>低（下游闭源商业分发受限）</td>
                <td>内置专利条款</td>
                <td>仅当希望强制所有下游衍生品开源，且希望前端直接打包 <code>@mlightcad/libredwg-web</code> WASM 时选用。</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="card">
          <div class="card-head">
            <span>GitHub 免费外挂 DWG 转换器即插即用目录 (CAD_DWG_CONVERTER_CMD)</span>
            <span class="pill ok">{{ converterProfiles.length }} 套验证方案</span>
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>方案名称与 GitHub 仓库</th>
                <th>开源许可证</th>
                <th>命令模板 (配置至 CAD_DWG_CONVERTER_CMD)</th>
                <th>特点说明</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="prof in converterProfiles" :key="prof.id">
                <td>
                  <b>{{ prof.name }}</b>
                  <div style="font-size: 10.5px; color: #677c91">{{ prof.repoUrl }}</div>
                </td>
                <td><span class="pill">{{ prof.license }}</span></td>
                <td><code>{{ prof.commandTemplate }}</code></td>
                <td style="font-size: 11.5px">{{ prof.notes }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 9. Settings -->
      <template v-else-if="store.m01Subpage === 'settings'">
        <div class="card">
          <div class="card-head">
            <span>全局显示与工程度量设置（持久化至 SQLite）</span>
          </div>
          <div class="card-body" style="max-width: 560px; display: grid; gap: 13px">
            <div>
              <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 5px">视口画布主题</label>
              <select v-model="store.theme" class="input-sm" style="height: 32px">
                <option value="dark">深色高对比工程画布（推荐）</option>
                <option value="light">浅色图纸审阅画布</option>
              </select>
            </div>
            <div>
              <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 5px">默认测量与坐标显示单位</label>
              <select v-model="store.displayUnit" class="input-sm" style="height: 32px">
                <option value="mm">毫米 (mm)</option>
                <option value="m">米 (m)</option>
              </select>
            </div>
            <div>
              <label style="display: block; font-size: 12px; color: #596d82; margin-bottom: 5px">数值小数精度</label>
              <select v-model.number="store.precision" class="input-sm" style="height: 32px">
                <option :value="1">1 位小数</option>
                <option :value="2">2 位小数（工程标准）</option>
                <option :value="3">3 位小数（高精度坐标）</option>
              </select>
            </div>
            <div class="info-callout">
              <b>坐标系诚实显示策略：</b>未配置地理配准参数（CRS）的 CAD 图纸与三维模型，状态栏与导出成果一律标记为
              <code>本地工程坐标 (Local WCS)</code>，绝不伪造 WGS84 经纬度。
            </div>
            <div>
              <button type="button" class="btn primary" @click="store.persistPreferences()">保存系统设置</button>
            </div>
          </div>
        </div>
      </template>

      <!-- 10. Deploy, Health & Backup/Restore -->
      <template v-else-if="store.m01Subpage === 'deploy'">
        <div class="card">
          <div class="card-head">
            <span>容器运行状态与离线内网健康检查 (/api/v1/health)</span>
            <button type="button" class="btn" @click="store.refreshHealth()">立即探测</button>
          </div>
          <div class="card-body" v-if="store.health">
            <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px">
              <div class="info-callout">
                <b>服务版本与架构</b><br />
                {{ store.health.product }} v{{ store.health.version }} ({{ store.health.os }}/{{ store.health.arch }})
              </div>
              <div class="info-callout">
                <b>SQLite 与持久化数据卷</b><br />
                状态：{{ store.health.sqliteReady ? '正常读写 (WAL)' : '异常' }} · 目录：<code>{{ store.health.dataDir }}</code>
              </div>
              <div class="info-callout">
                <b>运行时长与无需 GPU 策略</b><br />
                已连续运行 {{ store.health.uptimeSeconds }}s · 浏览器端 WebGL 渲染（服务端零 GPU 依赖）
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <span>工程数据备份与恢复</span>
          </div>
          <div class="card-body" style="display: flex; flex-wrap: wrap; gap: 10px; align-items: center">
            <button type="button" class="btn primary" @click="handleExportCatalogJson">
              导出工程目录元数据备份 (.json)
            </button>
            <a
              class="btn success"
              style="text-decoration: none"
              href="/api/v1/backup/archive.zip"
              download="cad_studio_full_archive.zip"
            >
              下载完整工程文件与成果归档包 (.zip)
            </a>
            <input
              ref="restoreInputRef"
              type="file"
              accept=".json"
              style="display: none"
              @change="handleRestoreCatalogJson"
            />
            <button type="button" class="btn" @click="restoreInputRef?.click()">
              从 JSON 备份恢复目录数据
            </button>
          </div>
        </div>
      </template>
    </main>

    <!-- Right Context Summary Pane -->
    <aside class="pane-right">
      <div class="pane-title">
        <span>资源与不可变版本检视</span>
      </div>
      <div class="pane-scroll">
        <template v-if="inspectedResource && inspectedVersion">
          <div class="inspector-section">
            <div class="section-head">
              <span>{{ inspectedResource.name }}</span>
              <span class="filemark" :class="{ m3d: inspectedResource.kind === 'model_3d', dwg: inspectedResource.format === 'DWG' }">
                {{ inspectedResource.format }}
              </span>
            </div>
            <div class="kv-row"><span class="kv-key">资源 ID</span><span class="kv-val"><code>{{ inspectedResource.id }}</code></span></div>
            <div class="kv-row"><span class="kv-key">当前版本</span><span class="kv-val">{{ inspectedVersion.versionLabel }} (V{{ inspectedVersion.versionNo }})</span></div>
            <div class="kv-row"><span class="kv-key">原始文件名</span><span class="kv-val">{{ inspectedVersion.fileName }}</span></div>
            <div class="kv-row"><span class="kv-key">文件大小</span><span class="kv-val">{{ formatBytes(inspectedVersion.byteSize) }}</span></div>
            <div class="kv-row"><span class="kv-key">SHA-256</span><span class="kv-val"><code>{{ inspectedVersion.sha256 }}</code></span></div>
            <div class="kv-row"><span class="kv-key">坐标系</span><span class="kv-val">本地工程坐标 ({{ inspectedVersion.coordinateSystem.unit }})</span></div>
          </div>

          <div v-if="inspectedVersion.dwgHeader?.isDwg" class="inspector-section">
            <div class="section-head"><span>DWG 二进制版本头检测</span></div>
            <div class="kv-row"><span class="kv-key">DWG 版本码</span><span class="kv-val"><b>{{ inspectedVersion.dwgHeader.versionCode }}</b></span></div>
            <div class="kv-row"><span class="kv-key">对应发行版</span><span class="kv-val">{{ inspectedVersion.dwgHeader.releaseName }}</span></div>
            <div class="warn-callout" style="margin-top: 9px">
              {{ inspectedVersion.dwgHeader.complianceNote }}
            </div>
          </div>
        </template>
        <div v-else class="inspector-section" style="color: #788b9f">
          点击任意文件资源查看不可变版本哈希与头部解析信息。
        </div>
      </div>
      <div class="pane-footer" v-if="inspectedResource">
        <button
          type="button"
          class="btn primary"
          style="flex: 1"
          @click="store.openResourceVersion(inspectedResource, inspectedResource.currentVersionId, true)"
        >
          在工作台打开此资源
        </button>
      </div>
    </aside>

    <!-- Create Project Modal -->
    <div v-if="createProjectModal" class="modal-backdrop" @click.self="createProjectModal = false">
      <div class="modal-box" role="dialog" aria-label="新建工程">
        <div class="modal-head">
          <span>新建工程空间</span>
          <button type="button" class="btn" @click="createProjectModal = false">关闭</button>
        </div>
        <div class="modal-body" style="display: grid; gap: 10px">
          <div>
            <label style="display: block; font-size: 12px; color: #5b6f84; margin-bottom: 4px">工程名称 *</label>
            <input v-model="newPrjName" data-testid="input-project-name" class="input-sm" placeholder="如：二期综合研发楼机电与 BIM 工程" />
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px">
            <div>
              <label style="display: block; font-size: 12px; color: #5b6f84; margin-bottom: 4px">工程编码</label>
              <input v-model="newPrjCode" data-testid="input-project-code" class="input-sm" placeholder="如：PRJ-2026-02" />
            </div>
            <div>
              <label style="display: block; font-size: 12px; color: #5b6f84; margin-bottom: 4px">专业类别</label>
              <input v-model="newPrjCategory" class="input-sm" />
            </div>
          </div>
          <div>
            <label style="display: block; font-size: 12px; color: #5b6f84; margin-bottom: 4px">工程说明</label>
            <input v-model="newPrjDesc" class="input-sm" placeholder="简要描述图纸范围、单位要求与交付目标" />
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" @click="createProjectModal = false">取消</button>
          <button type="button" class="btn primary" data-testid="btn-submit-project" @click="handleCreateProject">
            创建工程
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
