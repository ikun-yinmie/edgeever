# Android 功能对齐审计与更新运维

[English](android-parity-and-updates.en.md)

## 范围与结论

- 审计基线：永久二开仓库 `ikun-yinmie/edgeever`，`main`，基线提交 `c12e991b4`，并检查本次尚未发布的工作区改动。它不是上游产品或某个已发布安装包的验收报告。
- Android 是 `apps/mobile` 的 Expo / React Native 应用；桌面端由 Electron 打包 `apps/web`，另加原生桥接（见[打包配置][packaging]）。手机浏览器中的 Web/PWA 功能不等于 Android 原生入口。
- **核心记事流程已有实现，但尚未实现全部可在 Android 上落地的 Web/桌面功能。** 下表“已有”只表示源码中可追踪的入口与处理链路，不表示真机、跨设备或跨版本验收通过。
- “部分”区分查看与编辑；“缺失”指检查的移动端工作区、编辑器、选择器及设置中未找到对应原生入口；“平台专属”不是需要照搬的移动端缺陷。

## 功能矩阵

| ID | 功能 | Web / 桌面基准 | Android 状态、证据与边界 |
| --- | --- | --- | --- |
| A01 | 笔记增删改、标签、置顶、回收站与恢复 | [工作区][web-workspace] | **已有**：[工作区][workspace]、[编辑界面][editors]接入客户端、草稿及本地缓存；不代表每种操作都支持离线。 |
| A02 | 搜索、笔记本/标签/任务状态筛选、排序 | [工作区][web-workspace] | **已有**：[本地镜像][mirror]与[列表操作][actions]提供相应查询/控件；搜索结果取决于已同步内容。 |
| A03 | 批量移动、删除、置顶；合并笔记 | [工作区][web-workspace]包含合并 | **部分**：[批量操作][actions]、[工作区][workspace]有移动/删除/置顶；未找到原生合并入口。 |
| A04 | 笔记本层级与管理 | [工作区][web-workspace]可创建/修改/删除 | **部分**：可浏览层级、筛选和选择移动目标；[工作区][workspace]及选择器未接入笔记本创建、重命名、删除或重排。 |
| A05 | 历史记录与恢复 | [工作区][web-workspace] | **已有**：[历史界面][history]调用 `listMemoRevisions` / `restoreMemoRevision`；依赖在线请求。 |
| A06 | 个人笔记离线编辑与同步 | Web 队列；桌面本地数据库 | **已有**：[SQLite 镜像][mirror]、[同步队列][queue]及重试/冲突处理；不能据此声称全部附件、历史或共享内容已离线缓存。 |
| A07 | 富文本、Markdown 源码、格式刷、表格及段落工具 | [Web 编辑器][web-editor]提供较完整工具 | **部分**：[移动编辑器][editor]及[工具栏定义][toolbar]只暴露图片/附件、手写、加粗、列表/任务、列表缩进、引用、分割线及 AI；表格可呈现不等于有完整表格操作，源码切换/格式刷/完整段落工具尚未对齐。 |
| A08 | 思维导图、流程图、架构图的可视化编辑 | Web/桌面可编辑 | **部分**：[移动编辑器][editor]有只读 X6 查看器；[工作区][workspace]的 `openRichEditor` 明确拦截图表编辑并提示到 Web/桌面操作。 |
| A09 | 图片/文件上传、下载、预览与分享 | [Web 编辑器][web-editor]含内嵌附件 | **部分**：[文件选择器][upload]、[编辑界面][editors]、[资源操作][resources]及[详情页][detail]已有上传/保存/分享；移动编辑器的 `pdf`、`file`、`pluginEmbed` 为 `false`，[兼容转换][attachment-content]把 PDF/文件节点转为链接，不能声称内嵌预览或保存后结构完全相同。 |
| A10 | 手写画布 | 共享文档扩展 | **已有**：[移动编辑器][editor]可插入手写节点，[模板选择器][templates]有画布新建入口；笔触、输入法及保存重开仍需真机验收。 |
| A11 | AI 正文/选区处理与配置 | Web/桌面有模型、提供商及指令管理 | **部分**：[选区 AI][ai]已接入流式生成；未配置模型时明确要求到 Web/桌面配置，移动设置未提供完整模型/提供商/指令管理。 |
| A12 | 模板 | Web/桌面创建、使用、管理 | **部分**：[模板选择器][templates]只选择使用，文案明确要求到网页创建、修改或删除。 |
| A13 | 公开链接、群组与内部共享 | Web/桌面共享管理 | **部分**：[工作区][workspace]有公开分享，[共享面板][sharing]有群组/成员和收发共享操作；面板明确声明共享仅在线读取，不进入个人离线笔记。 |
| A14 | 笔记图片导出 | Web/桌面导出 | **已有**：[详情页][detail]有 PNG/JPEG 生成、保存及原生分享；不等于可恢复备份。 |
| A15 | ZIP 导入/导出；单篇 Markdown/HTML/PDF 导出 | [备份设置][web-backup]、[编辑器][web-editor] | **缺失**：检查的移动设置、详情菜单及编辑器未发现对应原生入口；已有图片导出不能替代。 |
| A16 | 账户与高级设置 | [Web 设置][web-settings]含账户、管理及集成项 | **部分**：[移动设置][settings]有账户/安全等入口；不能据此认定站点管理、MCP、存储、邮件及备份配置全部对齐。 |
| A17 | 插件、自定义主题、WebDAV 自动备份等宿主能力 | [Web 设置][web-settings]及插件宿主 | **缺失**原生宿主/完整设置入口；移动端明暗主题不等于可安装自定义主题。服务端 API/MCP 可用也不等于移动端有管理界面。 |
| A18 | 网页剪藏 | 桌面浏览器扩展 | **部分 / 平台适配**：[工作区][workspace]已有 Android 分享接收与微信文章抓取；不是桌面扩展的原样运行环境。 |
| A19 | 托盘、全局快捷键、桌面截图、数据目录与 Markdown 目录镜像 | [Electron 主进程][desktop] | **平台专属**：不照搬 Electron API；Android 可另行设计分享意图、系统文件选择器及受权限/后台限制的原生替代。 |

