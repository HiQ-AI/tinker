# Editor 独立专家本地候选交付

本文件保留22:49 UTC扩大授权前的本地验收快照；当前PR/发行范围与状态见
[EDITOR_EXPERT_PLAN.md](EDITOR_EXPERT_PLAN.md)。以下制品及未推送记录均属于该历史阶段。

这是一份可审查、可在隔离目录安装的 **0.12.0-dev.1 Linux x64 候选**，尚未发布。
真实实现位于 `HiQ-AI/hiq-editor`；公开 main 基线为 0.11.0。
候选保留九项 Editor 领域操作，复用现有认证、CLI/API/MCP 契约、物理 Skill 和完整原生包机制。
Desktop 独立工作区及 Cowork 入口在 Cortex 的隔离分支；后端 UPR 回执在 Dataset 的独立分支。
完整定位、EPD/openLCA 对照、改造范围及验收清单见 [EDITOR_EXPERT_PLAN.md](EDITOR_EXPERT_PLAN.md)。

## 制品与源码对应

最新交付目录：`/workspace/warehouse/editor-expert-candidate-delivery`。

| 项目 | 对应值 |
|---|---|
| 版本 / 实测平台 | `0.12.0-dev.1` / Linux x86_64 |
| 构建 source commit | `dc0ca6a6d7261035c7cbe6f442fb3621d765ae44`，committed snapshot |
| 包 | `hiq-editor-linux-x64.tar.gz`，73,908,725 bytes（约70.5 MiB） |
| Archive SHA256 | `3d2aed4fa071e6c1ab8fcbb3f298f8b103458a5e5b6afeb47baaa871ac82d66c` |
| Payload SHA256 | `0cca6fcea63460874840c36575391a1811084a3317a2828174ff14f2a5349405` |
| 内容规模 | inventory 67文件，165,153,252 bytes（157.5 MiB），另有内部 manifest |
| 实际编译依赖 | 56个 package 实例，notice complete=true、missing=[] |
| Dataset | `fix/upr-import-authoritative-receipt` / `365ae4a3bc73784d39e6d0b01fbfbeac6a7f5eea` |
| Cortex Desktop | `fix/editor-expert-desktop` / `551c6baeeacdc3b9c3af3794361402b504da644c` |

完整包包含 `bin/hiq-editor`、`bin/hiq-editor-mcp`、物理 `app/assets/hiq-editor/SKILL.md`、
package/lock、安装说明与脚本、内部 manifest、LICENSE/NOTICE、依赖和 Bun runtime 许可材料。
外部 manifest、checksums、RELINK.md 及两份精确编译 JavaScript 输入随交付保留。
运行原生入口不需要用户另装 Node/Bun/npm；业务操作仍需要现有 SSO/Editor 后端及有效授权。
物理 Skill 和许可文件属于完整分发的一部分。

前一候选仍保存在 `editor-expert-review-delivery`，source commit 为 `bb09c1e…`、archive SHA 为
`2672d7ce…`。本轮只改测试隔离与 `package.json` 的测试入口，未改 `src/` 产品行为。
新包已重新构建、核对全部源码输入字节；后续文档提交不会改变上述构建 commit。

## 本地安装与验收入口

以下示例只使用临时 HOME 和目录，执行离线元数据/安装，不调用业务服务：

```sh
candidate_delivery=/workspace/warehouse/editor-expert-candidate-delivery
candidate_scratch=$(mktemp -d /tmp/editor-candidate.XXXXXX)
tar -xzf "$candidate_delivery/hiq-editor-linux-x64.tar.gz" -C "$candidate_scratch"
candidate_bundle="$candidate_scratch/hiq-editor-0.12.0-dev.1-0cca6fcea634-linux-x64"
env -i HOME="$candidate_scratch" PATH= "$candidate_bundle/bin/hiq-editor" doctor --offline --json
env -i HOME="$candidate_scratch" PATH=/usr/bin:/bin "$candidate_bundle/bin/hiq-editor" install \
  --directory "$candidate_scratch/commands" --install-root "$candidate_scratch/runtime" \
  --agent none --release-receipt "$candidate_delivery/hiq-editor-linux-x64.manifest.json" --json
```

原生安装命令可选择 Codex、Claude Code、WorkBuddy 或 all；三种物理注册已在临时 HOME 验证。
真实宿主自动发现仍未验证。Bootstrap 下载/receipt/安装流程已通过 localhost 验收；
候选未上传 CDN，不能声明线上一句安装命令已经提供此版本。用户已有配置和文件按现有所有权机制保留。

## 已验与未验

