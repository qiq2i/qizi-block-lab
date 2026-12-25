# -*- coding: utf-8 -*-
import json
from pathlib import Path
from PIL import Image

# =====================================================
# 路径
# =====================================================

SCRIPT_DIR = Path(__file__).resolve().parent

ROOT = (SCRIPT_DIR / "assets/minecraft").resolve()

MODEL_DIR = ROOT / "models"
TEXTURE_DIR = ROOT / "textures"


# =====================================================
# JSON
# =====================================================

def load_json(path):

    with open(path, "r", encoding="utf8") as f:

        return json.load(f)


# =====================================================
# parent
# =====================================================

def parent_to_path(parent):

    if ":" in parent:

        _, parent = parent.split(":", 1)

    return MODEL_DIR / f"{parent}.json"


# =====================================================
# merge
# =====================================================

def merge(parent, child):

    result = {}

    result.update(parent)

    tex = {}

    tex.update(parent.get("textures", {}))

    tex.update(child.get("textures", {}))

    result["textures"] = tex

    if "elements" in child:

        result["elements"] = child["elements"]

    elif "elements" in parent:

        result["elements"] = parent["elements"]

    for k, v in child.items():

        if k in ("textures", "elements", "parent"):

            continue

        result[k] = v

    return result


# =====================================================
# resolve model
# =====================================================

CACHE = {}


def resolve_model(path):

    path = path.resolve()

    if path in CACHE:

        return CACHE[path]

    model = load_json(path)

    if "parent" in model:

        parent = resolve_model(parent_to_path(model["parent"]))

        model = merge(parent, model)

    CACHE[path] = model

    return model


# =====================================================
# texture resolve
# =====================================================

def resolve_texture(name, textures):

    while name.startswith("#"):

        name = textures[name[1:]]

    return name


# =====================================================
# texture path
# =====================================================

def texture_to_png(texture):

    if ":" in texture:

        _, texture = texture.split(":", 1)

    return TEXTURE_DIR / (texture + ".png")


# =====================================================
# texture manager
# =====================================================

class TextureManager:

    def __init__(self):

        self.cache = {}

    def get(self, texture):

        png = texture_to_png(texture)

        if png not in self.cache:

            self.cache[png] = Image.open(png).convert("RGBA")

        return self.cache[png]


tm = TextureManager()

# =====================================================
# 读取楼梯
# =====================================================

model = resolve_model(

    MODEL_DIR / "block" / "oak_stairs.json"

)

textures = model["textures"]

print("=" * 60)
print("Model")
print("=" * 60)

print()

print("Texture Variables")

for k, v in textures.items():

    print(f"{k:10} -> {v}")

print()

print("=" * 60)

print()

for idx, element in enumerate(model["elements"]):

    print(f"Element {idx}")

    print("from :", element["from"])

    print("to   :", element["to"])

    print()

    faces = element["faces"]

    for face_name, face in faces.items():

        texture_name = resolve_texture(

            face["texture"],

            textures

        )

        png = texture_to_png(texture_name)

        print(f"  Face : {face_name}")

        print(f"      uv       : {face['uv']}")

        print(f"      texture  : {texture_name}")

        print(f"      png      : {png}")

        if "rotation" in face:

            print(f"      rotation : {face['rotation']}")

        if "tintindex" in face:

            print(f"      tint     : {face['tintindex']}")

        print()

    print("-" * 60)