# DSH 中文图文压缩 0.1.0

目标 DSH 0.3.0–0.4.0（含预发布）。只在支持图片的路径替换摘要指令和请求中的摘要正文；不替换 DSH 的触发、预算、历史裁剪和持久化机制。无需手动调用工具。

## 安装及实验

使用与 DSH 匹配的 Node、Rust 1.85+ 和中文字体（推荐 Noto Sans CJK）。在目标平台构建；Windows 生成 exe。随包二进制只适用于构建平台。

```sh
npm install --ignore-scripts
npm run build
npm test
cargo test --locked
dsh plugin --profile web add .
```

重启目标宿主。若未找到可用字体，设置 DSH_IMAGE_FONT 指向中文字体文件。可独立使用：

```sh
bin/dsh-text-image pages < input.txt
```

输出目录必须不存在。不传目录则输出 JSON。另有 text_to_image 工具，仅用于手动转换，不用于自动压缩。最多 256 KiB、32 页。开发目录下 python3 experiment.py 使用 Pillow 检查 PNG 和边界。

## 行为和限制

- 摘要模型明确声明 image 才替换为中文压缩指令；对话模型也要明确支持图片才转图。若单独配置摘要模型，两次判定各自独立。
- 原文持久化，切换纯文字模型、能力未知、字体缺字、附件失败时发送文本。不能探测供应商虚报的视觉能力。
- 800×800，字号 14px，行距按 18px 行高，左上角紫红页码。每汉字估 1.3 token，尾页低于 300 汉字或 384 估算 token 保留文本。空白、拉丁字母和标点不计入汉字。
- 使用 LlmRuntime 内部 adapterStream 方法，注销时恢复。升级需回归；缺失时不挂载。会话预算仍按文本，图文识别有误读风险。单图 384 token 是假设，非供应商计费承诺。

## 验证范围

Linux 构建后运行 `bash matrix.sh`。逐版安装 0.3.0-alpha.1、0.3.0-rc.1 至 rc.5、0.4.0-alpha.1。7 个版本均通过，每版 12 次流请求，生成 3 张 PNG。真实 Cordis 和 LlmRuntime，模拟模型、内存附件、按官方结构构造检查点。未验证正式版、真实模型识别或计费。

本地 Tesseract.js 简体中文识别，重复中文句和中英混排各一页，裁掉页码并去除空白，按编辑距离计算字符错误率。原尺寸为 1335/1935、557/1298；仅识别前 Lanczos 放大三倍为 94/1935、66/1298。插件不放大图片。请从原文复核路径、命令和数值。

许可：MIT。
