# -*- coding: utf-8 -*-
"""统一中间表示（IR）与命名规范（以 Java 版为主）。

命名规范
========
1. **方块 id**：使用 Java 版资源位置，始终带命名空间（默认 ``minecraft:``），
   小写。例如 ``minecraft:oak_stairs``、``minecraft:red_bed``、``minecraft:bricks``。
   基岩版 / 网易旧命名（如 ``brick_block``、``lit_pumpkin``、``standing_sign``）
   在输入适配层（``giant_block.adapters``）先转成 Java id 再进入 IR。
2. **方块状态**：Java blockstate 属性字典 ``{属性名: 字符串值}``，属性名与值
   均为小写字符串（布尔为 ``"true"/"false"``）。基岩版 legacy aux / ``val``
   （如床颜色）在输入适配层翻译为 Java 状态或颜色变体 id，不进入 IR。
3. **规范文本**：``minecraft:oak_stairs[facing=east,half=bottom,shape=straight]``
   与 Minecraft 命令语法一致，属性按字母序；无属性时写作 ``minecraft:stone``。
4. **空气 / 结构外**：结构网格中用 ``None`` 表示。
5. **结构网格 StructureGrid**：``size=(x, y, z)``，``blocks`` 按 x→y→z 扁平存储：
   ``index = (x * size_y + y) * size_z + z``。
6. **版本**：Java 资源以 ``JAVA_RESOURCE_PACK``（当前 26.2）为准；
   基岩版存档输出以 1.21.130 常量语义为准（见 ``bedrock/save_builder.py``）。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

#: 世界高度范围 -64..320（384 格）= 24 个 16³ 巨型方块。
MAX_SOURCE_SIZE_Y = 24


def normalize_block_id(block_id: str) -> str:
    """Normalize a block id to lowercase with a ``minecraft:`` namespace."""
    bid = block_id.strip().lower()
    if ":" not in bid:
        bid = f"minecraft:{bid}"
    return bid


def normalize_state_value(value: Any) -> str:
    """Convert a Java blockstate property value to its canonical string form."""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value).strip().lower()


@dataclass(frozen=True)
class CanonicalBlock:
    """IR 方块：Java 方块 id + Java blockstate 属性。

    Attributes:
        block_id: Java 资源位置，如 ``minecraft:oak_stairs``。
        states: Java blockstate 属性，如 ``{"facing": "east", "half": "bottom"}``。
    """

    block_id: str
    states: dict[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        object.__setattr__(self, "block_id", normalize_block_id(self.block_id))
        object.__setattr__(
            self,
            "states",
            {
                str(key).strip().lower(): normalize_state_value(value)
                for key, value in sorted(self.states.items())
            },
        )

    def __str__(self) -> str:
        return format_block_state(self)

    @property
    def short_id(self) -> str:
        """Block id without the ``minecraft:`` namespace."""
        return self.block_id.split(":", 1)[1] if ":" in self.block_id else self.block_id


def format_block_state(block: CanonicalBlock) -> str:
    """Format a canonical block as ``id[prop=val,...]`` (properties alphabetical)."""
    if not block.states:
        return block.block_id
    inner = ",".join(f"{key}={block.states[key]}" for key in sorted(block.states))
    return f"{block.block_id}[{inner}]"


def parse_block_state(text: str) -> CanonicalBlock:
    """Parse ``id[prop=val,...]`` (or plain ``id``) into a CanonicalBlock.

    Accepts ids without a namespace (defaults to ``minecraft:``).
    """
    raw = text.strip()
    states: dict[str, str] = {}
    if "[" in raw:
        if not raw.endswith("]"):
            raise ValueError(f"非法的方块状态文本: {text!r}")
        raw, inner = raw[:-1].split("[", 1)
        for part in inner.split(","):
            part = part.strip()
            if not part:
                continue
            if "=" not in part:
                raise ValueError(f"非法属性: {part!r} (in {text!r})")
            key, value = part.split("=", 1)
            states[key.strip()] = value.strip()
    return CanonicalBlock(raw, states)


@dataclass
class StructureGrid:
    """结构 IR：尺寸 + 按 x→y→z 扁平存储的方块网格（``None`` = 空气/结构外）。"""

    size: tuple[int, int, int]
    blocks: list[CanonicalBlock | None]

    def __post_init__(self) -> None:
        size_x, size_y, size_z = self.size
        if size_x < 1 or size_y < 1 or size_z < 1:
            raise ValueError(f"非法尺寸: {self.size}")
        expected = size_x * size_y * size_z
        if len(self.blocks) != expected:
            raise ValueError(f"网格长度 {len(self.blocks)} 与尺寸体积 {expected} 不符")

    def index_of(self, x: int, y: int, z: int) -> int:
        """Return the flat grid index for (x, y, z)."""
        size_x, size_y, size_z = self.size
        if not (0 <= x < size_x and 0 <= y < size_y and 0 <= z < size_z):
            raise IndexError(f"坐标越界: ({x}, {y}, {z}), size={self.size}")
        return (x * size_y + y) * size_z + z

    def get_block(self, x: int, y: int, z: int) -> CanonicalBlock | None:
        """Return the block at (x, y, z), or None for air/void."""
        return self.blocks[self.index_of(x, y, z)]

    def set_block(self, x: int, y: int, z: int, block: CanonicalBlock | None) -> None:
        """Set the block at (x, y, z); None means air/void."""
        self.blocks[self.index_of(x, y, z)] = block

    @property
    def voxel_count(self) -> int:
        """Number of non-air voxels in the structure."""
        return sum(1 for block in self.blocks if block is not None)

    @property
    def palette_usage(self) -> dict[str, int]:
        """Mapping of canonical block text -> voxel count, for reporting."""
        usage: dict[str, int] = {}
        for block in self.blocks:
            if block is not None:
                text = format_block_state(block)
                usage[text] = usage.get(text, 0) + 1
        return usage