工作区中的算术提示及段落对齐等 Web/shared 改动，**未据此认定 Android 已提供相同 UI 或完成无损往返验证**。共享 schema、转换器或 Web 移动布局不是原生功能对齐证据。

## 可落地的优先待办（建议，未实现清单）

- **P0：数据与升级可信边界。** 先完成更新集成及真实旧版→新版门禁；补齐不支持块、附件链接、离线队列、账户隔离的跨端保存/重开验证。Android 若要经第三方镜像下载，应先具备应用内下载、可信摘要校验及明确安装交接，不能把外部浏览器下载说成已校验。
- **P1：高频移动操作。** 笔记本增改删/重排、带预览确认的笔记合并；模板与 AI 配置管理；触控式标题/链接/表格/段落工具及源码模式；Markdown/HTML/PDF 导出，随后设计有容量限制和失败恢复的 ZIP 备份/导入。优先复用现有 API，并保留冲突、权限、撤销与取消语义。
- **P2：复杂适配。** 基于同一图表 IR 的触控编辑器、原生文档预览、系统文件授权和备份调度。插件/主题/自动化宿主须另定沙箱、权限和后台策略，不承诺直接加载桌面插件。全局快捷键/托盘等保留平台边界。

## 更新源、传输与信任

### 已检查的实现层级

- **Android 工作区代码已接入新检查器**：[更新 Provider][mobile-update]使用[控制器][mobile-flow]与[Release 解析器][mobile-release]。正式安装版不再依赖 OTA 启用才检查 APK；启动后及回到前台按六小时间隔检查，亦可手动检查。API 请求连同 JSON 读取有默认十秒超时，失败为 `error`，不冒充“已是最新”。
- **Android 路径是本 fork 的完整 APK，不是上游 OTA/Google Play**：[应用配置][app-config]关闭 Expo Updates；Android 控制器不回退 OTA，[下载交接][mobile-destination]只接受此 fork 的精确 APK URL。API 必须给出正式稳定 Release、唯一匹配的 arm64 APK、合法摘要和大小，并按 APK 文件名中的实际版本比较，支持整体 Release 复用旧 APK 的场景。
- **Android 仍未实现镜像优选或应用内字节校验**：摘要仅验证描述字段存在且格式正确；`Linking.openURL` 交给浏览器下载，并未把下载文件与 API 摘要比较。Android 安装器的签名检查是另一条边界，不能替代下载来源/摘要验证。
- **桌面更新路由已接入当前工作树主进程**：[偏好][preferences]、[路由][routing]、[Provider][provider]、[设置卡片][update-ui]及 `apps/desktop/src/main/index.mjs`。测试已覆盖主进程调用链与 Windows/Linux/macOS 三种请求路径的 mock/harness；这不等于已发布客户端或任一操作系统上的真实旧版→新版安装验收。

### 桌面下载源契约

| `downloadSource` | 行为 |
| --- | --- |
| `auto`（默认） | 无有效应用内代理时，并行探测 `gh-proxy.com` / `ghproxy.net`，只把成功完成的限量字节探测按耗时排序，失败后回退 GitHub；有有效应用内代理时保留该代理，使用 GitHub 源，不额外自动选镜像。 |
| `direct` | 仅 GitHub 源，不经第三方镜像；**不等于禁用已配置的应用内代理**。 |
| `gh-proxy` | 优先 `https://gh-proxy.com/`，失败后 GitHub，再尝试另一镜像。 |
| `ghproxy` | 优先 `https://ghproxy.net/`，失败后 GitHub，再尝试另一镜像。 |

