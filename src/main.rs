use ab_glyph::{point, Font, FontVec, ScaleFont};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, Read},
    path::PathBuf,
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const LIMIT: u64 = 256 * 1024;
const TOKEN_TENTHS: usize = 13;

fn font() -> Result<FontVec> {
    let paths: Vec<PathBuf> = match env::var_os("DSH_IMAGE_FONT") {
        Some(p) => vec![p.into()],
        None => vec![
            "C:/Windows/Fonts/msyh.ttc",
            "C:/Windows/Fonts/simhei.ttf",
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/STHeiti Light.ttc",
            "/usr/local/share/fonts/microsoft-yahei/msyh.ttf",
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
            "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc",
        ]
        .into_iter()
        .map(PathBuf::from)
        .collect(),
    };
    for path in paths {
        if let Ok(bytes) = fs::read(path) {
            if let Ok(f) = FontVec::try_from_vec(bytes) {
                if ['中', '第', '页'].iter().all(|&c| {
                    let id = f.glyph_id(c);
                    id.0 != 0 && f.outline(id).is_some()
                }) {
                    return Ok(f);
                }
            }
        }
    }
    Err("找不到中文字体，请设置 DSH_IMAGE_FONT 指向中文 TTF、TTC 或 OTF".into())
}
fn han(c: char) -> bool {
    matches!(c as u32,0x3400..=0x4dbf|0x4e00..=0x9fff|0xf900..=0xfaff|0x20000..=0x323af)
}
fn short(s: &str) -> bool {
    let n = s.chars().filter(|&c| han(c)).count();
    n < 300 || n * TOKEN_TENTHS < 3840
}
fn advance(f: &FontVec, c: char) -> usize {
    if c == '\t' {
        return 32;
    }
    let width = f.h_advance_unscaled(f.glyph_id(c)) * 14.0 / f.units_per_em().unwrap_or(1000.);
    (width - 0.01).ceil().max(4.) as usize
}
// 分页只记录原文切片，换行不插入尾文。
fn pages<'a, const SIDE: usize>(s: &'a str, f: &FontVec) -> Result<Vec<&'a str>> {
    let (mut start, mut row, mut x) = (0, 0, 0);
    let mut out = vec![];
    for (i, c) in s.char_indices() {
        let w = advance(f, c);
        if c != '\n' && x + w > SIDE - 16 {
            row += 1;
            x = 0;
        }
        if row == (SIDE - 44) / 18 {
            out.push(&s[start..i]);
            if out.len() >= 32 {
                return Err("超过 32 页".into());
            }
            start = i;
            row = 0;
        }
        if c == '\n' {
            row += 1;
            x = 0
        } else {
            x += w;
        }
    }
    out.push(&s[start..]);
    Ok(out)
}
fn draw<const SIDE: usize>(
    f: &FontVec,
    pixels: &mut [u8],
    s: &str,
    top: usize,
    color: [u8; 3],
) -> Result<()> {
    let scale = 14. * f.height_unscaled() / f.units_per_em().ok_or("字体缺少字高")?;
    let baseline = f.as_scaled(scale).ascent().round().clamp(12., 15.);
    let (mut x, mut y) = (0, top);
    for c in s.chars() {
        if c == '\n' {
            x = 0;
            y += 18;
            continue;
        }
        let w = advance(f, c);
        if x + w > SIDE - 16 {
            x = 0;
            y += 18;
        }
        if !c.is_whitespace() {
            let id = f.glyph_id(c);
            if id.0 == 0 {
                return Err(format!("字体缺少 U+{:04X}", c as u32).into());
            }
            let g = f
                .outline_glyph(
                    id.with_scale_and_position(scale, point((8 + x) as f32, y as f32 + baseline)),
                )
                .ok_or_else(|| format!("字形不可绘制：U+{:04X}", c as u32))?;
            let b = g.px_bounds();
            if b.min.x < 0. || b.min.y < 0. || b.max.x > SIDE as f32 || b.max.y > SIDE as f32 {
                return Err("字形越界".into());
            }
            g.draw(|a, b_y, t| {
                let pos =
                    ((b.min.y as usize + b_y as usize) * SIDE + b.min.x as usize + a as usize) * 3;
                for k in 0..3 {
                    let v = &mut pixels[pos + k];
                    *v = (*v as f32 * (1. - t) + color[k] as f32 * t) as u8;
                }
            });
        }
        x += w;
    }
    Ok(())
}
fn png<const SIDE: usize>(f: &FontVec, text: &str, n: usize, total: usize) -> Result<Vec<u8>> {
    let mut pixels = vec![255; SIDE * SIDE * 3];
    draw::<SIDE>(
        f,
        &mut pixels,
        &format!("第 {n} / {total} 页"),
        4,
        [170, 0, 112],
    )?;
    draw::<SIDE>(f, &mut pixels, text, 30, [0; 3])?;
    let mut bytes = vec![];
    {
        let mut enc = png::Encoder::new(&mut bytes, SIDE as u32, SIDE as u32);
        enc.set_color(png::ColorType::Rgb);
        enc.set_compression(png::Compression::Default);
        enc.set_filter(png::FilterType::NoFilter);
        enc.write_header()?.write_image_data(&pixels)?;
    }
    Ok(bytes)
}
fn render<const SIDE: usize>(input: &str) -> Result<Vec<Value>> {
    if short(input) {
        return Ok(vec![json!({"text":input})]);
    }
    let f = font()?;
    let s = input.replace("\r\n", "\n").replace('\r', "\n");
    let mut parts = pages::<SIDE>(&s, &f)?;
    let mut out = vec![];
    let tail = if short(parts.last().unwrap()) {
        parts.pop()
    } else {
        None
    };
    for (i, text) in parts.iter().enumerate() {
        out.push(json!({"png":STANDARD.encode(png::<SIDE>(&f,text,i+1,parts.len())?)}));
    }
    if let Some(text) = tail {
        out.push(json!({"text":text}));
    }
    Ok(out)
}
fn run() -> Result<()> {
    let mut s = String::new();
    if io::stdin().take(LIMIT + 1).read_to_string(&mut s)? as u64 > LIMIT {
        return Err("超过 256 KiB".into());
    }
    let output = match env::var("DSH_TEXT_IMAGE_SIDE").as_deref() {
        Ok("1176") => render::<1176>(&s)?,
        Ok("840") => render::<840>(&s)?,
        _ => render::<800>(&s)?,
    };
    if let Some(path) = env::args_os().nth(1) {
        let path = PathBuf::from(path);
        fs::create_dir(&path)?;
        for (i, p) in output.iter().enumerate() {
            let n = i + 1;
            if let Some(b) = p["png"].as_str() {
                fs::write(path.join(format!("{n:02}.png")), STANDARD.decode(b)?)?
            } else {
                fs::write(
                    path.join(format!("{n:02}.txt")),
                    p["text"].as_str().unwrap(),
                )?
            }
        }
    } else {
        serde_json::to_writer(io::stdout(), &output)?;
    }
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("图文压缩失败：{e}");
        std::process::exit(1)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn threshold() {
        assert!(short(&("汉".repeat(299) + "abc")));
        assert!(!short(&"汉".repeat(300)));
    }
    #[test]
    fn plain() {
        assert_eq!(render::<800>("中文\r\n").unwrap()[0]["text"], "中文\r\n");
    }
}
