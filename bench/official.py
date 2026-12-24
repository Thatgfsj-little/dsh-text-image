import json, subprocess, time, sys, getpass, http.client, random, os
from pathlib import Path
exe = Path(__file__).resolve().parents[1] / "bin/dsh-text-image"
live = sys.argv[1:] == ["--live"]
rng = random.Random(2401)
cases = []
for n in (18, 26, 40):
    rows=[]; expected=[]
    for i in range(1,n+1):
        fields=[str(rng.randrange(100000,999999)), rng.choice(["取消","延期","完成","暂停"]), f"lib/m{rng.randrange(1000,9999)}.rs"]
        rows.append(f"第{i:02}项：审查编号{fields[0]}，决策{fields[1]}，路径{fields[2]}，注意核实构建记录。")
        if i in (1,n//2,n): expected.append(fields)
    body=chr(10).join(rows)
    parts=json.loads(subprocess.check_output([exe],input=body.encode()))
    assert len(parts)==1 and "png" in parts[0], (n,len(parts))
    if not live: print(json.dumps(dict(entries=n,chars=len(body),pages=len(parts),expected=expected),ensure_ascii=False))
    q=f"提取第01、{n//2:02}、{n:02}项，依次给出编号、决策、路径，全部用字符串。仅返回 JSON 对象，rows 为三行三列二维数组。"
    for mode in ("text","auto","low","high"):
        item={"type":"text","text":body} if mode=="text" else {"type":"image_url","image_url":{"url":"data:image/png;base64,"+parts[0]["png"],"detail":mode}}
        cases.append((n,mode,expected,[{"type":"text","text":q},item]))
assert len(cases)==12
if not live: sys.exit()
key=os.getenv("DEEPSEEK_API_KEY") or getpass.getpass("官方临时 Key（不回显）：")
cost=0
for n,mode,expected,content in cases:
    # 单次按 1M 上下文、256 输出和高峰费率保守预留。
    if cost+2.2>5: break
    payload=dict(model="deepseek-flash",thinking={"type":"disabled"},temperature=0,max_tokens=256,response_format={"type":"json_object"},messages=[dict(role="user",content=content)])
    conn=http.client.HTTPSConnection("api.deepseek.com",timeout=45)
    start=time.monotonic()
    conn.request("POST","/chat/completions",json.dumps(payload),{"Content-Type":"application/json","Authorization":"Bearer "+key.strip()})
    response=conn.getresponse()
    if response.status!=200: sys.exit(f"HTTP {response.status}，停止，不重试")
    result=json.load(response); conn.close()
    usage=result["usage"]; p=usage["prompt_tokens"]; c=usage["completion_tokens"]
    cost+=(2*p+8*c)/1e6
    try: rows=json.loads(result["choices"][0]["message"]["content"])["rows"]
    except (ValueError,KeyError,TypeError): rows=[]
    score=sum(a==b for x,y in zip(expected,rows) if isinstance(y,list) for a,b in zip(x,y)) if isinstance(rows,list) else 0
    print(n,mode,score,"/9",p,c,round(time.monotonic()-start,2),"秒，累计费用上界（元）",round(cost,6),flush=True)
