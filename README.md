# dsh-docs-to-skill

把文档站提炼成 Agent Skill 的 DeepSeek Harness (DSH) 插件：输入文档站地址，
同域 BFS 爬取（入口是子版块时自动扩到同级版块的共同父路径，如 frame 入口会连 components/guide/faq 一起爬），正文转 Markdown，生成一个 skill 文件夹——
`SKILL.md` 只做索引，`references/` 下每页一个文件，AI 按需读单页，不全量加载。

零依赖，Node >= 22。内网文档站也能爬（在能访问内网的机器上跑）。

## 安装（DSH）

```bash
dsh plugin --profile desktop add github:iceloX/dsh-docs-to-skill
```

重启 DSH 后，对 AI 说「把这个文档站做成 skill：<文档地址>」，它会调用
`docs_to_skill` 工具生成 skill 文件夹；再把生成的文件夹放进 DSH 技能目录，
在 设置 → 技能 里启用。

## 不装插件也能用（CLI）

```bash
git clone https://github.com/iceloX/dsh-docs-to-skill.git
cd dsh-docs-to-skill
node bin/cli.js https://example.com/docs/ --out ./skills --name example-docs --max 200
```

参数：`--out` 输出目录，`--name` skill 名，`--max` 最多爬几页，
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
