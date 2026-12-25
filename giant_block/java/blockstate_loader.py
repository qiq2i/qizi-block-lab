# -*- coding: utf-8 -*-
"""Load and parse Minecraft blockstate JSON files.

Supports both 'variants' and 'multipart' formats.
"""

from __future__ import annotations

import itertools
import json
from pathlib import Path
from typing import Any


def variant_key_to_states(variant_key: str) -> dict[str, str]:
    """Parse a blockstate variant key like ``facing=east,half=bottom`` to a dict."""
    if not variant_key:
        return {}
    states: dict[str, str] = {}
    for part in variant_key.split(","):
        if "=" in part:
            key, value = part.split("=", 1)
            states[key.strip()] = value.strip()
    return states


def variant_key_to_safe_name(variant_key: str) -> str:
    """Convert a blockstate variant key to the voxel_output filename stem."""
    if not variant_key:
        return "default"
    return variant_key.replace("=", "_").replace(",", "__")


def match_variant_key(variants: dict[str, Any], states: dict[str, str]) -> str | None:
    """Find the variant key matching Java states (extra properties ignored).

    Picks the matching variant with the most properties; returns None if no
    variant matches.
    """
    wanted = {str(k).lower(): str(v).lower() for k, v in states.items()}
    best_key: str | None = None
    best_count = -1
    for key in variants:
        props = variant_key_to_states(key)
        if all(wanted.get(k) == v for k, v in props.items()) and len(props) > best_count:
            best_key = key
            best_count = len(props)
    return best_key


def load_blockstate(block_id: str, blockstate_dir: Path) -> dict[str, list[dict]]:
    """Load a blockstate JSON and return all variant configurations.

    Args:
        block_id: Block identifier, e.g. 'acacia_button', 'vine'.
        blockstate_dir: Path to the blockstates directory.

    Returns:
        dict mapping variant keys (e.g. "face=ceiling,facing=east,powered=false")
        to a list of model configs: [{"model": str, "x": int, "y": int, "uvlock": bool}]
    """
    path = blockstate_dir / f"{block_id}.json"
    if not path.exists():
        raise FileNotFoundError(f"Blockstate not found: {path}")

    data = json.loads(path.read_text(encoding="utf8"))
    variants: dict[str, list[dict]] = {}

    raw_variants = data.get("variants")
    raw_multipart = data.get("multipart")

    if raw_variants:
        for variant_key, variant_data in raw_variants.items():
            if isinstance(variant_data, dict):
                variant_data = [variant_data]
            configs = []
            for entry in variant_data:
                configs.append({
                    "model": entry["model"],
                    "x": entry.get("x", 0),
                    "y": entry.get("y", 0),
                    "z": entry.get("z", 0),
                    "uvlock": entry.get("uvlock", False),
                })
            variants[variant_key] = configs

    if raw_multipart:
        # Build property definitions from all 'when' conditions
        parts = []
        all_props: dict[str, set[str]] = {}
        for part in raw_multipart:
            apply_data = part.get("apply", {})
            if isinstance(apply_data, dict):
                apply_data = [apply_data]
            applies = []
            for entry in apply_data:
                applies.append({
                    "model": entry["model"],
                    "x": entry.get("x", 0),
                    "y": entry.get("y", 0),
                    "z": entry.get("z", 0),
                    "uvlock": entry.get("uvlock", False),
                })

            when = part.get("when", {})
            conds = _flatten_when(when)
            parts.append({"applies": applies, "conds": conds})

            # Collect all property names and values
            for cond in conds:
                for prop, val_str in cond.items():
                    # Values like "true|false" or "!none|side"
                    vals = []
                    for v in val_str.split("|"):
                        if v.startswith("!"):
                            v = v[1:]
                        vals.append(v)
                    if prop not in all_props:
                        all_props[prop] = set()
                    all_props[prop].update(vals)

        # If no properties found from multipart (e.g. rail), skip
        if not all_props:
            return variants

        # For boolean-like properties (only "true" found), add "false"
        for prop in all_props:
            if all_props[prop] == {"true"}:
                all_props[prop] = {"true", "false"}
            elif all_props[prop] == {"false"}:
                all_props[prop] = {"true", "false"}
            elif all_props[prop] == {"low", "tall"}:
                # Wall connection properties: "none" never appears in the
                # blockstate conditions (no model is applied) but is a valid
                # state value for the disconnected side.
                all_props[prop] = {"low", "none", "tall"}

        # Enumerate all combinations of property values
        prop_names = sorted(all_props.keys())
        prop_values = [sorted(all_props[p]) for p in prop_names]

        for combo in itertools.product(*prop_values):
            state = dict(zip(prop_names, combo))

            # Collect all matching model configs (accumulate multiple parts)
            configs: list[dict] = []
            for part in parts:
                if _matches_all_conds(state, part["conds"]):
                    configs.extend(part["applies"])

            if configs:
                variant_key = ",".join(f"{k}={v}" for k, v in sorted(state.items()))
                variants[variant_key] = configs

    return variants


def _flatten_when(when: dict) -> list[dict]:
    """Flatten a when condition into a list of atomic condition dicts.

    Handles:
      - empty: {} -> [{}] (matches everything)
      - simple: {"north": "true"} -> [{"north": "true"}]
      - OR: {"OR": [...]} -> expands each item
      - AND: {"AND": [...]} -> single combined condition
    """
    if not when:
        return [{}]

    if "OR" in when:
        items = when["OR"]
        if isinstance(items, list):
            result = []
            for item in items:
                result.append(dict(item))
            return result
        return [{}]

    if "AND" in when:
        items = when["AND"]
        if isinstance(items, list):
            combined = {}
            for item in items:
                combined.update(item)
            return [combined]
        return [{}]

    # Simple property-value dict
    return [dict(when)]


def _matches_cond(state: dict, cond: dict) -> bool:
    """Check if a state matches a single condition dict."""
    for prop, val_str in cond.items():
        actual = state.get(prop)
        # Values like "true|false" or "!none"
        vals = val_str.split("|")
        negated = False
        positive_vals = []
        for v in vals:
            if v.startswith("!"):
                negated = True
                v = v[1:]
            positive_vals.append(v)

        if negated:
            if actual in positive_vals:
                return False
        else:
            if actual not in positive_vals:
                return False
    return True


def get_blockstate_dir(pack_root: Path) -> Path:
    """Get the blockstates directory from a resource pack root."""
    return pack_root / "assets" / "minecraft" / "blockstates"


def get_model_dir(pack_root: Path) -> Path:
    """Get the models directory from a resource pack root."""
    return pack_root / "assets" / "minecraft" / "models"


def get_texture_dir(pack_root: Path) -> Path:
    """Get the textures directory from a resource pack root."""
    return pack_root / "assets" / "minecraft" / "textures"


def _matches_all_conds(state: dict, conds: list[dict]) -> bool:
    """Check if state matches any of the OR'd conditions."""
    for cond in conds:
        if _matches_cond(state, cond):
            return True
    return False