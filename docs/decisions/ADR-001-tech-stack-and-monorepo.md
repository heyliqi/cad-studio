# ADR-001：采用 Vue 3 Monorepo + Go + 纯 Go SQLite 的单栈可私有化架构

- **状态**：已采纳（Accepted）
- **日期**：2026-12-07

## 背景
CAD Studio 需要同时承载高交互密度的 PC 桌面级二维/三维图形工作台（M02–M08）以及面向私有化/NAS/政企内网部署的工程管理、不可变文件版本、任务与成果持久化后端（M01），且要求最终用户通过 `docker compose up -d` 一键启动，无需安装任何开发环境，也不要求服务器配备 GPU。

## 决策
1. **前端工程**：采用 `pnpm workspace` Monorepo，拆分为 `apps/web`（Vue 3 + TypeScript + Vite + Pinia）与四个高内聚领域包：`@cad-studio/contracts`、`@cad-studio/cad-engine`、`@cad-studio/model-engine`、`@cad-studio/geometry`。
2. **后端工程**：在 `apps/api` 采用 Go 标准库 `net/http`（Go 1.22+ 增强路由）+ `modernc.org/sqlite`（纯 Go 无 CGO SQLite 驱动）+ 本地文件系统数据卷（`/data`）。
3. **部署形态**：采用多阶段构建的单镜像主服务架构（Go 进程统一承载 `/api/v1/*` REST/MCP 接口与前端静态产物及本地离线 WASM/字体文件），不引入 Redis、RabbitMQ、PostgreSQL 等重型外部中间件。

## 理由
- **双架构（AMD64/ARM64）兼容性**：避免 `mattn/go-sqlite3` 的 CGO 交叉编译痛点，`modernc.org/sqlite` 纯 Go 编译在 x86 服务器、国产化 ARM64 服务器及家用/企业 NAS 上均能零依赖稳定运行。
- **单进程极简运维**：前后端同源部署彻底消除私有化场景下反向代理跨域（CORS）、端口暴露过多和 WASM MIME 配置错误问题，资源占用极低（空闲内存 < 40 MB）。
- **模块解耦可演进**：引擎适配层独立成包，UI 组件只消费 `@cad-studio/contracts` 标准对象，不耦合底层 `AcDbDatabase` 或 `OV.Model` 内部私有结构；未来若需扩展 Python 复杂几何 Worker 或 PostgreSQL/PostGIS，仅需扩展后端存储接口或异步队列适配器。
