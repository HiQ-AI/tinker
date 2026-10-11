# Editor CLI 独立专家：定位、最小改造与验收

调查及验收日期：2026-10-11。状态：已完成授权范围内的本地候选实现与隔离验收；未推送、合并或发行。
正式发布被两项依赖许可证缺失阻断；线上权限、真实业务写入及 macOS/Windows 实机验收尚未完成。

## 1. 已证实的目标与工程规则

真实实现是独立仓库 **HiQ-AI/hiq-editor**，不是 hiq-cortex-cli，也不是 cortex-plugins。
`main` / npm latest / GitHub v0.11.0 对应
`7236748eafa0cfb77e43b9010c947a5e65a86583`。
本机 checkout 为 `/workspace/warehouse/hiq-editor`。

本轮按 Cortex `AGENTS.md`、`.agents/skills/cortex-engineering/SKILL.md`、架构审查 reference、
`EXPERT_DEVELOPMENT_GUIDE.md` 和兄弟仓规则调查。hiq-editor 未发现自己的 AGENTS.md/.agents。
工程规则不扩大用户授权：不动生产数据、不迁移、不创凭据、不跑收费模型、不推送/合并/发版；
不使用用户电脑。EPD 0.1.6 正在真实试测，冻结代码保持不动。

| 核实对象 | revision / 发行状态 | 作用 |
|---|---|---|
| HiQ-AI/hiq-editor | 7236748eafa0cfb77e43b9010c947a5e65a86583 / 0.11.0 | Editor CLI、API、MCP 的真实源 |
| HiQ-AI/cortex main | f1500243ade25e5bfc7946911182676200f68a26 | Desktop 接入、EPD 与 openLCA 参照实现 |
| cortex EPD 发行集成分支 | 14a53befad4116e7fe76585948edf51be4303d1c | PR1995 后的 host session 与安装候选；未合 main |
| HiQ-AI/cortex-skills main | ce69232e59615e2fd5f90a9d5a52ef72b69c405f | experts.json v53、身份与头像目录 |
| HiQ-AI/hiq-cortex-cli | f108d9144fe8bc31593ef8a2f979f5bbb7457582 / 0.5.0 | LCA 查询工具，不是 Editor 实现 |
| HiQ-AI/cortex-plugins | 8c22ffd5e3026135f2927ad4e3c96673b972b99b | epd-toolkit 插件，不是 Editor 实现 |
| HiQ-AI/dataset main | 643d970dd99558bcaa800822fbf138a160f0c5ee | 真实 Editor Java 后端源码；线上 revision 未核实 |
| HiQ-AI/dataset-sso main | 480597588ae97a5e8329ac02f9743ddc24b7c446 | SSO 源码；线上 revision 未核实 |

所有 revision 是本轮读取时的远端快照，不是未来实施基线的永久承诺。

## 2. 当前 Editor 的实际能力与分发

本节记录调查基线 0.11.0；候选 0.12.0-dev.1 的完整分发及验收见第 9 节。

`src/operations.ts:649-736` 是唯一九命令 catalog：

- 只读：datasources_list、processes_list（mine/tenant）、process_show、flows_search、
  product_categories_search、upr_preflight。
- 写：upr_import、process_trial_calculate、process_submit_review。

旧 Skill 中 create-process/add-exchange/match-background 等逐行命令不是 0.11.0 的能力。
首轮不得为了旧说明复活它们。当前实际闭环是官方 UPR 文件预检、导入与读回、试算、提交复核。
它不提供自主从原始材料编制模型的内部 Agent，也没有专家案卷引擎或最终发布命令。

CLI、API、MCP 均执行同一 operation，不能再复制一个 REST/MCP gateway：

- `src/api.ts:99`：createEditorClient，凭据显式传入，每 client 一个身份，无 env/login store。
- `src/operations.ts:781`：统一 schema、固定命令和执行；不接受任意 URL/SQL/tool。
- `src/cli.ts`：供人和 subprocess 的薄壳，stdout/stderr 和退出码契约。
- `src/server.ts`：可选 stdio MCP 薄壳，同九命令；不走远端 /mcp/editor。

