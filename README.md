# dsh-docs-to-skill

把文档站提炼成 Agent Skill 的 DeepSeek Harness (DSH) 插件：输入文档站地址，
同域 BFS 爬取（入口是子版块时自动扩到同级版块的共同父路径，如 frame 入口会连 components/guide/faq 一起爬），正文转 Markdown，生成一个 skill 文件夹——
`SKILL.md` 只做索引，`references/` 下每页一个文件，AI 按需读单页，不全量加载。

零依赖，Node >= 22。内网文档站也能爬（在能访问内网的机器上跑）。
支持 amWiki 类手册站：入口 `index.html` 只是壳时，会自动展开 `?file=` / `#file=` 路由、
读取 `$navigation.md`，直接抓取各章节 `.md` 原文生成目录树。

## 安装（DSH）

```bash
dsh plugin --profile desktop add github:iceloX/dsh-docs-to-skill
```

重启 DSH 后，对 AI 说「把这个文档站做成 skill：<文档地址>」。三阶段流程：

1. **先看目录树**：AI 先调用 `docs_plan` 访问文档站，生成目录树（各版块、
   页面标题、页数）给你确认，这一步不写任何文件。
2. **确认范围**：你说保留哪些版块、去掉哪些（如「faq 和 changelog 不要」）。
3. **拉取生成**：AI 再调用 `docs_to_skill`，带上确认后的页面清单
   （`include`）或要去掉的版块（`exclude_sections`），只拉确认范围内的
   页面生成 skill 文件夹。

生成的 skill 文件夹默认直接写到 DSH 技能目录（DSH_HOME/skills，默认
`~/.dsh/skills`），到 设置 → 技能 里启用即可，不用再手动复制。

## 面板页面（不用对 AI 说话）

重启 DSH 后，左侧栏会出现「文档转 Skill」入口，点开是完整页面：

1. 顶部输入文档站地址（如 `https://example.com/docs/`），点「生成目录树」。
2. 左侧出现目录树：按版块分组、带页数，勾选要保留的页面
   （版块前的勾选框可整版块全选/取消，半选状态有标记）。
3. 点任意页面名，右侧预览该页正文（标题、表格、代码块渲染显示），
   确认内容对不对再勾。
4. 底部看「已选 x/y 页」，填 Skill 名和输出目录（可留空用默认，默认输出到
   DSH 技能目录 `~/.dsh/skills`）；文档需要登录时填 Cookie（只发给文档站本身，
   不保存），或按登录引导卡片操作。点「生成 Skill」，进度走完到 100% 即完成；
   完成后右下角出现「打开目录」（用系统文件管理器打开生成的 skill 文件夹）和
   「查看 SKILL」（在右侧预览生成的 SKILL.md 索引）两个按钮。

输出目录留空时默认写到 DSH 技能目录（`~/.dsh/skills`），生成后在
设置 → 技能 里启用即可。
面板与 AI 工具走同一套三阶段逻辑，任选其一即可。

## 不装插件也能用（CLI）

```bash
git clone https://github.com/iceloX/dsh-docs-to-skill.git
cd dsh-docs-to-skill

# 第 1 步：只打印目录树，确认范围，不生成
node bin/cli.js https://example.com/docs/ --plan

# 第 2+3 步：去掉不要的版块，拉取并生成
node bin/cli.js https://example.com/docs/ --exclude faq,changelog --out ./skills --name example-docs --max 200
```

参数：`--plan` 只打印目录树；`--exclude 版块1,版块2` 去掉整个版块；
`--out` 输出目录（默认 `~/.dsh/skills`），`--name` skill 名，`--max` 最多爬几页，
`--prefix /docs/` 限定路径前缀（默认取入口地址所在目录）。

内网文档示例（地址换成你自己的）：

```bash
node bin/cli.js http://docs.example.internal/docs/ --out ./skills --name example-docs
```

## 生成结果

```
example-docs/
├── SKILL.md            # 触发说明 + 页面索引表
└── references/
    ├── index.md        # 每页一个文件，含来源 URL
    └── button.md       # 属性/方法/事件表、代码块保留
```

## 权限与边界

- 只爬你给的地址同域同前缀页面；不读凭据、不执行外部命令、不上传数据。
- Cookie / headers 只在你主动填写时作为请求头发送给文档站，不写入生成文件、不保存。
  CLI 用 `--header 'Cookie: ...'` 或环境变量 `DSH_DOCS_COOKIE='session=...'` 传。
- 写文件只写到你指定的输出目录；未指定时写到 DSH 技能目录（DSH_HOME/skills，默认 `~/.dsh/skills`）。
- 请只爬你有权抓取的文档站，并控制 `--max` 页数。

## 来源

