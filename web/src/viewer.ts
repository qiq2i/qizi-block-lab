/**
 * 体素化结果三维预览（Three.js）。
 *
 * - 小模型（≤ 60,000 点）：InstancedMesh 立方体 + 漫反射光照，适合单方块 16³ 模型；
 * - 大模型：自定义着色器点云，按世界尺寸渲染为带网格缝隙的方形体素点，
 *   可流畅显示数十万点（巨型结构按需均匀抽样）。
 * - OrbitControls：左键旋转 / 滚轮缩放 / 右键平移，可自动旋转与重置视角。
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { BlockTextureAtlas } from './blockTextures';
import type { MatchedTextureData, PreviewData } from './core/giantize';
import type { SourceModelGeometry } from './blockModels';

const INSTANCED_LIMIT = 60_000;

const POINT_VERTEX_SHADER = /* glsl */ `
  attribute vec3 color;
  uniform float uScale;
  uniform float uSize;
  varying vec3 vColor;
  void main() {
    vColor = color;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = clamp(uSize * uScale / max(-mvPosition.z, 0.0001), 1.0, 80.0);
  }
`;

const POINT_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  void main() {
    vec2 c = gl_PointCoord - vec2(0.5);
    float edge = max(abs(c.x), abs(c.y));
    if (edge > 0.47) discard;
    float shade = 1.0 - smoothstep(0.20, 0.47, edge) * 0.32;
    gl_FragColor = vec4(vColor * shade, 1.0);
  }
`;


// 匹配方块：InstancedBufferGeometry + 贴图图集（每实例 6 个面 tile，面法线决定采样格）
const BLOCK_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aOffset;
  attribute vec3 aTileA;
  attribute vec3 aTileB;
  varying vec2 vUv;
  varying float vTile;
  varying float vShade;
  void main() {
    vUv = uv;
    float tile;
    float shade;
    if (normal.x > 0.5) {
      tile = aTileA.x; shade = 0.68;
    } else if (normal.x < -0.5) {
      tile = aTileA.y; shade = 0.68;
    } else if (normal.y > 0.5) {
      tile = aTileA.z; shade = 1.0;
    } else if (normal.y < -0.5) {
      tile = aTileB.x; shade = 0.55;
    } else if (normal.z > 0.5) {
      tile = aTileB.y; shade = 0.82;
    } else {
      tile = aTileB.z; shade = 0.82;
    }
    vTile = tile;
    vShade = shade;
    vec4 mvPosition = modelViewMatrix * vec4(position + aOffset, 1.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const BLOCK_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform float uCols;
  uniform float uRows;
  varying vec2 vUv;
  varying float vTile;
  varying float vShade;
  void main() {
    float col = mod(vTile, uCols);
    float row = floor(vTile / uCols);
    vec2 local = clamp(vUv, vec2(0.5 / 16.0), vec2(1.0 - 0.5 / 16.0));
    vec2 atlasUv = vec2((col + local.x) / uCols, (row + (1.0 - local.y)) / uRows);
    vec4 texel = texture2D(uAtlas, atlasUv);
    if (texel.a < 0.1) discard;
    gl_FragColor = vec4(texel.rgb * vShade, 1.0);
  }
`;

// 源结构真实模型：按每个方块的实际模型四边形（已烘焙旋转/UV/贴图 tile）绘制
const SOURCE_MODEL_VERTEX_SHADER = /* glsl */ `
  attribute float aTileShade;
  varying vec2 vUv;
  varying float vTile;
  varying float vShade;
  void main() {
    vUv = uv;
    float shadeIdx = floor(aTileShade / 16384.0);
    vTile = aTileShade - shadeIdx * 16384.0;
    float shade = 0.55;
    if (shadeIdx > 2.5) {
      shade = 1.0;
    } else if (shadeIdx > 1.5) {
      shade = 0.82;
    } else if (shadeIdx > 0.5) {
      shade = 0.68;
    }
    vShade = shade;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SOURCE_MODEL_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform float uCols;
  uniform float uRows;
  varying vec2 vUv;
  varying float vTile;
  varying float vShade;
  void main() {
    vec2 local = clamp(vUv, vec2(0.5 / 16.0), vec2(1.0 - 0.5 / 16.0));
    float col = mod(vTile, uCols);
    float row = floor(vTile / uCols);
    vec2 atlasUv = vec2((col + local.x) / uCols, (row + local.y) / uRows);
    vec4 texel = texture2D(uAtlas, atlasUv);
    if (texel.a < 0.1) discard;
    gl_FragColor = vec4(texel.rgb * vShade, 1.0);
  }
`;