已有一句 shell/PowerShell 安装入口、npm 包、五平台 Bun 可执行文件、CDN 镜像。
当前 npm 包提供 `hiq-editor`、`hiq-editor-mcp` 以及 ./api、./commands、./mcp。
原生归档仅编译 src/cli.ts，实际 Linux 包只有一个 hiq-editor；独立原生归档没有 MCP server bin、
专业 Skill 或完整专家资源清单。npm MCP 接入仍需要 Node >=20/npx。
独立安装消除 Desktop/开发工具链的安装前提，不等于离线运行 Editor 后端；
SSO、原生 Editor 服务与调用方已有数据权限仍是业务操作前提，完整包不附带后端或数据库。

## 3. 认证与数据边界

独立 CLI 使用 HIQ_EDITOR_TOKEN 或 HIQ_EDITOR_API_KEY，互斥；缺显式 env 时读取
`~/.config/hiq-editor/credentials.json`。`login` 走既有 RFC8628 设备授权，scope=editor。
**该 scope 是用途披露，交付的是完整 SSO 登录态，不是技术上限权的 Editor token**；
不能把它描述成只读/只写或仅限本专家。登录不创造新的业务权限。

`src/apiClient.ts:147-242` 先向 SSO current user 解析用户/组织，再用同凭据与 userId 调原生 API。
JWT 的 sso_token 解包不构成 JWT 验签；最终认证属于 SSO/后端。
dataset LoginInterceptor.java:73-127 校验 userId 与 SSO 身份相同，并建立 UserContext；
它不是只相信 userId header。后端 SSO 响应缓存约30秒，不能称每个请求都重新联网核验。

UPR 内容会上传 Editor 后端；本机材料解析不等于材料不出设备。
upr_preflight 严格不创建业务资源。upr_import 在正式 import 前还会创建缺失 data item/reference flow，
所以整个 CLI operation 不等于一个跨请求事务。结果不确定时保留事实、明确失败并回查，
不得用名字/时间/列表 diff 猜 processId，也不得自动重放 import。
试算是有写入的操作，catalog 已明确 readOnly=false。提交复核不等于审批通过或最终发布。
后端 ApprovalServiceImpl.java:1281-1284 还会发送审批通知，因此真实提交不能当无副作用测试。
客户端 API key 选项已存在，但 SSO/网关到原生API的端到端可用性本轮没有证明。

独立安装/升级/卸载保留现有 credential、endpoint 配置和用户文件。不得读取/复制 Desktop 凭据来安装，
不得新增 license 表或凭据服务。是否额外设“Editor 专家权益”是产品决定，当前 ACL 不因包装成专家改变。

## 4. 对照真正 EPD 与 openLCA

| 比较项 | EPD | openLCA 建模专家 | Editor 的最小选择 |
|---|---|---|---|
| 真实实现 | packages/epd-expert | packages/lca-expert | 保持 hiq-editor 独立仓库与 TS |
| 主流程 | 内部 Pi/pi-durable 调查 | 人与宿主 Agent + CLI/Skill；Pi advice 可选 | 先采用宿主 Agent + CLI/Skill |
| 一句安装 | 公开 install.md + 既有安装器 | 同样的 install.md 路径 | 沿用相同交付体验 |
| 完整包 | native CLI、Skill/资产、native addons、PDF.js、Playwright/Chromium、许可清单 | native CLI、Skill、Java桥、receipt/licenses；官方 App/JRE 外部提供 | 明列 CLI/MCP、Skill/参考、许可和 manifest；按实际依赖打包 |
| MCP | 无新 MCP 服务 | 无独立专家 MCP server | 保留已有 stdio MCP，无需造新 gateway |
| Desktop Cowork | main 有同物理 CLI 的 Skill 镜像与账号 data-dir | 无独立 lca-expert 接线，只有旧场景 | 替换已有 Editor CLI接线，避免第二个操作实现 |
| 专属 UI | EpdPreviewWorkspace，同 CLI 应用 | 尚无独立专家专属 UI | EditorWorkspace 薄 UI，调用同九命令，见第 9 节 |
| 身份/头像 | epd-audit 安妮/Verity | v53 catalog local-cli/pending，无头像 | 不冒充 dataset-build 琳达/Tally；新增身份需确认 |
| host session | 只在发行集成分支有候选 | 无协议；client_host只是归因字段 | 不宣称已具备 Editor host session |

