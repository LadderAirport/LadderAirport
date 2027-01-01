# Ladder Airport 前端设计规范

整个前端只使用一套组件库：**HeroUI v3**（`@heroui/react`，样式来自 `@heroui/styles`，默认主题）。
图标只使用 HeroUI 文档配套的 **`@gravity-ui/icons`**。

目标：让界面本身说明功能——状态用颜色和图标，操作用按钮和菜单，数量用数字和进度条；
说明性的段落文字尽量不写。

## 1. 硬性规则（`npm test` 会检查）

- 组件只从 `@heroui/react` 引入。不要自己写按钮、输入框、开关、弹窗、下拉、提示、表格等组件的样式，
  也不要引入 Radix、shadcn、lucide 或其他 UI/图标库。
- 页面代码里不出现原生 `<button>`、`<input>`、`<select>`、`<textarea>`、`<table>`。
  用 `Button`、`TextField`+`Input`、`Select`、`TextArea`、`Table`。
- 不修改 HeroUI 组件的外观（不要在 `className` 里改颜色、圆角、阴影、边框来"重新设计"组件）。
  `className` 只用于布局：宽度、间距、网格、对齐、截断、等宽字体、`text-muted` 这类语义色。
- 颜色只用 HeroUI 语义 token：`text-muted`、`text-foreground`、`text-success|warning|danger|accent`、
  `bg-surface`、`bg-background`、`border-separator`。不写十六进制色值，不用 Tailwind 调色板（`zinc-500` 等）。

用法以本地文档为准：`node_modules/@heroui/react/docs/llms.txt` 和 `docs/components/<name>.md`。
v3 是组合式 API（`Card.Header`、`Modal.Dialog`……），没有 Provider，不要套用 v2 的写法。

## 2. 应用内共享组合（`src/components/`）

都由 HeroUI 组件拼成，只做组合，不带自定义视觉：

| 名称 | 用途 |
|---|---|
| `PageHeader` | 页面标题 + 右侧操作按钮 |
| `IconAction` | 纯图标按钮，名称放在 `Tooltip` 和 `aria-label` |
| `CopyField` | 只读的机器值（URL、令牌、命令）+ 复制按钮 |
| `LoadError` | 加载失败的 `Alert` + 重试 |
| `StatusChip` | 状态词 + 圆点，颜色 `success / warning / danger / default` |
| `confirm()` | `await confirm({ title, body?, action, danger? })`，基于 `AlertDialog` |
| `errorText` / `relativeTime` / `formatRate` | 文本工具 |
| `lib/status.ts` | `nodeTone`、`taskTone` 状态→颜色 |
| `lib/nodeDisplay.ts` | `formatBytes`、`statusLabel`、版本比较等 |

通知用 HeroUI 的 `toast`：`toast.success('已保存')`、`toast.danger(errorText(err, '保存失败'))`。
`<Toast.Provider>` 和 `<ConfirmHost>` 已在 `App.tsx` 挂载。

## 3. 页面结构

```
PageHeader（标题 ····· 次要操作  主操作）
[LoadError]
[Tabs 分区（需要时）]
主体：Table（对象列表） 或 Card 网格（少量、信息量大的对象）
Modal：新建 / 编辑          Drawer(placement="right")：查看单个对象的详情
```

- **列表**：对象多、字段规整 → `Table`，行尾放 1 个最常用的操作（`IconAction`）+ `Dropdown` 的"更多"菜单（`Ellipsis` 图标）。
  对象少且每个都有较多状态（订阅、外部源、代理链） → `Card` 网格。
- **空状态**：`Table.Body renderEmptyState` 或 `EmptyState`：图标 + 一句话 + 一个创建按钮。不要写解释段落。
- **加载**：`Skeleton` 或 `Spinner`，不要写"正在加载…"之类的句子。
- **新建/编辑**：`Modal`（受控：`Modal.Backdrop isOpen onOpenChange`）。表单字段用 `TextField`/`Select`/`Switch`/`NumberField` 等，
  校验错误用 `FieldError`。保存中 `Button isPending`。
- **危险操作**：先 `confirm({ danger: true })`，按钮 `variant="danger"`。
- **按钮层级**：每个区域最多 1 个 `primary`；其他用 `secondary`/`tertiary`/`ghost`；取消用 `tertiary`。

## 4. 用界面表达，而不是用文字解释

| 想表达 | 用 |
|---|---|
| 状态（在线、启用、失败） | `StatusChip`，或 `Switch` 本身 |
| 比例/用量（流量、CPU、磁盘） | `Meter` / `ProgressBar` |
| 数量 | 数字，或 `Chip size="sm"` |
| 分类（协议、模式） | `Chip variant="soft"` |
| 2–5 个互斥选项 | `ToggleButtonGroup` 或 `Tabs`，不要用下拉 |
| 多选集合 | `CheckboxGroup` 或 `TagGroup selectionMode="multiple"` |
| 罕见但必要的说明 | 字段的 `Description`（一句话以内），或 `Tooltip` |
| 次要/高级设置 | `Disclosure` 折叠 |
| 时间 | `relativeTime()`，精确时间放 `title` 或 `Tooltip` |

不要写：页面副标题、卡片下的解释段落、"点击右上角按钮……"式的引导语、每个字段都带一句描述。

## 5. 文案

- 简体中文，短、直接、主动语态。按钮写动作："保存"、"删除节点"、"接入节点"，不要写"提交"、"确认操作"。
- 同一个动作全程同名：按钮"重置链接" → 提示"链接已重置"。
- 错误要说清是什么失败、怎么办；不道歉，不含糊。
- 技术名词保持原样：sing-box、Clash、FRP、ACME、mTLS。

## 6. 其他

- 主题用 HeroUI `useTheme`（存储键 `heroui-theme`），不要自己操作 `dark` class。
- 路由链接：HeroUI 的 `Link`、`Table.Row` 支持 `href`，已通过 React Aria `RouterProvider` 接入 react-router。
- 数据请求全部走 `src/api/client.ts`，不要在页面里手写 `fetch`。