- “最优”仅指本轮候选镜像的成功探测，不是全国最快或持续带宽保证。当前探测最多读取 64 KiB、默认三十秒截止；该上限兼容曾观测到的约 21 秒冷启动响应，同资产结果缓存一分钟；慢冷启动可被排除，直连是兜底而非同时测速的候选。元数据读取也有超时/大小限制。
- **权威描述与镜像字节分离**：Release 描述仍来自 `api.github.com/repos/ikun-yinmie/edgeever/releases/latest`，不会采用镜像 API/Atom 描述。桌面 YAML 只有在可与权威 API 给出的 SHA-256/大小核对时才可走镜像；缺摘要时仅走权威直连。安装包须继续经过可信元数据中的摘要及平台验证门禁。
- Windows 的独立 Ed25519 清单及安装包验证、Windows/Linux 续传后的完整 SHA-512 检查不可移除；macOS 的 Squirrel.Mac 原生安装路径不能由 Windows/Linux 的续传缓存交接结论替代。**不能据此宣称 macOS 或 Android 安装包已走镜像。**
- 应统一检查 `autoUpdater.netSession` 的代理与所有更新请求，而不是只改默认会话。镜像只限公开 Release 资产，禁止转发登录令牌、Cookie 或私有下载；第三方仍会看到 IP、请求时间及资产路径。HTTPS 与“来自同一镜像的校验和”本身不构成发布者认证。
- **API 仍可能阻塞更新检查**：权威 GitHub API 超时或匿名额度触发 HTTP 403 时，资产镜像无法解决发现阶段的问题。必须报告无法确认，不可静默判为最新。

### 观察到的网络边界

配套只读审计记录的无应用内代理样本（本次文档任务未重跑）：`gh-proxy.com` 的 `latest-linux.yml` 返回 HTTP 200、394 B，SHA-256 与新取的权威 GitHub 摘要一致；AppImage 的 `bytes=0-4095` 返回 206、4096 B，冷启动约 21.45 秒。`ghproxy.net` 曾返回 200，随后请求在 25 秒超时；GitHub 资产直连在 20 秒超时，API 可达但返回匿名额度 403。

这些单次样本不是整包下载、速度排名或可用性 SLA；该冷启动样本超过旧的六秒探测时限，但在当前三十秒上限内。两家都是第三方公共服务，不是本 fork 自有或官方国内托管。

## 操作、停用与回退

1. 桌面升级后在“客户端更新”确认下载源控件确实可用；旧壳没有对应字段时，Web UI 更新本身不能赋予主进程镜像能力。遇到镜像问题先暂停可暂停的下载，再选 `direct`；如确需网络直连，另行检查代理设置，不能混淆两个开关。必要时关闭自动更新，保留手动检查和诊断信息。
2. Android 在设置的系统信息/更新入口手动检查，确认提示来自本 fork，再打开精确 APK 下载；当前无 Android 镜像选择控件、应用内进度/断点续传或自动覆盖安装。取消下载/安装即可保留当前版本，不要把浏览器成功打开当成升级成功。
3. 发布前核对包名、ABI、APK 实际版本与递增的 `android.versionCode`，并比较已安装包与候选 APK 的签名证书/有效签名谱系。初始审计记录的是尚未发版的 `1.116.0` 工作区；本轮已将根版本、桌面版本与 `expo.version` 同步准备为 `1.117.0`，Android `versionCode` 为 `206`，但元数据递增不代表安装包已构建或升级门禁已通过。不能只增加 build code 而保持 APK 实际版本不变，否则已安装同版的用户不会收到版本更新提示。Play 上传密钥不等于 Play 应用签名密钥；fork 不自动拥有上游签名能力。相同 `org.edgeever.mobile` 包名但签名不兼容时不能原地覆盖，**不要通过卸载来“修复”而丢失未同步数据**。
4. 提前验证备份可恢复，并处理未同步草稿/队列。二进制降级可能被系统拒绝，已迁移的数据库也未必向后兼容；不存在本次已验证的自动回滚保障。优先发布同一签名、较高版本号的修正版；代码回退只还原本次目标文件，不重置协作工作区或同步覆盖上游。
5. 旧文档如 [Android 构建指南](mobile-build.md)仍描述上游 EAS/Play 流程，不能作为本 fork 继续投递上游渠道的授权。以实际构建提交的配置、[协作规则](../AGENTS.md)和已核验的签名资产为准；本审计不代表已发版或已提升版本号。

## 发布前验收门禁（均需记录实际结果）

