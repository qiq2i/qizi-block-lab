# -*- coding: utf-8 -*-
"""Build a playable Bedrock save from giant voxel blocks.

Strategy (researched and verified against the 空存档 template):
1. Copy the empty template save (BE 1.21.130) so all version metadata is
   already correct.
2. Append LevelDB records to ``db/000005.log`` (the template has no compacted
   .sst tables, so the engine replays the WAL on open):
   - Per chunk (cx = source voxel x, cz = source voxel z): chunk version (44),
     finalized state (54), blending hash (63), two maintenance keys (112/113),
     Data3D heightmap+biomes (43, template bytes reused verbatim) and the
     actor digest (``digp``).
   - Per source voxel: one SubChunkPrefix (47) record covering a full
     16x16x16 subchunk (subchunk format version 9, packed indices in XZY
     order, persistence palette of {name, states, val, version} NBT
     compounds).
3. Delete the template's ``~local_player`` record so the player spawns at the
   configured SpawnX/Y/Z instead of the template's old position/inventory.
4. Update level.dat (LevelName + spawn point) and levelname.txt.

Key layout: ``[chunk_x i32 LE][chunk_z i32 LE][key type u8]``; subchunk keys
append the signed subchunk Y index byte. The model starts at world y=-64,
which is subchunk index -4 (byte 0xFC).
"""

from __future__ import annotations

import math
import shutil
import struct
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator

import nbtlib

from .block_mapper import GiantBlockFactory
from .leveldb import (
    OP_DELETE,
    OP_PUT,
    LogSnapshot,
    append_record_parts,
    crc32c,
    encode_varint32,
    parse_log,
)
from .nbt import parse_root, serialize_root
from ..ir import CanonicalBlock, StructureGrid
from ..paths import TEMPLATE_SAVE_DIR
from ..structure.mcstructure import SourceBlock, SourceStructure

#: LevelDB key type byte for Data3D (heightmap + 3D biomes).
KEY_DATA_3D = 43

#: LevelDB key type byte for the chunk version record.
KEY_CHUNK_VERSION = 44

#: LevelDB key type byte for SubChunkPrefix records.
KEY_SUBCHUNK_PREFIX = 47

#: 模板存档内置的本地玩家数据键（含旧位置/背包）；生成时追加删除记录。
PLAYER_LOCAL_KEY = b"~local_player"

#: LevelDB key type byte for the finalized-state record.
KEY_FINALIZED_STATE = 54

#: LevelDB key type byte for the blending-data hash record.
KEY_BLENDING = 63

#: LevelDB key type byte for a maintenance record (value replicated from template).
KEY_MAINTENANCE_1 = 112

#: LevelDB key type byte for a maintenance record (value replicated from template).
KEY_MAINTENANCE_2 = 113

#: Actor digest key prefix ("digp").
KEY_ACTOR_DIGEST_PREFIX = b"digp"

#: Chunk version byte written by the template (BE 1.21.130).
CHUNK_VERSION_VALUE = 42

#: Subchunk serialization format version (9 = with layer count + y index).
SUBCHUNK_FORMAT_VERSION = 9

#: Block palette entry version integer used by the template (1.21.60.33).
BLOCK_PALETTE_VERSION = 18168865

#: Finalized state value meaning "chunk fully generated".
FINALIZED_STATE_DONE = 2

#: Subchunk Y index for world y=-64.
SUBCHUNK_MIN_Y_INDEX = -4

#: Persistence palette flag for the block storage header byte.
PALETTE_PERSISTENCE_FLAG = 0

#: Supported bits-per-index values for block storage packing.
SUPPORTED_BITS = (1, 2, 3, 4, 5, 6, 8, 16)

#: For bits 3/5/6 each 32-bit word carries 30 index bits (2 bits padding).
PADDED_BITS = (3, 5, 6)

#: Number of blocks per subchunk edge.
SUBCHUNK_EDGE = 16

#: Number of blocks in one subchunk.
BLOCKS_PER_SUBCHUNK = SUBCHUNK_EDGE ** 3

#: ClassicFlat preset ground profile (from the template's FlatWorldLayers):
#: bedrock x1, dirt x2, grass_block x1 at the bottom of the world (y=-64 up).
FLAT_GROUND_BLOCKS = (
    "minecraft:bedrock",
    "minecraft:dirt",
    "minecraft:dirt",
    "minecraft:grass_block",
)