| 已验范围 | 结果 / evidence |
|---|---|
| 刻意污染父环境的隔离套件 | 60/60，0跳过；`editor-isolation-poisoned-suite.log` |
| TypeScript 与 Linux 原生构建 | 通过；`editor-isolation-typescript-build.log`、`editor-isolation-native-build.log` |
| 新包导入结果六类异常 | API、实际编译 CLI/MCP 均通过；`editor-isolation-native-outcomes.log`（全套60项，六项覆盖原生导入入口） |
| 新包八组安装生命周期验收 | 通过；`editor-isolation-native-acceptance.log` |
| 新包损坏 Skill、外部/内部 receipt 错配 | 两反例均明确拒绝；`editor-isolation-native-install-counterexamples.log` |
| 新包 archive、完整 inventory、内部 receipt、当前源码输入及空 PATH 元数据 | 通过；`editor-isolation-artifact-verification.json` |
| 新包 Desktop 领域/选包及完整 Cowork 会话快照 | 34/34，0跳过；`desktop-current/cortex-editor-desktop-0cca-tests.log` |

以上 evidence 均在最新交付的 `evidence/`。测试入口为仓库的 `npm test`；
`tests/run-offline.mjs` 清理环境并设置临时 HOME、合成 token、显式空 API key 和 localhost API/SSO/OAuth。
HTTP server 明确绑定 `127.0.0.1`；CLI/MCP 子进程复用同一测试环境函数。
四项隔离断言覆盖套件启动、实际子进程、拒绝远端/缺失地址、实际只读 CLI 请求。
`editor-isolation-poisoned-suite.py` 保存了可重复的污染父环境检查；原生验收脚本一并保留。
离线 fixtures 模拟服务响应及写入，不证明数据库持久化，也不是操作系统网络沙箱。
该边界适用于这些测试入口，不能约束任意手工 CLI 命令或追溯此前事件。

前轮 Dataset 65项、Desktop领域/整包快照34项、parser63项、parser+gate77项（有重叠）、
Chromium UI 5项、query16项、session18项已通过，保留原始日志及其旧制品对应关系。
本轮没有改 Dataset/Desktop 源码；已在独立 worktree 使用现有 `npm run test:editor-expert`
重跑34项套件，实际选择并复制新包。`desktop-current/candidate-receipt.json` 绑定 Desktop commit
`551c6bae…`、新包 source commit `dc0ca6a6…`、archive SHA `3d2aed4f…` 和 payload SHA `0cca6fce…`。
宿主保留的 API shim 为公开0.11.0，测试核对它的目录与新包原生目录一致；真实入口为新包0.12.0-dev.1。
测试采用临时 HOME、清理后的白名单环境及localhost地址；实际原生进程只运行离线 doctor/catalog，
业务操作由本地stub接收。parser、UI、query/session、typecheck/lint仍引用前轮证据，不将重复的34项累加。

仍需另行授权的隔离集成验收：实际部署版本/SSO/API-key 链、服务器租户/数据源/工作区/试算/提交 ACL、
真实数据库与 AOP 事务、官方 UPR 模板/业务质量、完整 Electron/Cowork SDK 与三宿主 Skill 发现、
实际 Mac/Windows 安装及账号切换。现有 dynamic-datasource 3.5.0 的提交/回滚异常语义尚未修正；
成功 DTO 不能证明持久提交。新版中文模板解析通过；新版英文模板在基线和候选均失败，旧样例也存在严格预检拒绝。
这些限制未被本地 UI gate、合成凭据或模板猜测掩盖。

## 未决事件与执行边界

一次手工 Desktop 复审探针漏写 localhost 覆盖，使用默认公开 CLI 尝试 `process_submit_review`。
作者记录称 token 为 synthetic、API key 为空；原始 exec 参数环境快照、完整 stdout/stderr、最终退出码
及网络 trace 未保留，因此无法据此确认实际认证结果、业务请求是否到达或是否产生副作用。
`2026-10-11 15:10:58–15:15:30 UTC` 是排查时间范围，不是已证实的请求起止时间。
作者曾检查未见匹配进程，但原始输出未保留，不能据此确认请求未发生。
默认调用链先读 SSO，身份成功才读过程详情；满足状态条件后才可能提交审批。
现有证据既不能证明到达提交，也不能证明影响为零。

父会话已请求现有线上日志的只读入口，这部分等待入口；本轮未重放该请求。
新隔离测试不能作为这次事件的网络阻断或无副作用证据。

代码、完整/增量补丁、两个候选及构建输入均已保留；未推送、合并、发布、上传 CDN、迁移、
新建真实凭据、运行计费模型或使用用户电脑。EPD0.1.6 冻结源码未改动；
历史 `--agent none` 合并状态不代表其0.1.6公开包支持该参数。