- [ ] **真实接线**：生产 Provider、镜像字节下载、签名清单与代理均走预期会话；不是只有独立 helper/模拟响应通过。Android 设置入口确实使用 fork 检查器，OTA 关闭后仍能检查 APK。
- [ ] **异常与资产选择**：无代理/已有代理、全部镜像失败、超时/403/404、错误架构、缺失或篡改摘要/签名、重定向、过期元数据、整体新 Tag 复用旧原生资产；不能误报最新、误升级或静默接受不可信字节。
- [ ] **USB 真机旧版→新版**：依 `AGENTS.md` 不使用模拟器替代。先比对签名、版本与包名，保留登录、离线草稿、待同步附件/队列后原地升级，再检查启动、迁移、重开与重新联网同步。示例检查工具为 `apksigner verify --print-certs <APK>`、`adb shell dumpsys package org.edgeever.mobile`；它们不是本次已执行的结果。
- [ ] **内容往返与交互**：Web→Android→Web 的 PDF/文件、表格、图表、手写、段落格式及历史/共享权限；中文输入法、选区 AI、相机/文件授权、PNG/JPEG 分享、杀进程与重启恢复。只读或降级内容必须明确提示，保存不能静默损坏数据。
- [ ] **本轮桌面真实跨版本**：分别验收 Windows 清单/整包校验及安装、Linux AppImage 续传/重启门禁；断网、暂停、换源、续传及同步阻塞不能绕过最终验证或丢失数据。本轮客户端交付仅限 Windows、Linux 和 Android，不构建或发布 macOS、iOS；上文 macOS 内容仅说明既有机制。
- [ ] **发布证据**：记录精确提交、旧/新包版本、`versionCode`、摘要、签名证书、设备/系统与实际输出；按仓库发布门禁准备完整资产，未通过时保持 Draft。

**初始审计的验证边界**：当时 `adb devices -l` 无可用真机，Android APK 安装、真实旧版→新版升级与数据迁移未完成；Windows/Linux 真实跨版本安装也未完成。初始审计的单元、主进程 harness、构建和类型检查证据不能替代原生升级门禁，也不代表后续发布工作的完成状态。后续提交、构建、部署、签名及门禁结果以对应精确提交的 Actions、发布 Issue 和 Release 状态为准；未补齐证据前不能保证“不会影响现有用户/自动升级”。

[packaging]: ../apps/desktop/electron-builder.yml
[web-workspace]: ../apps/web/src/components/WorkspaceApp.tsx
[web-editor]: ../apps/web/src/components/EditorPane.tsx
[web-backup]: ../apps/web/src/components/settings/DataExportCard.tsx
[web-settings]: ../apps/web/src/components/settings/
[workspace]: ../apps/mobile/src/screens/WorkspaceScreen.tsx
[editors]: ../apps/mobile/src/screens/WorkspaceEditors.tsx
[actions]: ../apps/mobile/src/screens/WorkspaceActionSheets.tsx
[history]: ../apps/mobile/src/screens/WorkspaceRevisionHistory.tsx
[mirror]: ../apps/mobile/src/lib/local-mirror.ts
[queue]: ../apps/mobile/src/lib/sync-queue.ts
[editor]: ../apps/mobile/src/components/LocalTiptapEditor.tsx
[toolbar]: ../packages/shared/src/mobile-editor.ts
[upload]: ../apps/mobile/src/hooks/useMobileEditorUploadAsset.tsx
[resources]: ../apps/mobile/src/hooks/useMobileEditorResourceActions.ts
[attachment-content]: ../packages/shared/src/native-attachment-content.ts
[detail]: ../apps/mobile/src/screens/WorkspaceMemoDetail.tsx
[ai]: ../apps/mobile/src/hooks/useMobileSelectionAi.ts
[templates]: ../apps/mobile/src/components/MobileTemplatePicker.tsx
[sharing]: ../apps/mobile/src/components/MobileSharingPanel.tsx
[settings]: ../apps/mobile/src/screens/WorkspaceSettingsView.tsx
[desktop]: ../apps/desktop/src/main/index.mjs
[mobile-update]: ../apps/mobile/src/lib/mobile-update.tsx
[mobile-flow]: ../apps/mobile/src/lib/mobile-update-flow.ts
[mobile-release]: ../apps/mobile/src/lib/mobile-release.ts
[mobile-destination]: ../apps/mobile/src/lib/mobile-update-destination.ts
[app-config]: ../apps/mobile/app.json
[preferences]: ../apps/desktop/src/main/update-preferences.mjs
[routing]: ../apps/desktop/src/main/update-download-routing.mjs
[provider]: ../apps/desktop/src/main/update-release-provider.mjs
[update-ui]: ../apps/web/src/components/settings/DesktopUpdateCard.tsx