@dataclass
class TemplateChunkBytes:
    """Byte values replicated from the template for every generated chunk."""

    data3d: bytes
    blending: bytes
    maintenance1: bytes
    maintenance2: bytes


@dataclass
class SaveBuildOptions:
    """Options for the generated save."""

    level_name: str
    spawn_x: int
    spawn_y: int
    spawn_z: int


def chunk_key(cx: int, cz: int, key_type: int) -> bytes:
    """Build a chunk-scoped LevelDB key."""
    return struct.pack("<ii", cx, cz) + bytes([key_type])


def subchunk_key(cx: int, cz: int, y_index: int) -> bytes:
    """Build a SubChunkPrefix LevelDB key (type 47 + signed Y index byte)."""
    return struct.pack("<ii", cx, cz) + bytes([KEY_SUBCHUNK_PREFIX]) + struct.pack("<b", y_index)


def actor_digest_key(cx: int, cz: int) -> bytes:
    """Build the actor digest key ("digp" + chunk coordinates)."""
    return KEY_ACTOR_DIGEST_PREFIX + struct.pack("<ii", cx, cz)


def extract_template_chunk_bytes(snapshot: LogSnapshot) -> TemplateChunkBytes:
    """Extract chunk-scoped byte values to replicate from the template log."""
    values: dict[int, bytes] = {}
    for entry in snapshot.entries:
        if len(entry.key) == 9 and entry.value:
            key_type = entry.key[8]
            if key_type in (KEY_DATA_3D, KEY_BLENDING, KEY_MAINTENANCE_1, KEY_MAINTENANCE_2) \
                    and key_type not in values:
                values[key_type] = entry.value
    missing = {KEY_DATA_3D, KEY_BLENDING, KEY_MAINTENANCE_1, KEY_MAINTENANCE_2} - set(values)
    if missing:
        raise ValueError(f"模板日志缺少键类型: {sorted(missing)}")
    return TemplateChunkBytes(
        data3d=values[KEY_DATA_3D],
        blending=values[KEY_BLENDING],
        maintenance1=values[KEY_MAINTENANCE_1],
        maintenance2=values[KEY_MAINTENANCE_2],
    )


def _bits_for_palette_size(palette_size: int) -> int:
    """Choose the smallest supported bits-per-index covering the palette."""
    needed = max(1, math.ceil(math.log2(max(palette_size, 2))))
    for bits in SUPPORTED_BITS:
        if bits >= needed:
            return bits
    return 16


def pack_block_indices(indices_xzy: list[int], bits: int) -> bytes:
    """Pack 4096 palette indices (XZY order, y fastest) into LE 32-bit words.

    Bedrock block storage iterates x, then z, then y:
    ``index = x * 256 + z * 16 + y``. For bits 3/5/6 the top 2 bits of each
    word are padding, matching the Bedrock block storage format.
    """
    if bits in PADDED_BITS:
        per_word = (32 - 2) // bits
    else:
        per_word = 32 // bits
    words: list[int] = []
    for word_start in range(0, BLOCKS_PER_SUBCHUNK, per_word):
        word = 0
        for slot, index in enumerate(indices_xzy[word_start:word_start + per_word]):
            word |= (index & ((1 << bits) - 1)) << (slot * bits)
        words.append(word)
    return b"".join(struct.pack("<I", word) for word in words)


def _palette_entry_bytes(name: str, cache: dict[str, bytes]) -> bytes:
    """Serialize one palette NBT compound, cached per block name.

    Field order matches engine output: name, states, val, version.
    """
    cached = cache.get(name)
    if cached is not None:
        return cached
    compound = nbtlib.Compound({
        "name": nbtlib.String(name),
        "states": nbtlib.Compound({}),
        "val": nbtlib.Short(0),
        "version": nbtlib.Int(BLOCK_PALETTE_VERSION),
    })
    data = serialize_root(compound)
    cache[name] = data
    return data


