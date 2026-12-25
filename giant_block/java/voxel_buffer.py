# -*- coding: utf-8 -*-
"""Voxel buffer for accumulating RGBA samples.

Stores individual samples per voxel. Compositing is deferred to the exporter.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Sequence
import numpy as np


@dataclass
class Sample:
    """A single RGBA sample with weight (for future use like coverage)."""
    r: float
    g: float
    b: float
    a: float
    weight: float = 1.0

    @staticmethod
    def from_rgba_tuple(rgba: tuple[float, float, float, float],
                        weight: float = 1.0) -> Sample:
        """Create a Sample from an RGBA tuple."""
        return Sample(rgba[0], rgba[1], rgba[2], rgba[3], weight)


@dataclass
class Voxel:
    """A single voxel containing a list of accumulated samples."""
    samples: list[Sample] = field(default_factory=list)

    def add(self, sample: Sample) -> None:
        """Add a sample to this voxel."""
        self.samples.append(sample)

    def to_rgb(self) -> tuple[float, float, float]:
        """Average all samples to get final RGB."""
        if not self.samples:
            return (0.0, 0.0, 0.0)
        r = sum(s.r for s in self.samples) / len(self.samples)
        g = sum(s.g for s in self.samples) / len(self.samples)
        b = sum(s.b for s in self.samples) / len(self.samples)
        return (r, g, b)


@dataclass
class VoxelBuffer:
    """16×16×16 voxel buffer storing raw samples.

    Does NOT perform any compositing. Use to_rgb_array() for simple
    unweighted average of samples.
    """
    size: int = 16

    def __post_init__(self) -> None:
        self._data: dict[tuple[int, int, int], Voxel] = {}

    def _key(self, i: int, j: int, k: int) -> tuple[int, int, int]:
        return (i, j, k)

    def write(self, i: int, j: int, k: int, rgba: tuple[float, float, float, float],
              weight: float = 1.0) -> None:
        """Record an RGBA sample at voxel (i, j, k).

        Args:
            i, j, k: Voxel indices in range [0, 16).
            rgba: (R, G, B, A) tuple with values in [0, 255].
            weight: Sample weight (default 1.0).
        """
        if not (0 <= i < self.size and 0 <= j < self.size and 0 <= k < self.size):
            return
        key = self._key(i, j, k)
        if key not in self._data:
            self._data[key] = Voxel()
        self._data[key].add(Sample.from_rgba_tuple(rgba, weight))

    def to_rgb_array(self) -> np.ndarray:
        """Convert to a (16, 16, 16, 3) numpy array with simple average.

        Samples are averaged per voxel. Voxels with no samples remain black (0, 0, 0).
        """
        result = np.zeros((self.size, self.size, self.size, 3), dtype=np.float32)
        for (i, j, k), voxel in self._data.items():
            if not voxel.samples:
                continue
            r_sum = sum(s.r for s in voxel.samples)
            g_sum = sum(s.g for s in voxel.samples)
            b_sum = sum(s.b for s in voxel.samples)
            n = len(voxel.samples)
            result[i, j, k] = [r_sum / n, g_sum / n, b_sum / n]
        return result

    def get_voxel(self, i: int, j: int, k: int) -> Voxel | None:
        """Get the Voxel at (i, j, k), or None if no samples."""
        return self._data.get(self._key(i, j, k))

    def _iter_rgb(self):
        """Iterate over (i, j, k, r, g, b) for all non-empty voxels."""
        for (i, j, k), voxel in self._data.items():
            if not voxel.samples:
                continue
            r, g, b = voxel.to_rgb()
            yield (i, j, k, r, g, b)

    def export_json(self, path: str | Path) -> None:
        """Export voxel data to a JSON file."""
        entries = []
        for i, j, k, r, g, b in self._iter_rgb():
            entries.append({
                "x": int(i), "y": int(j), "z": int(k),
                "r": round(r), "g": round(g), "b": round(b),
            })
        with open(path, "w", encoding="utf8") as f:
            json.dump(entries, f, indent=2, ensure_ascii=False)

    def export_html(self, path: str | Path, faces_data: list[dict] | None = None) -> None:
        """Export voxel data to a self-contained HTML file with 3D visualization.

        If faces_data is provided, model reference faces are rendered alongside
        voxels for visual comparison. Faces use texture-mapped planes.

        Uses Three.js from CDN. Open in any browser.
        """
        # Build voxels array
        voxels = []
        for i, j, k, r, g, b in self._iter_rgb():
            x = i + 0.5 - 8.0
            y = j + 0.5 - 8.0
            z = k + 0.5 - 8.0
            voxels.append([x, y, z, int(r), int(g), int(b)])

        # Serialize model faces as JSON
        model_faces_json = json.dumps(faces_data) if faces_data else "null"
        has_model = "true" if faces_data else "false"

        html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>Voxel Viewer</title>
<style>
body {{ margin: 0; overflow: hidden; background: #1a1a1a; }}
#info {{
    position: absolute; top: 12px; left: 50%; transform: translateX(-50%);
    color: #ccc; font-family: sans-serif; font-size: 14px;
    background: rgba(0,0,0,0.6); padding: 6px 16px; border-radius: 8px;
    pointer-events: none; z-index: 10;
}}
#toggle-wrap {{
    position: absolute; bottom: 16px; left: 50%; transform: translateX(-50%);
    color: #ccc; font-family: sans-serif; font-size: 13px;
    background: rgba(0,0,0,0.6); padding: 6px 16px; border-radius: 8px;
    z-index: 10; display: flex; gap: 12px; align-items: center;
}}
#toggle-wrap label {{ cursor: pointer; user-select: none; }}
</style>
</head>
<body>
<div id="info">🖱 旋转: 左键拖动 | 平移: 右键拖动 | 缩放: 滚轮</div>
<div id="toggle-wrap">
    <label><input type="checkbox" id="chkVoxels" checked onchange="toggleVoxels()"> 体素</label>
    <label id="modelToggleWrap" style="display:{'initial' if faces_data else 'none'}">
        <input type="checkbox" id="chkModel" checked onchange="toggleModel()"> 模型参考
    </label>
    <label><input type="checkbox" id="chkAxes" checked onchange="toggleAxes()"> 坐标轴</label>
</div>
<script type="importmap">
{{
"imports": {{
    "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"
}}
}}
</script>
<script type="module">
import * as THREE from 'three';
import {{ OrbitControls }} from 'three/addons/controls/OrbitControls.js';

// ---- Setup ----
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1a1a);

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(20, 16, 20);
camera.lookAt(0, 0, 0);

const renderer = new THREE.WebGLRenderer({{ antialias: true }});
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
document.body.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.1;
controls.target.set(0, 0, 0);

// ---- Grid ----
const gridHelper = new THREE.GridHelper(16, 16, 0x444444, 0x333333);
gridHelper.position.y = -8;
scene.add(gridHelper);

// ---- XYZ Axis Labels (sprites) ----
const axisGroup = new THREE.Group();
scene.add(axisGroup);

// Color axes as colored arrows
const axisLen = 9.5;
const origin = new THREE.Vector3(0, 0, 0);
const colors = [0xff3333, 0x33ff33, 0x3388ff]; // X=red, Y=green, Z=blue
const dirs = [new THREE.Vector3(1,0,0), new THREE.Vector3(0,1,0), new THREE.Vector3(0,0,1)];
const labels = ['X', 'Y', 'Z'];

function makeLabel(text, color, pos) {{
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 64, 64);
    ctx.fillStyle = color;
    ctx.font = 'bold 40px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 32, 32);
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    const mat = new THREE.SpriteMaterial({{ map: tex, transparent: true, depthTest: false }});
    const sprite = new THREE.Sprite(mat);
    sprite.position.copy(pos);
    sprite.scale.set(1.2, 1.2, 1);
    return sprite;
}}

for (let i = 0; i < 3; i++) {{
    const dir = dirs[i];
    const end = dir.clone().multiplyScalar(axisLen);
    // Arrow line
    const arrowLen = axisLen - 0.6;
    const arrowHelper = new THREE.ArrowHelper(dir, origin, arrowLen, colors[i], 0.5, 0.3);
    axisGroup.add(arrowHelper);
    // Label sprite at tip
    const labelPos = end.clone();
    labelPos.add(dir.clone().multiplyScalar(0.7));
    const colorStr = ['#ff4444', '#44ff44', '#4488ff'][i];
    const sprite = makeLabel(labels[i], colorStr, labelPos);
    axisGroup.add(sprite);
}}

// ---- Model Reference Faces (BufferGeometry with NearestFilter) ----
const modelFaces = {model_faces_json};
const modelGroup = new THREE.Group();
scene.add(modelGroup);

for (const face of modelFaces) {{
    const verts = face.vertices; // 4x [x,y,z,u,v]
    const texData = face.texture_data;

    // Build 2 triangles (quad: v0-v1-v2 and v0-v2-v3)
    const positions = [];
    const uvs = [];
    // Triangle 1: v0, v1, v2
    for (const idx of [0, 1, 2, 0, 2, 3]) {{
        const v = verts[idx];
        positions.push(v[0], v[1], v[2]);
        uvs.push(v[3], v[4]);
    }}

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.computeVertexNormals();

    // Load texture with NearestFilter for hard pixel edges
    const img = new Image();
    img.src = texData;
    const tex = new THREE.Texture(img);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    img.onload = () => tex.needsUpdate = true;

    const mat = new THREE.MeshBasicMaterial({{ map: tex, side: THREE.DoubleSide, transparent: true }});
    const mesh = new THREE.Mesh(geo, mat);
    // Offset face along its normal to avoid z-fighting with voxels
    const va = new THREE.Vector3(verts[0][0], verts[0][1], verts[0][2]);
    const vb = new THREE.Vector3(verts[1][0], verts[1][1], verts[1][2]);
    const vc = new THREE.Vector3(verts[3][0], verts[3][1], verts[3][2]);
    const eu = new THREE.Vector3().subVectors(vb, va);
    const ev = new THREE.Vector3().subVectors(vc, va);
    const fn = new THREE.Vector3().crossVectors(eu, ev).normalize();
    mesh.translateOnAxis(fn, 0.02);
    modelGroup.add(mesh);
}}

// ---- Voxels ----
const voxels = {json.dumps(voxels)};
const voxelGroup = new THREE.Group();
scene.add(voxelGroup);

const colorGroups = {{}};
for (const v of voxels) {{
    const [x, y, z, r, g, b] = v;
    const cr = Math.min(Math.round(r / 8) * 8, 255);
    const cg = Math.min(Math.round(g / 8) * 8, 255);
    const cb = Math.min(Math.round(b / 8) * 8, 255);
    const key = `${{cr}}_${{cg}}_${{cb}}`;
    if (!colorGroups[key]) {{
        colorGroups[key] = {{ color: (cr << 16) | (cg << 8) | cb, positions: [] }};
    }}
    colorGroups[key].positions.push(x, y, z);
}}

const boxGeo = new THREE.BoxGeometry(0.95, 0.95, 0.95);
for (const key of Object.keys(colorGroups)) {{
    const group = colorGroups[key];
    const mesh = new THREE.InstancedMesh(boxGeo, new THREE.MeshBasicMaterial({{ color: group.color, transparent: true, opacity: 0.85 }}), group.positions.length / 3);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < group.positions.length; i += 3) {{
        dummy.position.set(group.positions[i], group.positions[i+1], group.positions[i+2]);
        dummy.updateMatrix();
        mesh.setMatrixAt(i / 3, dummy.matrix);
    }}
    voxelGroup.add(mesh);
}}

// ---- Lights ----
const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
scene.add(ambientLight);
const dirLight = new THREE.DirectionalLight(0xffffff, 0.4);
dirLight.position.set(10, 20, 10);
scene.add(dirLight);

// ---- Toggle functions (exposed globally) ----
window.toggleVoxels = function() {{
    voxelGroup.visible = document.getElementById('chkVoxels').checked;
}};
window.toggleModel = function() {{
    modelGroup.visible = document.getElementById('chkModel').checked;
}};
window.toggleAxes = function() {{
    axisGroup.visible = document.getElementById('chkAxes').checked;
    gridHelper.visible = document.getElementById('chkAxes').checked;
}};

// ---- Animation loop ----
function animate() {{
    requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
}}
animate();

window.addEventListener('resize', () => {{
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}});
</script>
</body>
</html>"""
        with open(path, "w", encoding="utf8") as f:
            f.write(html)