成熟复用入口：

- LCA `src/distribution.ts:366` 的 managedInstall/upgrade/checkUpgrade/cleanInstallation/uninstallInstallation
  和现有 shell/PowerShell 安装器：整包核验后切 current，保护自定义命令/Skill，用户数据在版本目录外。
- LCA `scripts/assemble-private-runtime.mjs:95-169`：官方 Bun compile、物理资源与 license/receipt。
  不带入 openLCA Java桥，不复制 EPD PDF/Chromium 组件。
- EPD `desktop/src/main/services/epdCowork.ts:12`：从经核验版本镜像同包 Skill；
  `epdExpertClient.ts:109` withEpdAccount：异步前后核对当前主体；现有 Electron下载/目录选择可用。
- `expertsCatalog.ts`、`expertsBundled.ts`、cortex-skills experts.json：使用原有目录和展示结构，
  不另造专家市场，不复制旧 EPD stages/outcome 作为执行状态。

EPD 集成分支的 hostSession v1 是 loopback model capability + 持续 stdin：raw Desktop JWT留主进程，
只允许固定 Cortex Amber Responses，退出、切账号、过期或管道断开会撤销。
它**不能授权 Editor API**。若 Editor 需要私有 host session，先定义其业务能力范围并协调生产者/消费者，
不把模型代理扩成任意 HTTP proxy，也不把代码专家硬接 Pi。
该分支 `epdExpertClient.ts:332` 在 sessionHost 存在时明确拒绝 coworkContext，要求打开专属工作区；
不能称 Cowork与专属 UI都已接同一 host session。

PR1995 在此分支新增 --agent none；main和当前公开安装说明没有。
不得声称公开 EPD 0.1.6 已支持它。公开 EPD latest.json 本轮仍指向0.1.5，
这只是固定入口状态，不推翻用户的0.1.6真实试测。

## 5. 在包装前必须处理的已证实问题

### 5.1 后端源码与客户端契约不一致（线上未确认）

dataset `service/impl/DatasourceInfoServiceImpl.java:149-166` 返回 DatasourceInfoVo；
`entity/vo/DatasourceInfoVo.java:23-31` 字段为 datasourceId/datasourceName/datasourceCode，无 JSON alias。
客户端 `src/operations.ts:96-139` 消费 id/name/code。
用该后端形状的合成响应调用真实 createEditorClient，实际结果是空 datasources，
并输出“No datasources are available”。它把契约漂移误报为账号无权限。

dataset `service/impl/ProcessCoreServiceImpl.java:1758-2149` 的常规 excelImportUpr
保存过程后返回无 data 的 ResultDTO.success()；脱敏分支另返 DesensitizeResult。
客户端 `src/operations.ts:550-568` 要求 data.processId，否则报 import_result_missing。
该组合可能已经写入但客户端报失败。必须核实部署版本后在权威接口层对齐，
不加多字段猜测、名字查找或旧接口 fallback。CLI拒绝缺 committed ID 的原则保留。

权限也有待确认的业务边界：getAdminWorkspacePage 在 DataWorkspaceController.java:66-71
直接取消 editor过滤，调用链未见管理员role检查；trial计算的 DatasetEditGuard.java:26-40
只核对审核状态，未核对编辑人，且实际gRPC计算在guard之前。
UPR新增时路径datasource ID被用作归属，本链路未见校验其属于当前租户可写库。
这些是源码可定位的缺口，不能据此断言生产可越权；必须由权威权限契约与隔离环境验收回答，
不能把客户端datasource查询包装成“已证明服务器写权限”。

### 5.2 Desktop旧写操作识别不覆盖0.11

Cortex `desktop/src/main/hooks/editorAccessGateRules.ts:14-57` 仍是旧命令/tool列表。
本地实测 upr-import、process-trial-calculate、process-submit-review、call upr_import、
mcp__editor__upr_import 均 classify=null；旧 import-upr-from-file 能识别。
不能把这道 hook 当当前可靠写授权。改造时消费唯一 catalog/readOnly及真实入口，
不再维护一套随命令漂移的业务事实；hook不能替代后端ACL。

