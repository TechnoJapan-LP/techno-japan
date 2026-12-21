#!/usr/bin/env python3
"""記事のメイン画像を別フォルダから使っても、既存の派生を変えずに切り抜けるか。"""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

KINDS = ("festivals", "artists", "venues", "articles")
RATIOS = {"wide": (16, 9), "square": (1, 1), "fourThree": (4, 3)}
SCRIPTS = ("build-image-derivatives.py", "check_image_derivatives.py")


def build(lp, heroes):
    rows = [
        f'  {{\n    image: "images/{kind}/photo.webp",\n    imagePosition: "{position}",\n  }},'
        for kind, position in heroes
    ]
    (lp / "data.js").write_text("const ARTICLES = [\n" + "\n".join(rows) + "\n];\n", encoding="utf-8")
    for script in SCRIPTS:
        subprocess.run([sys.executable, lp.parent / "scripts" / script], check=True, stdout=subprocess.DEVNULL)
    text = (lp / "image-derivatives.js").read_text(encoding="utf-8")
    return json.loads(text.split("window.TJ_IMAGE_DERIVATIVES=")[1].rstrip(";\n"))


with tempfile.TemporaryDirectory() as tmp:
    lp = Path(tmp) / "LP"
    scripts = Path(tmp) / "scripts"
    scripts.mkdir()
    for name in SCRIPTS:
        shutil.copy(Path(__file__).with_name(name), scripts)
    for kind in KINDS:
        folder = lp / "images" / kind
        folder.mkdir(parents=True)
        # 幅も1440pxを超える縦長で、フェスxlの寸法と記事xxlの混入を両方検査する。
        size = (1600, 2000) if kind == "festivals" else (160, 120)
        image = Image.new("RGB", size, "navy")
        if kind == "festivals":
            image.paste("red", (0, 0, 1600, 400))
            image.paste("green", (0, 1600, 1600, 2000))
        image.save(folder / "photo.webp")
    Image.new("RGB", (160, 120)).save(lp / "images/venues/unused.webp")

    before = build(lp, [])
    festival = "images/festivals/photo.webp"
    [(xl, width)] = before[festival]["heroSrcset"]
    assert width == 1152 and xl.endswith("-xl.webp"), xl
    xl_bytes = (lp / xl).read_bytes()
    derivatives = lp / "images/derivatives/card"
    baseline_files = set(derivatives.rglob("*.webp"))

    heroes = [("festivals", "center top"), ("festivals", "center bottom")]
    active = build(lp, heroes + [(kind, "center") for kind in KINDS if kind != "festivals"])
    assert "aspect" not in active["images/venues/unused.webp"]
    assert (lp / xl).read_bytes() == xl_bytes, xl
    for kind in KINDS:
        source = f"images/{kind}/photo.webp"
        entry = active[source]
        if kind != "articles":
            assert {k: v for k, v in entry.items() if k != "aspect"} == before[source], source
        positions = {"center", "top", "bottom"} if kind == "festivals" else {"center"}
        for name, (rw, rh) in RATIOS.items():
            crops = entry["aspect"][name]
            assert set(crops) == positions, (source, name, crops)
            if kind == "festivals":
                assert len({(lp / crop["path"]).read_bytes() for crop in crops.values()}) == 3, name
            for position, crop in crops.items():
                path = lp / crop["path"]
                assert path.parent == derivatives / kind and path.name.endswith(f"-{name}-{position}.webp"), path
                with Image.open(path) as image:
                    assert image.size == (crop["w"], crop["h"]), path
                    assert image.width * rh == image.height * rw, (path, image.size)

    after = build(lp, [])
    assert after == before, "記事から外した画像に派生が残っています"
    assert set(derivatives.rglob("*.webp")) == baseline_files, "不要な派生ファイルが残っています"

print("✅ 記事heroの4フォルダ・3比率・位置の合算・フェスxlの保持・未使用時の掃除を確認")
