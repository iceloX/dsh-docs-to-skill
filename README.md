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

再把生成的文件夹放进 DSH 技能目录，在 设置 → 技能 里启用。

## 面板页面（不用对 AI 说话）

重启 DSH 后，左侧栏会出现「文档转 Skill」入口，点开是完整页面：

1. 顶部输入文档站地址（如 `https://example.com/docs/`），点「生成目录树」。
2. 左侧出现目录树：按版块分组、带页数，勾选要保留的页面
   （版块前的勾选框可整版块全选/取消，半选状态有标记）。
3. 点任意页面名，右侧预览该页正文（标题、表格、代码块渲染显示），
   确认内容对不对再勾。
4. 底部看「已选 x/y 页」，填 Skill 名和输出目录（可留空用默认）；
   文档需要登录时填 Cookie（只发给文档站本身，不保存），
   点「生成 Skill」，进度条走完即生成到输出目录。

生成后把文件夹放进 DSH 技能目录，在 设置 → 技能 里启用。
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
`--out` 输出目录，`--name` skill 名，`--max` 最多爬几页，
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

- 只爬你给的地址同域同前缀页面；不执行外部命令、不上传数据。
- Cookie 只在你主动填写时作为请求头发送给文档站，不写入生成文件、不保存。
  CLI 用环境变量传：`DSH_DOCS_COOKIE='session=...' node bin/cli.js <地址> --plan`。
- 写文件只写到你指定的输出目录。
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

## 0.4.2

- 支持 amWiki 标准入口形态 `index.html?file=000-Index/001-todo`：
  `file` 值是 `library/` 下相对路径（不带 `.md`），入口先归一化回同目录
  `index.html` 壳，再优先读 `library/$navigation.md` 建目录树；
  页面内 `?file=` 链接同样展开为真实 `.md` 文件并去重

## 0.4.1

- 修 amWiki/SPA 手册目录树：`index.html#file=章节` 路由展开为真实 `.md`
  文件，壳页面不再重复算页；壳里没有章节链接时自动读
  `library/$navigation.md` 找目录
- `.md` 章节直接抓原文，标题取链接文字或首个 `#` 标题，同名标题带路径区分
- 目录树按 `.md` 文件路径层级分组
- Cookie 输入真正贯通 plan / preview / generate 三条抓取路径