### 5.3 错误契约与配置保护

本地401合成端点实测：datasources-list --json 按约退出2，doctor --json 却退出5；
`src/cli.ts:112` 将有credential的所有失败归传输失败。
双凭据在 `src/config.ts:39` import时抛裸 Error，version --json 退出1并打印stack，绕开结构化错误边界。
`src/login.ts:29-37` 静默吞掉已存凭据读取/JSON错误，容易把损坏配置误报未登录。
在实际配置边界统一显错；不要借重装、覆盖配置或切换凭据来掩盖失败。

## 6. 已确认的产品范围与实施顺序

已确认目标：**从原 hiq-editor 升级为可独立安装的 HiQ Editor 专家，首轮保持九命令边界；
人和宿主 Agent完成 UPR预检→明确目标账号/组织/数据源→导入读回→试算→用户确认提交复核。**

先不新增自主从原始材料生成数据集的能力；那与既有 cloud dataset-build 产品不同，
不能只因都用 Editor 就冒用其身份/头像/权益或取代其执行流程。
内部模型不是完成当前九命令的前提，不引入 durable workflow、DBOS、通用专家平台或语言迁移。

按以下已授权边界实施；线上部署 revision 仍单独列为未验证边界：

1. **权威契约与现有错误修复**：以实际后端源码定下单一DTO/import receipt，修客户端错误分类；
   真正部署API版本留作集成验收，不能由本地源码替代。
   后端若需要改，用独立 dataset 范围；当前不会调用生产接口或迁移。
2. **hiq-editor独立完整包**：在原repo沿用 operations/API，增加同版本中立专业Skill和公开INSTALL说明；
   沿用官方 Bun原生编译与现有CDN渠道，按需要编译现有server.ts供无Node的MCP入口。
   整包 inventory/receipt/licenses、托管安装/upgrade/uninstall复用成熟方案形态，避免跨仓源码import和新平台。
   保留现有 bin/./api/./commands/./mcp 的实际消费者，删掉确认无消费者的旧说明；不造别名森林。
3. **Desktop接入与目录**：复用现有 Editor当前账号入口与完整包选择/校验、Skill镜像。
   Cowork与专属UI消费同一专家版本/操作契约；不各自实现 import/calc/submit。
   缺当前登录态时拒绝执行，不落到独立CLI保存的凭据；切主体后中止在途、隐藏前一主体私有结果。
   UI首先展示当前主体/组织、目标数据源、UPR预检与真实后端状态；不能从transcript猜进度。
   EPD模型host session不会自动接入本专家；如需要Editor私有session，单独确认当前用途与范围。
4. **隔离候选验收**：先契约/错误/安装 fixture，再对应OS和真实Desktop操作。
   真实backend写入仅在另行明确的非生产fixture环境验收；当前轮不进行。

父线程已确认九命令、宿主Agent+CLI/Skill、完整包生命周期及Desktop最薄入口。
当前候选采用中立 HiQ Editor 名称，不新设人物头像/权益，不加入 host session。
额外专家权益、原始材料自动编制、逐行编辑API、审批后发布均不默认加入。

## 7. 验收清单