export class VoxelViewer {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver;
  private group = new THREE.Group();
  private pointsMaterial: THREE.ShaderMaterial | null = null;
  private boundsSize: [number, number, number] = [1, 1, 1];
  private rafId = 0;
  private disposed = false;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x0b1220, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    container.appendChild(canvas);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b1220);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.05, 100000);
    this.camera.position.set(24, 20, 30);

    const ambient = new THREE.AmbientLight(0xffffff, 1.25);
    this.scene.add(ambient);
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
    keyLight.position.set(1.6, 2.6, 1.9);
    this.scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xbfdbfe, 0.9);
    fillLight.position.set(-1.8, 0.8, -1.4);
    this.scene.add(fillLight);

    this.scene.add(this.group);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.085;
    this.controls.rotateSpeed = 0.85;
    this.controls.zoomSpeed = 0.9;
    this.controls.autoRotateSpeed = 1.35;
    this.controls.screenSpacePanning = true;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    const animate = (): void => {
      if (this.disposed) {
        return;
      }
      this.rafId = window.requestAnimationFrame(animate);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = window.requestAnimationFrame(animate);
  }

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.updatePointScale();
  }

  private updatePointScale(): void {
    if (!this.pointsMaterial) {
      return;
    }
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const projectionScale = this.camera.projectionMatrix.elements[5];
    this.pointsMaterial.uniforms.uScale.value = (size.y * projectionScale) / 2;
  }

  private clearContent(): void {
    for (const child of [...this.group.children]) {
      this.group.remove(child);
      disposeObject(child);
    }
    this.pointsMaterial = null;
  }

  private fitCamera(): void {
    const [sx, sy, sz] = this.boundsSize;
    const center = new THREE.Vector3(sx / 2, sy / 2, sz / 2);
    const maxDim = Math.max(sx, sy, sz, 1);
    const distance = maxDim * 1.55;
    this.camera.near = Math.max(0.05, maxDim / 500);
    this.camera.far = maxDim * 40 + 500;
    this.camera.position.set(
      center.x + distance * 0.72,
      center.y + distance * 0.55,
      center.z + distance * 0.92,
    );
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.minDistance = maxDim * 0.08;
    this.controls.maxDistance = maxDim * 6;
    this.controls.update();
  }

  /** 重置相机到适配当前模型的角度 */
  resetView(): void {
    this.fitCamera();
  }

  setAutoRotate(enabled: boolean): void {
    this.controls.autoRotate = enabled;
  }

  /** 显示一组预览数据（替换之前内容） */
  setData(data: PreviewData): void {
    this.clearContent();
    this.boundsSize = data.boundsSize;

    if (data.count === 0) {
      this.fitCamera();
      return;
    }

    const [sx, sy, sz] = data.boundsSize;
    const wireGeometry = new THREE.BoxGeometry(sx, sy, sz);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(wireGeometry),
      new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.35 }),
    );
    edges.position.set(sx / 2, sy / 2, sz / 2);
    this.group.add(edges);
    wireGeometry.dispose();

    if (data.count <= INSTANCED_LIMIT) {
      const boxSize = Math.max(data.voxelSize * 0.97, 0.02);
      const geometry = new THREE.BoxGeometry(boxSize, boxSize, boxSize);
      const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
      const mesh = new THREE.InstancedMesh(geometry, material, data.count);
      mesh.frustumCulled = false;
      const dummy = new THREE.Object3D();
      const color = new THREE.Color();
      for (let i = 0; i < data.count; i += 1) {
        dummy.position.set(
          data.positions[i * 3],
          data.positions[i * 3 + 1],
          data.positions[i * 3 + 2],
        );
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        color.setRGB(
          data.colors[i * 3],
          data.colors[i * 3 + 1],
          data.colors[i * 3 + 2],
          THREE.SRGBColorSpace,
        );
        mesh.setColorAt(i, color);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
      this.group.add(mesh);
    } else {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
      const material = new THREE.ShaderMaterial({
        uniforms: {
          uScale: { value: 1000 },
          uSize: { value: Math.max(data.voxelSize, 0.01) },
        },
        vertexShader: POINT_VERTEX_SHADER,
        fragmentShader: POINT_FRAGMENT_SHADER,
        depthTest: true,
        depthWrite: true,
        transparent: false,
      });
      this.pointsMaterial = material;
      const points = new THREE.Points(geometry, material);
      points.frustumCulled = false;
      this.group.add(points);
      this.updatePointScale();
    }

    this.fitCamera();
  }

  /**
   * 显示「匹配方块」预览：每个匹配后的方块按 Minecraft 六面贴图渲染（单次实例化绘制）。
   *
   * 位置与体素 RGB 视图完全一致；贴图来自 block-atlas.png（Nearest 采样，像素风），
   * 面光照按 Minecraft 习惯（顶 1.0 / 南北 0.82 / 东西 0.68 / 底 0.55）。
   */
  setMatchedData(data: MatchedTextureData, atlas: BlockTextureAtlas): void {
    this.clearContent();
    this.boundsSize = data.boundsSize;

    if (data.count === 0) {
      this.fitCamera();
      return;
    }

    const [sx, sy, sz] = data.boundsSize;
    const wireGeometry = new THREE.BoxGeometry(sx, sy, sz);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(wireGeometry),
      new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.35 }),
    );
    edges.position.set(sx / 2, sy / 2, sz / 2);
    this.group.add(edges);
    wireGeometry.dispose();

    const base = new THREE.BoxGeometry(1, 1, 1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(base.getIndex());
    geometry.setAttribute('position', base.getAttribute('position'));
    geometry.setAttribute('normal', base.getAttribute('normal'));
    geometry.setAttribute('uv', base.getAttribute('uv'));
    geometry.setAttribute('aOffset', new THREE.InstancedBufferAttribute(data.positions, 3));
    geometry.setAttribute('aTileA', new THREE.InstancedBufferAttribute(data.tileA, 3));
    geometry.setAttribute('aTileB', new THREE.InstancedBufferAttribute(data.tileB, 3));
    geometry.instanceCount = data.count;

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: atlas.texture },
        uCols: { value: atlas.cols },
        uRows: { value: atlas.rows },
      },
      vertexShader: BLOCK_VERTEX_SHADER,
      fragmentShader: BLOCK_FRAGMENT_SHADER,
      side: THREE.FrontSide,
      depthTest: true,
      depthWrite: true,
      transparent: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.fitCamera();
  }

  /**
   * 显示「源结构」真实方块模型：按 Minecraft blockstate/model JSON 烘焙的几何
   * （门/活板门/十字植物/楼梯/栅栏/墙等非立方体形状，含状态贴图与正确 UV/面光照）。
   * 特殊渲染无模型方块回退为带贴图立方体（已包含在合并几何中）。
   */
  setSourceModels(data: SourceModelGeometry, atlas: BlockTextureAtlas): void {
    this.clearContent();
    this.boundsSize = data.boundsSize;

    if (data.quadCount === 0) {
      this.fitCamera();
      return;
    }

    const [sx, sy, sz] = data.boundsSize;
    const wireGeometry = new THREE.BoxGeometry(sx, sy, sz);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(wireGeometry),
      new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.35 }),
    );
    edges.position.set(sx / 2, sy / 2, sz / 2);
    this.group.add(edges);
    wireGeometry.dispose();

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    geometry.setAttribute('aTileShade', new THREE.BufferAttribute(data.tileShade, 1));
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: atlas.texture },
        uCols: { value: atlas.cols },
        uRows: { value: atlas.rows },
      },
      vertexShader: SOURCE_MODEL_VERTEX_SHADER,
      fragmentShader: SOURCE_MODEL_FRAGMENT_SHADER,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: true,
      transparent: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.fitCamera();
  }

  dispose(): void {
    this.disposed = true;
    window.cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.clearContent();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function disposeObject(object: THREE.Object3D): void {
  const mesh = object as THREE.Mesh;
  if (mesh.geometry) {
    mesh.geometry.dispose();
  }
  const material = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material;
  if (Array.isArray(material)) {
    for (const item of material) {
      item.dispose();
    }
  } else if (material) {
    material.dispose();
  }
}
