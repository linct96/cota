# Electron E2E 测试

E2E 仅在 macOS 本地运行。用例通过 Playwright 操作构建后的 Electron，覆盖项目与工作区、真实终端、文件预览、Git 暂存、工作树和重启恢复。不验证安装包。

## 运行

使用项目要求的 Node 和 pnpm，先执行 `pnpm install --frozen-lockfile`。测试使用项目安装的 Electron，无需另行下载 Playwright 浏览器。

```sh
pnpm test:e2e                  # 构建并运行 E2E，会打开桌面窗口
pnpm test:e2e --grep '工作树'   # 只运行相关场景
pnpm test:all                  # 先跑 Vitest，再跑 E2E；任一失败即停止
pnpm exec playwright show-report
```

只重跑失败用例时，用 `pnpm exec playwright test --last-failed`。它直接使用现有构建产物；修改应用代码后需先重新构建。默认单 worker、零重试，先排查失败原因，不用重试掩盖竞态。

## 夹具与隔离

- `e2e/core.spec.ts` 通过界面操作并核对 Git、文件和会话状态；`e2e/desktop.fixture.ts` 管理临时目录、Electron 进程、原生对话框替身和失败证据。
- 每个用例使用独立的 `/private/tmp/cota-e2e-*`，包含 Home、应用数据、无远端的真实 Git 仓库和隔离的 Terminal Host。`e2e/launch.cjs` 先校验隔离目录，再加载应用构建产物；`e2e/security.cjs` 只观测应用的安全配置。
- 运行环境使用白名单，不继承个人令牌、Shell 或 Agent 配置。Electron 会话拦截 HTTP(S)/WS(S)，但这不是系统级网络沙箱。不要在用例中接入真实账号、远端仓库或未隔离的外部 CLI。

## 排查与清理

- 报告见 `playwright-report/`；失败截图、trace 和 Renderer / Main / Host 日志见 `test-results/`。日志可能包含终端命令和文件内容，分享前先检查。
- 普通退出和重启用例会验证原终端会话仍可恢复。夹具结束时只停止本次隔离的应用、Host 和已知 Shell，不按进程名批量终止。
- runner 被强杀或清理失败时，临时目录和进程可能残留。按日志核对临时路径与对应进程，再手动清理；不要停止其他 profile 的 Host。