- [ ] 真实API revision与单一DTO/导入receipt对齐；fixture不是实际集成证明。
- [x] 九命令 CLI/API/MCP共享schema、结果、readOnly和错误；本地单元与原生 MCP/CLI 对照通过。
- [x] preflight无业务写入及 import 只接受后端权威 ID 的源码/fixture 验证；不猜 ID。
- [ ] 导入、试算及 submit 的真实后端状态与业务结果确认。
- [ ] 身份、组织、数据源与后端ACL负例：跨主体/组织、失效token、无数据源、不可达均不能执行写入。
- [ ] tenant工作区、试算/提交的具体权限由权威后端验证，不用本地datasource列表代替。
- [x] 回执丢失/读回pending的本地fixture明确报不确定，不自动重复import、不猜ID、不静默降级。
- [x] doctor认证拒绝/配置错误/传输失败分开退出；冲突/损坏配置报结构化错误并保留原文件。
- [x] Linux x64 从本地完整候选包隔离安装；version/schema/离线doctor及原生MCP无需系统Node/Bun/npm。
- [x] Linux安装/升级/卸载与Skill注册冲突保留原配置、凭据和用户文件；失败不谎报完成。
- [x] Linux整包资源、archive SHA/长度/平台与实际doctor配对；资源清单完整。
- [ ] 完整依赖许可：binary@0.3.0、buffers@0.1.1 缺许可原文，发布和镜像已硬性阻断。
- [ ] Codex/Claude Code/WorkBuddy原生Skill路径实际发现；当前会话可直接读同Skill。
- [x] 原生包 Codex/Claude Code/WorkBuddy 三种物理 Skill 注册及同文件内容验证；不等同宿主实际发现。
- [x] 实测 Linux 整包原生 stdio MCP；九操作及datasource localhost调用通过。
- [x] Desktop主进程/真实子进程fixture与Chromium UI：同完整包、当前身份、切换取消与晚到结果拒绝。
- [ ] 真实 Electron/Cowork SDK 会话中的 Skill 发现、完整模型回合和后台业务闭环。
- 本轮无需新身份/头像/权益与 host session；中立 HiQ Editor 入口不覆盖 EPD/cloud dataset-build。
- [ ] macOS/Linux/Windows按真实目标OS分开留证；单平台成功不宣称全平台支持。
- [x] EPD0.1.6冻结保持；未做生产写入/迁移/凭据创建/收费模型测试/推送/合并/发布。

## 8. 初始调查证据

以下是修复前的定位证据，版本与行为均属于原0.11.0，不是候选验收：

- hiq-editor 在原锁文件上 npm ci --ignore-scripts（cache位于/tmp）、npm test **25/25通过**、npm run build通过；
  源码和锁文件无diff。测试均fixture，不访问真实业务后端或模型。
- CDN原生Linux x64归档：37,004,323bytes，SHA256
  `b365cdd4a1dd21926a6712cfcb940677c8821471fcad5e705eb2a327ae4eba70`，与公开checksums一致；
  inventory仅hiq-editor。隔离PATH只有/usr/bin:/bin，实际 version=0.11.0、list --json九命令成功。
- 现有Desktop classifier五个0.11写入口均null、旧入口非null。
- 本地HTTP401合成端点：领域命令exit2 / doctor exit5；双凭据exit1裸stack。
- 按最新后端datasource DTO形状注入的合成响应，被客户端当空数据源。
- 公开metadata读取：EPD latest仍0.1.5；LCA preview为0.1.0-dev.14；install.md可读。

初始调查阶段未执行：线上部署版本核查、真实账号ACL、真实导入/计算/提交、跨平台新包安装、Desktop交互、
专业业务质量、host session接入或发行。既有release workflow成功只能作为历史产物来源，
不能替代本轮验收。此阶段没有修改产品源码；随后授权的本地实现和验收如下。

## 9. 已授权本地实施记录

### 9.1 三仓交付与实现边界

| 仓库 | 本地分支 / 代码commit | 完成内容 |
|---|---|---|
| hiq-editor | feat/editor-expert-standalone / be6a69e4849b4ecb901d3cdf6cbf039555159dcb | 单一DTO、错误/配置保护、双原生入口、专业Skill、整包与安装生命周期、发布许可闸 |
| dataset | fix/upr-import-authoritative-receipt / 365ae4a3bc73784d39e6d0b01fbfbeac6a7f5eea | UPR权威回执及保存/扫描失败退出，仅3文件 |
| cortex | fix/editor-expert-desktop / 109cab555260fa73e68913838a39117c9cadb339 | 当前catalog写判定、完整包选择/校验、专属工作区与同包Cowork Skill |

上述 hiq-editor commit 是归档中的源码快照；后续本文件的文档commit不改变候选运行资源。
普通 clone 位于 `/workspace/warehouse/hiq-editor` 与 `/workspace/warehouse/dataset`。
Cortex临时worktree完成后移除，本地分支保存在 `/workspace/cortex`；原共享 checkout 的
`work` 分支及 `fe5839eea4c4cfc09bf07d5ee4fe3ab6bd7a0676` 保持不变。
交付目录 `/workspace/warehouse/editor-expert-delivery` 保留三仓可审阅补丁、完整候选和验收证据。