def build_subchunk_value(
    y_index: int,
    palette_indices: list[int],
    palette_names: list[str],
    entry_cache: dict[str, bytes],
) -> bytes:
    """Serialize one SubChunkPrefix record value (format version 9).

    The persistence palette is trimmed to the entries actually referenced by
    this subchunk (a local palette), which keeps small values and therefore
    a small world file.

    Args:
        y_index: Signed subchunk Y index (-4 for world y=-64).
        palette_indices: 4096 global-palette indices in XZY order (y fastest).
        palette_names: The full global palette names.
        entry_cache: Shared cache of serialized palette NBT compounds.
    """
    used = sorted(set(palette_indices))
    local_of = {global_index: local for local, global_index in enumerate(used)}
    local_indices = [local_of[i] for i in palette_indices]
    bits = _bits_for_palette_size(len(used))
    out = bytearray()
    out.append(SUBCHUNK_FORMAT_VERSION)
    out.append(1)  # single block layer
    out.append(struct.pack("<b", y_index)[0])
    out.append((bits << 1) | PALETTE_PERSISTENCE_FLAG)
    out += pack_block_indices(local_indices, bits)
    out += struct.pack("<i", len(used))
    for global_index in used:
        out += _palette_entry_bytes(palette_names[global_index], entry_cache)
    return bytes(out)


def copy_template_save(output_dir: Path) -> None:
    """Copy the empty template save into output_dir (fresh copy each time)."""
    if output_dir.exists():
        shutil.rmtree(output_dir)
    shutil.copytree(TEMPLATE_SAVE_DIR, output_dir)


def update_level_dat(save_dir: Path, options: SaveBuildOptions) -> None:
    """Update level.dat: level name and spawn point, preserving the header.

    Reading uses nbtlib's little-endian parser; writing uses bedrock_nbt's
    little-endian serializer (nbtlib's own writer emits big-endian string
    lengths, which the game cannot read).
    """
    level_dat = save_dir / "level.dat"
    raw = level_dat.read_bytes()
    header_version, _payload_length = struct.unpack_from("<ii", raw, 0)
    root = parse_root(raw[8:])
    root["LevelName"] = nbtlib.String(options.level_name)
    root["SpawnX"] = nbtlib.Int(options.spawn_x)
    root["SpawnY"] = nbtlib.Int(options.spawn_y)
    root["SpawnZ"] = nbtlib.Int(options.spawn_z)
    payload = serialize_root(root)
    level_dat.write_bytes(struct.pack("<ii", header_version, len(payload)) + payload)


def build_flat_ground_indices(factory: GiantBlockFactory) -> list[int]:
    """Build the 4096 palette indices (XZY order, y fastest) of the ground.

    The ground occupies the bottom 4 blocks of the bottom subchunk
    (y=-64..-61); everything above is air. In XZY order every 16-entry run
    is one vertical column, so the ground profile repeats per column.
    """
    block_indices = [factory.palette_index(name) for name in FLAT_GROUND_BLOCKS]
    column = [
        block_indices[y] if y < len(FLAT_GROUND_BLOCKS) else 0
        for y in range(SUBCHUNK_EDGE)
    ]
    return column * (SUBCHUNK_EDGE * SUBCHUNK_EDGE)


