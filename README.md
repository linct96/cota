# FAQ / 常见问题

## macOS 提示“无法验证 Cota.app 恶意软件”

如果在 macOS 上打开应用时提示“Apple无法验证 Cota.app 是否包含可能危害Mac安全或泄漏隐私的恶意软件”，请先确认应用来源可信，再在终端运行以下命令清除隔离标记：

```sh
sudo xattr -r -d com.apple.quarantine /Applications/Cota.app
```

> **注**：如果 `.app` 文件存放在其他路径（如未移动至 `/Applications`），请将命令中的路径替换为实际的 `Cota.app` 路径。

## macOS 如何备份 Cota 数据

- `~/.cota/`：设置、账号凭据、模型定价和工作树文件。备份含凭据，请妥善保管。
- `~/Library/Application Support/cota/state/`：工作区布局、工作树登记和初始化记录。恢复工作树时请与 `~/.cota/` 一起恢复，尽量保留原工作树和仓库路径。

缓存可以重建，不需要备份。`terminal-host/runtime.json` 和 Socket 只用于重连原机器上仍在运行的后台，不需要备份或还原。