hiq-editor候选仍是原来的九个operation/API/MCP实现，不加入内部模型或第二套业务流程。
datasource仅接受权威DatasourceInfoVo并映射一次；旧/坏DTO报 upstream，不能显示空库冒充无权限。
config在执行边界加载；显式空/冲突凭据、损坏或不可读存储报结构化config错误，原文件保留。
doctor按实际kind退出，认证/配置2、validation3、upstream4、transport5。
元信息与安装生命周期不读取用户业务凭据；`doctor --offline --json`必须验证真实完整物理包。

完整包使用官方固定 Bun 1.4.2 编译 `hiq-editor` 与 `hiq-editor-mcp`，并带同版本物理
Skill、app/资产、package与锁文件、inventory manifest、依赖与运行时许可记录。
不附带Node目录、Java、Chromium、模型、后端或数据库。两个application relink输入及说明随本地发行材料交付。
安装维护versions/current和自有命令/Skill；显式确认才替换校验通过的官方0.11旧bin并备份原bin。
未知自定义文件、修改过的托管payload及冲突注册明确失败，不执行未知程序探测身份，不改shell启动文件。
升级、卸载保留凭据、配置、用户材料及未知文件；Windows复用原生cmd/PowerShell和junction形态。
这里只运行了Linux验收，五平台构建/安装契约不等于Mac/Windows实机证明。

后端新UprImportResult沿用原DesensitizeResult并增加processName/created；所有成功分支统一返回
`processId/processName/created/hasSensitive/items`。processId直接来自保存实体，绝不从列表猜。
save(false)与扫描异常抛错，进入已有@DSTransactional异常路径；现有UI脱敏字段保持。
直接JUnit mock未验证真实数据库/AOP事务回滚。前置创建data item/reference flow仍是其他请求，
不宣称整个CLI import为跨请求原子事务。

Desktop直接消费commandCatalog/readOnly；清理无其他消费者的旧0.9 readback hook，读回仍由CLI负责。
新增EditorWorkspace从用户选择的完整候选校验manifest、bin、离线doctor及原生catalog后执行call。
当前主进程JWT必须与uid匹配，组织取同JWT的tenant_id；没有当前登录态就拒绝，不回退独立CLI存储。
执行前后检查身份，切账号/组织/令牌撤销在途调用并丢弃晚到结果；renderer按uid/tenant重置工作区。
界面显示当前账号/组织、包版本、领域输入与真实结果，提交复核使用显式确认。

新Editor Cowork模式镜像同完整包的专业Skill和物理bin，仅剔除旧同名Editor Skill，保留其余插件文件。
现有query生命周期复用于包或身份变化；缺完整包明确未就绪，账号变化中止query与晚到输出。
原consult消费者保留原npm CLI入口，不混称它已升级为完整独立专家。
不新设人物、头像、权益或host session；已有模型协议不扩大Editor权限。

### 9.2 完整Linux候选及实际原生验收

候选为 **0.12.0-dev.1**，未公开发布；公开0.11.0入口保持原状。

- 文件：`/workspace/warehouse/editor-expert-delivery/hiq-editor-linux-x64.tar.gz`
- archive SHA256：`22708e5fca43fbc117fc07aa0f506f3689cbbb1bfd3285d7d75f81ef994d9540`
- 长度：74,268,699 bytes；完整包inventory：129文件。
- payload SHA256：`0c05150f2f59b031ac37f179484041dd185392342522f48b943f4a2f4d152e81`
- source commit：`be6a69e4849b4ecb901d3cdf6cbf039555159dcb`。

先解压完整包，再用其中原生bin安装；路径由操作者选择，不能只搬一个bin：

