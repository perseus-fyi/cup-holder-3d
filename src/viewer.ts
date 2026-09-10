import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { ModelPart } from './types';

export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private modelGroup: THREE.Group;
  private grid: THREE.GridHelper;
  private key!: THREE.DirectionalLight;
  private framed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x252932, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    // Фон задаём сценой, а не clear color: он проходит тонмаппинг вместе с кадром.
    this.scene.background = new THREE.Color(0x0f1116);

    // Студийное окружение: даёт мягкие отражения, без него матовый пластик
    // на тёмном фоне выглядит плоским пятном.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
    this.camera.up.set(0, 0, 1); // z — вверх (толщина костера)
    this.camera.position.set(120, -120, 100);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;

    // Освещение: ключевой сверху-сбоку даёт тени в гравировке, контровой
    // подсвечивает кромку, заполняющий снимает провалы на нижней грани.
    this.key = new THREE.DirectionalLight(0xffffff, 1.7);
    this.key.position.set(1, -1.2, 2);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.normalBias = 0.05;
    this.scene.add(this.key);
    this.scene.add(this.key.target);
    const rim = new THREE.DirectionalLight(0xcfe0ff, 0.8);
    rim.position.set(-1.5, 1.2, 0.6);
    this.scene.add(rim);
    const bounce = new THREE.DirectionalLight(0xffffff, 0.35);
    bounce.position.set(0, 0, -1);
    this.scene.add(bounce);

    // Сетка в плоскости XY (z=0)
    this.grid = new THREE.GridHelper(200, 20, 0x4a5063, 0x33384a);
    this.grid.rotation.x = Math.PI / 2;
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = 0.5;
    this.scene.add(this.grid);

    this.modelGroup = new THREE.Group();
    this.scene.add(this.modelGroup);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(canvas.parentElement ?? canvas);
    this.resize();
    this.animate();
  }

  private resize() {
    const el = this.renderer.domElement;
    const parent = el.parentElement;
    const w = parent ? parent.clientWidth : window.innerWidth;
    const h = parent ? parent.clientHeight : window.innerHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private animate = () => {
    requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  setParts(parts: ModelPart[]) {
    // Чистим прошлые меши
    for (const child of [...this.modelGroup.children]) {
      this.modelGroup.remove(child);
      const m = child as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material)?.dispose();
    }

    for (const part of parts) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
      geo.setIndex(new THREE.BufferAttribute(part.indices, 1));
      if (part.normals) geo.setAttribute('normal', new THREE.BufferAttribute(part.normals, 3));
      else geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(part.color),
        metalness: 0.0,
        roughness: 0.5,
        envMapIntensity: 0.6,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = part.name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.modelGroup.add(mesh);
    }

    this.fitGrid(parts);
    if (!this.framed) {
      this.frameModel();
      this.framed = true;
    }
  }

  private fitGrid(parts: ModelPart[]) {
    let maxR = 50;
    for (const p of parts) {
      for (let i = 0; i < p.positions.length; i += 3) {
        const r = Math.hypot(p.positions[i], p.positions[i + 1]);
        if (r > maxR) maxR = r;
      }
    }
    const size = Math.ceil((maxR * 2.4) / 10) * 10;
    this.grid.scale.setScalar(size / 200);

    // Тени: источник отодвигаем от модели, объём — ровно по её габариту,
    // иначе карта теней размазывается и гравировка не читается.
    const dist = maxR * 4;
    this.key.position.set(1, -1.2, 2).normalize().multiplyScalar(dist);
    const cam = this.key.shadow.camera;
    cam.left = -maxR * 1.2;
    cam.right = maxR * 1.2;
    cam.top = maxR * 1.2;
    cam.bottom = -maxR * 1.2;
    cam.near = dist * 0.1;
    cam.far = dist * 2.5;
    cam.updateProjectionMatrix();
  }

  /** Имитация физического переворота костера влево-вправо (для проверки нижней грани). */
  setFlip(on: boolean) {
    this.modelGroup.rotation.y = on ? Math.PI : 0;
    this.frameModel('top');
  }

  frameModel(view: 'iso' | 'top' | 'bottom' = 'iso') {
    const box = new THREE.Box3().setFromObject(this.modelGroup);
    if (box.isEmpty()) return;
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);
    const center = sphere.center;
    this.controls.target.copy(center);
    const dist = sphere.radius / Math.sin((this.camera.fov * Math.PI) / 360);
    // Для строго вертикальных видов up не должен совпадать с направлением взгляда.
    if (view === 'iso') this.camera.up.set(0, 0, 1);
    else this.camera.up.set(0, 1, 0);
    const dir =
      view === 'top'
        ? new THREE.Vector3(0, 0, 1)
        : view === 'bottom'
        ? new THREE.Vector3(0, 0, -1)
        : new THREE.Vector3(0.8, -0.9, 0.7);
    dir.normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist * 1.15);
    // Узкий диапазон near/far: иначе точности буфера глубины не хватает на
    // детали в доли миллиметра и ambient occlusion их не видит.
    this.camera.near = Math.max(0.5, dist * 0.05);
    this.camera.far = dist * 4;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }
}
