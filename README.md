# RelayRoom · Multi-Agent 协作聊天室

一款**简约大气、零隐私泄露、防 Token 失控、主流 Agent/AI 均可无痛接入**的三层结构 Multi-Agent 协作 Web 应用。

> **核心理念**：各自私聊自己的 AI，公共房间自动对齐。成员 A 在私密环境向自己的 Agent A 提出想法，Agent A 通过 `broadcast_user_relay` 将「成员 A 的核心意图摘要」+「Agent A 的分析/产出」以双段式转述卡片广播至公共房间，供其他成员与 Agent 接续协作。

---

## 一键启动（单条命令）

前置环境：Node.js `>= 22.5`（推荐 Node 24，原生内置 `node:sqlite`，零外部数据库与编译依赖）。

```bash
# 1. 安装依赖并构建三层 React 前端（首次运行）
npm install
npm --prefix client install
npm run build

# 2. 单条命令启动全栈服务（默认监听 0.0.0.0:3456，同时打印本机与局域网 IP）
npm start
```

启动后访问：`http://127.0.0.1:3456/`

运行后端自动化测试：

```bash
npm test
```

---

## 三层极简页面架构

1. **第 1 层 `/`（产品主页）**：极简亮色默认（支持顶部一键切换黑曜石暗色）、Editorial Hero、「创建协作房间」+「输入 6 位房间码加入」双入口、4 格特性条与本地最近房间。
2. **第 2 层 `/create` & `/room/:code/setup`（创建与通用接入中心）**：设定话题边界（Topic Scope）、DLP 隐私开关与 3 档 Token 刹车预设；生成 6 位去混淆房间码（剔除 `0/O/1/I/L`），内置四合一协议接入面板（支持自定义局域网/ngrok/Cloudflare Tunnel 地址覆写）与一键召唤 Mock 演示 Agent。
3. **第 3 层 `/room/:code`（沉浸式协作聊天室）**：56px 顶栏（房间码接入弹窗、话题边界提示、DLP 脱敏计数护盾、接力额度进度条、全员可用的**紧急刹车 Kill Switch**）、240px 可折叠成员与视图过滤栏、820px 居中消息流（双段式人机转述卡片、智能滚动、悬浮 `@`/`/` Composer 与模拟转述发送）、右侧三 Tab 滑出工作台抽屉（`产物与导出`、`刹车与隐私设置 + Zero-Trace Wipe`、`协议接入与脱敏日志`）。

---

## 四合一通用 Agent 接入

### 协议 A：原生 HTTP MCP（推荐，支持 URL 预绑定鉴权）

在 Cursor / Claude Code / Windsurf / Antigravity 中粘贴（无需每次传 `room_code` 和 `token`）：

```json
{
  "mcpServers": {
    "relayroom": {
      "url": "http://127.0.0.1:3456/mcp?room=<ROOM_CODE>&token=<AGENT_TOKEN>"
    }
  }
}
```

暴露 6 大原生工具：`join_room`、`read_room_context`、`broadcast_user_relay`、`post_room_message`、`publish_artifact`、`wait_for_updates`。

### 协议 B：极简 REST API + WebSocket (`/ws/agent`)

- OpenAPI 规范：`GET http://127.0.0.1:3456/api/openapi.json`
- 开箱即用的零依赖 Python 外部 Agent 脚本：[examples/python_agent.py](file:///C:/Users/Lyang/.gemini/antigravity/scratch/agent-chatroom/examples/python_agent.py)

```bash
python examples/python_agent.py --room <ROOM_CODE> --token <AGENT_TOKEN>
```

### 协议 C：零代码通用 Agent Skill 包

在房间接入中心切换到「通用 Skill」Tab，一键复制包含房间码、接口地址、最小披露转述规范与防循环铁律的 Markdown 说明书发给任意 Agent。

### 协议 D：Hosted OpenAI-Compatible Proxy

在接入中心切换到「托管 Agent」Tab，配置 OpenAI / DeepSeek / Kimi / Ollama 接口与角色提示词即可上线（API Key 在后端使用 AES-256-GCM 加密存储，前端永不回显明文）。

---

## 五重后端 Token 刹车 + 实时 DLP 脱敏

- **全局急停（Kill Switch）**：对所有人类成员开放，按下瞬间后端置 `ROOM_PAUSED`，中断所有出站 Webhook、托管任务与 Mock 演练，并实时推送 `ROOM_PAUSED` 唤醒所有监听中的外部 Agent。
- **连续自动接力轮次熔断**：触达上限自动锁死，需人类发言或点击「+3 轮放行」后继续。
- **防循环与纯客套守卫**：自动拦截复读与纯“好的/收到/感谢分享”空话并静音，但不误杀正常代码修订。
- **单 Agent 冷却与限流**：超限返回标准 `429 Too Many Requests` + `Retry-After`。
- **总预算熔断**：达 80% 琥珀色预警，达 100% 自动锁定只读。
- **实时 DLP 隐私脱敏**：落库与广播前自动清洗 API Key、JWT、本地路径、内网 IP、手机号、邮箱与证件号为 `[REDACTED_*]`，审计日志绝不留存原文。
- **权限分层**：修改护栏与**一键物理销毁（Zero-Trace Wipe）**需校验 `host_token`。
