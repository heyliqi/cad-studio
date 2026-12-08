import { expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '..', 'fixtures');

test.describe('CAD Studio Real Full-Stack & Offline Engine Acceptance', () => {
  test('verifies all 8 workspaces with real DXF/DWG/IFC/STEP/GLB engines, zero external CDN requests, and responsive 1440x900 layout', async ({
    page,
    request,
  }) => {
    const pageErrors: string[] = [];
    const externalUrls: string[] = [];

    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1:18190') &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalUrls.push(url);
      }
    });

    // 1. Verify Backend Health API
    const healthResp = await request.get('/api/v1/health');
    expect(healthResp.ok()).toBeTruthy();
    const healthJson = await healthResp.json();
    expect(healthJson.status).toBe('ok');
    expect(healthJson.sqliteReady).toBe(true);

    // 2. Open Application & Verify M02 Real MLightCAD WebGL 2D Engine
    await page.goto('/');
    await expect(page.getByTestId('cad-studio-shell')).toBeVisible();
    await expect(page.getByTestId('studio-statusbar')).toContainText('本地工程坐标');

    // Wait for MLightCAD to parse and render the seeded real DXF drawing
    await expect(page.getByTestId('cad-viewport-stage')).toContainText('真实引擎已渲染');
    const cadCanvasCount = await page.locator('[data-testid="cad-engine-host"] canvas').count();
    expect(cadCanvasCount).toBeGreaterThan(0);

    // Verify real extracted CAD layers & entities
    const layerItems = page.locator('[data-testid="cad-layer-list"] .layer-item');
    await expect(layerItems.first()).toBeVisible();
    expect(await layerItems.count()).toBeGreaterThanOrEqual(10);

    // Switch to Blocks & Texts tabs and filter real Chinese engineering text
    await page.getByTestId('cad-tab-blocks').click();
    await expect(page.locator('.data-table tbody tr').first()).toBeVisible();
    await page.getByTestId('cad-tab-texts').click();
    await page.getByTestId('cad-filter-keyword').fill('安防控制室');
    await expect(page.locator('.data-table tbody')).toContainText('安防控制室');
    await page.getByTestId('cad-filter-keyword').fill('');

    // Export real CAD entities CSV & verify artifact persisted in SQLite
    await page.getByTestId('btn-cad-export-csv').click();
    await expect(page.locator('.toast-banner')).toContainText('已生成并归档成果');

    // 3. Verify Real File Upload (DXF + DWG Binary Header Inspection)
    await page.getByTestId('btn-open-upload').click();
    await page
      .getByTestId('modal-file-input')
      .setInputFiles(path.join(fixturesDir, 'sample_header_ac1032.dwg'));
    await page.getByTestId('modal-upload-submit').click();
    await expect(page.getByTestId('cad-viewport-stage')).toContainText('AC1032');

    // Upload real MIT find-blocks.dxf and render it live
    await page.getByTestId('btn-open-upload').click();
    await page
      .getByTestId('modal-file-input')
      .setInputFiles(path.join(fixturesDir, 'find-blocks.dxf'));
    await page.getByTestId('modal-upload-submit').click();
    await expect(page.getByTestId('cad-viewport-stage')).toContainText('真实引擎已渲染');

    // Switch back to seeded campus_security_f1 DXF for M04/M05/M06 pipeline tests
    await page.locator('.pane-left .tree-list .tree-row').first().click();
    await expect(page.getByTestId('cad-viewport-stage')).toContainText('12 图层');

    // 4. Verify M03 Real 3D / BIM Engine (Offline WebIFC + Offline OCCT STEP + GLB)
    await page.getByTestId('tab-3d').click();
    // Seeded default is IFC (haus.ifc) parsed 100% offline via /libs/web-ifc/web-ifc.wasm
    await expect(page.getByTestId('model-viewport-stage')).toContainText('IFC 已就绪', {
      timeout: 45_000,
    });
    const modelCanvasCount = await page.locator('[data-testid="model-engine-host"] canvas').count();
    expect(modelCanvasCount).toBe(1);

    // Check BIM properties tab
    await page.getByTestId('model-tab-bim').click();
    await expect(page.locator('.data-table tbody')).toContainText('Ifc');

    // Activate hardware Y-axis section clipping plane
    await page.getByTestId('select-section-axis').selectOption('y');

    // Switch to STEP industrial B-Rep model (as1_pe_203.stp) parsed offline via /libs/occt/occt-import-js.wasm
    await page.getByTestId('model-res-stp').click();
    await expect(page.getByTestId('model-viewport-stage')).toContainText('STP 已就绪', {
      timeout: 45_000,
    });

    // Switch to GLB model (car.glb)
    await page.getByTestId('model-res-glb').click();
    await expect(page.getByTestId('model-viewport-stage')).toContainText('GLB 已就绪');

    // 5. Verify M04 Deterministic Rule Extraction, Human Review & Confirmed Export
    await page.getByTestId('tab-industry').click();
    await page.getByTestId('btn-run-extraction').click();
    await expect(page.getByTestId('parsing-ledger-table')).toContainText('CCTV-');
    await page.getByTestId('btn-confirm-all-objects').click();
    await page.getByTestId('btn-export-confirmed-csv').click();
    await expect(page.locator('.toast-banner')).toContainText('confirmed.csv');

    // 6. Verify M05 V1 vs V2 Drawing Comparison & Quality Check
    await page.getByTestId('tab-compare').click();
    await expect(page.getByTestId('diff-items-table')).toContainText('CCTV-');
    await page.getByTestId('diff-tab-quality').click();
    await expect(page.locator('.data-table tbody tr').first()).toBeVisible();

    // 7. Verify M06 Parametric 3D Building & Real Binary glTF 2.0 (.glb) Output
    await page.getByTestId('tab-build').click();
    await expect(page.getByTestId('parametric-viewport-stage')).toContainText('实时二进制 GLB');
    await page.getByTestId('btn-export-parametric-glb').click();
    await expect(page.locator('.toast-banner')).toContainText('_parametric.glb');

    // Verify archived GLB artifact binary magic bytes ('glTF') from backend API
    const projectsResp = await request.get('/api/v1/projects');
    const projectsData = await projectsResp.json();
    const prjId = projectsData.projects[0].id;
    const artsResp = await request.get(`/api/v1/projects/${prjId}/artifacts`);
    const artsData = await artsResp.json();
    const glbArtifact = artsData.artifacts.find((a: { format: string }) => a.format === 'GLB');
    expect(glbArtifact).toBeTruthy();
    const glbDownload = await request.get(`/api/v1/artifacts/${glbArtifact.id}/download`);
    expect(glbDownload.ok()).toBeTruthy();
    const glbBytes = await glbDownload.body();
    expect(glbBytes.subarray(0, 4).toString('ascii')).toBe('glTF');

    // 8. Verify M07 Headless 3D Format Conversion (STL/STEP -> GLB)
    await page.getByTestId('tab-convert').click();
    await page.getByTestId('btn-execute-conversion').click();
    await expect(page.locator('.page-main')).toContainText('已完成');

    // 9. Verify M08 Audited MCP Call & AI Mandatory Human Confirmation
    await page.getByTestId('tab-aiwork').click();
    await page.getByTestId('input-ai-prompt').fill('按安防模板提取当前图纸监控摄像机台账');
    await page.getByTestId('btn-send-ai-prompt').click();
    // Mandatory parameter preview & human confirmation dialog must appear
    await expect(page.getByTestId('btn-confirm-ai-tool')).toBeVisible();
    await page.getByTestId('btn-confirm-ai-tool').click();

    await page.getByTestId('m08-nav-mcp').click();
    await page.getByTestId('btn-call-mcp').click();
    await expect(page.getByTestId('mcp-response-box')).toContainText('"auditId":');
    await expect(page.getByTestId('mcp-response-box')).toContainText('list_project_resources');

    // 10. Verify M01 Project Creation & 1440x900 Responsive Desktop Compatibility
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('tab-manage').click();
    await page.getByTestId('m01-nav-projects').click();
    await page.getByTestId('btn-new-project').click();
    await page.getByTestId('input-project-name').fill('自动化验收测试工程');
    await page.getByTestId('input-project-code').fill('PRJ-E2E-01');
    await page.getByTestId('btn-submit-project').click();
    await expect(page.locator('.data-table tbody')).toContainText('自动化验收测试工程');

    // Assert zero horizontal page overflow at 1440x900
    const overflowX = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(overflowX).toBe(false);

    // Assert 100% offline compliance (zero external CDN requests) and zero uncaught JS errors
    expect(externalUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('verifies vector PDF drawing WebGL rendering, M06 curved curtain wall + gable roof boolean clipping + masterplan roads, and M08 5-gate quality control', async ({
    page,
    request,
  }) => {
    const pageErrors: string[] = [];
    const externalUrls: string[] = [];

    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1:18190') &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalUrls.push(url);
      }
    });

    // 1. Verify Converter Profiles & Health Capabilities API
    const healthJson = await (await request.get('/api/v1/health')).json();
    expect(healthJson.pdfVectorParserReady).toBe(true);
    const profilesJson = await (await request.get('/api/v1/converters/profiles')).json();
    expect(profilesJson.profiles.length).toBeGreaterThanOrEqual(4);

    // 2. Upload real Vector Engineering PDF (masterplan_site_v1.pdf) and render in MLightCAD WebGL
    await page.goto('/');
    await expect(page.getByTestId('cad-viewport-stage')).toContainText('真实引擎已渲染');
    await page.getByTestId('btn-open-upload').click();
    await page
      .getByTestId('modal-file-input')
      .setInputFiles(path.join(fixturesDir, 'masterplan_site_v1.pdf'));
    await page.getByTestId('modal-upload-submit').click();

    await expect(page.getByTestId('cad-viewport-stage')).toContainText('矢量 PDF 1:100');
    await page.getByTestId('cad-tab-texts').click();
    await expect(page.locator('.data-table tbody')).toContainText('科研综合楼');
    await expect(page.locator('.data-table tbody')).toContainText('南向弧形幕墙');

    // 3. M06 Parametric Modeling: Curved Curtain Wall + Gable Roof Boolean Clipping + Masterplan Roads & Plots
    await page.getByTestId('tab-build').click();
    await expect(page.getByTestId('parametric-viewport-stage')).toContainText('实时二进制 GLB');

    await page.getByTestId('input-curtain-bulge').fill('0.28');
    await page.getByTestId('select-roof-type').selectOption('gable');
    const siteChk = page.getByTestId('chk-parametric-site');
    if (!(await siteChk.isChecked())) {
      await siteChk.check();
    }
    await page.getByTestId('btn-rebuild-parametric').click();
    await expect(page.getByTestId('parametric-quality-badge')).toContainText('分');

    await page.getByTestId('parametric-tab-site').click();
    await expect(page.locator('.data-table tbody')).toContainText('车行道路');
    await page.getByTestId('parametric-tab-quality').click();
    await expect(page.locator('.data-table tbody')).toContainText('三维网格拓扑与顶点数值检验通过');

    await page.getByTestId('btn-export-parametric-glb').click();
    await expect(page.locator('.toast-banner')).toContainText('_parametric.glb');

    // 4. M08 AI Gateway Strategy & 5-Gate Quality-Controlled 3D Modeling Confirmation
    await page.getByTestId('tab-aiwork').click();
    await page.getByTestId('m08-nav-gateway').click();
    await expect(page.getByTestId('select-ai-mode')).toBeVisible();
    await expect(page.getByTestId('select-ai-scope')).toBeVisible();

    await page.locator('.pane-left .tree-row').first().click();
    await page
      .getByTestId('input-ai-prompt')
      .fill('建一个 5 层双坡 24 度斜屋顶、带弧形玻璃幕墙和总图道路的参数化 GLB 模型');
    await page.getByTestId('btn-send-ai-prompt').click();
    await expect(page.getByTestId('btn-confirm-ai-tool')).toBeVisible();
    await expect(page.locator('.modal-box')).toContainText('Gate 4');
    await page.getByTestId('btn-confirm-ai-tool').click();
    await expect(page.locator('.page-main')).toContainText('已通过三维几何质量门禁并归档二进制 GLB');

    // 5. M01 Extensions & Open-Source License / GitHub Free Converter Catalog
    await page.getByTestId('tab-manage').click();
    await page.getByTestId('m01-nav-extensions').click();
    await expect(page.locator('.page-main')).toContainText('Apache-2.0（首选推荐）');
    await expect(page.locator('.page-main')).toContainText('ACadSharp');

    expect(externalUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
