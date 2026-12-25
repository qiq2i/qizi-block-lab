# -*- coding: utf-8 -*-
"""Model JSON loader with parent resolution."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def load_json(path: Path) -> dict[str, Any]:
    """Load and parse a JSON file."""
    with open(path, "r", encoding="utf8") as f:
        return json.load(f)


def parent_to_path(parent: str, model_dir: Path) -> Path:
    """Resolve a parent reference string to a file path.

    Example:
        'minecraft:block/cbe_all' -> model_dir / 'block/cube_all.json'
    """
    if ":" in parent:
        _, parent = parent.split(":", 1)
    return model_dir / f"{parent}.json"


def merge(parent: dict, child: dict) -> dict:
    """Merge parent and child model dicts.

    Child's textures, elements, and other keys override parent's.
    """
    result: dict[str, Any] = {}
    result.update(parent)

    tex: dict = {}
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


_CACHE: dict[Path, dict] = {}
_MODEL_BASE: Path | None = None


def _find_model_base(path: Path) -> Path:
    """Find the models/ base directory by scanning up from path."""
    # Look for a directory naumed 'models' in the path
    parts = path.resolve().parts
    # The structure is .../models/block/filename.json
    # So scan backwards to find 'models'
    for i, part in enumerate(parts):
        if part == "models":
            return Path(*parts[:i + 1])
    return path.parent  # fallback


def resolve_model(path: Path) -> dict:
    """Resolve a model JSON, following parent references recursively.

    Args:
        path: Absolute path to the model JSON file.
    """
    path = path.resolve()
    if path in _CACHE:
        return _CACHE[path]

    global _MODEL_BASE
    if _MODEL_BASE is None:
        _MODEL_BASE = _find_model_base(path)

    model = load_json(path)
    if "parent" in model:
        parent_path = parent_to_path(model["parent"], _MODEL_BASE)
        parent = resolve_model(parent_path)
        model = merge(parent, model)

    _CACHE[path] = model
    return model


def clear_cache() -> None:
    """Clear the model resolution cache."""
    global _CACHE, _MODEL_BASE
    _CACHE.clear()
    _MODEL_BASE = None


def resolve_texture(name: str, textures: dict) -> str:
    """Resolve a texture variable reference (e.g. '#all' -> 'minecraft:block/stone').

    Supports compound texture values:
      "all": "minecraft:block/stone"              -> string
      "all": {"sprite": "minecraft:block/glass"}   -> compound with sprite
    """
    # 原版偶有省略 "#" 的贴图变量（如 heavy_core 的 faces.texture = "all"），
    # 若名称正好是 textures 里的键则同样按变量展开。
    seen: set[str] = set()
    while isinstance(name, str):
        if name.startswith("#"):
            key = name[1:]
        elif name in textures and name not in seen:
            key = name
        else:
            break
        seen.add(key)
        name = textures[key]
    # If the resolved value is a compound dict, extract the sprite field
    if isinstance(name, dict):
        name = name["sprite"]
    return name
