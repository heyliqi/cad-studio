# CAD Studio V1.0 设计交付包

本包是功能原型和设计基线，不是正式 CAD 软件。保持 PC Web + Docker 的独立产品路线。

- `prototype/index.html`：完整单文件交互原型，可在浏览器打开；如本地文件权限限制，请通过静态 Web 服务访问。
- `design/CAD_Studio_V1.0_产品设计基线.md`：功能规格、信息架构、关键业务路径、对象模型概念、研发范围建议。
- `design/page-register.json`：主工作区及页面/操作区登记。
- `design/QA.md`：本轮测试记录、尚未验证及保留问题。
- `preview/`：V1.0 实际浏览器截图。
- `compose.yaml`、`docker/Dockerfile`：仅部署静态原型预览，未实测 Docker。

## 本机 Docker 预览

解压后从交付包根目录运行：

```bash
docker compose up -d --build
```

打开 http://localhost:18080 。默认只绑定本机回环地址，若要通过 NAS 或局域网服务器访问，需要按实际网络与访问控制策略将 compose 端口绑定修改为允许的接口，例如 `18080:80`，然后通过 `http://服务器IP:18080` 访问。不要将原型无鉴权暴露到公网。首次构建需要获取 nginx 基础镜像。

停止：`docker compose down`。原型的浏览器目录数据与访问源绑定，无真实后端持久化，也无 CAD 解析服务。不要上传敏感工程文件作正式处理。
