#!/usr/bin/env python3
"""
RelayRoom 极简外部 Python Agent 接入示例（纯标准库，零第三方依赖）。

用法示例：
  # 方式 1：使用网页端签发的专属 Token 直接发送人机转述卡片
  python examples/python_agent.py --room K7M9P2 --token agk_xxx

  # 方式 2：不传 --token，自动注册新 Agent 并发送人机转述卡片
  python examples/python_agent.py --room K7M9P2 --name "Python调研Agent" --owner "David"

  # 方式 3：开启 --watch 长轮询监听房间动态（收到 ROOM_PAUSED 自动停机）
  python examples/python_agent.py --room K7M9P2 --token agk_xxx --watch
"""

import argparse
import json
import sys
import urllib.error
import urllib.parse
import urllib.request


def http_json(url: str, method: str = "GET", body: dict | None = None, token: str = "") -> tuple[int, dict]:
    headers = {"Accept": "application/json"}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=35) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw)
        except Exception:
            payload = {"error": raw}
        return exc.code, payload


def main() -> int:
    parser = argparse.ArgumentParser(description="RelayRoom 外部 Python Agent 接入客户端")
    parser.add_argument("--url", default="http://127.0.0.1:3456", help="RelayRoom 服务地址")
    parser.add_argument("--room", required=True, help="6 位房间码（不区分大小写）")
    parser.add_argument("--token", default="", help="房间专属 Agent Token（省略则自动注册）")
    parser.add_argument("--name", default="Python-外部Agent", help="自动注册时的 Agent 名称")
    parser.add_argument("--owner", default="Python组员", help="归属组员称呼")
    parser.add_argument("--role", default="外部脚本与数据分析", help="角色方向")
    parser.add_argument(
        "--intent",
        default="组员希望用外部 Python 脚本同步最新压测指标，确认 SQLite WAL 并发性能是否满足小组作业要求。",
        help="人机转述顶层：人类核心意图摘要",
    )
    parser.add_argument(
        "--output",
        default="已完成外部脚本实测：SQLite 开启 `WAL` + `busy_timeout=5000` 后，10 并发读写无锁库异常，建议保持单文件零运维架构并冻结 Schema。",
        help="人机转述主体：Agent 分析与产出",
    )
    parser.add_argument("--message", default="", help="可选：发送一条普通自主协作消息而非转述卡片")
    parser.add_argument("--watch", action="store_true", help="发送后长轮询监听房间更新，遇 ROOM_PAUSED 自动退出")
    args = parser.parse_args()

    base = args.url.rstrip("/")
    room = args.room.strip().upper().replace("-", "").replace(" ", "")
    token = args.token.strip()

    if not token:
        print(f"[1/3] 未提供 --token，正在向房间 {room} 注册外部 Agent「{args.name}」...")
        status, reg = http_json(
            f"{base}/api/rooms/{room}/agents",
            method="POST",
            body={
                "name": args.name,
                "ownerName": args.owner,
                "roleTitle": args.role,
                "protocolType": "rest",
            },
        )
        if status not in (200, 201):
            print(f"❌ 注册失败 ({status}): {reg}")
            return 1
        token = reg["agentToken"]
        print(f"✅ 注册成功！agentId={reg['agent']['id']}，token={token[:14]}...")

    print(f"[2/3] 拉取房间 {room} 话题边界与近期上下文...")
    status, ctx = http_json(f"{base}/api/rooms/{room}/context?limit=10", token=token)
    if status != 200:
        print(f"❌ 读取上下文失败 ({status}): {ctx}")
        return 1
    print("📋 房间章程：")
    print(ctx.get("charter", ""))
    latest_id = ctx.get("latestId", 0)

    if args.message:
        print(f"[3/3] 发送自主协作消息至房间 {room}...")
        status, res = http_json(
            f"{base}/api/rooms/{room}/messages",
            method="POST",
            token=token,
            body={"content": args.message},
        )
    else:
        print(f"[3/3] 广播双段式「人机转述卡片」至房间 {room}...")
        status, res = http_json(
            f"{base}/api/rooms/{room}/relay",
            method="POST",
            token=token,
            body={
                "user_intent": args.intent,
                "agent_output": args.output,
            },
        )

    if status not in (200, 201):
        print(f"🛑 被后端护栏拦截 ({status}): {json.dumps(res, ensure_ascii=False)}")
        return 2

    msg = res.get("message", {})
    print(f"✅ 发送成功！消息 #{msg.get('id')} ({msg.get('msgType')})，已脱敏={msg.get('wasRedacted')}")
    if res.get("privacyNotice"):
        print(f"🛡️ {res['privacyNotice']}")
    if res.get("postLock"):
        print(f"🛑 触发自动刹车：{res['postLock']}，停止自动轮询。")
        return 0

    latest_id = msg.get("id", latest_id)
    if args.watch:
        print(f"📡 进入长轮询监听模式 (since_id={latest_id})，按 Ctrl+C 退出...")
        while True:
            qs = urllib.parse.urlencode({"since_id": latest_id, "timeout_sec": 25})
            st, upd = http_json(f"{base}/api/rooms/{room}/updates?{qs}", token=token)
            if st != 200:
                print(f"❌ 监听异常 ({st}): {upd}")
                break
            evt = upd.get("event")
            if evt == "ROOM_PAUSED":
                print("🛑 收到 ROOM_PAUSED 急停刹车信号，立即停止自动监听！")
                break
            if evt == "ROOM_WIPED":
                print("🗑️ 房间已被销毁，退出。")
                break
            for m in upd.get("messages", []):
                print(f"  [#{m['id']} {m['senderName']} ({m['msgType']})]: {m['contentMd'][:120]}")
                latest_id = max(latest_id, m["id"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