概念二开自 [AmanSikarwar/agent-skills-generator](https://github.com/AmanSikarwar/agent-skills-generator)
（MIT，见 NOTICE）：原版是 Rust CLI、每页一个 SKILL.md；本插件用 Node 重写为
DSH 工具，改为「一个 skill + references 分页」结构。未使用原仓库代码。

## 0.2.0

- 自动扩前缀：入口在子版块时连同级版块一起爬，不再漏组件页
- 5 并发抓取、内容去重、空页跳过
- SKILL.md 带覆盖报告：各版块页数、跳过 URL、重复数，方便核对爬全没有
- iframe demo 页链接附在对应 reference 末尾

## 0.3.0

- 三阶段流程：先 `docs_plan` 生成文档目录树给用户确认，再按确认范围
  （`include` 页面清单 / `exclude_sections` 去掉版块）拉取生成 SKILL
- CLI 新增 `--plan`（只看目录树）和 `--exclude 版块1,版块2`
- 不传 include/exclude 时行为与 0.2.x 一致（全量爬取）

## 0.4.7

- 合并两条开发线：amWiki 手册支持（`#file=` / `?file=` 入口展开为
  `library/` 下 `.md` 章节、读 `library/$navigation.md` 建树、Cookie 贯通）
  与面板增强（默认输出到 DSH 技能目录、登录引导卡片、登录墙识别、
  「查看 SKILL」/「打开目录」按钮、`sessionStorage` 面板状态持久化——
  同一次打开客户端期间有效，完全关闭再打开会清空）
- 登录参数统一：面板/工具的 `headers`（可粘贴 Cookie 值或每行一个
  `Header: value`）与旧 `cookie` 参数都可用，CLI 支持 `--header` 与
  `DSH_DOCS_COOKIE` 环境变量

### amWiki 线 0.4.2

- 支持 amWiki 标准入口形态 `index.html?file=000-Index/001-todo`：
  `file` 值是 `library/` 下相对路径（不带 `.md`），入口先归一化回同目录
  `index.html` 壳，再优先读 `library/$navigation.md` 建目录树；
  页面内 `?file=` 链接同样展开为真实 `.md` 文件并去重

### amWiki 线 0.4.1

- 修 amWiki/SPA 手册目录树：`index.html#file=章节` 路由展开为真实 `.md`
  文件，壳页面不再重复算页；壳里没有章节链接时自动读
  `library/$navigation.md` 找目录
- `.md` 章节直接抓原文，标题取链接文字或首个 `#` 标题，同名标题带路径区分
- 目录树按 `.md` 文件路径层级分组
- Cookie 输入真正贯通 plan / preview / generate 三条抓取路径

### 面板线 0.4.1

- 默认输出目录改为 DSH 技能目录（DSH_HOME/skills，默认 `~/.dsh/skills`），
  工具、面板、CLI 一致；面板输入框 placeholder 同步更新
- 修复面板预览在亮色主题下代码块/行内 code 显示为黑底的问题
- `ensureStyle()` 支持热更新：样式表已存在时也会更新为最新内容

### 面板线 0.4.2

- 生成完成后进度条按 `finished` 显示 100%，不再因跳过/重复页停在中间
- 生成完成后右下角按钮变为「查看 SKILL」，点击在预览区查看生成的 SKILL.md
- 新增 `/api/docs-to-skill/skill-md` 接口读取已完成任务的 SKILL.md

### 面板线 0.4.3

- 生成完成后新增「打开目录」按钮，用系统文件管理器打开生成的 skill 文件夹
- 新增 `POST /api/docs-to-skill/open-dir` 接口（Windows 资源管理器 / macOS open / Linux xdg-open）

### 面板线 0.4.4

- 面板状态持久化到 `sessionStorage`：切到其他页面再回来，地址、目录树、勾选、
  预览、Skill 名/输出目录、上次生成结果都保留，不再回到空白输入页
- 正在生成中离开页面的任务不会被恢复（轮询无法续接），但 host 端仍会完成写文件

### 面板线 0.4.5

- 支持需要登录的文档站：面板底部新增「Cookie」输入框（password 型，不明文显示），
  工具参数 `headers`，CLI `--header`。支持直接粘贴 Cookie 值，或每行一个 `Header: value`
  （如 `Authorization: Bearer ...`）。取 Cookie 方法：浏览器登录后 F12 → Network →
  任意请求 → 复制 Cookie 值
- 登录墙识别：很多站未登录时返回 200 但正文只有一句 JS 跳转到登录页，现在会明确报
  `login required`，而不是抓出一堆空页；401/403 也会标注 needs login
- 404 等非 HTML 响应不再误判为正常页面

### 面板线 0.4.6

- 登录引导：检测到登录墙时不再报错，改为弹出引导卡片——「在浏览器中打开登录页」
  （自动解析登录页地址并用系统浏览器打开）→ 复制 Cookie → 「测试并继续」
- 「测试并继续」用填好的 Cookie 先探测一次目标页：可访问就直接生成目录树，否则提示
  Cookie 未生效/已过期（含具体错误）
- 登录检测增强：除 JS 跳转外，整页为登录表单（含 `type=password`）也识别；
  401/403 标注为登录问题；`planDocs` 对 seed 命中登录墙返回结构化 `LOGIN_REQUIRED`
  和 `loginUrl`
- 新增 `POST /api/docs-to-skill/test-login`、`POST /api/docs-to-skill/open-login` 接口

## 0.4.8

- 预览显示章节图片：`![图](xxx.png)` 相对路径按所在 `.md` 位置解析，经
  `GET /api/docs-to-skill/asset` 代理并附带 Cookie 加载（面板 img 请求没有
  内网会话，必须由 host 代取）；无 baseUrl 时图片保持链接文本
- 修复「在浏览器中打开登录页」在 Windows 上打开了资源管理器的问题：
  改用 `cmd /c start`（explorer.exe 对 URL 行为不可靠）

## 0.4.9

- 修复面板白屏：0.4.8 合并时预览图片引用了错误的变量名 `cookie`（该状态在
  当前实现里叫 `headers`），恢复过预览状态的客户端渲染必崩；已修正
- 面板增加错误边界：渲染出错时显示具体堆栈和「清空面板状态并重载」按钮，
  不再白屏

## 0.4.10

- 预览支持章节内嵌的原始 HTML：amWiki 的 `.md` 常用 `<a href=...>` 做站内
  交叉引用、`<img src=...>` 插图，此前被转义成裸 URL 长文本；现于转义前
  统一转成 Markdown 链接/图片语法——引用变成可点击链接（浏览器里打开手册
  对应页），插图走带 Cookie 的图片代理正常显示。转义仍在之后进行，无注入风险