def build_save(
    output_dir: Path,
    structure: SourceStructure | StructureGrid,
    factory: GiantBlockFactory,
    options: SaveBuildOptions,
    log_progress: bool = True,
) -> None:
    """Generate a complete Bedrock save containing the giantized structure.

    The model starts at world (0, -64, 0): source voxel (i, j, k) becomes the
    full subchunk (cx=i, cz=k, y_index=-4+j).

    Subchunk values are cached per (giant block, y index) — a 100x100x24
    model produces ~240k subchunks but only a few thousand distinct values.

    Args:
        output_dir: Target save directory (recreated from the template).
        structure: Parsed source structure (raw Bedrock or unified IR grid).
        factory: Giant block factory with the global Bedrock palette.
        options: Level name and spawn point.
        log_progress: Print per-chunk progress and stage timings.
    """
    start = time.perf_counter()
    copy_template_save(output_dir)
    log_path = output_dir / "db" / "000005.log"
    snapshot = parse_log(log_path.read_bytes())
    template = extract_template_chunk_bytes(snapshot)
    prepare_done = time.perf_counter()

    size_x, size_y, size_z = structure.size
    palette_names = factory.bedrock_palette
    entry_cache: dict[str, bytes] = {}
    ground_indices = build_flat_ground_indices(factory)
    air_indices = [0] * BLOCKS_PER_SUBCHUNK
    value_crc_cache: dict[tuple[int | None, int], tuple[bytes, int]] = {}
    total_chunks = size_x * size_z
    sequence = snapshot.max_sequence + 1
    stats = {"cache_misses": 0}

    def value_for(
        cx: int,
        cz: int,
        j: int,
        source_block: SourceBlock | CanonicalBlock | None,
    ) -> tuple[bytes, int]:
        """Return the (cached) serialized subchunk value and its raw CRC."""
        y_index = SUBCHUNK_MIN_Y_INDEX + j
        giant: Any = None
        if source_block is not None:
            giant = factory.get_giant_block(source_block, structure, (cx, j, cz))
        cache_key = (id(giant) if giant is not None else None, y_index)
        cached = value_crc_cache.get(cache_key)
        if cached is not None:
            return cached
        stats["cache_misses"] += 1
        if giant is None:
            flat = air_indices
        else:
            # Flatten [x, y, z] -> XZY order (y fastest) for packing.
            flat = giant.palette_indices.transpose(0, 2, 1).flatten().tolist()
        if j == 0:
            # Merge flat ground into the bottom layer so the model never
            # floats over the void (model wins where non-air).
            flat = [
                model if model != 0 else ground
                for model, ground in zip(flat, ground_indices)
            ]
        value = build_subchunk_value(y_index, flat, palette_names, entry_cache)
        cached = (value, crc32c(value))
        value_crc_cache[cache_key] = cached
        return cached

    def chunk_batch_parts(cx: int, cz: int) -> list[tuple[bytes, int | None]]:
        """Build the WriteBatch parts for one chunk column."""
        nonlocal sequence
        small_ops: list[tuple[bytes, bytes]] = [
            (chunk_key(cx, cz, KEY_CHUNK_VERSION), bytes([CHUNK_VERSION_VALUE])),
            (chunk_key(cx, cz, KEY_FINALIZED_STATE),
             struct.pack("<i", FINALIZED_STATE_DONE)),
            (chunk_key(cx, cz, KEY_BLENDING), template.blending),
            (chunk_key(cx, cz, KEY_MAINTENANCE_1), template.maintenance1),
            (chunk_key(cx, cz, KEY_MAINTENANCE_2), template.maintenance2),
            (chunk_key(cx, cz, KEY_DATA_3D), template.data3d),
            (actor_digest_key(cx, cz), bytes(8)),
        ]
        subchunk_values: list[tuple[bytes, int]] = []
        for j in range(size_y):
            subchunk_values.append(value_for(cx, cz, j, structure.get_block(cx, j, cz)))
        count = len(small_ops) + len(subchunk_values)
        parts: list[tuple[bytes, int | None]] = [
            (struct.pack("<QI", sequence, count), None)
        ]
        for key, value in small_ops:
            parts.append((
                bytes([OP_PUT]) + encode_varint32(len(key)) + key
                + encode_varint32(len(value)) + value,
                None,
            ))
        for j, (value, value_crc) in enumerate(subchunk_values):
            key = subchunk_key(cx, cz, SUBCHUNK_MIN_Y_INDEX + j)
            parts.append((
                bytes([OP_PUT]) + encode_varint32(len(key)) + key
                + encode_varint32(len(value)),
                None,
            ))
            parts.append((value, value_crc))
        sequence += count
        return parts

    def batch_generator() -> Iterator[list[tuple[bytes, int | None]]]:
        nonlocal sequence
        done = 0
        for cx in range(size_x):
            for cz in range(size_z):
                done += 1
                yield chunk_batch_parts(cx, cz)
            if log_progress and cx % 10 == 9:
                elapsed = time.perf_counter() - start
                print(f"  区块进度: {done}/{total_chunks}, 已用时 {elapsed:.1f}s")
        # 清除模板存档自带的玩家数据（~local_player）：否则进入世界会沿用模板旧位置/背包，
        # 而不是 level.dat 里设置的 SpawnX/Y/Z（mcdk 实测确认）。
        key = PLAYER_LOCAL_KEY
        yield [
            (struct.pack("<QI", sequence, 1), None),
            (bytes([OP_DELETE]) + encode_varint32(len(key)) + key, None),
        ]
        sequence += 1

    append_record_parts(log_path, batch_generator())
    write_done = time.perf_counter()
    update_level_dat(output_dir, options)
    (output_dir / "levelname.txt").write_text(options.level_name, encoding="utf8")
    done_time = time.perf_counter()
    print(f"  子区块值唯一数: {stats['cache_misses']} (子区块总数 {total_chunks * size_y})")
    print(f"  阶段耗时: 准备 {prepare_done - start:.2f}s | "
          f"写 WAL {write_done - prepare_done:.2f}s | "
          f"收尾 {done_time - write_done:.2f}s | "
          f"总计 {done_time - start:.2f}s")
