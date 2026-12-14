# 实现细节与取舍

写这个插件时踩过/绕开的点，改代码前先看这一页。

## 状态在哪、会不会写坏会话日志

全部在宿主进程内存里：`Map<sessionId, {on, interval, turn, firedTurn, lastRefinedTurn, skills[]}>`（`index.js` 顶部 `states`）。

刻意**不**往会话日志里写自定义事件：DSH 对「会话日志只增不减、事件类型固定」有硬要求，新增事件类型要标 `experimental` 且所有消费方都得能忽略；为了一个开关不值得。代价是重启后状态丢失——可以接受，因为客户端每次挂载都会先问一次宿主（见下），两边不会不一致。

也因此没有用 `session.snapshotEvents()` 之类的同步日志读接口（已被标为「新代码禁止调用」）。

## 为什么用 followup 而不是 steer

`agent/turn-stopping` 是「模型这一轮该说的都说完、即将提交收尾」的最后一个 awaited 钩子，手上能拿到 `payload.turn`。
要再起一轮，有两条路：

- `agent.steer(msg)`：把消息插进**当前**轮的下一步。文档允许，但在收尾边界上插步容易和目标轮的语义打架。
- `agent.followup(msg)`：排到**下一轮**，由驱动器开新轮。目标轮已经提交完，不会和收尾逻辑竞争。

选了 `followup`。`/skill-tune` 命名的轮次语义因此是：第 N 轮收尾 → 第 N+1 轮做检查 → 检查轮的 turn-stopping 不会命中 `turn % interval`（因为它是 N+1），不会自激。

`interval=1` 会破坏上面这条推理（检查轮自己的轮次也满足整除），所以下限卡在 2。

## 轮次语义

`payload.turn` 是整轮号，从 1 开始，包含用户每一轮追问。**从开启那一轮起算**，所以 state 里存 `armedTurn`：

```js
const since = turn - state.armedTurn
since > 0 && since % state.interval === 0 && state.firedTurn !== turn
```

- `arm()` 只在 off→on 时记 `armedTurn = state.turn`（已开启时重复 `on` 不会改期）。
- 改 `interval` 时若已开启，`armedTurn` 重置为当前轮：节奏从「现在」重新数，不保留旧相位。
- `nextCheckpoint()` 用同一套算术反推下一轮，保证 `/skill-tune status` 说的话和真正触发一致。
- `firedTurn` 防止同一轮触发两次（turn-stopping 可能被重入/重放）。

## 检查点指令长什么样

`checkpointPrompt()`：五步——定位 `SKILL.md` → 对比上次检查以来的新要求 → 没有新要求就明确说「跳过、不动文件」（并说明这是正常结果，防止模型为了完成任务编改动）→ 有就原地改，保留结构、冲突以最新要求为准、不新建 skill → 1-2 句汇报。

会话语言不是中文时让模型用会话语言回答。

## 技能路径怎么来的

监听 `session/event` 的 `tool/call`：`data.arguments` 是模型写下的**原始 JSON 字符串**，直接正则捞 `"…SKILL.md"` 片段再 `JSON.parse` 还原转义，去重、最多记 8 个。

不做 glob 猜路径：模型自己写过的路径最准。一个都没记到时，指令里让模型在会话里自己找。

## 客户端 ↔ 宿主的协议

客户端不直接调业务 Service，而是复用**命令通道**（`ctx.remote.commands.execute(sessionId, line, [])`）：

- 好处：`/skill-tune` 对用户可用、对客户端可用，同一份逻辑；`command/run`、`command/done` 事件本来就是给日志用的非 surface 记录，不会污染对话。
- 回显里除了人话，还带一行机器标签：

```
已开启 · 每 10 轮检查一次 · 下次检查在第 20 轮
[skill-tune:on:10]
```

客户端用 `/\[skill-tune:(on|off):(\d+)\]/` 解析。**改回显格式时保留这个标签，否则胶囊按钮读不到状态。**

按钮挂 `conversation.input.left`（"composer tool row 左侧的紧凑控件"），`order: 30`，按会话注入 `tuneStatus`/`tuneToggle` 两个函数。

## 已知未做的

- 没做「立即检查一次」按钮/子命令（想加就是 `/skill-tune now`，直接 followup 一次即可）。
- 没做跨会话共享、没做持久化。
- 检查轮现在无条件排，模型自己判断有没有新要求——比宿主侧做 diff 更省，也更不容易误判。