```sh
mkdir -p /tmp/editor-expert-review
tar -xzf /workspace/warehouse/editor-expert-delivery/hiq-editor-linux-x64.tar.gz -C /tmp/editor-expert-review
/tmp/editor-expert-review/hiq-editor-0.12.0-dev.1-0c05150f2f59-linux-x64/bin/hiq-editor doctor --offline --json
/tmp/editor-expert-review/hiq-editor-0.12.0-dev.1-0c05150f2f59-linux-x64/bin/hiq-editor install --install-root /tmp/editor-expert-review/managed --directory /tmp/editor-expert-review/host --agent codex
```

独立实测原生二进制、隔离HOME、localhost、子进程PATH不含Node/Bun/npm：

1. version/catalog/offline doctor；元信息不受冲突业务凭据影响且不访问后端。
2. 两个原生命令、含中文/空格目录、三种宿主物理Skill注册、安装重复执行。
3. 实际localhost HTTP成功、401退出2、错误DTO退出4、显式空token不读取保存登录。
4. 实际安装后的原生stdio MCP；九schema/readOnly与CLI相同，datasource共享operation调用成功。
5. 实际CLI upgrade的目标版本/安装目录check与同版本重复安装，用本地release receipt。
6. 修改托管payload后卸载先失败并保留字节；干净卸载保留合成损坏凭据和用户workbook。
7. 实际shell bootstrap下载强制receipt/archive，核对SHA与长度，安装完整包，无Node依赖。
8. 实际公开0.11 ELF无--yes不覆盖；明确--yes后备份原bin，凭据不变。

完整八组验收的payload与最终归档payload相同；最后commit仅认证transport注释变更。
最终归档再次校验SHA/长度/source/inventory，并实际以空PATH运行version与offline doctor。

### 9.3 验证证据与局限

| 检查 | 结果 | 交付 evidence 文件 |
|---|---|---|
| hiq-editor完整单元测试 / TypeScript build | 47/47，0跳过 / 通过 | editor-final-unit-tests.log、editor-final-build.log |
| 新后端入口测试在原main | 11项中8失败，证明原问题 | editor-receipt-red-test.log、editor-receipt-baseline-test.xml |
| 后端候选6类回归 | 65/65，0跳过，BUILD SUCCESS | editor-receipt-green-test.log |
| Desktop领域gate/client/Cowork | 25/25 | cortex-editor-expert-tests-final.log |
| 真实Chromium工作区交互 | 5/5 | cortex-editor-workspace-browser-tests-final.log、cortex-editor-workspace-zh.png |
| Desktop node/web typecheck、i18n parity、定向oxlint | 通过 | cortex-editor-workspace-typecheck-final.log |
| 相邻Cowork query/session生命周期回归 | 16/16 | editor-query-regression.log |
| 完整Linux原生包八组验收 | 通过 | editor-final-native-acceptance.log |
| 最终归档与空PATH doctor | 通过，同验收payload | editor-final-artifact-verification.log |

以上文件均在交付目录的 `evidence/`；原生验收脚本也保留为 `editor-native-smoke.mjs`。
Chromium运行的是实际工作区组件与合成IPC，主进程fixture运行真实子进程及Linux原生包。
未运行完整Electron应用、真实Cowork SDK模型回合或宿主Skill自动发现，不能把这些测试叫线上端到端。
未使用真实业务凭据/数据库、生产业务接口、付费模型或用户电脑；SSO/ACL/部署版本均未集成验收。

### 9.4 明确阻断与后续验收

**当前不能发版**：binary@0.3.0缺完整MIT notice；buffers@0.1.1既无license声明也无原文，授权未确认。
候选保留真实npm元数据/README与缺失原因，manifest及LICENSES.json显式
`dependencyNotices.complete=false`。不伪造许可、不静默忽略；release workflow与镜像检查在发布/上传前硬失败。
资源inventory完整不等于许可完整。

后续另行授权的隔离集成验收应确认：部署dataset/SSO版本、API key全链、导入权威回执真实读回、
租户数据源/工作区/试算/提交服务器ACL负例、真实数据库事务行为、Electron/SDK与三宿主Skill发现、
Mac/Windows完整包与当前账号切换。第5节源码权限缺口尚未修正，也未被本地UX gate掩盖。
未推送、合并、上传CDN、发布npm/GitHub、改生产或EPD0.1.6冻结源码；没有创建凭据或运行模型。
