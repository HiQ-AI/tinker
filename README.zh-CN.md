# Tinker

在终端中创建、校验生命周期评价（LCA）数据集，并提交到 HiQ Editor 审核。

[English](README.md)

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![CI](https://github.com/HiQ-AI/tinker/actions/workflows/ci.yml/badge.svg)](https://github.com/HiQ-AI/tinker/actions/workflows/ci.yml)

## 适用场景

- **在终端或 CI 中批量编制 HiQ Editor 数据集。** 将 Excel/JSON 生命周期清单导入草稿，编辑交换流与上游关联，校验后提交审核，减少手工点选。
- **把数据集编辑交给 AI Agent。** 通过 `tinker login --agent` 授予受控委托权限，在所属组织权限范围内用 CLI 或 `tinker-mcp` 操作草稿。

**Tinker 和 Environmental Data 怎么选：** 只读检索背景数据库和已发布 EPD 用 [Environmental Data](https://github.com/HiQ-AI/environmental-data)；要在 HiQ Editor 里创建、编辑、校验并提交草稿用 Tinker。

## 主要功能

- 将工作簿或 JSON 格式的过程导入草稿。
- 编辑交换流和上游关联，提交前校验草稿。
- 支持[命令行](docs/commands.md)、[stdio MCP](docs/mcp.md) 和 [TypeScript API](docs/api.md)。

## 快速开始

仅客户端开源，使用服务需 HiQ Editor 账号。安装后在浏览器确认设备码，选择草稿所属组织，再查看当前身份和可用数据源：

```sh
curl -fsSL https://download.hiq.earth/cli/tinker/install.sh | sh
tinker login
tinker whoami --json
tinker datasources-list --json
```

参阅 [Windows 安装与升级](INSTALL.md)，或按[编辑指南](docs/editing.md)创建第一份草稿。

## 与 AI Agent 配合使用

为 Agent 授权时，运行 `tinker login --agent` 并确认离线访问。让 MCP 宿主使用同一系统账号启动 `command -v tinker-mcp` 返回的程序，再让 Agent 用 `{}` 调用 `datasources_list`。详见 [MCP 配置](docs/mcp.md)和[过程格式](docs/contract.md)。

## HiQ 工具套件

各工具独立安装、独立使用，通过[命令约定 v1](https://github.com/HiQ-AI/cortex-cli/blob/main/command-contract-v1.md) 协同工作。

| 工具 | 定位 | 账号要求 |
| --- | --- | --- |
| [Fixer](https://github.com/HiQ-AI/fixer) | 人与 AI Agent 共用的任务账本与交接流 | 自部署 |
| [Merc](https://github.com/HiQ-AI/merc) | 本机多终端会话池与共享消息板 | 纯本机 |
| [Comms](https://github.com/HiQ-AI/comms) | 常驻 IM 消息守望守护进程与 CLI | 纯本机（需 `dws`） |
| [Cortex CLI](https://github.com/HiQ-AI/cortex-cli) | 按清单安装、升级与自检各工具的管家入口 | 纯本机 |
| **[Tinker](https://github.com/HiQ-AI/tinker)** | LCA 数据集编辑器 CLI 与 stdio MCP 客户端 | 需 HiQ Editor 账号 |
| [Environmental Data](https://github.com/HiQ-AI/environmental-data) | 可溯源 LCA 背景库与已发布 EPD 检索 CLI | 需 HiQ 账号（EPD 公开） |

完整生态与协作架构见 [github.com/HiQ-AI](https://github.com/HiQ-AI)。

## 安全与许可

设备凭据保存在 `~/.config/tinker/credentials.json`（权限 0600）。`tinker logout` 撤销设备授权并移除本地凭据文件。通过环境变量认证时，优先使用 `TINKER_API_KEY` 或 `TINKER_TOKEN`（二者互斥，只设置一个）；切换环境时使用 `TINKER_API_URL`、`TINKER_SSO_USER_INFO_URL` 和 `TINKER_OAUTH_URL`。当对应 `TINKER_*` 变量未设置时，客户端会在 90 天更名兼容期内回退读取同义 `HIQ_EDITOR_*` 旧变量；若将凭据变量显式设为空或纯空白，则拒绝回退至旧变量或本地登录凭据。

客户端采用 [Apache-2.0](LICENSE) 许可。HiQ Editor 后端和数据服务不开源，详见[声明](NOTICE)。
