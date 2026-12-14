# dsh-skill-autotune · 技能续调

> 一个 DeepSeek Harness 插件：在一个会话里打开它，此后**每 10 轮对话**，它自动把你这段时间提的
> 新要求回写进那个会话里创建的 skill；没有新要求就跳过，一个字都不改。

[![repo](https://img.shields.io/badge/github-Xiaoyangtai%2Fdsh--skill--autotune-181717?logo=github&logoColor=white)](https://github.com/Xiaoyangtai/dsh-skill-autotune) ![status](https://img.shields.io/badge/DSH-plugin-0.1.0-7c5cff) ![license](https://img.shields.io/badge/license-MIT-3aa0ff)

## 它解决什么问题

skill 是「一次性写好的说明书」。写完之后你继续提要求、纠正语气、补边界——skill 不会自己跟上，
下次开新会话它还是老样子；而手工维护又没人记得住「这条要求应该回写到哪一段」。

这个插件把「回写」变成会话里的一个节拍器：打开开关，之后每 N 轮（默认 10）模型自己停下来看一眼
——这段时间有新要求吗？有就原地改，没有就明确说「跳过」。判断和修改都在模型侧完成，插件只管
**什么时候提醒它看一眼**。

## 怎么装

插件是一个普通目录，靠 DSH 的插件管理登记进 profile：

```text
plugin_manager install_bundle /absolute/path/to/dsh-skill-autotune
```

装完重启 DSH（插件在启动时装配）。手工装也可以：把目录 symlink 进
`<profile>/node_modules/@local/dsh-skill-autotune`，并在 `<profile>/package.json` 的
`dsh.profile.bundles` 里加上 `@local/dsh-skill-autotune`。

### 别人怎么装（从 GitHub）

这个插件没有发到 npm，也不在插件市场里，所以别人看到这个仓库后的安装方式是**先拿目录、再登记**：

```bash
git clone https://github.com/Xiaoyangtai/dsh-skill-autotune.git
```

然后在自己 DSH 的会话里说一句：

> 把 `/path/to/dsh-skill-autotune` 用 plugin_manager install_bundle 装上

或者等价地执行 `plugin_manager install_bundle /path/to/dsh-skill-autotune`，重启 DSH 即可。整个插件
**零运行时依赖**（客户端侧只用宿主注入的 react），克隆下来就是全部。

两点如实说明：仓库里的代码是公开可下载的（clone / Download ZIP 都行），但「下载」不等于「自动装进
DSH」——登记进 profile 的那一步必须由插件的使用者在自己的 DSH 里完成；另外它只在
**DSH 0.2.2-rc.5 / macOS** 上验证过，客户端槽位 id 和宿主事件名都与 DSH 版本耦合，换版本可能需要小改。

## 打开 / 关闭

按会话隔离，默认关闭。两种入口：

1. 对话输入框左侧的胶囊「技能续调」，点一下开、再点一下关；
2. 命令 `/skill-tune`。

| 命令 | 作用 |
| --- | --- |
| `/skill-tune` | 看状态：开没开、每几轮、下次第几轮、记住了几个技能文件 |
| `/skill-tune on` / `off` / `toggle` | 开、关、切换 |
| `/skill-tune interval 20` | 改成每 20 轮（2–100） |
| `/skill-tune help` | 帮助 |

## 时间线（默认 10 轮）

**从你打开开关的那一轮起算**，不是按绝对轮次：第 3 轮打开 → 第 13、23、33… 轮检查。

```
第 1 轮   你：按这个要求写个 skill        → 它写了 skills/foo/SKILL.md（插件记下这个路径）
第 3 轮   你：语气再硬一点、结论先行      → 它照做，但不会主动改 skill
第 4 轮   你：点开「技能续调」            → 从第 4 轮起算，下次是第 14 轮
...
第 14 轮  你发完这条消息、它答完         → 插件自动排一轮检查
          ├ 有新要求 → 直接编辑 SKILL.md，2 句话汇报改了什么
          └ 没有新要求 → 回「无新增要求，本轮跳过优化」，不动文件
第 24 轮  同上，以上次检查为基准继续累积
```

「新要求」的判定在模型侧完成：对比上次检查以来的对话，只统计现有 skill **还没写到**的要求；
冲突时以你最新的说法为准。中途改 `/skill-tune interval N` 会从当前轮重新起算。

## 实现要点

想理解代码先看 [docs/DETAIL.md](docs/DETAIL.md)，那里记了每个取舍的理由。三个关键点：

- **触发点在 `agent/turn-stopping`**：一轮「模型该说的都说完、即将收尾」的最后一个 awaitable 钩子，
  手上就有 `payload.turn`；命中轮次就 `agent.followup()` 排下一轮，不和收尾逻辑抢。
- **检查轮不是新机制**：它只是一条普通用户消息，内容是五步指令（定位 → 只挑新的 → 没有就跳过 →
  有就原地改 → 汇报）。所以没有新工具、新事件类型、新的模型能力假设。
- **客户端只有一个胶囊**：状态在宿主内存，客户端通过 `/skill-tune` 命令通道读（回显里带一行
  `[skill-tune:on:10]` 机器标签），不碰会话日志、不注入自定义事件。

## 边界

- **状态在内存里**：DSH 重启后所有会话回到「关闭」，重新点一下即可。
- **按整轮计数**：每一轮（含你的追问轮、插件的检查轮）都算 1。
- 检查轮会在对话里出现一条「技能续调 · 自动检查点」的消息，那是插件排的。
- 间隔最小 2 轮：设成 1 会让检查轮自己无限触发下一轮。
- 只认本会话里写入过的 `SKILL.md`（最多记 8 个）；一个都没有时，模型会自己找，找不到会说出来而不是乱改。

## 文件

```
index.js            宿主一半：/skill-tune 命令、轮次计数、检查点排期、技能路径追踪
client.js           客户端一半：输入框左侧的胶囊开关（classic script + ModuleLoader 工厂）
cordis.patch.yml    把插件登记进 profile
locale/{zh,en}.json 插件卡片文案
test/selftest.mjs        宿主逻辑自测（29 项，不需要 DSH 运行中）
test/client-selftest.mjs 客户端契约自测（16 项：槽注册、命令回显解析、错误回抛）
docs/DETAIL.md      设计取舍、踩过的坑
```

## 自测

```bash
node test/selftest.mjs && node test/client-selftest.mjs
```

只需要 Node（两个脚本都用 `new Function` / 直接 import，不依赖 DSH 运行时）。

## 许可

MIT，见 [LICENSE](LICENSE)。
