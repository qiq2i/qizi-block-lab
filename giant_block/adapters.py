# -*- coding: utf-8 -*-
"""Java / 基岩版 ↔ 统一 IR（以 Java 版命名为主）适配层。

提供：
- 单个方块 id：``block_id_to_canonical(id, edition)``（Java / 基岩/网易旧名均可）
- 结构文件：``read_structure(path, edition)`` / ``write_structure(grid, path, edition)``，
  支持 Java ``.nbt`` 与基岩版 ``.mcstructure`` 两种输入/输出格式
- 底层转换：基岩原始方块 → ``CanonicalBlock``（Java id + Java blockstate 属性），
  以及反向（当前仅无状态方块，带状态方块的 Java→基岩状态映射后续补充）
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from .bedrock.block_mapper import (
    BED_COLOR_NAMES,
    BEDROCK_TO_JAVA_LOOKUP,
    JAVA_TO_BEDROCK_NAME,
    compute_safe_name,
    rename_for_lookup,
    resolve_source_name,
)
from .hardcoded_spec import bedrock_states_to_java, is_hardcoded
from .ir import CanonicalBlock, StructureGrid, normalize_block_id, parse_block_state
from .java.blockstate_loader import (
    get_blockstate_dir,
    load_blockstate,
    match_variant_key,
    variant_key_to_safe_name,
    variant_key_to_states,
)
from .paths import FULL_BLOCKS_JSON, JAVA_RESOURCE_PACK
from .structure.mcstructure import (
    SourceBlock,
    SourceStructure,
    parse_mcstructure,
    write_mcstructure,
)
from .structure.java_structure import (
    parse_java_structure,
    write_java_structure,
)

#: 版本标识
EDITION_JAVA = "java"
EDITION_BEDROCK = "bedrock"

#: 文件扩展名约定
JAVA_STRUCTURE_SUFFIX = ".nbt"
BEDROCK_STRUCTURE_SUFFIX = ".mcstructure"


def normalize_edition(edition: str) -> str:
    """Normalize an edition string to ``java`` or ``bedrock``."""
    value = edition.strip().lower()
    if value in (EDITION_JAVA, "je"):
        return EDITION_JAVA
    if value in (EDITION_BEDROCK, "be"):
        return EDITION_BEDROCK
    raise ValueError(f"未知版本: {edition!r}（可选 java / bedrock）")


def bedrock_id_to_java_id(block_id: str) -> str:
    """Convert a Bedrock (including NetEase legacy) block id to a Java id."""
    name = normalize_block_id(block_id)
    official = resolve_source_name(name)
    renamed = rename_for_lookup(official, "")
    renamed = BEDROCK_TO_JAVA_LOOKUP.get(renamed, renamed)
    renamed = _bedrock_hardcoded_java_name(renamed)
    return normalize_block_id(renamed)


#: 基岩硬编码方块名 → Java 规范名（仅名称不同的情况）。
_BEDROCK_HARDCODED_JAVA_NAMES: dict[str, str] = {
    "minecraft:undyed_shulker_box": "minecraft:shulker_box",
    "minecraft:flowing_water": "minecraft:water",
    "minecraft:flowing_lava": "minecraft:lava",
}


def _bedrock_hardcoded_java_name(name: str) -> str:
    """硬编码方块基岩名 → Java 规范名（其它方块原样返回）。"""
    return _BEDROCK_HARDCODED_JAVA_NAMES.get(name, name)


def java_id_to_bedrock_id(block_id: str) -> str:
    """Convert a Java block id to the official Bedrock block id (name only)."""
    java_name = normalize_block_id(block_id).removeprefix("minecraft:")
    return f"minecraft:{JAVA_TO_BEDROCK_NAME.get(java_name, java_name)}"


def block_id_to_canonical(block_id: str, edition: str = EDITION_JAVA) -> CanonicalBlock:
    """Resolve a single-block input id (Java or Bedrock) into the IR.

    Args:
        block_id: Java block id (may include ``[prop=val,...]``) or a Bedrock
            block id (no properties).
        edition: ``java`` or ``bedrock``.
    """
    kind = normalize_edition(edition)
    if kind == EDITION_JAVA:
        return parse_block_state(block_id)
    return CanonicalBlock(bedrock_id_to_java_id(block_id))


@lru_cache(maxsize=1)
def _load_full_blocks() -> frozenset[str]:
    """Load the Java full-cube block id set (used for connection checks)."""
    return frozenset(json.loads(FULL_BLOCKS_JSON.read_text(encoding="utf8")))


@lru_cache(maxsize=None)
def _variants_for(block_id: str) -> dict[str, Any]:
    """Load Java blockstate variants for a block id (cached, missing -> {})."""
    try:
        return load_blockstate(block_id, get_blockstate_dir(JAVA_RESOURCE_PACK))
    except FileNotFoundError:
        return {}


@lru_cache(maxsize=None)
def _states_for_java_variant(java_id: str, safe_name: str) -> tuple[tuple[str, str], ...]:
    """Recover canonical Java states from a (java_id, safe_name) pair (cached)."""
    block_id = java_id.removeprefix("minecraft:")
    for key in _variants_for(block_id):
        if variant_key_to_safe_name(key) == safe_name:
            return tuple(sorted(variant_key_to_states(key).items()))
    return ()


def canonical_from_bedrock_block(
    block: SourceBlock,
    structure: SourceStructure | None = None,
    position: tuple[int, int, int] | None = None,
    full_blocks: set[str] | frozenset[str] | None = None,
) -> CanonicalBlock:
    """Convert a raw Bedrock source block (name+states+aux) into the IR.

    Reuses the existing Bedrock→Java variant mapping (``compute_safe_name`` +
    ``rename_for_lookup``), then matches the resulting safe_name against the
    Java blockstate variant keys to recover canonical Java states.
    """
    if full_blocks is None:
        full_blocks = _load_full_blocks()
    official = resolve_source_name(block.name)
    safe_name = compute_safe_name(
        official, block.states, structure, position, full_blocks, block.aux)
    java_id = rename_for_lookup(official, safe_name, block.states, block.aux)
    java_id = BEDROCK_TO_JAVA_LOOKUP.get(java_id, java_id)
    java_id = _bedrock_hardcoded_java_name(java_id)
    java_id = normalize_block_id(java_id)
    short_id = java_id.removeprefix("minecraft:")
    if is_hardcoded(short_id):
        states = bedrock_states_to_java(short_id, block.states, block.aux)
    else:
        states = dict(_states_for_java_variant(java_id, safe_name))
    return CanonicalBlock(java_id, states)


def bedrock_structure_to_ir(
    raw: SourceStructure,
    full_blocks: set[str] | frozenset[str] | None = None,
) -> StructureGrid:
    """Convert a parsed Bedrock .mcstructure grid into the unified IR grid."""
    if full_blocks is None:
        full_blocks = _load_full_blocks()
    size_x, size_y, size_z = raw.size
    blocks: list[CanonicalBlock | None] = []
    for x in range(size_x):
        for y in range(size_y):
            for z in range(size_z):
                source = raw.get_block(x, y, z)
                if source is None:
                    blocks.append(None)
                else:
                    blocks.append(canonical_from_bedrock_block(
                        source, raw, (x, y, z), full_blocks))
    return StructureGrid(size=tuple(raw.size), blocks=blocks)


def canonical_to_bedrock_source(block: CanonicalBlock) -> SourceBlock:
    """Convert an IR block into a raw Bedrock source block.

    Currently supports stateless blocks (and ``<color>_bed`` → ``bed`` with
    color aux); blocks with Java blockstate properties need the Java→Bedrock
    state mapping (not implemented yet).
    """
    if block.states:
        raise NotImplementedError(
            f"带有方块状态的 Java→基岩版映射尚未实现: {block}"
        )
    short = block.short_id
    if short.endswith("_bed"):
        color = short[: -len("_bed")]
        if color in BED_COLOR_NAMES:
            return SourceBlock(
                name="minecraft:bed",
                states={},
                aux=BED_COLOR_NAMES.index(color) * 16,
            )
    return SourceBlock(name=java_id_to_bedrock_id(block.block_id), states={}, aux=0)


def ir_to_bedrock_structure(grid: StructureGrid) -> SourceStructure:
    """Convert a unified IR grid into a raw Bedrock structure grid."""
    blocks: list[SourceBlock | None] = []
    for block in grid.blocks:
        blocks.append(None if block is None else canonical_to_bedrock_source(block))
    return SourceStructure(size=grid.size, blocks=blocks)


def read_structure(path: Path, edition: str | None = None) -> StructureGrid:
    """Read a structure file (Java .nbt or Bedrock .mcstructure) as IR.

    Args:
        path: Structure file path.
        edition: ``java`` / ``bedrock``; ``None`` auto-detects by suffix.
    """
    if edition is None:
        suffix = path.suffix.lower()
        if suffix == BEDROCK_STRUCTURE_SUFFIX:
            return bedrock_structure_to_ir(parse_mcstructure(path))
        if suffix == JAVA_STRUCTURE_SUFFIX:
            return parse_java_structure(path)
        raise ValueError(f"无法根据扩展名判断结构格式: {path.name}")
    kind = normalize_edition(edition)
    if kind == EDITION_JAVA:
        return parse_java_structure(path)
    return bedrock_structure_to_ir(parse_mcstructure(path))


def write_structure(
    grid: StructureGrid,
    path: Path,
    edition: str | None = None,
) -> None:
    """Write an IR grid as a structure file (Java .nbt or Bedrock .mcstructure).

    Args:
        grid: Unified IR grid.
        path: Output path (its suffix is used when ``edition`` is None).
        edition: ``java`` / ``bedrock``; ``None`` auto-detects by suffix.
    """
    if edition is None:
        suffix = path.suffix.lower()
        if suffix == BEDROCK_STRUCTURE_SUFFIX:
            edition = EDITION_BEDROCK
        elif suffix == JAVA_STRUCTURE_SUFFIX:
            edition = EDITION_JAVA
        else:
            raise ValueError(f"无法根据扩展名判断输出格式: {path.name}")
    kind = normalize_edition(edition)
    if kind == EDITION_JAVA:
        write_java_structure(grid, path)
    else:
        write_mcstructure(ir_to_bedrock_structure(grid), path)
