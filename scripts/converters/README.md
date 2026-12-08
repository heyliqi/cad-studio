# 外挂免费 DWG → DXF 转换器接入指南 (`scripts/converters/`)

> **合规边界说明**：`cad-studio` 主仓库源码树与默认 Docker 镜像**不内置打包**任何 GPL-3.0 组件（如 `LibreDWG` WASM）或商业专有安装包。部署方可根据自身许可证需求，从 GitHub 选用以下任意**免费开源转换器**通过环境变量 `CAD_DWG_CONVERTER_CMD` 进程隔离挂载。原始 `.dwg` 文件始终以 `0444` 只读权限不可变保存，转换器仅输出派生 `.dxf` 渲染缓存。

---

## 方案 1（MIT 宽松开源首选，零 GPL 传染）：`DomCR/ACadSharp` (.NET C#)

- **GitHub 仓库**：`https://github.com/DomCR/ACadSharp`
- **许可证**：**MIT License**（与 Apache-2.0 / MIT 开源或政企商业集成 100% 兼容，零传染风险）
- **支持版本**：AutoCAD DWG `AC1014` (R14) ～ `AC1032` (AutoCAD 2018+) 读写与 ASCII DXF 输出
- **20 行构建跨平台单文件 CLI 示例**：
  ```csharp
  // Program.cs (dotnet new console && dotnet add package ACadSharp)
  using ACadSharp.IO;
  if (args.Length < 2) return 1;
  using var doc = DwgReader.Read(args[0]);
  using var writer = new DxfWriter(args[1], doc, binary: false);
  writer.Write();
  return 0;
  ```
  编译为 Linux x64/arm64 独立可执行文件：`dotnet publish -c Release -r linux-x64 --self-contained -p:PublishSingleFile=true -o /opt/converters`
- **CAD Studio 环境变量配置**：
  ```bash
  CAD_DWG_CONVERTER_CMD="/opt/converters/acadsharp-dwg2dxf {input} {output}"
  ```

---

## 方案 2（MIT 宽松开源 Rust + Python 方案）：`monozukuri-ai/ezdwg` + `ezdxf`

- **GitHub 仓库**：`https://github.com/monozukuri-ai/ezdwg` (`MIT`) + `https://github.com/mozman/ezdxf` (`MIT`)
- **许可证**：**MIT License**（Rust 高性能 DWG 读取内核 + Python 绑定）
- **安装与环境变量配置**：
  ```bash
  pip install "ezdwg[dxf]"
  # 方式 A：直接调用 ezdwg 内置 CLI
  CAD_DWG_CONVERTER_CMD="ezdwg convert {input} {output}"
  # 方式 B：调用本仓兼容封装脚本
  CAD_DWG_CONVERTER_CMD="python3 /app/scripts/converters/ezdwg_to_dxf.py {input} {output}"
  ```

---

## 方案 3（C 原生命令行生态最成熟，独立进程外挂）：`LibreDWG/libredwg` (`dwg2dxf`)

- **GitHub 仓库**：`https://github.com/LibreDWG/libredwg`
- **许可证**：**GPL-3.0-or-later**
- **合规隔离方式**：若主项目采用 `Apache-2.0` 或 `MIT` 开源，**切勿将 LibreDWG 静态/动态链接或前端打包进主工程**；应由终端用户在宿主机或独立转换容器中自行安装 `dwg2dxf` 可执行程序，通过操作系统标准 CLI 文件输入输出调用：
  ```bash
  CAD_DWG_CONVERTER_CMD="dwg2dxf -y --as r2018 -o {output} {input}"
  ```

---

## 方案 4（LibreCAD / FreeCAD 社区同款外挂）：`LibreCAD/libdxfrw` (`dwg2dxf`)

- **GitHub 仓库**：`https://github.com/LibreCAD/libdxfrw`
- **许可证**：**GPL-2.0-or-later**（独立 CLI 进程外挂，FreeCAD 官方外挂 DWG 方案）
- **环境变量配置**：
  ```bash
  CAD_DWG_CONVERTER_CMD="dwg2dxf {input} -o {output} -y"
  ```

---

## 方案 5（目录沙箱转换模式）：`ODA File Converter`

- **获取地址**：Open Design Alliance 官方免费桌面/容器命令行工具
- **占位符说明**：`apps/api/internal/converter/dwg_bridge.go` 原生支持 `{input_dir}`、`{output_dir}`、`{input_name}`、`{input_stem}` 自动临时沙箱目录隔离：
  ```bash
  CAD_DWG_CONVERTER_CMD="ODAFileConverter {input_dir} {output_dir} ACAD2018 DXF 0 1 {input_name}"
  ```
