"""桌面输入，直连官方；只输出计量和合成题得分。"""
import http.client, json, os, re, secrets, subprocess, sys, time
from pathlib import Path

root = Path(__file__).resolve().parents[1]
seed = secrets.token_hex(5)
def sample(label):
    return chr(10).join(f"第{i:02}项 编号{label}{i:02}，已完成路径检查，保留原配置并等待验证。" for i in range(1, 41))

def picture(body, side):
    raw = subprocess.check_output([root / "bin/dsh-text-image"], input=body.encode(),
        env=dict(os.environ, DSH_TEXT_IMAGE_SIDE=str(side)))
    page, = json.loads(raw)
    return {"type":"image_url", "image_url":{"url":"data:image/png;base64," + page["png"]}}

def text(s):
    return {"type":"text", "text":s}

body = sample("73")
a, b = [picture(body, side) for side in (1176, 840)]
changed = picture(body.replace("7301", "7401"), 1176)
cases = [("text", [text(body)]), ("1176", [a]), ("840", [b]),
         ("append", [a,b]), ("change-first", [changed,b])]
if sys.argv[1:] != ["--live"]:
    sys.exit(0)

def run():
    dialog = subprocess.run(["/usr/bin/zenity", "--password", "--timeout=150",
        "--title=DeepSeek 官方临时 Key · 15 次缓存测试 · 上限 5 元"], capture_output=True)
    if dialog.returncode or not dialog.stdout.strip():
        sys.exit("弹窗取消、超时或不可用，未请求")
    key = dialog.stdout.strip().decode("ascii")
    if not re.fullmatch("sk-[A-Za-z0-9_-]{12,200}", key):
        sys.exit("格式错误，未请求")
    cost = 0
    for name, blocks in cases:
        for i in range(3):
            if cost + 2.2 > 5:
                sys.exit("预算停止")
            prompt = [text(seed + " 只输出首份记录第01、20、40项的四位编号，用逗号分隔。"), *blocks]
            data = dict(model="deepseek-flash", thinking={"type":"disabled"}, max_tokens=32,
                        temperature=0, messages=[dict(role="user", content=prompt)])
            conn = http.client.HTTPSConnection("api.deepseek.com", timeout=12)
            conn.request("POST", "/chat/completions", json.dumps(data),
                         {"Content-Type":"application/json", "Authorization":"Bearer " + key})
            res = conn.getresponse()
            if res.status != 200:
                sys.exit(f"HTTP {res.status} 停止，不重试")
            obj = json.load(res)
            conn.close()
            u = obj["usage"]
            p, h, m, out = [int(u[k]) for k in ("prompt_tokens", "prompt_cache_hit_tokens", "prompt_cache_miss_tokens", "completion_tokens")]
            cost += (p*2 + out*8) / 1e6
            expected = ["7401" if name == "change-first" else "7301", "7320", "7340"]
            ok = re.findall("[0-9]{4}", obj["choices"][0]["message"]["content"]) == expected
            print(name, i+1, p,h,m,out,int(ok),round(cost,6), flush=True)
            if i < 2: time.sleep(3)
try:
    run()
except Exception as e:
    sys.exit(type(e).__name__ + " 停止，不重试")
