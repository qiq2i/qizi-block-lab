# -*- coding: utf-8 -*-
"""临时脚本：校验生成的 fish1 存档（键完整性、子区块解码、调色板、level.dat）。"""
import io
import struct
import sys
from pathlib import Path

import nbtlib

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from giant_block.bedrock.leveldb import parse_log
from giant_block.paths import (
    BAN_BLOCKS_JSON,
    REFERENCE_STRUCTURES_DIR,
    SAVE_OUTPUT_DIR,
    VOXEL_DIR,
)
from giant_block.structure.mcstructure import parse_mcstructure

SAVE_DIR = SAVE_OUTPUT_DIR / 'fish1'
STRUCT_PATH = REFERENCE_STRUCTURES_DIR / 'fish1.mcstructure'


def decode_nbt_entry(buf: bytes) -> tuple[dict, int]:
    """从字节流解析一个 NBT compound 条目，返回 (字典, 消耗字节数)。"""
    stream = io.BytesIO(buf)
    root = nbtlib.File.parse(stream, byteorder='little')
    consumed = len(buf) - stream.tell() if False else None
    return dict(root), None


def main() -> None:
    struct_ = parse_mcstructure(STRUCT_PATH.resolve())
    log_path = SAVE_DIR / 'db' / '000005.log'
    snap = parse_log(log_path.read_bytes())
    print(f'日志: {len(snap.entries)} 条目, max_seq={snap.max_sequence}')

    subchunks: dict[bytes, bytes] = {}
    chunk_keys: set[bytes] = set()
    digp = 0
    for entry in snap.entries:
        key = entry.key
        if len(key) == 10 and key[8] == 47:
            subchunks[key] = entry.value
            chunk_keys.add(key[:9])
        elif len(key) == 9:
            chunk_keys.add(key)
        elif key.startswith(b'digp'):
            digp += 1
    print(f'区块键: {len(chunk_keys)} 个, digp: {digp}, 子区块: {len(subchunks)}')

    # 只统计模型区域 (x=0..9, z=0..6, 结构 size=(10,10,7))
    SIZE_X, SIZE_Y, SIZE_Z = 10, 10, 7

    def in_region(key9: bytes) -> bool:
        cx, cz = struct.unpack_from('<ii', key9, 0)
        return 0 <= cx < SIZE_X and 0 <= cz < SIZE_Z

    our_chunk_keys = [k for k in chunk_keys if in_region(k)]
    our_subchunks = {k: v for k, v in subchunks.items() if in_region(k[:9])}
    # 每个模型区块必须有 6 种区块级键 (43/44/54/63/112/113)
    REQUIRED_TYPES = {43, 44, 54, 63, 112, 113}
    for cx in range(SIZE_X):
        for cz in range(SIZE_Z):
            types = {k[8] for k in chunk_keys
                     if struct.unpack_from('<ii', k, 0) == (cx, cz) and len(k) == 9}
            assert REQUIRED_TYPES <= types, f'区块({cx},{cz})缺少键类型: {REQUIRED_TYPES - types}'
    print(f'模型区域子区块: {len(our_subchunks)} (期望 {SIZE_X*SIZE_Y*SIZE_Z})')
    assert len(our_subchunks) == SIZE_X * SIZE_Y * SIZE_Z

    # y 索引集合（模型区域）
    y_indices = sorted({struct.unpack_from('<b', k, 9)[0] for k in our_subchunks})
    print('模型区域子区块 y 索引:', y_indices)
    assert y_indices == list(range(-4, 6)), 'y 索引应为 -4..5'

    # 解码一个子区块
    sample_key = next(k for k in our_subchunks if struct.unpack_from('<b', k, 9)[0] == -4)
    value = subchunks[sample_key]
    version = value[0]
    layers = value[1]
    y_idx = struct.unpack_from('<b', value, 2)[0]
    header = value[3]
    bits = header >> 1
    print(f'样本子区块: version={version} layers={layers} y={y_idx} bits={bits} 头部值长度={len(value)}')
    assert version == 9 and layers == 1
    if bits in (3, 5, 6):
        per_word = (32 - 2) // bits
    else:
        per_word = 32 // bits
    n_words = (4096 + per_word - 1) // per_word
    offset = 4 + n_words * 4
    count = struct.unpack_from('<i', value, offset)[0]
    offset += 4
    print(f'调色板数量: {count}')
    names = []
    nbt_buf = value[offset:]
    stream = io.BytesIO(nbt_buf)
    for _ in range(count):
        root = nbtlib.File.parse(stream, byteorder='little')
        names.append(str(root['name']))
    consumed = len(nbt_buf) - stream.tell()
    print(f'调色板: {names}')
    print(f'NBT 段长度={len(nbt_buf)}, 消耗={len(nbt_buf)-consumed}, 剩余={consumed} (应为 0)')
    assert consumed == 0

    # 解码索引并统计非空气方块数
    indices = []
    for word_bytes_start in range(4, 4 + n_words * 4, 4):
        word = struct.unpack_from('<I', value, word_bytes_start)[0]
        for slot in range(per_word):
            indices.append((word >> (slot * bits)) & ((1 << bits) - 1))
    indices = indices[:4096]
    non_air = sum(1 for i in indices if i != 0)
    print(f'样本子区块非空气方块: {non_air}/4096')

    # 汇总所有子区块的非空气方块
    total_non_air = 0
    for key, val in our_subchunks.items():
        b = val[3] >> 1
        per_word = (32 - 2) // b if b in (3, 5, 6) else 32 // b
        n_words = (4096 + per_word - 1) // per_word
        total_non_air += sum(1 for i in decode_indices(val, b, per_word, n_words) if i != 0)
    # 期望值：复现生成端的地面合并逻辑
    from giant_block.bedrock.block_mapper import GiantBlockFactory
    from giant_block.bedrock.save_builder import build_flat_ground_indices
    factory = GiantBlockFactory(VOXEL_DIR, BAN_BLOCKS_JSON)
    ground = build_flat_ground_indices(factory)
    expected = 0
    for x in range(SIZE_X):
        for j in range(SIZE_Y):
            for z in range(SIZE_Z):
                blk = struct_.get_block(x, j, z)
                if blk is None:
                    if j == 0:
                        expected += 4 * 256  # 纯地面
                    continue
                gb = factory.get_giant_block(blk, struct_, (x, j, z))
                flat = gb.palette_indices.transpose(0, 2, 1).flatten().tolist()
                if j == 0:
                    expected += sum(1 for m, g in zip(flat, ground) if m != 0 or g != 0)
                else:
                    expected += sum(1 for m in flat if m != 0)
    print(f'全部子区块非空气方块总数: {total_non_air} (期望 {expected})')
    assert total_non_air == expected

    # level.dat
    raw = (SAVE_DIR / 'level.dat').read_bytes()
    ver, plen = struct.unpack_from('<ii', raw, 0)
    root = nbtlib.File.parse(io.BytesIO(raw[8:]), byteorder='little')
    print(f'level.dat: header={ver} len={plen} 实际payload={len(raw)-8}')
    print(f"  LevelName={root['LevelName']} Spawn=({root['SpawnX']},{root['SpawnY']},{root['SpawnZ']})")
    assert (root['SpawnX'], root['SpawnY'], root['SpawnZ']) == (8, 98, 8)
    print('校验通过')


def decode_indices(value: bytes, bits: int, per_word: int, n_words: int) -> list[int]:
    """从子区块值解码 4096 个调色板索引。"""
    indices = []
    for start in range(4, 4 + n_words * 4, 4):
        word = struct.unpack_from('<I', value, start)[0]
        for slot in range(per_word):
            indices.append((word >> (slot * bits)) & ((1 << bits) - 1))
    return indices[:4096]


if __name__ == '__main__':
    main()
