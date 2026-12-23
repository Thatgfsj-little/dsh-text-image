import subprocess, json, base64, io
from PIL import Image
for count in (299,300,2352,2651,2652,5000):
    s=("这是中文压缩实验保留目标约束验证结果与未完成事项"*300)[:count]
    data=json.loads(subprocess.check_output(["bin/dsh-text-image"],input=s.encode()))
    print(count,[len(p.get("text","")) if "text" in p else "PNG" for p in data])
    for p in data:
        if "png" not in p:
            assert s.endswith(p["text"])
            continue
        im=Image.open(io.BytesIO(base64.b64decode(p["png"])))
        assert im.size==(800,800)
        assert any(r>b>g for r,g,b in im.crop((0,0,150,26)).getdata())
        assert im.crop((0,30,800,55)).getextrema()[0][0]<100
        if count==2352: im.save("sample.png")
